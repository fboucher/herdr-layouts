// The crew's git side: which desks are about to step on each other, and hiring a new staff member in its own git worktree.
// Everything takes `exec` as an argument (Herdr's `exec`), so it can be exercised outside Herdr.

const run = (exec, cwd, args, timeout = 8000) =>
  exec("git", args, { cwd, timeout }).then((r) => (r.code === 0 ? r.stdout : null)).catch(() => null);

const parseStatus = (out) => {
  const files = new Set();
  const entries = String(out ?? "").split("\0");
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.length < 4 || entry[2] !== " ") continue;
    files.add(entry.slice(3));
    // In porcelain -z, a rename or copy puts the source after the destination.
    if (/[RC]/.test(entry.slice(0, 2))) i++;
  }
  return files;
};

async function statusFor(exec, top) {
  const args = ["status", "--porcelain=v1", "-z"];
  const opts = { cwd: top, timeout: 8000 };
  try {
    let r = await exec("git", ["--no-optional-locks", ...args], opts);
    if (r?.code === 129 && String(r.stderr ?? "").includes("--no-optional-locks")) {
      r = await exec("git", args, opts);
    }
    return r?.code === 0 ? parseStatus(r.stdout) : new Set();
  } catch {
    return new Set();
  }
}

function commonPath(top, common) {
  const windows = /^(?:[A-Za-z]:[\\/]|\\\\)/.test(top);
  const absolute = windows ? /^(?:[A-Za-z]:)?[\\/]/.test(common) : common.startsWith("/");
  if (absolute) return common;
  const sep = windows && top.includes("\\") ? "\\" : "/";
  const base = top.endsWith(sep) ? top : top + sep;
  const relative = windows ? common.replace(/[\\/]/g, sep) : common;
  return base + (relative.startsWith("." + sep) ? relative.slice(2) : relative);
}

async function repoPaths(exec, cwd) {
  const args = ["rev-parse", "--show-toplevel", "--path-format=absolute", "--git-common-dir"];
  const r = await exec("git", args, { cwd, timeout: 8000 });
  const lines = (r.stdout ?? "").replace(/\r?\n$/, "").split(/\r?\n/);
  if (r.code === 0) {
    if (lines.length === 1) return null;
    if (lines.length === 2 && !lines.includes("--path-format=absolute")) {
      const [top, common] = lines;
      return top && common && !common.startsWith("--") ? { top, common } : null;
    }
  } else if (!lines[0] && !r.stderr?.includes("--path-format")) {
    return null;
  }

  // Read each path separately for older Git and paths containing newlines.
  const top = (await run(exec, cwd, ["rev-parse", "--show-toplevel"]))?.replace(/\r?\n$/, "");
  if (!top) return null;
  const common = (await run(exec, top, ["rev-parse", "--git-common-dir"]))?.replace(/\r?\n$/, "");
  if (!common || common.startsWith("--")) return null;
  return { top, common: commonPath(top, common) };
}

// Git's answers about pairs of commits. They never change, so each is kept for as long as a desk needs it.
let history = new Map();

// What each branch has committed since it split from each of the others: Map(top -> Map(other top -> [path])).
// Costs one Git call when no branch has moved.
async function committedFor(exec, common, tops, next) {
  const heads = new Map(), out = new Map(tops.map((top) => [top, new Map()]));
  let top;
  for (const line of ((await run(exec, common, ["worktree", "list", "--porcelain"])) ?? "").split(/\r?\n/)) {
    if (line.startsWith("worktree ")) top = line.slice(9);
    // An unborn branch has an all-zero HEAD.
    else if (line.startsWith("HEAD ") && out.has(top) && !/^0+$/.test(line.slice(5))) heads.set(top, line.slice(5));
  }
  const ask = async (...args) => {
    const key = args.join(" ");
    if (!next.has(key)) {
      if (history.has(key)) next.set(key, history.get(key));
      else {
        const r = await Promise.resolve(exec("git", args, { cwd: common, timeout: 8000 })).catch(() => null);
        // merge-base exits with 1 when there is no common history. Other failures are tried again on the next scan.
        if (r?.code !== 0 && r?.code !== 1) return "";
        next.set(key, r.stdout ?? "");
      }
    }
    return next.get(key);
  };
  const desks = [...heads];
  for (let i = 0; i < desks.length; i++) {
    for (let j = i + 1; j < desks.length; j++) {
      const [a, b] = [desks[i], desks[j]];
      if (a[1] === b[1]) continue;
      const base = (await ask("merge-base", ...[a[1], b[1]].sort())).trim();
      if (!base) continue;
      for (const [[mine, head], [other]] of [[a, b], [b, a]]) {
        if (head !== base) out.get(mine).set(other, (await ask("diff", "--name-only", "-z", base, head)).split("\0").filter(Boolean));
      }
    }
  }
  return out;
}

// Where is each desk working? items: [{ address, cwd }] -> Map(address -> { cwd, top, common, files, committed? }).
// `top` is the worktree root and `common` identifies the repo across worktrees. Both are null outside Git.
// Only repos shared by two or more desks need `files` for clashes(), and only those with two or more worktrees `committed`.
export async function snapshot(exec, items) {
  const desks = new Map(items.map((it) => [it.address, it]));
  const byCwd = new Map();
  for (const { cwd } of desks.values()) if (cwd) byCwd.set(cwd, null);
  await Promise.all([...byCwd.keys()].map(async (cwd) => {
    byCwd.set(cwd, await repoPaths(exec, cwd).catch(() => null));
  }));

  const commonCounts = new Map();
  for (const { cwd } of desks.values()) {
    const common = byCwd.get(cwd)?.common;
    if (common) commonCounts.set(common, (commonCounts.get(common) ?? 0) + 1);
  }
  const byTop = new Map(), topsOf = new Map();
  for (const repo of byCwd.values()) {
    if (!repo || commonCounts.get(repo.common) < 2) continue;
    byTop.set(repo.top, null);
    topsOf.set(repo.common, (topsOf.get(repo.common) ?? new Set()).add(repo.top));
  }
  const committed = new Map(), next = new Map();
  await Promise.all([
    ...[...byTop.keys()].map(async (top) => { byTop.set(top, await statusFor(exec, top)); }),
    ...[...topsOf].filter(([, tops]) => tops.size > 1).map(async ([common, tops]) => {
      for (const [top, files] of await committedFor(exec, common, [...tops], next)) committed.set(top, files);
    }),
  ]);
  history = next;

  return new Map([...desks].map(([address, { cwd }]) => {
    const { top, common } = byCwd.get(cwd) ?? { top: null, common: null };
    return [address, { cwd, top, common, files: new Set(byTop.get(top)), ...(committed.has(top) && { committed: committed.get(top) }) }];
  }));
}

// Two kinds of trouble, as Map(address -> { kind, others: [address], files: [path] }):
//  "file":   two worktrees of the same repo both changed the same file, committed or not, so one of them will have to merge.
//  "folder": two agents are working in one and the same folder at once, so they will step on each other.
export function clashes(snap, isWorking) {
  const out = new Map();
  const note = (a, b, kind, files) => {
    for (const [x, y] of [[a, b], [b, a]]) {
      const cur = out.get(x) ?? { kind, others: [], files: [] };
      if (kind === "file") cur.kind = "file";
      if (!cur.others.includes(y)) cur.others.push(y);
      for (const f of files) if (!cur.files.includes(f) && cur.files.length < 6) cur.files.push(f);
      out.set(x, cur);
    }
  };
  const addrs = [...snap.keys()];
  for (let i = 0; i < addrs.length; i++) {
    for (let j = i + 1; j < addrs.length; j++) {
      const [a, b] = [addrs[i], addrs[j]], A = snap.get(a), B = snap.get(b);
      if (A.top && B.top) {
        if (A.common !== B.common) continue;
        if (A.top === B.top) { if (isWorking(a) && isWorking(b)) note(a, b, "folder", [...A.files].filter((f) => B.files.has(f))); continue; }
        const theirs = new Set([...B.files, ...(B.committed?.get(A.top) ?? [])]);
        const hit = [...new Set([...A.files, ...(A.committed?.get(B.top) ?? [])])].filter((f) => theirs.has(f));
        if (hit.length) note(a, b, "file", hit);
      } else if (!A.top && !B.top && A.cwd && A.cwd === B.cwd && isWorking(a) && isWorking(b)) note(a, b, "folder", []);
    }
  }
  return out;
}

// A new staff member gets their own worktree and branch, named after the ticket:
// <repo>/../.worktrees/<repo>-<ticket>, branch <ticket> (created from the repo's current HEAD, or reused if it exists).
// `machine` is the space's machine: every command runs there, or here when it has none.
export async function hire(execOn, { ticket, repo, machine }) {
  const exec = machine ? (cmd, args, opts) => execOn(cmd, args, { ...opts, on: machine }) : execOn;
  const t = String(ticket ?? "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(t) || t.includes("..") || t.endsWith("/") || t.endsWith(".lock")) throw new Error("Ticket: letters, digits and - _ . / only");
  const top = (await run(exec, String(repo ?? "").trim(), ["rev-parse", "--show-toplevel"]))?.trim();
  if (!top) {
    // Not a repo itself: point at the repos inside it, if any (a workspace folder with one repo per child).
    const kids = (await exec("sh", ["-c", 'for d in */; do [ -e "${d}.git" ] && echo "${d%/}"; done | head -6'], { cwd: String(repo ?? "").trim(), timeout: 5000 }).catch(() => null))?.stdout?.trim().split("\n").filter(Boolean) ?? [];
    throw new Error(kids.length ? `Not a git repo. Repos inside it: ${kids.join(", ")}. Type the path of one.` : "That folder is not inside a git repo");
  }
  const cut = top.lastIndexOf("/");
  const path = `${top.slice(0, cut)}/.worktrees/${top.slice(cut + 1)}-${t.replace(/\//g, "-")}`;
  const listed = (await run(exec, top, ["worktree", "list", "--porcelain"])) ?? "";
  if (listed.split("\n").includes(`worktree ${path}`)) return { path, branch: t, reused: true };
  const exists = (await run(exec, top, ["rev-parse", "--verify", "--quiet", `refs/heads/${t}`])) !== null;
  const r = await exec("git", exists ? ["worktree", "add", path, t] : ["worktree", "add", "-b", t, path], { cwd: top, timeout: 60000 });
  if (r.code !== 0) throw new Error((r.stderr || "git worktree add failed").trim().split("\n").pop());
  return { path, branch: t, reused: false };
}

export function agentTaskArgv(run, key = "") {
  const base = Array.isArray(run) && run.length ? [...run] : [String(key || "claude")];
  const bin = String(base[0] ?? "").toLowerCase();
  const k = String(key ?? "").toLowerCase();
  if (bin.includes("agy") || bin.includes("antigravity") || k.includes("agy") || k.includes("antigravity")) {
    if (!base.includes("-i") && !base.includes("--prompt-interactive")) return [...base, "-i"];
  }
  // Hermes: `hermes chat -q <task>` seeds an interactive session on a real terminal (the task is its first turn).
  if (bin.includes("hermes") || k.includes("hermes")) {
    if (!base.includes("-q") && !base.includes("--query")) return [...base, ...(base.includes("chat") ? [] : ["chat"]), "-q"];
  }
  if (bin.includes("opencode") || k.includes("opencode")) {
    if (!base.includes("--prompt")) return [...base, "--prompt"];
  }
  return base;
}


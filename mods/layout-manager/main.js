// Layout Manager: browse, pull and push the Herdr layouts kept in a git repository.
//
// The repository is a setting (click the repo name in the top bar). It is any git repo laid out
// like this one: `layouts/<name>.json` (+ a preview picture), `mods/<name>/`, `themes/<name>.json`.
// A layout's bundle is worked out from its JSON: every `mod` it names, its theme(s), its preview and
// any other picture it points to. Nothing else has to be listed anywhere.
//
// How it talks to git: one hidden clone per repository, kept in `<herdr home>/layout-manager/`.
// It has no files of its own: its work tree IS the Herdr home, with a path limit on every command.
//   pull  = `git checkout origin/<branch> -- <files>`   (repo -> Herdr home)
//   push  = `git add <files>`, commit, push               (Herdr home -> repo)
//   state = `git status -- <files>`                       (same / only here / only on GitHub / changed)
//   remove (Herdr only) = delete layouts/<name>.json (+ its preview/.md) from the Herdr home; GitHub untouched
// So files are copied by git itself: binary-safe, the same on Windows and Linux, and only the files
// that differ move.
//
// Auto-sync (OFF by default, toggle in the top bar): on start, on Refresh and every REFRESH_MS it
//   - installs layouts that are only on GitHub,
//   - pushes layouts that are only here,
//   - for layouts that differ, works out which side changed since the last time they matched
//     (a fingerprint of both sides is remembered per layout) and pushes or pulls accordingly.
//   A layout changed on BOTH sides is never touched: it stays "Changed" for you to decide.
//
// Parts (props.part): "bar" (repo setting, refresh; also owns the refresh timer),
// "list" (one card per layout), "detail" (the selected layout), "footer" (settings, previous layout, terminal drawer toggle).
// They talk through shared keys "lm.*".

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { exec, props, shared, setShared, theme, appHome, readTextFile, writeTextFile, watchFolder, layouts, notify, run, checking, nextCommand, layout, window as win } from "herdr";
import * as fs from "fs/promises";

const REFRESH_MS = 10 * 60 * 1000;
const CHUNK = 120; // files per git command (Windows limits the command line)
const NOISE = new Set(["gpui-kit.d.ts", "jsconfig.json"]); // written by Herdr itself, never synced
const PREVIEW_EXT = ["svg", "png", "webp", "jpg", "jpeg"];
const PICTURE = /^[\w.\/ -]+\.(png|jpe?g|webp|gif|svg)$/i;
const NAME = /^[\w.-]+$/;
const fnv = (str) => { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h.toString(36); };
const autoOn = () => shared("lm.auto") === true; // opt-in: it publishes layouts to GitHub
// "busy" outlives a mod reload (shared state), and a reload kills the task that would clear it: stamp it, and treat an old one as stale
function setBusy(v) { setShared("lm.busy", v); setShared("lm.busyAt", v ? Date.now() : null); }
function isBusy() {
  if (!shared("lm.busy")) return false;
  if (Date.now() - (shared("lm.busyAt") ?? 0) > 3 * 60 * 1000) { setBusy(null); return false; }
  return true;
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const f = findNode(child, id); if (f) return f; }
  return null;
}

// what each layout looked like, on both sides, the last time they matched (this machine only)
function bases() { try { return JSON.parse(localStorage.getItem("lm.base") ?? "{}") ?? {}; } catch { return {}; } }
function recordBases(data) {
  const all = bases(); let dirty = false;
  for (const i of data.items) {
    const k = `${data.repo}|${i.name}`;
    if (i.state === "same" && (all[k]?.r !== i.rsig || all[k]?.l !== i.lsig)) { all[k] = { r: i.rsig, l: i.lsig }; dirty = true; }
  }
  if (dirty) try { localStorage.setItem("lm.base", JSON.stringify(all)); } catch {}
}

/** "pull" | "push" | "conflict" | null: what auto-sync would do with this layout. */
function autoPlan(repo, item) {
  if (item.state === "remote") return item.pull.length ? "pull" : null;
  if (item.state === "local") return item.push.length ? "push" : null;
  if (item.state !== "differs") return null;
  const b = bases()[`${repo}|${item.name}`];
  if (!b) return null; // never seen in sync here: direction unknown, leave it to the buttons
  const r = b.r !== item.rsig, l = b.l !== item.lsig;
  if (l && !r) return item.push.length ? "push" : null;
  if (r && !l) return item.pull.length ? "pull" : null;
  return "conflict";
}

// ---------- the repository setting ----------

function savedRepo() {
  try { return localStorage.getItem("lm.repo"); } catch { return null; }
}

/** `owner/name`, a GitHub URL, an ssh address or a local path -> something git can clone, or null. */
function toUrl(spec) {
  const s = (spec ?? "").trim();
  if (!s || /[\s\x00-\x1f]/.test(s) || s.startsWith("-")) return null;
  if (/^[\w.-]+\/[\w.-]+$/.test(s)) return `https://github.com/${s}.git`;
  if (/^(https?:\/\/|ssh:\/\/|git@|[\w.-]+@[\w.-]+:|\/|[A-Za-z]:[\\/])/.test(s)) return s;
  return null;
}

const slugOf = (spec) => (spec ?? "").trim().toLowerCase().replace(/^https?:\/\/(www\.)?github\.com\//, "").replace(/\.git$/, "")
  .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "repo";

function ctxOf(repo) {
  const url = toUrl(repo);
  if (!url) return null;
  const slug = slugOf(repo), base = `${appHome()}/layout-manager`;
  return { repo, url, slug, gd: `${base}/${slug}.git`, pd: `${base}/${slug}-previews`, rel: `layout-manager/${slug}-previews` };
}

const isWindows = () => win()?.platform === "windows";
const githubBase = (url) => /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+/.exec(url ?? "")?.[0]?.replace(/\.git$/, "") ?? null;

// ---------- git ----------

const git = (c, args, o) => exec("git", ["--literal-pathspecs", `--git-dir=${c.gd}`, `--work-tree=${appHome()}`, ...args], { timeout: 120000, ...o });
const gitIn = (c, tree, args) => exec("git", ["--literal-pathspecs", `--git-dir=${c.gd}`, `--work-tree=${tree}`, ...args], { timeout: 120000 });
const z = (s) => (s ?? "").split("\0").filter(Boolean);
const errText = (r, fallback) => (r?.stderr || r?.stdout || fallback || "git failed").trim().split("\n").filter((l) => !/^hint:/.test(l)).slice(-3).join(" ").slice(0, 300);

async function ensureRepo(c) {
  let r = await git(c, ["rev-parse", "--git-dir"]);
  if (r.code !== 0) {
    r = await exec("git", ["init", "-q", "--bare", c.gd]);
    if (r.code !== 0) throw new Error(errText(r, "git init failed"));
    await git(c, ["config", "core.bare", "false"]);
  }
  await git(c, ["config", "remote.origin.url", c.url]);
}

async function ls(c, specs) {
  const r = await git(c, ["ls-files", "-c", "-o", "--exclude-standard", "-z", "--", ...specs]);
  return r.code === 0 ? z(r.stdout) : [];
}

/** path -> two-letter status against the repo: " M" changed, " D" only in the repo, "??" only here. Equal files are absent. */
async function status(c, specs) {
  const out = new Map();
  const r = await git(c, ["status", "--porcelain=v1", "-z", "-uall", "--", ...specs]);
  if (r.code !== 0) return out;
  for (const e of z(r.stdout)) if (e.length > 3 && e[2] === " ") out.set(e.slice(3), e.slice(0, 2));
  return out;
}

// ---------- reading a layout ----------

const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };

function refsOf(json) {
  const mods = new Set(), themes = new Set(), pictures = new Set();
  let preview = null;
  if (!json || typeof json !== "object") return { mods, themes, pictures, preview };
  if (typeof json.preview === "string") preview = json.preview;
  const addMod = (m) => { if (typeof m === "string" && NAME.test(m)) mods.add(m); };
  addMod(json.toast); addMod(json.terminal_menu);
  for (const m of Array.isArray(json.link_handlers) ? json.link_handlers : []) addMod(m);
  const addTheme = (t) => { if (typeof t === "string" && NAME.test(t)) themes.add(t); };
  if (typeof json.theme === "string") addTheme(json.theme);
  else if (json.theme && typeof json.theme === "object") { addTheme(json.theme.light); addTheme(json.theme.dark); }
  const walk = (v) => {
    if (typeof v === "string") {
      const m = /^mods\/([\w.-]+)\//.exec(v);
      if (m) mods.add(m[1]);
      else if (PICTURE.test(v) && !v.startsWith("/") && !v.split("/").includes("..") && !v.startsWith("themes/") && !v.startsWith("backgrounds/desktop/")) pictures.add(v); // backgrounds/desktop/ is a per-machine cache
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") {
      if (typeof v.mod === "string") addMod(v.mod);
      Object.values(v).forEach(walk);
    }
  };
  walk(json);
  return { mods, themes, pictures, preview };
}

const isNoise = (p) => { const parts = p.split("/"); return parts.some((s) => s.startsWith(".") || s === "node_modules") || NOISE.has(parts[parts.length - 1]); };
const humanize = (n) => n.replace(/[-_]+/g, " ").replace(/\b\w/g, (m) => m.toUpperCase());

function readmeRows(text) {
  const map = new Map();
  for (const line of (text ?? "").split("\n")) {
    const cells = line.split("|").map((s) => s.trim());
    const m = cells.length >= 4 && /^\*\*(.+)\*\*$/.exec(cells[1]);
    if (m) map.set(m[1].toLowerCase(), cells[2].replace(/`/g, "").replace(/\s*Mods?:.*$/i, "").replace(/\s*,?\s*theme:.*$/i, "").trim());
  }
  return map;
}

function firstParagraph(md) {
  for (const block of (md ?? "").split(/\n\s*\n/)) {
    const t = block.split("\n").filter((l) => !/^\s*(#|!\[|<)/.test(l)).join(" ").trim();
    if (t) return t;
  }
  return "";
}

// ---------- scanning ----------

async function shippedNames() {
  const j = parse(await readTextFile(`${appHome()}/installed.json`).catch(() => null)) ?? {};
  return new Set(Object.keys(j));
}

async function scan(c, branch, hasCommit) {
  const shipped = await shippedNames();
  const ref = `origin/${branch}`;
  const tree = new Set();
  if (hasCommit) { const r = await git(c, ["ls-tree", "-r", "-z", "--name-only", ref]); if (r.code === 0) z(r.stdout).forEach((p) => tree.add(p)); }
  const inLayouts = await ls(c, ["layouts"]);
  const names = [...new Set(inLayouts.map((p) => /^layouts\/([^/]+)\.json$/.exec(p)?.[1]).filter((n) => n && NAME.test(n)))]
    .filter((n) => !shipped.has(`layout:${n}`)).sort();
  const readme = hasCommit && tree.has("README.md") ? readmeRows((await git(c, ["show", `${ref}:README.md`])).stdout) : new Map();
  const manifest = tree.has("manifest.txt");
  const items = [], toExtract = [];

  for (const name of names) {
    const jsonPath = `layouts/${name}.json`;
    const appText = await readTextFile(`${appHome()}/${jsonPath}`).catch(() => null);
    let repoText = null;
    if (tree.has(jsonPath)) { const r = await git(c, ["show", `${ref}:${jsonPath}`]); if (r.code === 0) repoText = r.stdout; }
    const appJson = parse(appText), repoJson = parse(repoText);
    const a = refsOf(appJson), b = refsOf(repoJson);
    const mods = [...new Set([...a.mods, ...b.mods])].filter((m) => !shipped.has(m)).sort();
    const themes = [...new Set([...a.themes, ...b.themes])].sort();
    const pics = [...new Set([...a.pictures, ...b.pictures])].filter((p) => p !== a.preview && p !== b.preview);
    const previewCands = [...new Set([a.preview, b.preview].filter((p) => p && PICTURE.test(p) && !p.split("/").includes("..")))];
    for (const ext of PREVIEW_EXT) previewCands.push(`layouts/${name}.${ext}`);
    const sidecar = `layouts/${name}.md`;
    const specs = [jsonPath, sidecar, ...previewCands, ...pics, ...themes.map((t) => `themes/${t}.json`), ...mods.map((m) => `mods/${m}`)];
    const files = (await ls(c, specs)).filter((p) => !isNoise(p));
    const st = await status(c, specs);
    const stOf = (p) => st.get(p) ?? "";
    let rsig = "", lsig = "";
    if (hasCommit) {
      const lt = await git(c, ["ls-tree", "-r", "--full-tree", "-z", ref, "--", ...specs]);
      if (lt.code === 0) rsig = fnv(z(lt.stdout).filter((l) => !isNoise(l.slice(l.indexOf("\t") + 1))).join("\n"));
    }
    const here = files.filter((p) => stOf(p) !== " D").map((p) => `${appHome()}/${p}`);
    for (let i = 0; i < here.length; i += CHUNK) {
      const h = await git(c, ["hash-object", "--", ...here.slice(i, i + CHUNK)]);
      lsig += h.code === 0 ? h.stdout : "?";
    }
    lsig = fnv(lsig);
    const inRepo = tree.has(jsonPath), inApp = appText != null;
    const changed = files.filter((p) => stOf(p));
    const pull = changed.filter((p) => stOf(p) === " M" || stOf(p) === " D");
    const push = changed.filter((p) => stOf(p) === " M" || stOf(p) === "??");
    const state = !inApp ? "remote" : !inRepo ? "local" : changed.length ? "differs" : "same";

    const preview = previewCands.find((p) => files.includes(p)) ?? null;
    let previewSrc = null;
    if (preview) { if (stOf(preview) === " D") { previewSrc = `${c.rel}/${preview}`; toExtract.push(preview); } else previewSrc = preview; }

    let desc = "";
    if (files.includes(sidecar)) {
      const text = stOf(sidecar) === " D" ? (await git(c, ["show", `${ref}:${sidecar}`])).stdout : await readTextFile(`${appHome()}/${sidecar}`).catch(() => "");
      desc = firstParagraph(text);
    }
    const title = (appJson ?? repoJson)?.title ?? humanize(name);
    if (!desc) desc = readme.get(String(title).toLowerCase()) ?? readme.get(humanize(name).toLowerCase()) ?? "";

    const modsHere = mods.filter((m) => files.some((p) => p.startsWith(`mods/${m}/`)));
    const themesHere = themes.filter((t) => files.includes(`themes/${t}.json`));
    const extras = pics.filter((p) => files.includes(p));
    items.push({
      name, title: String(title), desc, state, preview: previewSrc, rsig, lsig,
      mods: modsHere, themes: themesHere, extras,
      files: files.map((p) => ({ path: p, st: stOf(p) })),
      pull, push,
      manifest: manifest ? [jsonPath, ...(preview ? [preview] : []), ...(files.includes(sidecar) ? [sidecar] : []), ...themesHere.map((t) => `themes/${t}.json`), ...modsHere.map((m) => `mods/${m}`), ...extras] : null,
    });
  }

  if (toExtract.length) {
    const ok = await exec(isWindows() ? "cmd" : "mkdir", isWindows() ? ["/c", "mkdir", c.pd.replace(/\//g, "\\")] : ["-p", c.pd]).catch(() => null);
    if (ok) for (let i = 0; i < toExtract.length; i += CHUNK) await gitIn(c, c.pd, ["checkout", ref, "--", ...toExtract.slice(i, i + CHUNK)]);
  }
  return { items, hasManifest: manifest };
}

// ---------- doing things ----------

const say = (text, tone) => setShared("lm.msg", { text, tone: tone ?? "info", at: Date.now() });

async function refresh(cx, fetch = true, auto = false) {
  if (isBusy()) return;
  const repo = (shared("lm.repo") ?? "").trim();
  const c = ctxOf(repo);
  if (!c) { setShared("lm.data", null); setShared("lm.error", repo ? "That is not a repository I can use. Try owner/name or a git URL." : null); return; }
  setBusy("Refreshing");
  setShared("lm.error", null);
  try {
    await ensureRepo(c);
    let branch = shared("lm.data")?.branch ?? "main", hasCommit = shared("lm.data")?.hasCommit ?? false;
    if (fetch || shared("lm.data")?.repo !== repo) {
      const lr = await git(c, ["ls-remote", "--symref", "origin", "HEAD"]);
      if (lr.code !== 0) throw new Error(errText(lr, `Could not reach ${c.url}`));
      branch = /ref: refs\/heads\/(\S+)\s+HEAD/.exec(lr.stdout)?.[1] ?? "main";
      if (!/^[\w.\/-]+$/.test(branch)) throw new Error("Unexpected branch name " + branch);
      hasCommit = /^[0-9a-f]{40,}\s+HEAD$/m.test(lr.stdout);
      if (hasCommit) {
        const f = await git(c, ["fetch", "-q", "--prune", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
        if (f.code !== 0) throw new Error(errText(f, "git fetch failed"));
      }
    }
    await git(c, ["symbolic-ref", "HEAD", `refs/heads/${branch}`]);
    if (hasCommit) await git(c, ["reset", "-q", `origin/${branch}`]); // mixed: moves HEAD and the index, never the files
    const { items, hasManifest } = await scan(c, branch, hasCommit);
    const fresh = { repo, url: c.url, branch, hasCommit, hasManifest, items, fetchedAt: Date.now() };
    recordBases(fresh);
    setShared("lm.data", fresh);
    const sel = shared("lm.sel");
    if (sel && !items.some((i) => i.name === sel)) setShared("lm.sel", null);
  } catch (e) {
    setShared("lm.error", String(e?.message ?? e).slice(0, 400));
  } finally {
    setBusy(null);
    cx.notify();
  }
  if (auto && !checking() && autoOn() && !shared("lm.error") && shared("lm.data")) await autoSync(cx, shared("lm.data"));
}

/** Auto-sync pass: see the header. One commit per pushed layout; everything it did is reported once. */
async function autoSync(cx, data) {
  const c = ctxOf(data.repo);
  if (!c) return;
  const plans = data.items.map((item) => [item, autoPlan(data.repo, item)]).filter(([, p]) => p);
  const conflicts = plans.filter(([, p]) => p === "conflict").map(([i]) => i.title);
  const work = plans.filter(([, p]) => p !== "conflict");
  const done = [], failed = [];
  let pushed = false;
  if (work.length) {
    for (const [item, plan] of work) {
      setBusy(`${plan === "pull" ? "Pulling" : "Pushing"} ${item.title}`);
      cx.notify();
      try {
        if (plan === "pull") await doPull(c, data, item); else { await doPush(c, data, item); pushed = true; }
        done.push(`${plan === "pull" ? "pulled" : "pushed"} ${item.title}`);
      } catch (e) {
        if (!/Nothing to push/.test(String(e?.message))) failed.push(`${item.title}: ${String(e?.message ?? e).slice(0, 120)}`);
      }
    }
    setBusy(null);
  }
  if (done.length) notify({ title: "Layouts synced with GitHub", body: done.join(", "), level: "success" });
  if (failed.length) say("Auto-sync: " + failed.join(" · "), "error");
  else if (conflicts.length) say(`Changed on both sides, left alone: ${conflicts.join(", ")}. Open it and choose Pull or Push.`, "error");
  else if (done.length) say(`Auto-sync: ${done.join(", ")}.`, "good");
  if (done.length) await refresh(cx, pushed);
  cx.notify();
}

function spawnAction(cx, label, fn) {
  if (isBusy()) return;
  setBusy(label);
  cx.spawn(async (cx2) => {
    try { await fn(cx2); } catch (e) { say(String(e?.message ?? e).slice(0, 400), "error"); }
    setBusy(null);
    cx2.notify();
  });
}

async function doPull(c, data, item) {
  for (let i = 0; i < item.pull.length; i += CHUNK) {
    const r = await git(c, ["checkout", `origin/${data.branch}`, "--", ...item.pull.slice(i, i + CHUNK)]);
    if (r.code !== 0) throw new Error(errText(r, "git checkout failed"));
  }
}

function pull(cx, item) {
  const data = shared("lm.data");
  const c = ctxOf(data?.repo);
  if (!c || !item.pull.length) return;
  spawnAction(cx, `Pulling ${item.title}`, async (cx2) => {
    await doPull(c, data, item);
    say(`${item.title}: ${item.pull.length} file${item.pull.length === 1 ? "" : "s"} pulled from GitHub.`, "good");
    notify({ title: "Layout pulled", body: `${item.title} is up to date from GitHub.`, level: "success" });
    setBusy(null);
    await refresh(cx2, false);
  });
}

/** Puts `text` into the index as `path` without touching the Herdr home: a temp file inside the cache, hashed, then removed. */
async function stageText(c, path, text) {
  const tmp = `${c.gd}/stage-${Date.now()}.tmp`;
  await writeTextFile(tmp, text, null);
  try {
    const h = await git(c, ["hash-object", "-w", tmp]);
    if (h.code !== 0) throw new Error(errText(h, "git hash-object failed"));
    const u = await git(c, ["update-index", "--add", "--cacheinfo", `100644,${h.stdout.trim()},${path}`]);
    if (u.code !== 0) throw new Error(errText(u, "git update-index failed"));
  } finally {
    await (isWindows() ? exec("cmd", ["/c", "del", "/q", tmp.replace(/\//g, "\\")]) : exec("rm", ["-f", tmp])).catch(() => null);
  }
}

/** manifest.txt (this repo's sync list): add the layout's files when they are not listed yet. */
async function updateManifest(c, branch, item) {
  const r = await git(c, ["show", `origin/${branch}:manifest.txt`]);
  if (r.code !== 0) return;
  const have = new Set(r.stdout.split("\n").map((l) => l.trim()));
  const add = item.manifest.filter((p) => !have.has(p));
  if (!add.length) return;
  await stageText(c, "manifest.txt", r.stdout + (r.stdout.endsWith("\n") || !r.stdout ? "" : "\n") + add.join("\n") + "\n");
}

/** README.md: when it has a layouts table (rows that start with a bold title), add this layout's row if missing. */
async function updateReadme(c, branch, item) {
  const r = await git(c, ["show", `origin/${branch}:README.md`]);
  if (r.code !== 0) return;
  const lines = r.stdout.split("\n");
  const rows = lines.map((l, i) => (/^\|\s*\*\*[^*]+\*\*\s*\|/.test(l) ? i : -1)).filter((i) => i >= 0);
  if (!rows.length) return;
  const titles = rows.map((i) => /\*\*([^*]+)\*\*/.exec(lines[i])[1].trim().toLowerCase());
  if (titles.includes(item.title.toLowerCase())) return;
  const mods = item.mods.length ? ` Mod${item.mods.length > 1 ? "s" : ""}: ${item.mods.map((m) => `\`${m}\``).join(", ")}.` : "";
  lines.splice(rows[rows.length - 1] + 1, 0, `| **${item.title}** | ${(item.desc || "").replace(/\|/g, "/")}${mods}`.replace(/\s+$/, "") + " |");
  await stageText(c, "README.md", lines.join("\n"));
}

async function doPush(c, data, item) {
  for (let i = 0; i < item.push.length; i += CHUNK) {
    const r = await git(c, ["add", "--", ...item.push.slice(i, i + CHUNK)]);
    if (r.code !== 0) throw new Error(errText(r, "git add failed"));
  }
  if (item.manifest) await updateManifest(c, data.branch, item);
  if (item.state === "local") await updateReadme(c, data.branch, item);
  const msg = `${item.state === "local" ? "Add" : "Update"} ${item.name} layout`;
  const cm = await git(c, ["commit", "-q", "-m", msg]);
  if (cm.code !== 0) throw new Error(/nothing to commit|no changes added/i.test(cm.stdout + cm.stderr) ? "Nothing to push: GitHub already has these files." : errText(cm, "git commit failed (is git's user.name and user.email set?)"));
  const p = await git(c, ["push", "-q", "origin", `HEAD:refs/heads/${data.branch}`]);
  if (p.code !== 0) throw new Error("Push failed: " + errText(p));
}

function push(cx, item) {
  const data = shared("lm.data");
  const c = ctxOf(data?.repo);
  if (!c || !item.push.length) return;
  spawnAction(cx, `Pushing ${item.title}`, async (cx2) => {
    await doPush(c, data, item);
    say(`${item.title}: pushed ${item.push.length} file${item.push.length === 1 ? "" : "s"} to GitHub.`, "good");
    notify({ title: "Layout pushed", body: `${item.title} is now on GitHub.`, level: "success" });
    setBusy(null);
    await refresh(cx2, true);
  });
}

/** Removes a layout from Herdr on this machine: its `layouts/<name>.json` and its own preview/.md sidecars.
 *  Mods, themes and shared pictures stay (other layouts may use them), and GitHub is never touched.
 *  If the layout being removed is on screen, Herdr switches to another layout after the files are gone. */
function removeFromHerdr(cx, item) {
  if (!item || item.state === "remote" || isBusy()) return;
  const name = item.name;
  if (!NAME.test(name) || name === "." || name === "..") return;
  const title = item.title, wasLocalOnly = item.state === "local", wasShown = shared("layout") === name;
  const base = `layouts/${name}`;
  const own = new Set([`${base}.json`, `${base}.md`, ...PREVIEW_EXT.map((ext) => `${base}.${ext}`)]);
  const targets = [...own].map((p) => `${appHome()}/${p}`);
  setBusy(`Removing ${title}`);
  cx.spawn(async (cx2) => {
    try {
      if ((await shippedNames()).has(`layout:${name}`)) throw new Error("Herdr's own layouts can't be removed.");
      for (const path of targets) {
        if (await fs.exists(path)) await fs.unlink(path);
      }
      const fallback = layouts().find((n) => n !== name) ?? "main";
      const msg = wasLocalOnly
        ? `${title} removed from Herdr. It wasn't on GitHub, so it's gone from this machine (mods and themes were left alone).`
        : `${title} removed from Herdr on this machine. It's still on GitHub — use Install from GitHub to bring it back.`;
      say(msg, wasLocalOnly ? "info" : "good");
      notify({ title: "Layout removed from Herdr", body: title, level: wasLocalOnly ? "info" : "success" });
      setBusy(null);
      await refresh(cx2, false);
      if (wasShown) run("layout.switch", { name: fallback });
    } catch (e) {
      say(String(e?.message ?? e).slice(0, 400), "error");
      setBusy(null);
      try { cx2.notify(); } catch {}
    }
  });
}

function toggleAuto(cx, to) {
  const v = to === "on" ? true : to === "off" ? false : !autoOn();
  setShared("lm.auto", v);
  try { localStorage.setItem("lm.auto", v ? "on" : "off"); } catch {}
  if (v && (shared("lm.repo") ?? "").trim()) cx.spawn(async (cx2) => { await refresh(cx2, true, true); });
}

function saveRepo(cx, text) {
  const v = (text ?? "").trim();
  if (v && !toUrl(v)) { say("Use owner/name, a GitHub URL, or a git address.", "error"); return false; }
  try { localStorage.setItem("lm.repo", v); } catch {}
  setShared("lm.repo", v);
  setShared("lm.editing", false);
  setShared("lm.data", null);
  setShared("lm.sel", null);
  setShared("lm.msg", null);
  setShared("lm.error", null);
  if (v) cx.spawn(async (cx2) => { await refresh(cx2, true, true); });
  return true;
}

// ---------- looks ----------

const alpha = (hex, a) => (typeof hex === "string" && hex.startsWith("#") && hex.length >= 7 ? hex.slice(0, 7) + a : hex);
const STATES = {
  same: { label: "In sync", tone: "done" },
  remote: { label: "On GitHub", tone: "accent" },
  local: { label: "Only here", tone: "working" },
  differs: { label: "Changed", tone: "blocked" },
};
const ORDER = { differs: 0, local: 1, remote: 2, same: 3 };
const toneOf = (t, name) => t[name] ?? t.accent;

function pill(t, text, tone) {
  const c = toneOf(t, tone);
  return div().px(7).h(18).flex().items_center().rounded(9).text_size(10.5).flex_none().whitespace_nowrap().bg(alpha(c, "26")).text_color(c).child(text);
}

function chip(t, id, label, active, onClick, color) {
  const c = color ?? t.accent;
  return div().id(id).h(24).px(9).flex().items_center().rounded(12).text_size(11.5).cursor_pointer().flex_none().whitespace_nowrap()
    .border_1().border_color(active ? c : t.border).bg(active ? alpha(c, "26") : "#00000000")
    .text_color(active ? t.foreground : t.muted).hover((s) => s.bg(active ? alpha(c, "33") : t.hover))
    .on_click((_e, cx) => { onClick(cx); }).child(label);
}

function button(t, id, label, onClick, o = {}) {
  const off = !!o.disabled, c = o.color ?? t.accent;
  const b = div().id(id).h(32).px(14).flex().items_center().justify_center().rounded(8).text_size(12.5).font_semibold().flex_none().whitespace_nowrap()
    .border_1().border_color(off ? t.border : o.primary ? c : t.border)
    .bg(off ? "#00000000" : o.primary ? alpha(c, "33") : t.surface)
    .text_color(off ? t.dim : t.foreground).child(label);
  return off ? b : b.cursor_pointer().hover((s) => s.bg(alpha(c, "40"))).on_click((_e, cx) => { onClick(cx); });
}

function thumb(t, src, w, h) {
  const box = div().w(w).h(h).flex_none().rounded(6).overflow_hidden().bg(t.background).border_1().border_color(t.border).flex().items_center().justify_center();
  return src ? box.child(image(src).w(w).h(h)) : box.text_size(11).text_color(t.dim).child("No preview");
}

const section = (t, title) => div().mt(8).text_size(11).font_semibold().text_color(t.dim).child(title.toUpperCase());



// ---------- the view ----------

export default class LayoutManager extends View {
  init(p, cx) {
    this.part = props()?.part ?? "list";
    if (this.part !== "bar") return;
    if (!checking()) setBusy(null); // a (re)started bar means the task that set it is gone
    this.input = InputState.new({ placeholder: "owner/name, a GitHub URL or a git address" });
    this.input.on("submit", (_e, cx2) => saveRepo(cx2, this.input.value()));
    if (shared("lm.repo") == null) setShared("lm.repo", savedRepo() ?? props()?.repo ?? "");
    if (shared("lm.auto") == null) { let a = false; try { a = localStorage.getItem("lm.auto") === "on"; } catch {} setShared("lm.auto", a); }
    const repo = (shared("lm.repo") ?? "").trim();
    setShared("lm.editing", !repo);
    if (repo && !checking() && (!shared("lm.data") || Date.now() - shared("lm.data").fetchedAt > REFRESH_MS)) cx.spawn(async (cx2) => { await refresh(cx2, true, true); });
    // key commands: layout-manager.refresh, .select:<name>, .filter:<all|differs|local|remote|same>, .repo:<owner/name>,
    // .push:<name>, .pull:<name> (pull refuses to overwrite a changed layout: that takes the button's confirmation),
    // .remove:<name> (removes from Herdr on this machine, never from GitHub)
    cx.spawn(async (cx2) => {
      for (;;) {
        const cmd = await nextCommand();
        const [verb, ...rest] = (cmd ?? "").split(":"), arg = rest.join(":");
        const item = shared("lm.data")?.items.find((i) => i.name === arg);
        if (verb === "refresh") refresh(cx2, true, true);
        else if (verb === "auto") toggleAuto(cx2, arg);
        else if (verb === "select") setShared("lm.sel", arg || null);
        else if (verb === "filter") setShared("lm.filter", arg || "all");
        else if (verb === "repo") saveRepo(cx2, arg);
        else if (verb === "remove" && item) removeFromHerdr(cx2, item);
        else if ((verb === "pull" || verb === "push") && item) {
          if (verb === "pull" && item.state === "differs") say("Pull would overwrite your copy: use the Pull button and confirm.", "error");
          else (verb === "pull" ? pull : push)(cx2, item);
        }
        cx2.notify();
      }
    });
    if (!checking()) cx.spawn(async (cx2) => {
      for (;;) { // a layout added or removed here: show it (ignoring Herdr's own layouts/.state writes)
        const changed = await watchFolder(`${appHome()}/layouts`).catch(() => null);
        if (!changed) break;
        if (changed.length && changed.every((p) => /[\\/]\.state[\\/]/.test(p))) continue;
        if (!isBusy() && (shared("lm.repo") ?? "").trim()) await refresh(cx2, false);
      }
    });
    cx.timer.every(REFRESH_MS, (cx2) => { if (!checking()) cx2.spawn(async (cx3) => { await refresh(cx3, true, true); }); });
  }

  render(cx) {
    switch (this.part) {
      case "bar": return this.renderBar();
      case "detail": return this.renderDetail();
      case "footer": return this.renderFooter();
      default: return this.renderList();
    }
  }

  // --- top bar: the repository setting, refresh, totals ---
  renderBar() {
    const t = theme();
    const repo = (shared("lm.repo") ?? "").trim();
    const data = shared("lm.data");
    const busy = shared("lm.busy");
    const err = shared("lm.error");
    const editing = !!shared("lm.editing");
    const items = data?.items ?? [];
    const count = (s) => items.filter((i) => i.state === s).length;
    const conflicts = autoOn() && data ? items.filter((i) => autoPlan(data.repo, i) === "conflict").length : 0;
    const mins = data ? Math.max(0, Math.round((Date.now() - data.fetchedAt) / 60000)) : 0;
    const shortRepo = repo.replace(/^https?:\/\/(www\.)?github\.com\//, "").replace(/\.git$/, "");
    const bar = h_flex().id("lm-bar").size_full().px(18).gap(12).items_center().bg(t.chrome).text_size(12)
      .child(div().text_size(14).font_semibold().text_color(t.foreground).flex_none().child("Layout Manager"));
    if (editing) {
      bar.child(div().flex_1().min_w(160).h(28).px(9).flex().items_center().rounded(8).border_1().border_color(t.accent).bg(t.background)
          .child(Input.new(this.input).h_full().w_full().text_size(12).text_color(t.foreground)))
        .child(chip(t, "lm-save", "Save", true, (cx) => saveRepo(cx, this.input.value())))
        .when(!!repo, (e) => e.child(chip(t, "lm-cancel", "Cancel", false, () => setShared("lm.editing", false), t.muted)));
    } else {
      bar.child(div().id("lm-repo").h(26).px(10).flex().items_center().rounded(13).border_1().border_color(t.border).cursor_pointer().flex_none().max_w(320).truncate()
          .text_color(t.foreground).hover((s) => s.bg(t.hover))
          .on_click(() => { this.input.set_value?.(repo); setShared("lm.editing", true); })
          .child(shortRepo || "Choose a repository"))
        .child(div().flex_1().min_w(0).truncate().text_color(err ? t.blocked : t.dim)
          .child(err ? err : busy ? `${busy}…` : data ? `${items.length} layout${items.length === 1 ? "" : "s"} · ${count("same")} in sync · ${count("remote")} on GitHub only · ${count("local")} only here · ${count("differs")} changed${conflicts ? ` · ${conflicts} need your decision` : ""} · checked ${mins ? mins + " min ago" : "just now"}` : ""))
        .when(!!githubBase(data?.url), (e) => e.child(chip(t, "lm-gh", "Open on GitHub", false, (cx) => cx.open_url(githubBase(data.url)), t.muted)))
        .child(chip(t, "lm-auto", autoOn() ? "Auto-sync: on" : "Auto-sync: off", autoOn(), (cx) => toggleAuto(cx), t.working))
        .child(chip(t, "lm-refresh", busy ? "…" : autoOn() ? "Sync now" : "Refresh", false, (cx) => { cx.spawn(async (cx2) => { await refresh(cx2, true, true); }); }));
    }
    return bar.child(chip(t, "lm-gallery", "Gallery", false, (cx) => cx.open_url("https://herdr.dev/gallery/"), t.muted).tooltip("Open the Herdr Gallery"));
  }

  // --- bottom strip: small, out of the way ---
  renderFooter() {
    const t = theme();
    const all = layouts(), cur = shared("layout"), at = all.indexOf(cur);
    const prev = all.length > 1 ? all[(at - 1 + all.length) % all.length] : null;
    const link = (id, label, tip, onClick) => div().id(id).h(22).px(8).flex().items_center().rounded(5).text_size(11).text_color(t.dim).cursor_pointer().flex_none()
      .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(() => onClick()).child(label);
    const drawer = findNode(layout(), "terminal-drawer"), open = drawer ? !drawer.hidden : false;
    return h_flex().id("lm-footer").size_full().px(12).gap(4).items_center().bg(t.chrome)
      .when(!!drawer, (e) => e.child(div().id("lm-term").h(22).px(8).flex().items_center().rounded(5).text_size(11).cursor_pointer().flex_none()
        .text_color(open ? t.accent : t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(open ? "Hide the terminal" : "Show a terminal at the bottom")
        .on_click(() => run("layout.toggle", { id: "terminal-drawer" })).child(open ? "▾ Terminal" : "▸ Terminal")))
      .child(link("lm-settings", "⚙ Herdr settings", "Open Herdr's settings", () => run("app.settings")))
      .when(!!prev, (e) => e.child(link("lm-prev", `‹ ${prev}`, `Switch to the previous layout (${prev}); ctrl-shift-l cycles forward`, () => run("layout.switch", { name: prev }))));
  }

  // --- the cards ---
  renderList() {
    const t = theme();
    const repo = (shared("lm.repo") ?? "").trim();
    const data = shared("lm.data");
    const err = shared("lm.error");
    const busy = shared("lm.busy");
    const sel = shared("lm.sel");
    const filter = shared("lm.filter") ?? "all";
    const empty = (head, lines) => v_flex().size_full().bg(t.background).items_center().justify_center().gap(8).p(30).text_size(12.5).text_color(t.muted)
      .child(div().text_size(15).font_semibold().text_color(t.foreground).child(head)).children(lines.map((l) => div().max_w(520).text_center().child(l)));
    if (!repo) {
      return empty("Point Layout Manager at your layouts", [
        "Type the git repository that holds your Herdr layouts in the bar above: owner/name, a GitHub URL, or any git address.",
        "It should look like this repository: layouts/<name>.json with a preview picture, plus the mods/ and themes/ folders those layouts use. An empty repository works too: push your first layout into it.",
        "Pushing uses your normal git login (gh auth login, an SSH key or a credential manager).",
      ]);
    }
    if (!data) {
      return empty(err ? "Could not load the repository" : "Loading layouts…", err ? [err, "Check the name, your network and your git login, then press Refresh."] : [repo]);
    }
    const all = data.items;
    const count = (s) => all.filter((i) => i.state === s).length;
    const shown = all.filter((i) => filter === "all" || i.state === filter).sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.title.localeCompare(b.title));
    const filters = [["all", "All", all.length], ["differs", "Changed", count("differs")], ["local", "Only here", count("local")], ["remote", "On GitHub", count("remote")], ["same", "In sync", count("same")]];
    const width = this.width ?? 900, cols = Math.max(1, Math.floor((width - 32 + 12) / 304)), cardW = Math.floor((width - 32 - 12 * (cols - 1)) / cols);
    return v_flex().id("lm-list").size_full().bg(t.background).on_size_change((size, cx) => { if (Math.abs((this.width ?? 0) - size.width) > 4) { this.width = size.width; cx.notify(); } })
      .child(h_flex().h(42).flex_none().px(16).gap(6).items_center()
        .children(filters.map(([k, label, n]) => chip(t, "lm-f-" + k, `${label} ${n}`, filter === k, () => setShared("lm.filter", k), k === "all" ? t.accent : toneOf(t, STATES[k].tone)))))
      .child(shown.length === 0
        ? div().flex_1().flex().items_center().justify_center().text_size(12.5).text_color(t.muted)
            .child(all.length === 0 ? (data.hasCommit ? "This repository has no layouts yet (no layouts/*.json)." : "This repository is empty. Layouts you have here will show as “Only here”: push one to start.") : "No layout matches this filter.")
        : div().id("lm-scroll").flex_1().min_h(0).overflow_y_scrollbar()
            .child(div().flex().flex_wrap().gap(12).px(16).pb(16).items_start().children(shown.map((i) => this.card(t, i, sel === i.name, cardW)))));
  }

  card(t, i, selected, w) {
    const s = STATES[i.state];
    return v_flex().id("lm-card-" + i.name).w(w).flex_none().gap(8).p(12).rounded(10).bg(t.surface).border_1().border_color(selected ? t.accent : t.border)
      .cursor_pointer().hover((e) => e.bg(t.raised))
      .on_click(() => setShared("lm.sel", selected ? null : i.name))
      .child(thumb(t, i.preview, w - 26, Math.round((w - 26) * 0.625)))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(13.5).font_semibold().text_color(t.foreground).child(i.title))
        .child(pill(t, s.label, s.tone)))
      .child(div().h(34).overflow_hidden().text_size(11.5).line_height("17px").text_color(i.desc ? t.muted : t.dim).child(i.desc || "No description yet."));
  }

  // --- the selected layout ---
  renderDetail() {
    const t = theme();
    const data = shared("lm.data");
    const name = shared("lm.sel");
    const busy = shared("lm.busy");
    const msg = shared("lm.msg");
    const item = name && data?.items.find((i) => i.name === name);
    if (!item) {
      return v_flex().id("lm-detail-empty").size_full().bg(t.chrome).p(20).gap(10).text_size(12).text_color(t.muted)
        .child(div().text_size(14).font_semibold().text_color(t.foreground).child("How it works"))
        .child(div().child("Click a layout to see its preview, what it needs, and to pull or push it."))
        .child(div().child("Pull copies the layout, its mods, its themes and its pictures from GitHub into your Herdr folder. Push does the opposite and commits them to the repository."))
        .child(div().child("Only the files that differ move. Herdr's own layouts and mods are never touched."))
        .child(div().child("Remove from Herdr deletes the selected layout's file from this machine at once. It stays on GitHub (where you can install it again), and shared mods and themes are left alone."))
        .child(div().child("A description comes from layouts/<name>.md, or from a table row in the repository's README that starts with the layout's title in bold."));
    }
    const s = STATES[item.state];
    const can = !busy;
    const confirm = shared("lm.confirm");
    const confirming = confirm?.name === item.name && Date.now() - confirm.at < 4000;
    const pullLabel = item.state === "remote" ? "Install from GitHub" : confirming ? "Overwrite my copy?" : "Pull from GitHub";
    const onPull = (cx) => {
      if (item.state === "differs" && !confirming) {
        setShared("lm.confirm", { name: item.name, at: Date.now() });
        cx.timer.after(4000, (cx2) => { setShared("lm.confirm", null); cx2.notify(); });
        return;
      }
      setShared("lm.confirm", null);
      pull(cx, item);
    };
    const fact = (k, v) => h_flex().gap(8).text_size(12).child(div().w(70).flex_none().text_color(t.dim).child(k)).child(div().flex_1().min_w(0).text_color(t.foreground).child(v));
    const mark = { " M": ["changed", t.working], " D": ["not here yet", t.accent], "??": ["not on GitHub", t.working] };
    const changed = item.files.filter((f) => f.st);
    const base = githubBase(data.url);
    return v_flex().id("lm-detail").size_full().bg(t.chrome).text_size(12)
      .child(h_flex().h(48).flex_none().px(16).gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().text_color(t.foreground).child(item.title))
        .child(pill(t, s.label, s.tone))
        .child(chip(t, "lm-close", "✕", false, () => setShared("lm.sel", null), t.muted)))
      .child(v_flex().id("lm-detail-scroll").flex_1().min_h(0).overflow_y_scrollbar().px(16).pb(16).gap(8)
        .child(thumb(t, item.preview, 428, 268))
        .child(div().text_color(item.desc ? t.muted : t.dim).child(item.desc || "No description yet. Add layouts/" + item.name + ".md to the repository, or a table row in its README."))
        .child(h_flex().gap(8).flex_wrap().pt(4)
          .when(item.state !== "local", (e) => e.child(button(t, "lm-pull", pullLabel, onPull, { primary: item.state !== "same", disabled: !can || item.pull.length === 0, color: item.state === "differs" && confirming ? t.blocked : t.accent })))
          .when(item.state !== "remote", (e) => e.child(button(t, "lm-push", "Push to GitHub", (cx) => push(cx, item), { primary: item.state === "local" || item.state === "differs", disabled: !can || item.push.length === 0, color: t.working })))
          .when(item.state !== "remote", (e) => e.child(button(t, "lm-use", "Use this layout", () => run("layout.switch", { name: item.name }))))
          .when(!!base && item.state !== "local", (e) => e.child(button(t, "lm-view", "View on GitHub", (cx) => cx.open_url(`${base}/blob/${data.branch}/layouts/${item.name}.json`))))
          .when(item.state !== "remote", (e) => e.child(button(t, "lm-remove", "Remove from Herdr", (cx) => removeFromHerdr(cx, item), { disabled: !can, color: t.blocked })
            .tooltip(item.state === "local"
              ? `Delete layouts/${item.name}.json from Herdr. It isn't on GitHub, so you can't pull it back. Mods and themes stay.`
              : `Remove this layout from Herdr on this machine (deletes layouts/${item.name}.json and its preview). It stays on GitHub.`))))
        .when(!!busy, (e) => e.child(div().text_color(t.dim).child(`${busy}…`)))
        .when(!!msg && !busy, (e) => e.child(div().text_color(msg.tone === "error" ? t.blocked : msg.tone === "good" ? t.done : t.muted).child(msg.text)))
        .child(section(t, "Included"))
        .child(fact("Layout", `layouts/${item.name}.json`))
        .when(item.mods.length > 0, (e) => e.child(fact(item.mods.length > 1 ? "Mods" : "Mod", item.mods.join(", "))))
        .when(item.themes.length > 0, (e) => e.child(fact(item.themes.length > 1 ? "Themes" : "Theme", item.themes.join(", "))))
        .when(item.extras.length > 0, (e) => e.child(fact("Pictures", item.extras.join(", "))))
        .child(fact("Files", `${item.files.length}`))
        .when(changed.length > 0, (e) => {
          e.child(section(t, `Different (${changed.length})`));
          for (const f of changed.slice(0, 12)) e.child(h_flex().gap(8).text_size(11.5).child(div().w(86).flex_none().text_color(mark[f.st]?.[1] ?? t.muted).child(mark[f.st]?.[0] ?? f.st)).child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(f.path)));
          if (changed.length > 12) e.child(div().text_size(11.5).text_color(t.dim).child(`…and ${changed.length - 12} more`));
          return e;
        }));
  }
}

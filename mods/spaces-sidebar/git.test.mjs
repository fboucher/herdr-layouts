import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { functionsFrom, view } from "../../../../docs/tests/mod-view.mjs";

const source = name => new URL(name, import.meta.url);
const flush = () => new Promise(resolve => setImmediate(resolve));

function sidebar(folders, exec, model = {}) {
  const spaces = folders.map((folder, i) => ({ id: String(i), folder, tabs: [{ id: i }] }));
  const panes = spaces.map((_, i) => ({ tab: i, pane: i, terminal: "t" + i, program: { agent: true }, status: "working" }));
  const machines = [{ name: null, layout: "ready" }];
  const win = { active: true, visible: true };
  const timers = new Map(), watches = new Map();
  let now = 10000;
  const cx = {
    timer: { every: (ms, fn) => timers.set(ms, fn) },
    notify() {}, spawn: fn => fn(cx),
  };
  const host = { exec, window: () => win, settings: () => ({ wsl: win.wsl }) };
  const { sh, needsGit } = functionsFrom(source("sh.js"), host, ["sh", "needsGit"]);
  const panel = view(source("main.js"), {
    ...host, sh, needsGit, Date: { now: () => now }, model, props: () => null,
    ScrollHandle: { new() {} }, UnderSpaces: class { start() {} }, checking: () => false,
    nextCommand: () => new Promise(() => {}), stacks: { enabled: () => false },
    spaces: () => spaces, panes: () => panes, machines: () => machines,
    home: () => "/",
    run(command, { id, index }) {
      assert.equal(command, "space.move");
      spaces.splice(index - 1, 0, spaces.splice(spaces.findIndex(s => s.id === id), 1)[0]);
    },
    watchFolder: path => {
      const watch = new Promise(resolve => watches.set(path, resolve));
      watch.cancel = () => watches.delete(path);
      return watch;
    },
  });
  panel.refreshMachines = () => {};
  panel.init({}, cx);
  const tick = (ms = 250) => { now += ms; timers.get(250)(cx); };
  return { panel, spaces, panes, machines, win, watches, tick, cx };
}

const key = (cwd, on = null) => JSON.stringify([on, cwd]);
const ok = stdout => ({ code: 0, stdout, stderr: "" });
const answer = (cwd, branch = "main", common = cwd + "/.git") =>
  ok([cwd, common, "refs/heads/" + branch, "0\t0"].map(value => value + "\n").join("\0"));

function savedFolders() {
  const shared = { "space.folders": {
    root: ["1", ...["directory", "repository", "chosen"].map(id => ({ id, name: id, on: null, spaces: [] }))],
    projects: { ["dir:" + key("/repo")]: "directory", ["repo:" + key("/repo/.git")]: "repository" },
  } };
  return functionsFrom(source("model.js"), {
    shared: k => shared[k], setShared: (k, value) => { shared[k] = value; },
  }, ["load", "save", "subfolders", "parentOf", "has", "admit", "moveSpace", "file",
    "folder", "folders", "folderOf", "prune", "machineOf"]);
}

test("after a failed first read the retry chooses the saved folder unless the user already filed the space", async () => {
  for (const result of ["repository", "directory", "chosen"]) {
    const model = savedFolders();
    let attempts = 0, finish;
    const { tick, panel, spaces } = sidebar(["/repo", "/other"], (_, args, { cwd }) => {
      if (cwd !== "/repo") return answer(cwd);
      if (++attempts === 1) throw new Error("temporarily unavailable");
      return new Promise(resolve => { finish = resolve; });
    }, model);
    panel.shown.delete("0");
    tick();
    await flush();
    panel.arrange();
    assert.ok(panel.shown.has("0"));
    assert.deepEqual(spaces.map(s => s.id), ["1", "0"]);
    assert.equal(model.has(panel.tree, "0"), false);
    assert.equal(panel.keys["0"], null);
    tick(61000);
    panel.arrange();
    assert.equal(model.has(panel.tree, "0"), false);
    if (result === "chosen") panel.drop({ kind: "space", id: "0" }, { on: "folder", id: "chosen", pos: "into" });
    finish(result === "directory" ? { code: 1, stderr: "fatal: not a git repository" } : answer("/repo"));
    await flush();
    panel.arrange();
    assert.equal(model.folderOf(panel.tree, "0").id, result);
    assert.equal(panel.tree.projects["dir:" + key("/repo")], "directory");
    assert.equal(panel.tree.projects["repo:" + key("/repo/.git")], "repository");
    assert.equal(attempts, 2);
  }
});

test("the 250 ms timer leaves five slow initial checks alone", async () => {
  // With two pairs of commands taking 160 ms each, the second tick used to
  // schedule all five folders again (40 Git calls instead of 20).
  const waiting = [], launches = [];
  const folders = Array.from({ length: 5 }, (_, i) => "/repo" + i);
  const { tick, panel } = sidebar(folders, (command, args, { cwd }) => {
    launches.push([command, cwd]);
    return new Promise(resolve => waiting.push(() => resolve(answer(cwd))));
  });
  tick();
  tick();
  tick();
  waiting.splice(0).forEach(done => done());
  await flush();
  assert.deepEqual(launches, folders.map(cwd => ["sh", cwd]));
  assert.equal(Object.keys(panel.git).length, 5);
  assert.equal(panel.checking.size, 0);
});

test("the minute between fallback polls starts when a slow read finishes", async () => {
  for (const failed of [false, true]) {
    let calls = 0, finish;
    const { tick } = sidebar(["/repo"], () => {
      if (++calls === 1) return new Promise(resolve => { finish = resolve; });
      return answer("/repo");
    });
    tick();
    tick(failed ? 120000 : 61000);
    finish(failed ? { code: 124, stderr: "timeout" } : answer("/repo"));
    await flush();
    tick();
    assert.equal(calls, 1);
    tick(60000);
    assert.equal(calls, 2);
    await flush();
  }
});

test("one slow read leaves room to discover and show new folders", async () => {
  const calls = [];
  let finish;
  const { tick, spaces, panel, cx } = sidebar(["/slow"], (_, args, { cwd }) => {
    calls.push(cwd);
    if (cwd === "/slow") return new Promise(resolve => { finish = resolve; });
    return answer(cwd);
  });
  let shown = false;
  cx.notify = () => { shown ||= Boolean(panel.git[key("/new")]); };
  tick();
  spaces.push({ id: "new", folder: "/new" });
  tick();
  await flush();
  tick();
  assert.deepEqual(calls, ["/slow", "/new"]);
  assert.ok(shown);
  finish(answer("/slow"));
  await flush();
  assert.equal(panel.checking.size, 0);
});

test("reopening a folder during discovery discards the old answer and asks once more", async () => {
  for (const gap of [true, false]) {
    const waiting = [];
    const { tick, spaces, panel } = sidebar(["/repo"], () => new Promise(resolve => waiting.push(resolve)));
    const place = key("/repo", "remote");
    spaces[0].machine = "remote";
    tick();
    const old = spaces.pop();
    if (gap) tick();
    spaces.push({ ...old, id: "another" });
    tick();
    tick();
    assert.equal(waiting.length, 1);
    waiting.shift()({ code: 128, stderr: "fatal: not a git repository" });
    await flush();
    // A stale null would let arrange() file the new space by directory.
    assert.equal(place in panel.git, false);
    assert.equal(waiting.length, 1);
    waiting.shift()(answer("/repo", "fresh"));
    await flush();
    tick();
    assert.equal(panel.git[place].branch, "fresh");
    assert.equal(waiting.length, 0);
  }
});

test("only a delayed first no-repo answer needs confirmation, once even if the second read is slow", async () => {
  const noRepo = { code: 128, stderr: "fatal: not a git repository" };
  for (const created of [true, false]) {
    const waiting = [];
    const { tick, spaces, panel } = sidebar(["/repo"], () => new Promise(resolve => waiting.push(resolve)));
    const place = key("/repo", "remote");
    spaces[0].machine = "remote";
    tick();
    if (created) spaces.push({ ...spaces[0], id: "another" });
    tick();
    tick();
    waiting.shift()(noRepo);
    await flush();
    assert.equal(place in panel.git, false);
    assert.equal(waiting.length, 1);
    tick();
    tick();
    waiting.shift()(created ? answer("/repo", "new") : noRepo);
    await flush();
    tick();
    assert.equal(waiting.length, 0);
    if (created) assert.equal(panel.git[place].branch, "new");
    else {
      assert.equal(panel.git[place], null);
      tick(61000);
      assert.equal(waiting.length, 0);
    }
  }
});

test("a remaining space keeps its read and an abandoned read cannot start a watch", async () => {
  const waiting = [];
  const { tick, spaces, watches, panel } = sidebar(["/repo", "/repo", "/gone"],
    (_, args, { cwd }) => new Promise(resolve => waiting.push(() => resolve(answer(cwd)))));
  tick();
  spaces.splice(1);
  tick();
  waiting.splice(0).forEach(done => done());
  await flush();
  assert.deepEqual([...watches.keys()], ["/repo/.git"]);
  assert.deepEqual(Object.keys(panel.checked), [key("/repo")]);
  assert.equal(waiting.length, 0);
});

test("six places at once, one follow-up for changes during a read, none for queued places", async () => {
  const calls = [], waiting = [];
  const folders = Array.from({ length: 39 }, (_, i) => "/repo" + i);
  const { tick, panes, panel } = sidebar(folders, (_, args, { cwd }) => {
    calls.push(cwd);
    return new Promise(resolve => waiting.push(() => resolve(answer(cwd))));
  });
  tick();
  assert.deepEqual(calls, folders.slice(0, 6));
  for (const status of ["idle", "working", "idle"]) {
    panes[0].status = panes[10].status = status;
    tick();
  }
  for (let i = 0; i < 8; i++) {
    assert.ok(waiting.length <= 6);
    waiting.splice(0).forEach(done => done());
    await flush();
    tick();
  }
  assert.deepEqual(calls, [...folders, folders[0]]);
  assert.equal(panel.checking.size, 0);
});

test("watch bursts and agent completions share one read per place, including linked worktrees", async () => {
  const calls = [];
  const folders = Array.from({ length: 39 }, (_, i) => "/repo" + (i % 5));
  const { panel, panes, watches, tick } = sidebar(folders, async (_, args, { cwd }) => {
    calls.push(cwd);
    return answer(cwd, "main", "/repo0/.git");
  });
  tick();
  await flush();
  assert.equal(watches.size, 1);
  assert.deepEqual(calls.splice(0), folders.slice(0, 5));
  for (let i = 0; i < 3; i++) {
    watches.get("/repo0/.git")(["HEAD"]);
    await flush();
  }
  panes.forEach(p => p.status = "idle");
  tick();
  await flush();
  assert.deepEqual(calls, folders.slice(0, 5));
  assert.equal(panel.git[key("/repo1")].linked, true);
});

test("a write during a refresh is read again even if it finishes before the next tick", async () => {
  let finish, calls = 0;
  const { tick, panel, watches } = sidebar(["/repo"], () => {
    if (++calls === 2) return new Promise(resolve => { finish = resolve; });
    return answer("/repo", calls === 1 ? "old" : "new");
  });
  tick();
  await flush();
  tick(61000);
  watches.get("/repo/.git")(["HEAD"]);
  await flush();
  finish(answer("/repo", "stale"));
  await flush();
  assert.equal(calls, 3);
  assert.equal(panel.git[key("/repo")].branch, "new");
});

test("no hidden or inactive fallback poll, live watches still work and cancel on cd", async () => {
  const calls = [];
  const { win, tick, watches, panes, panel } = sidebar(["/repo"], (_, args, { cwd }) => {
    calls.push(cwd);
    return answer(cwd);
  });
  win.visible = false;
  tick();
  assert.deepEqual(calls, []);
  win.visible = true;
  win.active = false;
  tick();
  await flush();
  tick(61000);
  win.visible = false;
  tick(61000);
  assert.deepEqual(calls, ["/repo"]);
  watches.get("/repo/.git")(["HEAD"]);
  await flush();
  tick();
  await flush();
  assert.deepEqual(calls, ["/repo", "/repo"]);
  win.visible = win.active = true;
  watches.get("/repo/.git")(["HEAD"]);
  await flush();
  panes[0].cwd = "/other";
  tick();
  await flush();
  assert.deepEqual(calls, ["/repo", "/repo", "/other"]);
  assert.deepEqual([...watches.keys()], ["/other/.git"]);
  panel.folded.add(null);
  tick(61000);
  assert.equal(calls.length, 3);
  panel.folded.clear();
  tick();
  await flush();
  assert.equal(calls.length, 4);
});

test("machines keep separate identities, failed reads keep the last result until reconnect or retry", async () => {
  const calls = [];
  const { tick, spaces, machines, panel, win, watches } = sidebar(["/repo", "/repo"], (command, args, { cwd, on }) => {
    calls.push([command, cwd, on]);
    if (on && calls.length === 3) throw new Error("offline");
    if (on && calls.length === 5) return ok("incomplete");
    return answer(cwd, "branch" + calls.length);
  });
  win.platform = "windows";
  win.wsl = true;
  spaces[1].machine = "other";
  const machine = { name: "other", layout: "ready" };
  machines.push(machine);
  const remote = key("/repo", "other");
  tick();
  await flush();
  assert.deepEqual(calls, [["sh", "/repo", null], ["sh", "/repo", "other"]]);
  assert.notEqual(panel.git[remote].repo, panel.git[key("/repo")].repo);
  assert.equal(watches.size, 1);
  panel.folded.add(null);
  tick(61000);
  await flush();
  assert.equal(panel.git[remote].branch, "branch2");
  assert.ok(panel.unsure.has(remote));
  machine.layout = "loading";
  tick();
  machine.layout = "ready";
  tick();
  await flush();
  assert.equal(panel.git[remote].branch, "branch4");
  tick(61000);
  await flush();
  assert.equal(panel.git[remote].branch, "branch4");
  assert.ok(panel.unsure.has(remote));
  tick(61000);
  await flush();
  assert.equal(panel.git[remote].branch, "branch6");
  assert.equal(panel.unsure.size, 0);
});

test("missing launch tools fall back to Git but timeouts and script failures do not", async () => {
  for (const [failure, retry] of [
    [new Error("cannot run sh: No such file or directory (os error 2)"), true],
    [new Error("cannot run C:/Program Files/Git/usr/bin/sh.exe: program not found"), true],
    [new Error("cannot start sh: program not found"), true],
    [{ code: 127, stderr: "exec: timeout: not found" }, true],
    [{ code: 1, stderr: "timeout: unrecognized option '--kill-after'" }, true],
    [new Error("cannot start folder /repo/sh: No such file or directory"), false],
    [new Error("sh took longer than 125 s and was stopped"), false],
    [new Error("machine unavailable"), false],
    [{ code: 124, stderr: "timeout" }, false],
    [{ code: 2, stderr: "read failed" }, false],
  ]) {
    const calls = [];
    const { tick, panel } = sidebar(["/repo"], (cmd, args) => {
      calls.push(cmd);
      if (cmd === "sh") {
        if (failure instanceof Error) throw failure;
        return failure;
      }
      if (args.includes("--show-toplevel")) return ok("/repo\n");
      if (args.includes("--git-common-dir")) return ok("/repo/.git\n");
      if (args.includes("symbolic-ref")) return ok("refs/heads/topic\n");
      return ok("1\t2\n");
    });
    tick();
    await flush();
    assert.deepEqual(calls, retry ? ["sh", "git", "git", "git", "git"] : ["sh"]);
    assert.equal(panel.unsure.has(key("/repo")), !retry);
    if (retry) assert.equal(panel.git[key("/repo")].branch, "topic");
  }
});

test("the four reads have a full budget and the local guard expires before Herdr", async () => {
  const calls = [];
  const { spaces, tick } = sidebar(["/repo", "/repo"], (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return answer(opts.cwd);
  });
  spaces[1].machine = "remote";
  tick();
  await flush();
  const [local, remote] = calls;
  assert.equal(remote.opts.timeout, 120000);
  assert.ok(local.opts.timeout > remote.opts.timeout);
  assert.ok(local.args.includes("120"));
  assert.match(local.args[1], /timeout/);
  assert.doesNotMatch(remote.args[1], /timeout/);
});

test("a local timeout stops the command inside the shell", { skip: process.platform === "win32" }, t => {
  const { LOCAL_GIT } = functionsFrom(source("main.js"), { View: class {}, model: {} }, ["LOCAL_GIT"]);
  // Use a separate process group and a short-lived stand-in for a slow Git command.
  const run = script => spawnSync("sh", ["-c", LOCAL_GIT, "spaces-git", "0.5", script], {
    detached: true, timeout: 5000, encoding: "utf8",
  });
  if (run("exit 0").status !== 0) return t.skip("No compatible timeout utility");
  const r = run("sh -c 'echo started; sleep 1; echo survived' || exit 1");
  assert.ifError(r.error);
  assert.notEqual(r.status, 0);
  assert.equal(r.stdout, "started\n");
});

test("local and remote Windows can read Git directly without looking for sh", async () => {
  const path = "C:/Project's folder", calls = [];
  const { tick, spaces, win, panel, watches } = sidebar([path, path], (command, args, options) => {
    calls.push([command, options.cwd, options.on]);
    if (args.includes("--show-toplevel")) return ok(path + "\n");
    if (args.includes("--git-common-dir")) return ok(path + "/.git\n");
    if (args.includes("symbolic-ref")) return ok("refs/heads/topic\n");
    return ok("1\t2\n");
  });
  win.platform = "windows";
  spaces[1].machine = "remote";
  tick();
  await flush();
  assert.deepEqual(calls.filter(a => a[2] === null), Array(4).fill(["git", path, null]));
  assert.deepEqual(calls.filter(a => a[2] === "remote"), Array(4).fill(["git", path, "remote"]));
  assert.equal(panel.git[key(path)].branch, "topic");
  assert.equal(panel.git[key(path, "remote")].branch, "topic");
  assert.deepEqual([...watches.keys()], [path + "/.git"]);
});

test("real Git preserves paths, empty and detached checkouts, divergence and worktree identity", async t => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "spaces-git-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // A pre-push hook can inherit GIT_DIR from a linked worktree.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  Object.assign(env, { GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
  const exec = (command, args, { cwd }) => {
    const r = spawnSync(command, args, { cwd, env, encoding: "utf8" });
    if (r.error) throw r.error;
    return { code: r.status, stdout: r.stdout, stderr: r.stderr };
  };
  const git = (cwd, ...args) => {
    const r = exec("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture", ...args], { cwd });
    assert.equal(r.code, 0, r.stderr);
    return r.stdout.replace(/\n$/, "");
  };
  const name = "repo's 漢字" + (process.platform === "win32" ? "" : ' "two"\nlines\n');
  const root = join(dir, name), sub = join(root, "sub"), tree = join(dir, "linked tree");
  mkdirSync(sub, { recursive: true });
  git(root, "init", "-qb", "main");
  const { tick, panel, spaces, watches, win } = sidebar([sub, dir], exec);
  if (process.platform === "win32") win.platform = "windows";
  const refresh = async () => { tick(61000); await flush(); return panel.git[key(sub)]; };
  const top = git(root, "rev-parse", "--show-toplevel");
  const empty = await refresh();
  assert.equal(panel.git[key(dir)], null);
  assert.equal(panel.unsure.size, 0);
  assert.deepEqual({ ...empty }, {
    name, top, repo: key(top + "/.git"), linked: false, branch: "main", ahead: 0, behind: 0,
  });
  assert.equal(panel.projectFolder({ key: key(sub), cwd: sub }), top);
  assert.equal(panel.project({}, empty).path, top);
  const commit = (cwd, message) => git(cwd, "commit", "-qm", message, "--allow-empty");
  commit(root, "base");
  git(root, "worktree", "add", "-qb", "topic", tree);
  git(root, "branch", "--set-upstream-to=topic", "main");
  commit(tree, "one");
  commit(tree, "two");
  commit(root, "local");
  spaces.push({ id: "tree", folder: tree });
  const main = await refresh();
  assert.deepEqual([main.ahead, main.behind], [1, 2]);
  const linked = panel.git[key(tree)];
  assert.equal(linked.repo, main.repo);
  assert.equal(linked.top, git(tree, "rev-parse", "--show-toplevel"));
  assert.equal(linked.linked, true);
  assert.equal(linked.branch, "topic");
  assert.deepEqual([...watches.keys()], [top + "/.git"]);
  git(root, "config", "branch.main.merge", "refs/heads/gone");
  const gone = await refresh();
  assert.deepEqual([gone.branch, gone.ahead, gone.behind], ["main", 0, 0]);
  git(root, "checkout", "-q", "--detach");
  const detached = await refresh();
  assert.deepEqual([detached.branch, detached.ahead, detached.behind], ["(detached)", 0, 0]);
});

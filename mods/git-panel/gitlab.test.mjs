// node --test packages/git-panel/mods/git-panel/gitlab.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom, view } from "../../../../docs/tests/mod-view.mjs";
import * as git from "./git.js";

const at = (name) => new URL(name, import.meta.url);
const same = (a, b) => assert.deepEqual(JSON.parse(JSON.stringify(a)), b);
const URL_ = "https://git.example.com/group/sub/app";
const REPO = { forge: "gitlab", host: "git.example.com", name: "group/sub/app", url: URL_ };

// gitlab.js with `glab` and `git` answered by `answer(command, args)`; what ran is in `ran`.
// glab runs only through `sh`, with the token variables unset: started any other way it fails.
function gitlab(answer = () => ({}), extra = {}) {
  const ran = [];
  const run = async (command, args) => {
    ran.push([command, ...args]);
    return { code: 0, stdout: "", stderr: "", ...answer(command, args) };
  };
  const exec = (command, args) => (command === "glab" ? assert.fail("glab with the environment's tokens") : run(command, args));
  const sh = (args) => {
    assert.equal(args[1], 'unset GITLAB_TOKEN GITLAB_ACCESS_TOKEN OAUTH_TOKEN; exec glab "$@"');
    return run(args[2], args.slice(3));
  };
  const names = ["place", "repo", "read", "links", "WORDS"];
  return { ran, ...functionsFrom(at("./gitlab.js"), { exec, sh, ...extra }, names) };
}

test("a remote's address gives the server and the project's path", () => {
  const { place } = gitlab();
  const app = { host: "git.example.com", path: "group/sub/app" };
  for (const address of [
    "git@git.example.com:group/sub/app.git", "git.example.com:group/sub/app", "ssh://git@git.example.com:2222/group/sub/app.git",
    "https://git.example.com/group/sub/app.git", "https://user:secret@git.example.com/group/sub/app/", "https://GIT.example.com:8443/group/sub/app",
  ]) same(place(address), app);
  same(place("ssh://git@altssh.gitlab.com:443/group/app.git"), { host: "gitlab.com", path: "group/app" });
  for (const address of ["", "/srv/git/app.git", "../app", "file:///srv/git/app.git", "C:/work/app", "C:\\work\\app"]) assert.equal(place(address), null, address);
});

test("a server glab has no login for is never asked", async () => {
  const g = gitlab((command) => command === "git" ? { stdout: "origin\tgit@evil.example:a/b.git (fetch)\n" } : { code: 1 });
  assert.equal(await g.repo("/r"), null);
  same(g.ran.slice(1), [["glab", "auth", "status", "--hostname", "evil.example"]]);
});

test("the repository: origin before other remotes, github.com left to hub.js", async () => {
  const remotes = (text) => gitlab((command) => command === "git" ? { stdout: text }
    : command === "glab" ? { stdout: JSON.stringify({ web_url: URL_, path_with_namespace: REPO.name }) } : {});
  const g = remotes(`a\tgit@other.example:x/y.git (fetch)\norigin\t${URL_}.git (fetch)\norigin\t${URL_}.git (push)\n`);
  same(await g.repo("/r"), REPO);
  same(g.ran.at(-1), ["glab", "api", "--hostname", "git.example.com", "projects/group%2Fsub%2Fapp"]);
  const hub = remotes("origin\tgit@github.com:x/y.git (fetch)\n");
  assert.equal(await hub.repo("/r"), null);
  assert.equal(hub.ran.length, 1);
  const mirrored = remotes(`github\tgit@github.com:x/y.git (fetch)\norigin\t${URL_}.git (fetch)\n`);
  same(await mirrored.repo("/r"), REPO);
  const undecided = remotes(`a\t${URL_}.git (fetch)\ngithub\tgit@github.com:x/y.git (fetch)\n`);
  assert.equal(await undecided.repo("/r"), null);
  same(await undecided.repo("/r", null, true), REPO);
  same(await remotes(`gh\tgit@github.com:x/y.git (fetch)\nlab\t${URL_}.git (fetch)\n`).repo("/r", null, true), REPO);
  assert.equal(await remotes("origin\tgit@github.com:x/y.git (fetch)\n").repo("/r", null, true), null);
});

test("a repository on GitLab stays there when gh finds a GitHub mirror", async () => {
  const pick = (lab, hub = "hub") => functionsFrom(at("./forge.js"),
    { gitlab: { repo: async (cwd, on, afterGitHub) => (afterGitHub ? lab.after : lab.first) }, hub: { repo: async () => hub } }, ["repoAt"]).repoAt("/r");
  same(await pick({ first: REPO }), REPO);
  assert.equal(await pick({ first: null, after: REPO }), "hub");
  // No gh, or no login for GitHub: the GitLab remote of a repository without `origin`.
  same(await pick({ first: null, after: REPO }, null), REPO);
  assert.equal(await pick({ first: null, after: null }, null), null);
});

const pipeline = (n, sha, status, createdAt = new Date().toISOString()) =>
  ({ id: `gid://gitlab/Ci::Pipeline/${n}`, sha, status, createdAt, path: `/group/sub/app/-/pipelines/${n}` });
const answered = (project) => gitlab(() => ({ stdout: JSON.stringify({ data: { project } }) }));

test("marks: merge requests, the last pipeline of a commit and releases", async () => {
  const mr = (iid, more) => ({ iid: String(iid), title: "T", draft: false, sourceBranch: `b${iid}`, diffHeadSha: "s", webUrl: `${URL_}/-/merge_requests/${iid}`, sourceProjectId: 1, targetProjectId: 1, headPipeline: null, ...more });
  const r = await answered({
    mergeRequests: { nodes: [mr(1, { headPipeline: pipeline(9, "s", "FAILED") }), mr(2, { sourceProjectId: 5, draft: true }), mr(3, { headPipeline: pipeline(8, "s", "SUCCESS") }), mr(4, { headPipeline: pipeline(3, "hand", "MANUAL") })] },
    pipelines: { nodes: [pipeline(7, "again", "SUCCESS"), pipeline(6, "again", "FAILED"), pipeline(5, "cut", "CANCELED"), pipeline(4, "cut", "FAILED"), pipeline(3, "hand", "MANUAL")] },
    releases: { nodes: [{ tagName: "v3", upcomingRelease: true }, { tagName: "v2", upcomingRelease: false }, { tagName: "v1", upcomingRelease: false }] },
  }).read("/r", null, REPO);
  same(r.prs.map((p) => [p.number, p.branch, p.cross, p.draft, p.checks, p.failure?.name ?? null]),
    [[1, "b1", false, false, "fail", "Pipeline #9"], [2, "b2", true, true, null, null], [3, "b3", false, false, "pass", null], [4, "b4", false, false, "waiting", null]]);
  same(Object.entries(r.runs).map(([sha, run]) => [sha, run.state, run.name]), [["again", "pass", "Pipeline #7"], ["cut", "fail", "Pipeline #4"], ["hand", "waiting", "Pipeline #3"]]);
  assert.equal(r.runs.again.url, `${URL_}/-/pipelines/7`);
  same(Object.entries(r.releases).map(([tag, x]) => [tag, x.latest, x.pre, x.upcoming]), [["v3", false, false, true], ["v2", true, false, false], ["v1", false, false, false]]);
  assert.equal(r.releases.constructor, undefined);
  assert.equal(r.running, false);
});

test("a pipeline that runs is looked at sooner, one stuck for days is not", async () => {
  const running = async (createdAt) => (await answered({ pipelines: { nodes: [pipeline(1, "a", "RUNNING", createdAt)] } }).read("/r", null, REPO)).running;
  assert.equal(await running(new Date().toISOString()), true);
  assert.equal(await running("2020-01-01T00:00:00Z"), false);
});

test("no answer, or a project that is not there, gives no marks", async () => {
  const none = { prs: [], runs: {}, releases: {}, running: false };
  same(await answered(null).read("/r", null, REPO), none);
  same(await gitlab(() => ({ code: 1, stderr: "no" })).read("/r", null, REPO), none);
});

test("marks read on one machine are dropped when the panel went to another, at the same folder", async () => {
  for (const [before, after, kept] of [["a", "b", false], ["a", null, false], [null, undefined, true], ["a", "a", true]]) {
    let task, panel;
    const read = async () => { panel.on = after; return { prs: [], runs: {}, releases: {}, running: false }; };
    panel = view(at("./main.js"), { repoAt: async () => REPO, forgeOf: () => ({ read }) });
    Object.assign(panel, { root: "/r", on: before, hub: null, hubRoot: null, hubBusy: false });
    const cx = { spawn: (body) => { task = body(cx); }, notify() {} };
    panel.readHub(cx);
    await task;
    assert.equal(panel.hubRoot, kept ? "/r" : null);
    assert.equal(panel.hubBusy, false);
  }
});

test("the project is looked up again when the remotes changed, not before", async () => {
  let asked = 0, task;
  const read = async () => ({ prs: [], runs: {}, releases: {}, running: false });
  const panel = view(at("./main.js"), { repoAt: async () => { asked++; return REPO; }, forgeOf: () => ({ read }) });
  Object.assign(panel, { root: "/r", on: null, hub: null, hubRoot: null, hubRemotes: null, hubBusy: false, remoteKey: "a" });
  const cx = { spawn: (body) => { task = body(cx); }, notify() {} };
  const readHub = async () => { panel.readHub(cx); await task; };
  await readHub(); await readHub();
  assert.equal(asked, 1);
  panel.remoteKey = "b";
  await readHub(); await readHub();
  assert.equal(asked, 2);
  // The remotes changed while the marks were read: what was read is dropped.
  panel.hub = null; panel.hubRoot = null;
  panel.readHub(cx);
  panel.remoteKey = "c";
  await task;
  assert.equal(panel.hub, null);
  assert.equal(panel.hubBusy, false);
});

test("marks and links go as soon as the remotes change, and stay while they don't", async () => {
  let remotes = `origin\t${URL_}.git (fetch)\norigin\t${URL_}.git (push)\n`;
  const panel = view(at("./main.js"), { git, ops: { probe: async () => ({ root: "/r" }) },
    exec: async (_command, args) => ({ code: 0, stdout: args.includes("remote") ? remotes : "", stderr: "" }) });
  Object.assign(panel, { root: "/r", on: null, choice: {}, stashes: [], index: new Map(), hub: null, hubAt: 0 });
  for (const name of ["survey", "showDraft", "filter", "history", "load", "between"]) panel[name] = () => {};
  panel.folder = () => "/r"; panel.key = () => "key";
  const refresh = async () => { panel.hub = { repo: REPO }; panel.hubAt = 5; await panel.read("/r", null, "key"); };
  await refresh();
  await refresh();
  same([panel.hub, panel.hubAt], [{ repo: REPO }, 5]);
  remotes = "origin\tgit@github.com:o/r.git (fetch)\n";
  await refresh();
  same([panel.hub, panel.hubAt], [null, 0]);
});

test("the menu names and links each service its own way", () => {
  const hub = functionsFrom(at("./hub.js"), {}, ["WORDS", "links"]), lab = gitlab();
  let asked;
  const { rows } = functionsFrom(at("./menu.js"), { forgeOf: (forge) => (forge === "gitlab" ? lab : hub), ops: { request: (r) => { asked = r; } } }, ["rows"]);
  const webs = (forge, url, m) => rows({ root: "/r", on: null, remotes: ["origin"], hub: url, forge, ...m })
    .filter((r) => /GitHub|GitLab|Request|Run|Pipeline/.test(r.label ?? "")).map((r) => { r.act(); return [r.label, asked.url]; });
  const all = (forge, url, run) => [
    ...webs(forge, url, { kind: "commit", sha: "abc1234", branches: [], run: { state: "pass", name: run, url: `${url}/run` } }),
    ...webs(forge, url, { kind: "branch", name: "b", sha: "abc1234", branch: "b", pr: { number: 4, url: `${url}/4` } }),
    ...webs(forge, url, { kind: "remote", name: "origin/a/b#c", remote: "origin", short: "a/b#c", sha: "abc1234" }),
    ...webs(forge, url, { kind: "tag", name: "v/1", sha: "abc1234", release: {} }),
    ...webs(forge, url, { kind: "repo" }),
  ];
  const g = "https://github.com/o/r";
  same(all(null, g, "CI"), [["Open Commit on GitHub", `${g}/commit/abc1234`], ["Open Workflow Run (CI)", `${g}/run`], ["Open Pull Request #4", `${g}/4`],
    ["Open Branch on GitHub", `${g}/tree/a/b%23c`], ["Open Release on GitHub", `${g}/releases/tag/v%2F1`], ["Open on GitHub", g]]);
  same(all("gitlab", URL_, "Pipeline #7"), [["Open Commit on GitLab", `${URL_}/-/commit/abc1234`], ["Open Pipeline #7", `${URL_}/run`], ["Open Merge Request !4", `${URL_}/4`],
    ["Open Branch on GitLab", `${URL_}/-/tree/a/b%23c`], ["Open Release on GitLab", `${URL_}/-/releases/v%2F1`], ["Open on GitLab", URL_]]);
});

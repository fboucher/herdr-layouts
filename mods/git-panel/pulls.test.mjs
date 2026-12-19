// node --test packages/git-panel/mods/git-panel/pulls.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { view } from "../../../../docs/tests/mod-view.mjs";
import { layout as lanes } from "./lanes.js";

const main = new URL("./main.js", import.meta.url);
const sha = (n) => String(n).padStart(40, "0");

// What pullOf() and history() answered before the look-ups were indexed: a scan per branch.
const scanPull = (panel, h) => {
  const upstream = h.upstream ? panel.remotes.find((r) => r.name === h.upstream)?.sha : null;
  return (panel.hub?.prs ?? []).find((p) => p.branch === h.name && (!p.cross || p.oid === h.sha || (upstream && p.oid === upstream))) ?? null;
};
const scanSynced = (panel, h) => Boolean(h.upstream && panel.remotes.some((r) => r.name === h.upstream && r.sha === h.sha));

test("a branch's pull request: same repository, fork only at the branch's or its upstream's commit, the first that fits", () => {
  const panel = view(main);
  panel.remotes = [
    { name: "origin/feature", sha: sha(2) },
    { name: "origin/feature", sha: sha(9) }, // a second entry of the same name: the first one counts, as before
    { name: "origin/fork-at-upstream", sha: sha(5) },
  ];
  panel.hub = { prs: [
    { number: 1, branch: "feature", cross: false, oid: sha(7) },
    { number: 2, branch: "feature", cross: false, oid: sha(8) },
    { number: 3, branch: "fork", cross: true, oid: sha(3) },
    { number: 4, branch: "fork-at-head", cross: true, oid: sha(4) },
    { number: 5, branch: "fork-at-upstream", cross: true, oid: sha(5) },
  ] };
  const heads = [
    { name: "feature", sha: sha(1), upstream: "origin/feature" },
    { name: "fork", sha: sha(1), upstream: null },
    { name: "fork-at-head", sha: sha(4), upstream: null },
    { name: "fork-at-upstream", sha: sha(1), upstream: "origin/fork-at-upstream" },
    { name: "none", sha: sha(1), upstream: null },
  ];
  assert.deepEqual(heads.map((h) => panel.pullOf(h)?.number ?? null), [1, null, 4, 5, null]);
  for (const h of heads) assert.equal(panel.pullOf(h), scanPull(panel, h));
});

test("the look-ups follow a new read of the repository and of GitHub", () => {
  const panel = view(main);
  const h = { name: "feature", sha: sha(1), upstream: "origin/feature" };
  panel.remotes = [{ name: "origin/feature", sha: sha(2) }];
  panel.hub = { prs: [{ number: 1, branch: "feature", cross: true, oid: sha(2) }] };
  assert.equal(panel.pullOf(h)?.number, 1);
  panel.remotes = [{ name: "origin/feature", sha: sha(3) }];
  assert.equal(panel.pullOf(h), null);
  panel.hub = { prs: [{ number: 2, branch: "feature", cross: true, oid: sha(3) }] };
  assert.equal(panel.pullOf(h)?.number, 2);
  panel.hub = null;
  assert.equal(panel.pullOf(h), null);
});

test("many branches, remote branches and pull requests: the same answers as a scan", () => {
  const panel = view(main, { lanes });
  const heads = [], remotes = [], prs = [];
  for (let i = 0; i < 100; i++) {
    const synced = i % 3 === 0;
    heads.push({ name: `b${i}`, sha: sha(i), upstream: i % 5 === 4 ? null : `origin/b${i}` });
    remotes.push({ name: `origin/b${i}`, sha: synced ? sha(i) : sha(100000 + i) });
    if (i % 2 === 0) prs.push({ number: 1000 + i, branch: `b${i}`, cross: i % 4 === 0, oid: i % 8 === 0 ? sha(100000 + i) : sha(i) });
  }
  for (let i = 0; i < 11000; i++) remotes.push({ name: `origin/other-${i}`, sha: sha(200000 + i) });
  for (let i = 0; i < 700; i++) prs.push({ number: 5000 + i, branch: `other-${i}`, cross: false, oid: sha(200000 + i) });
  Object.assign(panel, { heads, remotes, tags: [], status: { branch: "b0" }, hub: { prs } });

  for (const h of heads) assert.equal(panel.pullOf(h), scanPull(panel, h));

  panel.history(heads.map((h) => ({ sha: h.sha, parents: [], subject: h.name, time: 1, author: "" })), false, 1000);
  for (const h of heads) {
    const pill = panel.pills.get(h.sha).find((p) => p.kind === "head" && p.name === h.name);
    assert.equal(pill.synced, scanSynced(panel, h), h.name);
    const remote = remotes.find((r) => r.name === h.upstream);
    // A remote branch at the same commit as its local one is drawn as one label with it.
    if (remote) assert.equal(panel.pills.get(remote.sha)?.some((p) => p.kind === "remote" && p.name === remote.name) ?? false, !pill.synced, h.name);
  }
});

// Folders inside folders: the model (model.js) and the order the sidebar writes (main.js arrange()).
import test from "node:test";
import assert from "node:assert/strict";
import { functionsFrom, view } from "../../../../docs/tests/mod-view.mjs";

const source = (name) => new URL(name, import.meta.url);
const NAMES = ["load", "save", "has", "admit", "moveSpace", "file", "folder", "folders", "folderOf", "addFolder",
  "moveFolder", "removeFolder", "prune", "machineOf", "subfolders", "parentOf", "within", "path", "KEY", "PARENTS"];

const modelWith = (state) => functionsFrom(source("./model.js"), {
  Date, Math,
  shared: (k) => state[k],
  setShared: (k, v) => { state[k] = JSON.parse(JSON.stringify(v)); },
}, NAMES);
const folderOf = (id, spaces = [], on = null) => ({ id, name: id, folded: false, on, spaces });
// Values made inside the vm context have its prototypes: compare them as plain data.
const same = (actual, expected, message) => assert.deepEqual(JSON.parse(JSON.stringify(actual)), expected, message);

test("a subfolder is saved apart from the one-level folders, which keep their shape", () => {
  const state = { "space.folders": { root: ["s1", folderOf("work", ["s2"])], projects: {} } };
  const model = modelWith(state);
  const m = model.load();
  const id = model.addFolder(m, "clients", {}, null, "work");
  model.moveSpace(m, "s2", { folder: id });
  assert.equal(model.save(m), true);
  same(Object.keys(state[model.KEY]).sort(), ["projects", "root"]);
  same(state[model.PARENTS], { [id]: "work" });
  assert.equal(model.path(model.load(), id), "work / clients");
  assert.equal(model.save(model.load()), false, "nothing changed, nothing written");
});

test("load keeps only parent links that hold", () => {
  const state = {
    "space.folders": { root: [folderOf("a"), folderOf("b"), folderOf("c"), folderOf("d"), folderOf("x", [], "box")], projects: {} },
    // a and b point at each other, c into that loop, d at a folder on another machine, e is gone.
    "space.folders.parents": { a: "b", b: "a", c: "a", d: "x", e: "a" },
  };
  const m = modelWith(state).load();
  same(m.parents, { b: "a", c: "a" });
});

test("a folder moves into another, never into itself, one inside it, or another machine's", () => {
  const state = { "space.folders": { root: [folderOf("a"), folderOf("b"), folderOf("c"), folderOf("x", [], "box")], projects: {} } };
  const model = modelWith(state);
  const m = model.load();
  assert.equal(model.moveFolder(m, "b", { into: "a" }), true);
  assert.equal(model.moveFolder(m, "c", { into: "b" }), true);
  assert.equal(model.within(m, "c", "a"), true);
  assert.equal(model.moveFolder(m, "a", { into: "a" }), false);
  assert.equal(model.moveFolder(m, "a", { into: "c" }), false);
  assert.equal(model.moveFolder(m, "c", { into: "x" }), false);
  // Beside a folder: in the folder that one is in. To the end: the top.
  assert.equal(model.moveFolder(m, "c", { before: "b" }), true);
  assert.equal(model.parentOf(m, "c"), "a");
  assert.equal(model.moveFolder(m, "c", {}), true);
  assert.equal(model.parentOf(m, "c"), null);
  same(model.subfolders(m, null).map((f) => f.id), ["a", "x", "c"]);
});

test("removing a folder hands what it held to its parent, or puts it where it was", () => {
  const project = `dir:${JSON.stringify([null, "/w/p"])}`;
  const state = {
    "space.folders": { root: ["s0", folderOf("a", ["s1"]), folderOf("b", ["s2"]), folderOf("c", ["s3"]), "s9"], projects: { [project]: "b" } },
    "space.folders.parents": { b: "a", c: "b" },
  };
  const model = modelWith(state);
  let m = model.load();
  model.removeFolder(m, "b");
  assert.equal(model.parentOf(m, "c"), "a");
  same(model.folder(m, "a").spaces, ["s1", "s2"]);
  assert.equal(m.projects[project], "a");
  model.save(m);
  m = model.load();
  model.removeFolder(m, "a");
  same(m.root.map((e) => (typeof e === "string" ? e : e.id)), ["s0", "c", "s1", "s2", "s9"]);
  assert.equal(model.parentOf(m, "c"), null);
});

test("the real space order follows the tree: a folder's subfolders before its spaces", () => {
  const state = {
    "space.folders": { root: ["s1", folderOf("work", ["s2"]), folderOf("clients", ["s3"])], projects: {} },
    "space.folders.parents": { clients: "work" },
  };
  const model = modelWith(state);
  const live = [{ id: "s1", name: "one", folder: "/w/1" }, { id: "s2", name: "two", folder: "/w/2" }, { id: "s3", name: "three", folder: "/w/3" }];
  const moves = [];
  const panel = view(source("./main.js"), {
    Date, model,
    spaces: () => live, panes: () => [], home: () => "/home/test",
    machines: () => [{ name: null, layout: "ready" }],
    run: (cmd, args) => {
      moves.push([cmd, { ...args }]);
      const from = live.findIndex((w) => w.id === args.id);
      live.splice(args.index - 1, 0, live.splice(from, 1)[0]);
    },
  });
  panel.git = Object.fromEntries(live.map((s) => [JSON.stringify([null, s.folder]), null]));
  panel.at = Object.fromEntries(live.map((s) => [s.id, JSON.stringify([null, s.folder])]));
  panel.shown = new Set(live.map((s) => s.id));
  Object.assign(panel, { born: {}, lastKey: {}, readySince: {}, stacksOf: () => [] });
  const top = panel.arrange();
  same(live.map((w) => w.id), ["s1", "s3", "s2"]);
  same(moves, [["space.move", { id: "s3", index: 2 }]]);
  const work = top.find((e) => e.f?.id === "work");
  same(work.subs.map((e) => e.f.id), ["clients"]);
  assert.equal(top.some((e) => e.f?.id === "clients"), false, "a subfolder is not drawn at the top");
});

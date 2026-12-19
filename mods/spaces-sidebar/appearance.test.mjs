import test from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom, view } from "../../../../docs/tests/mod-view.mjs";

const source = name => new URL(name, import.meta.url);
const marks = functionsFrom(source("marks.js"), {}, ["EMOJI", "ICON_GROUPS", "SYMBOLS", "ASSETS", "isAsset", "svgAsset"]);
const { pastedSvg } = functionsFrom(source("pasted-svg.js"), {}, ["pastedSvg"]);
const colors = functionsFrom(source("colors.js"), { layoutOptions: () => ({}) }, ["PALETTE", "DEFAULT_COLOR", "lettersOn", "markFill"]);

function dialog(folder = false) {
  const state = {
    "space.colors": { a: "ansi4", b: "ansi6" },
    "space.icons": { b: "pin" },
    "space.folders.styles": { parent: { color: "ansi1", icon: "layers" } },
  };
  const host = {
    ...marks, ...colors, pastedSvg, props: () => ({ appearance: { folder, id: "a" } }),
    shared: key => state[key], setShared: (key, value) => state[key] = value,
    spaces: () => [{ id: "a" }], model: { load() {}, folder: () => ({ id: "a" }) },
    theme: () => ({ dim: "#898989", ansi6: "#00ffff" }), closeOverlay() {},
  };
  const field = { new({ rows } = {}) {
    const listeners = {};
    let value = "";
    return {
      value: () => value, set_value: v => value = v,
      on: (key, handler) => listeners[key] = handler,
      edit(v, cx = { notify() {} }) { value = typeof v === "string" && !rows ? v.replaceAll("\n", "") : v; listeners.change(v, cx); },
      release() { listeners.release(); },
    };
  } };
  const picker = view(source("appearance.js"), { ...host, InputState: field, TextareaState: field, SliderState: field });
  picker.init();
  return { picker, state, host: { ...host, InputState: field, TextareaState: field, SliderState: field } };
}

test("a subfolder starts independent, saves only its own style and resets without touching its parent", () => {
  const { picker, state } = dialog(true);
  assert.equal(picker.icon, undefined);
  assert.equal(picker.fill(), "#898989");
  picker.hex.edit("FF5733");
  picker.setIcon("terminal");
  const styles = () => state["space.folders.styles"];
  assert.equal(styles().a.icon, "terminal");
  assert.equal(styles().a.color, "#ff5733");
  assert.equal(state["space.colors"].a, "ansi4");
  picker.setColor(null);
  picker.setIcon(null);
  assert.equal(styles().a, undefined);
  assert.equal(styles().parent.icon, "layers");
});

test("hex, sliders and single emoji agree, invalid edits never save", () => {
  const { picker, state } = dialog();
  picker.hex.edit("#1122FF");
  assert.deepEqual(Array.from(picker.sliders, s => s.value()), [17, 34, 255]);
  picker.sliders[2].edit(0);
  assert.equal(picker.hex.value(), "#112200");
  assert.equal(state["space.colors"].a, "#1122ff");
  picker.sliders[2].release();
  assert.equal(state["space.colors"].a, "#112200");
  picker.emoji.edit("🚀🚀");
  assert.equal(state["space.icons"].a, undefined);
  picker.emoji.edit("👩🏽‍💻");
  picker.hex.edit("#123");
  assert.equal(state["space.icons"].a, "👩🏽‍💻");
  assert.equal(state["space.colors"].a, "#112200");
  picker.hex.edit("abcdef");
  assert.equal(state["space.icons"].a, "👩🏽‍💻");
  assert.equal(state["space.colors"].a, "#abcdef");
  assert.equal(state["space.icons"].b, "pin");
});

test("space reset chooses a least used preset and clears just its icon", () => {
  const { host, picker, state } = dialog();
  const { automatic } = functionsFrom(source("appearance.js"), host, ["automatic"]);
  picker.setIcon("terminal");
  picker.setIcon(null);
  picker.setColor(automatic("a"));
  assert.equal(state["space.colors"].a, "ansi3");
  assert.deepEqual(Object.keys(state["space.icons"]), ["b"]);
});

test("only generated image paths are drawn, the chosen path stays a separate argument", async () => {
  let args;
  const { importIcon } = functionsFrom(source("appearance.js"), {
    ...marks, ...colors, pastedSvg, appHome: () => "app", mkdir() {}, window: () => null,
    readFile: async () => drawing, writeFile: async () => {},
    sh: async a => { args = a; return { code: 0 }; },
  }, ["importIcon"]);
  for (const ext of ["PNG", "jpeg", "jpg", "svg"]) {
    const path = "art/a 'file'." + ext;
    const asset = await importIcon(path);
    assert.ok(marks.isAsset(asset));
    assert.equal(args[3], path);
    assert.equal(args[4], "app/" + asset);
    assert.equal(marks.svgAsset({ tint: asset }), ext === "svg" ? asset : null);
  }
  assert.ok(!marks.isAsset(marks.ASSETS + "/../icon.png"));
  await assert.rejects(importIcon("wrong.txt"));
});

test("closing keeps the active SVG even when tinted, and removes only replaced files", async () => {
  const { host } = dialog();
  const removed = [];
  const open = () => {
    const picker = view(source("appearance.js"), {
      ...host, appHome: () => "app", unlink: async path => { removed.push(path); },
    });
    picker.init();
    return picker;
  };
  const path = marks.ASSETS + "/sample-1.svg";
  const first = open();
  first.setIcon(path);
  await first.close();
  assert.deepEqual(removed, []);
  const second = open();
  second.setIcon({ tint: path });
  await second.close();
  assert.deepEqual(removed, []);
  const third = open();
  third.setIcon(null);
  await third.close();
  assert.deepEqual(removed, ["app/" + path]);
});

test("both menus offer independent quick picks, with seven distinct choices and no old Color row", () => {
  const { host, state } = dialog();
  const api = functionsFrom(source("appearance.js"), host, ["applyStyle", "quickChoices", "styleFor"]);
  const { rows } = functionsFrom(source("menu.js"), {
    ...host, ...api, model: { ...host.model, folderOf() {}, folder: () => ({ id: "a", spaces: [] }),
      parentOf() {}, foldersOn: () => [], subfolders: () => [] },
    stacks: { enabled: () => false }, names: { hidden: () => false }, keys: () => [], formatShortcut: () => "", window: () => null,
  }, ["rows"]);
  const list = menu => rows({ menu, target: { id: "a", nested: true } });
  for (const kind of ["space", "folder"]) {
    const choices = list(kind);
    assert.ok(!choices.some(r => r.label === "Color"));
    assert.ok(choices.some(r => r.label === "Color & Icon…"));
    for (const field of ["icon", "color"]) {
      const row = choices.find(r => r.quick === field);
      assert.equal(new Set(row.items).size, 7);
      const item = field === "icon" ? "terminal" : "ansi3";
      assert.ok(row.items.includes(item));
      row.act(item);
    }
    const current = api.styleFor({ id: "a", folder: kind === "folder" });
    assert.equal(current.icon, "terminal");
    assert.equal(current.color, "ansi3");
  }
  assert.equal(state["space.icons"].b, "pin");
});

test("recent choices are shared across folders and spaces and exclude pasted emoji and files", () => {
  const { picker, host } = dialog();
  const { quickChoices, applyStyle } = functionsFrom(source("appearance.js"), host, ["quickChoices", "applyStyle"]);
  picker.setIcon("swift");
  picker.setColor("#afd123");
  const folder = { folder: true, id: "a" };
  applyStyle(folder, { icon: "stat-cpu" });
  applyStyle(folder, { icon: "🚀" });
  applyStyle(folder, { icon: marks.ASSETS + "/sample-1.svg" });
  assert.deepEqual(Array.from(quickChoices("icon")).slice(0, 2), ["stat-cpu", "swift"]);
  assert.equal(quickChoices("color")[0], "#afd123");
  for (let i = 0; i < 10; i++) applyStyle(folder, { color: "#00000" + i });
  assert.equal(quickChoices("color").length, 7);
  assert.equal(quickChoices("color")[0], "#000009");
  assert.ok(!quickChoices("color").includes("#afd123"));
});

test("the same symbol has a folder tint or a contrasting space tile", () => {
  const box = path => ({
    path, size() { return this; }, flex_none() { return this; }, rounded() { return this; },
    items_center() { return this; }, justify_center() { return this; },
    bg(fill) { this.fill = fill; return this; },
    text_color(color) { this.ink = color; return this; },
    child(mark) { this.mark = mark; return this; },
  });
  const { folderMark, spaceTile } = functionsFrom(source("marks.js"), {
    ...colors, svg: box, h_flex: box,
  }, ["folderMark", "spaceTile"]);
  for (const color of ["#111827", "#ffffff"]) {
    const folder = folderMark({}, { icon: "layers", color }, 14, "#000000");
    const space = spaceTile("layers", color);
    assert.equal(folder.path, space.mark.path);
    assert.equal(folder.ink, color);
    assert.equal(folder.fill, undefined);
    assert.equal(space.fill, color);
    assert.equal(space.mark.ink, color === "#ffffff" ? "#151515" : "#ffffff");
  }
});

test("every icon is unique and available in one of three equal grids", () => {
  assert.deepEqual(Object.values(marks.ICON_GROUPS).map(group => group.length), [36, 36, 36]);
  assert.equal(new Set(marks.SYMBOLS).size, 108);
});

const drawing = '<svg\nviewBox="0 0 16 16">\n<g><circle cx="8" cy="8" r="6"/></g>\n</svg>';

test("SVG paste accepts multiline drawings and rejects incomplete or externally linked markup", () => {
  assert.match(pastedSvg('<?xml version="1.0"?>\n<!-- sample -->' + drawing), /xmlns="http/);
  for (const bad of [drawing.slice(0, -2), drawing.replace("</g>", ""), "<svg></svg>", drawing + drawing,
    drawing.replace("<g>", '<g onload="bad()">'), drawing.replace("<g>", '<g><use href="file:///art"/>'),
    drawing.replace("<g>", "<g><script/>")]) assert.equal(pastedSvg(bad), null);
});

test("the emoji field imports SVG immediately and a later click wins over a slow write", async () => {
  const { host, state } = dialog();
  const files = new Map(), { cx, settle } = events();
  const picker = view(source("appearance.js"), {
    ...host, appHome: () => "app", mkdir() {}, writeFile: async (path, data) => files.set(path, data),
    unlink: async path => files.delete(path),
  });
  picker.init();
  picker.emoji.edit("⭐");
  picker.emoji.edit("<svg>", cx);
  assert.equal(state["space.icons"].a, "⭐");
  picker.emoji.edit(drawing, cx);
  await settle();
  const asset = state["space.icons"].a;
  assert.ok(marks.isAsset(asset));
  assert.equal(files.get("app/" + asset), pastedSvg(drawing));
  assert.equal(picker.emoji.value(), "");
  picker.emoji.edit(drawing, cx);
  picker.setIcon("star");
  await settle();
  assert.equal(state["space.icons"].a, "star");
  await picker.close();
  assert.equal(files.size, 0);
});

test("pruning waits for ready machines and keeps an image still used by a folder", async () => {
  const { host, state } = dialog();
  const removed = [], path = marks.ASSETS + "/sample-2.svg";
  const { removeImport } = functionsFrom(source("appearance.js"), {
    ...host, appHome: () => "app", unlink: async file => removed.push(file),
  }, ["removeImport"]);
  const { cx, settle } = events();
  const machine = { name: null, layout: "loading" };
  const sidebar = view(source("main.js"), { ...host, removeImport, machines: () => [machine] });
  sidebar.machinesLoaded = true;
  sidebar.machines = [{ name: null, state: "connected" }];
  sidebar.spaceIcons = state["space.icons"] = { b: { tint: path } };
  state["space.folders.styles"].parent.icon = path;
  sidebar.assignColors(host.spaces(), cx);
  assert.equal(state["space.icons"].b.tint, path);
  machine.layout = "ready";
  sidebar.assignColors(host.spaces(), cx);
  await settle();
  assert.equal(state["space.icons"].b, undefined);
  assert.deepEqual(removed, []);
  delete state["space.folders.styles"].parent;
  await removeImport({ tint: path });
  assert.deepEqual(removed, ["app/" + path]);
});

test("SVG comments remain intact and cannot split a tag or hide an incomplete drawing", () => {
  const comment = "<!-- <svg> sample -->";
  const code = comment + drawing.replace("<g>", "<g><!-- layer -->");
  assert.equal(pastedSvg(code), code.replace('<svg\n', '<svg xmlns="http://www.w3.org/2000/svg"\n'));
  assert.equal(pastedSvg(drawing.replace("<circle", "<cir<!-- layer -->cle")), null);
  assert.equal(pastedSvg(drawing.replace("<g>", "<g><!-- unfinished")), null);
  assert.equal(pastedSvg(drawing.replace("<g>", "<g><!-- outer <!-- inner --> -->")), null);
  assert.equal(pastedSvg("<svg><!-- <circle/> --></svg>"), null);
});

test("unreadable SVG attributes and empty paths leave the existing icon in place", () => {
  const { picker, state } = dialog();
  picker.setIcon("book");
  for (const bad of [
    '<svg><path/></svg>',
    '<svg><path d="M1 1" d="M2 2"/></svg>',
    '<svg xmlns="wrong"><rect height="13" width="13"/></svg>',
    '<svg><title>demo & example</title><path d="M1 1"/></svg>',
  ]) {
    picker.emoji.edit(bad);
    assert.ok(picker.problem());
    assert.equal(state["space.icons"].a, "book");
  }
  const valid = '<svg xmlns="http://www.w3.org/2000/svg"><title>A &amp; B</title><path d="M1 1H3V4Z"/></svg>';
  assert.equal(pastedSvg(valid), valid);
});

test("WSL converts both native icon paths and stops on a failed or empty conversion", async () => {
  const input = "D:\\Icon Set\\mark.png";
  let fail, copied;
  const { importIcon } = functionsFrom(source("appearance.js"), {
    ...marks, ...colors, appHome: () => "C:\\App", mkdir() {},
    window: () => ({ platform: "windows" }), settings: () => ({ wsl: true }),
    exec: async (cmd, [flag, path]) => {
      assert.equal(cmd, "wslpath");
      assert.equal(flag, "-u");
      if (fail === "input" && path === input) return { code: 1, stdout: "/unused" };
      if (fail === "dest" && path !== input) return { code: 0, stdout: "" };
      const linux = "/mnt/" + path[0].toLowerCase() + path.slice(2).replaceAll("\\", "/");
      return { code: 0, stdout: linux + "\n" };
    },
    sh: async args => { copied = args.slice(3, 5); return { code: 0 }; },
  }, ["importIcon"]);
  const asset = await importIcon(input);
  assert.deepEqual([...copied], ["/mnt/d/Icon Set/mark.png", "/mnt/c/App/" + asset]);
  for (fail of ["input", "dest"]) {
    copied = null;
    await assert.rejects(importIcon(input), /WSL/);
    assert.equal(copied, null);
  }
});

test("choosing an incomplete SVG keeps the active icon and removes only the failed copy", async () => {
  const { host, state } = dialog();
  const original = marks.ASSETS + "/previous.svg";
  state["space.icons"].a = original;
  const { cx, settle } = events();
  const removed = [];
  let copied;
  const picker = view(source("appearance.js"), {
    ...host, appHome: () => "app", window: () => null, mkdir() {},
    pickFiles: async () => ["art/broken.svg"],
    sh: async args => { copied = args[4]; return { code: 0 }; },
    readFile: async () => "<svg>",
    unlink: async file => removed.push(file),
  });
  picker.init();
  picker.pick(cx);
  await settle();
  assert.match(picker.problem(), /SVG/);
  await picker.close();
  assert.equal(state["space.icons"].a, original);
  assert.notEqual(copied, "app/" + original);
  assert.deepEqual(removed, [copied]);
});

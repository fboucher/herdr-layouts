import { randomUUID } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import * as privacy from "./privacy.js";
import * as model from "./model.js";

const { alias, privateCell, privateConnection, privateType, MASK } = privacy;
const Conn = { Engine: "postgres", Database: "private", Source: "private-service", User: "private-user", Port: 5432 };

test("labels match across views and omit the original word and connection details", () => {
  const d = privateConnection(Conn);
  assert.deepEqual(d, privateConnection({ ...Conn }));
  assert.doesNotMatch(JSON.stringify(d), /private|5432/);
  assert.doesNotMatch(alias("table", "books"), /books/);
  assert.equal(privateCell("structure", "name", "title"), alias("column", "title"));
  assert.equal(privateCell("relations", "referenced_table_name", "books"), alias("table", "books"));
  assert.equal(privateCell("structure", "type", "VARCHAR(50)"), "varchar");
  assert.equal(privateType("private_type"), "");
  assert.equal(privateCell("structure", "type", "enum('private')"), MASK);
  assert.equal(privateCell("indexes", "indexdef", "private"), MASK);
  for (const mode of ["data", "run", "explain"])
    for (const v of ["", null, "private", "integer", "0"]) assert.equal(privateCell(mode, "type", v), "••••••");
});

// The view imports span several lines. Supply just the host calls exercised below.
function load(file, names, host) {
  const src = readFileSync(new URL("./" + file + ".js", import.meta.url), "utf8")
    .replace(/^import [^;]+;/gm, "")
    .replace(/^export (?:default )?/gm, "");
  return runInNewContext(src + "\n({" + names + "})", { ...model, ...privacy, ...host });
}

test("hiding an open query removes sensitive elements, blocks SQL and keeps real copies", () => {
  const drawn = [];
  const buttons = {};
  const el = new Proxy(
    {},
    {
      get:
        (_, method) =>
        (...args) => {
          if (method === "child" || method === "tooltip") drawn.push(...args.filter((x) => typeof x === "string"));
          return el;
        },
    },
  );
  const node = () => el;
  const { Viewer, answer } = load("viewer", "Viewer, answer", {
    shared: (key) => key === "names.hidden",
    theme: () => ({}),
    h_flex: node,
    v_flex: node,
    div: node,
    CHROME: node,
    ICON: node,
    svg: node,
    bar: node,
    icon: node,
    tint: node,
    Scrollbar: { horizontal: node, vertical: node },
    button(id, label, action) {
      buttons[id] = action;
      return el;
    },
  });
  const grid = answer({ Columns: ["private_column"], Rows: [["private_value"]], Types: ["private_type"] }, "run", 0);
  const tab = {
    Conn,
    Schema: "private_schema",
    title: "private_title",
    n: 1,
    grid,
    history: true,
    typing: true,
    error: "private_error",
    pending: { sql: "private_sql" },
    cell: {},
    at: { col: 0, row: 0 },
    editor: { value: () => "private_sql", selected_range: () => ({ start: 0, end: 0 }) },
  };
  const viewer = Object.assign(Object.create(Viewer.prototype), {
    props: {},
    active: () => true,
    show() {},
    current: tab,
    tabs: [tab],
  });
  viewer.draw(el, {});
  assert.equal(tab.pending, null);
  assert.ok(drawn.includes(MASK));
  assert.doesNotMatch(drawn.join(" "), /private|5432/);
  viewer.run({});
  for (const action of ["run", "apply", "validate", "explain"]) viewer.load(tab, {}, action, "private_sql");
  assert.equal(tab.task, undefined);
  const copies = [];
  for (const id of ["raw", "CSV", "JSON"]) buttons[id]({ write_to_clipboard: (text) => copies.push(text) });
  assert.equal(copies[0], "private_value");
  assert.match(copies[1], /private_column/);
  assert.equal(JSON.parse(copies[2]).rows[0][0], "private_value");
});

test("hidden connections reject form submission, file picking and queued menu actions", () => {
  const { Explorer } = load("main", "Explorer", { View: class {}, shared: () => true });
  const panel = new Explorer();
  panel.saved = [Conn];
  panel.edit(Conn);
  panel.submit(Conn);
  panel.pick();
  panel.act({ op: "forget", conn: Conn });
  assert.deepEqual(panel.saved, [Conn]);
  assert.equal(panel.form, undefined);
});

test("hidden connection overlays keep focus and only Escape closes the overlay", () => {
  const closed = [];
  const { Menu, Confirm } = load("overlays", "Menu, Confirm", {
    shared: (key) => key === "names.hidden",
    theme: () => ({}),
    closeOverlay: (id) => closed.push(id),
    div: () => ({
      id() {
        return this;
      },
      track_focus(handle) {
        this.handle = handle;
        return this;
      },
      on_key_down(fn) {
        this.key = fn;
        return this;
      },
      p() {
        return this;
      },
      text_color() {
        return this;
      },
      child(text) {
        this.text = text;
        return this;
      },
    }),
  });
  for (const [Role, kind] of [
    [Menu, "menu"],
    [Confirm, "confirm"],
  ]) {
    const handle = { focus() {} };
    const props = { overlay: kind, [kind]: { label: "private" } };
    const el = new Role(props, { focus_handle: () => handle }).render();
    assert.equal(el.handle, handle);
    assert.equal(el.text, "Names hidden · Esc to close");
    el.key({ key: "enter" }, {});
    assert.deepEqual(closed, []);
    let stopped = false;
    el.key(
      { key: "escape" },
      {
        stop_propagation() {
          stopped = true;
        },
      },
    );
    assert.equal(stopped, true);
    assert.deepEqual(closed.splice(0), [kind]);
  }
});

test("failed helper launch clears only an unconsumed request", async () => {
  for (const failure of ["launch", "cancel", "consumed", "changed"]) {
    let file = null;
    const { request } = load("client", "request", {
      async exec(_, [arg]) {
        if (arg === "new") return { stdout: "request" };
        if (failure === "consumed") file = null;
        if (failure === "changed") file = "other";
        throw Error("failed");
      },
      async readTextFile() {
        return file;
      },
      async writeTextFile(path, text, expected) {
        if (path.endsWith(".cancel")) throw Error("failed");
        assert.equal(expected, file);
        file = text;
      },
    });
    const task = { cancelled: failure === "cancel" };
    await assert.rejects(request({ Action: "save", SQL: "private" }, task), /failed/);
    assert.equal(file, failure === "consumed" ? null : failure === "changed" ? "other" : "");
    assert.equal(task.path, null);
  }
});

function panelFixture(request) {
  const saved = { ...Conn, Secret: "old" };
  const key = "connections:s";
  const storage = new Map([[key, JSON.stringify([saved])]]);
  const jobs = [];
  const cx = {
    notify() {},
    async sleep() {},
    spawn(fn) {
      jobs.push(fn(cx));
    },
  };
  const { Explorer } = load("main", "Explorer", {
    View: class {},
    randomUUID,
    focused: () => ({ space: "s" }),
    shared: () => false,
    request,
    localStorage: {
      getItem: (key) => storage.get(key),
      setItem: (key, value) => storage.set(key, value),
      async flush() {},
    },
  });
  const panel = Object.assign(new Explorer(), {
    space: "s",
    key,
    saved: [saved],
    found: [],
    deleting: new Set(),
    cleared: new Set(),
    settled: new Set(),
    fields: ["db", "user", "5433", "replacement"].map((value) => ({ value: () => value, set_value() {} })),
    form: { ...saved },
    connect() {},
  });
  return {
    panel,
    cx,
    saved,
    storage,
    async settle() {
      while (jobs.length) await jobs.shift();
    },
  };
}

test("replacing a password only retires the old entry after the new connection is stored", async () => {
  for (const discard of [true, false]) {
    const calls = [];
    const { panel, cx, saved, storage, settle } = panelFixture(async ({ Action, Conn }) => {
      calls.push([Action, Conn.Secret, JSON.parse(storage.get(panel.key))[0].Secret]);
      if (Action === "save" && discard) panel.discovery = {};
    });
    panel.submit(panel.form, saved, cx);
    await settle();
    const fresh = calls[0][1];
    assert.match(fresh, /^[a-f0-9-]{36}$/);
    if (panel.store) panel.persist(cx);
    await settle();
    assert.equal(panel.saved[0].Secret, discard ? "old" : fresh);
    assert.deepEqual(calls, [["save", fresh, "old"], discard ? ["forget", fresh, "old"] : ["forget", "old", fresh]]);
    assert.doesNotMatch([...storage.values()].join(" "), /replacement/);
  }
});

test("Forget retries a failed deletion after reload and respects shared entries", async () => {
  let attempts = 0;
  const { panel, cx, saved, storage, settle } = panelFixture(async () => {
    if (++attempts === 1) throw Error("locked");
  });
  panel.saved.push({ ...saved, Port: 5555 });
  panel.act({ op: "forget", conn: saved });
  panel.persist(cx);
  await settle();
  assert.equal(attempts, 0);
  panel.act({ op: "forget", conn: panel.saved[0] });
  panel.persist(cx);
  await settle();
  assert.match(panel.error.text, /locked/);
  assert.equal(JSON.parse(storage.get("keyring:new"))[0].entry, "old");
  panel.sweep(cx);
  await settle();
  assert.equal(attempts, 2);
  assert.ok(panel.cleared.has("old"));
});

test("edits during Execute preserve its result and discard old counts even on an uncertain outcome", async () => {
  for (const fail of [true, false]) {
    const jobs = [];
    const cx = {
      notify() {},
      spawn(fn) {
        jobs.push(fn(cx));
      },
    };
    const calls = [];
    const { Viewer } = load("viewer", "Viewer", {
      shared: () => false,
      cancel(task) {
        if (task) task.cancelled = true;
      },
      async request({ Action }) {
        calls.push(Action);
        if (fail) throw Error("check outcome");
        return { Message: "saved" };
      },
    });
    const sql = "UPDATE books SET copies = 1";
    const tab = {
      Conn,
      pending: { sql, Token: "review" },
      editor: { value: () => sql, selected_range: () => ({ start: 0, end: 0 }) },
      typed: { value: () => "", set_value() {} },
    };
    const counting = {};
    const table = { Conn, Table: "books", total: { n: 401 }, counting: { task: counting } };
    const viewer = Object.assign(Object.create(Viewer.prototype), {
      active: () => true,
      current: tab,
      tabs: [tab, table],
      history: [],
      later() {},
    });
    viewer.load(tab, cx, "apply", sql);
    viewer.edited(tab, cx);
    await Promise.all(jobs);
    assert.deepEqual(calls, ["apply"]);
    assert.match(fail ? tab.error : tab.message, fail ? /check outcome/ : /saved/);
    assert.equal(table.total, null);
    assert.ok(counting.cancelled);
    await viewer.countRows(table, cx, "", {});
    await Promise.all(jobs);
    assert.deepEqual(calls, ["apply", "count"]);
  }
});

function dockerRow(project, bindings, root = "") {
  return [root, project, "db", bindings, "mysql"].map((field) => JSON.stringify(field)).join("\t");
}

const binding = (HostPort, HostIp = "127.0.0.1") => ({ HostIp, HostPort });

test("discovery skips ambiguous ports and never joins digits from different bindings", async () => {
  const { discover } = load("client", "discover", {
    async exec(_, [op, , format]) {
      if (op === "ps") return { stdout: "abc" };
      assert.match(format, /json .NetworkSettings.Ports/);
      return {
        stdout: [
          dockerRow("", { "3306/tcp": [binding("33"), binding("06", "0.0.0.0")] }, "/srv/shop"),
          dockerRow("", { "3306/tcp": [binding("5"), binding("432", "0.0.0.0")] }, "/srv/shop"),
          dockerRow("/srv/shop", { "5432/tcp": [binding("5433"), binding("5434")] }),
          dockerRow("/srv/shop", { "3306/tcp": [binding("99999")] }),
          dockerRow("/srv/shop", { "3306/tcp": null, "5432/tcp": [binding("4444", "::"), binding("5555")] }),
          dockerRow("", { "3306/tcp": [binding("3310"), binding("3310", "0.0.0.0")] }, "/srv/shop"),
        ].join("\n"),
      };
    },
  });
  const result = await discover(["/srv/shop"]);
  assert.deepEqual(
    result.map((c) => c.Port),
    [5555, 3310],
  );
});

test("cleanup tracks a timed-out save across missing entries until a late write is deleted", async () => {
  let landed = false;
  const { request } = load("client", "request", {
    async exec(_, [arg]) {
      if (arg === "new") return { stdout: "request" };
      throw Error("timeout");
    },
    async writeTextFile() {},
    async readTextFile() {
      return null;
    },
  });
  const { panel, cx, saved, storage, settle } = panelFixture(async (payload, task) => {
    if (payload.Action === "save") return request(payload, task);
    return { Deleted: landed };
  });
  panel.submit(panel.form, saved, cx);
  await settle();
  assert.match(panel.error.text, /timeout/);
  assert.equal(panel.saved[0].Secret, "old");
  assert.equal(panel.settled.size, 0);
  const [note] = JSON.parse(storage.get("keyring:new"));
  assert.equal(note.pending, true);
  assert.doesNotMatch(storage.get("keyring:new"), /replacement/);
  for (const deleted of [false, false, true]) {
    landed = deleted;
    panel.sweep(cx);
    await settle();
    assert.equal(panel.cleared.has(note.entry), deleted);
  }
});

test("old timestamps never expire uncertain saves and legacy retired entries still clear", async () => {
  const { panel, cx, storage, settle } = panelFixture(async () => ({ Deleted: false }));
  storage.set(
    "keyring:new",
    JSON.stringify([
      { space: "s", Secret: "late", at: 1 },
      { space: "s", Secret: "retired" },
      { space: "s", Secret: "old", at: 1 },
    ]),
  );
  panel.sweep(cx);
  await settle();
  assert.deepEqual([...panel.cleared], ["retired"]);
  assert.deepEqual(
    JSON.parse(storage.get("keyring:new")).map((n) => n.entry),
    ["late", "retired"],
  );
});

test("discovery distinguishes a Linux mount with a space in its name from an ordinary project", async () => {
  const { discover } = load("client", "discover", {
    readTextFile: async () => "1 2 0:3 / /mnt/real\\040disk rw - ext4 /dev/example rw\n",
    async exec(_, [op]) {
      return {
        stdout:
          op === "ps"
            ? "abc"
            : [
                dockerRow("/mnt/real disk", { "3306/tcp": [binding("3306")] }),
                dockerRow("/mnt/shop", { "3306/tcp": [binding("3307")] }),
              ].join("\n"),
      };
    },
  });
  const result = await discover(["/mnt/real disk", "/mnt/shop/src"]);
  assert.deepEqual(
    result.map((c) => c.Port),
    [3307],
  );
});

import test from "node:test";
import assert from "node:assert/strict";
import {
  COLUMN,
  cellText,
  columnWidths,
  connection,
  connections,
  describe,
  exportPage,
  inspect,
  numeric,
  panelPath,
  rangeText,
  secretOf,
  selection,
  SESSION,
  sessionFrom,
  sessionOf,
  shownTable,
  spaceFolders,
  unclaimed,
} from "./model.js";

test("discovery is limited to this project's published database ports", () => {
  const result = connections("/srv/sites/work", [
    ["/srv/sites/work/", "/srv/sites/work/.ddev", "db", "3310", ""],
    ["<no value>", "/srv/sites/work", "api", "", "5400"],
    ["/srv/sites/other", "/srv/sites/other/.ddev", "other", "3306", ""],
    ["", "/srv/sites/work", "web", "", ""],
  ]);
  assert.deepEqual(
    result.map((c) => [c.Source, c.Port]),
    [
      ["DDEV", 3310],
      ["api", 5400],
    ],
  );
});

test("a project is found from a folder inside it, or a few levels above it", () => {
  const home = "/home/me";
  const rows = [
    ["/home/me/sites/shop/wordpress", "/home/me/sites/shop/wordpress/.ddev", "db", "3310", ""],
    ["<no value>", "/home/me/sites/mail/deploy", "pg", "", "5433"],
  ];
  const ports = (folders) => connections(folders, rows, home).map((c) => c.Port);
  // The space is at the project's top, with the DDEV root or the Compose folder under it.
  assert.deepEqual(ports("/home/me/sites/shop"), [3310]);
  assert.deepEqual(ports("/home/me/sites/mail"), [5433]);
  // A terminal deep inside the project.
  assert.deepEqual(ports("/home/me/sites/shop/wordpress/wp-content/themes"), [3310]);
  // Several terminals: every project one of them is in.
  assert.deepEqual(ports(["/home/me/sites/shop", "/home/me/sites/mail/"]), [3310, 5433]);
  // Home, a folder holding it, a disk and another project find nothing.
  for (const wide of ["/home/me", "/home", "/", "/Volumes/Disk", "/home/me/sites/blog", ""])
    assert.deepEqual(ports(wide), [], wide);
  // A folder that holds many projects is none of them.
  const many = [1, 2, 3, 4, 5].map((n) => ["/srv/sites/p" + n, "", "db", String(3300 + n), ""]);
  assert.equal(connections("/srv/sites/all", many.map(([r, ...rest]) => [r.replace("sites", "sites/all"), ...rest])).length, 0);
  // The image tells MariaDB from MySQL.
  assert.deepEqual(
    connections("/srv/sites/a", [
      ["/srv/sites/a", "", "db", "3306", "", "ddev/ddev-dbserver-mariadb-11.8:v1"],
      ["/srv/sites/a", "", "db2", "3307", "", "ddev/ddev-dbserver-mysql-8.4:v1"],
    ]).map((c) => c.Engine),
    ["mariadb", "mysql"],
  );
  // A project two levels down is one, from its folder or from inside it. A disk is not.
  const shallow = [["<no value>", "/opt/shop", "db", "", "5434"]];
  assert.equal(connections("/opt/shop/src", shallow).length, 1);
  assert.equal(connections("/opt/shop", shallow).length, 1);
  for (const disk of ["/opt", "/Volumes/Disk", "/mnt/disk", "/media/me", "/media/me/Disk", "/run/media/me/Disk"])
    assert.deepEqual(connections(disk, [[disk + "/shop", "", "db", "3306", ""]]), [], disk);
  const mounted = [["", "/mnt/shop", "db", "3306", ""]];
  for (const folder of ["/mnt/shop", "/mnt/shop/src"]) {
    assert.equal(connections(folder, mounted, "", new Set(["/mnt/disk"])).length, 1);
    assert.deepEqual(connections(folder, mounted, "", new Set(["/mnt/shop"])), []);
  }
  // Too far below the folder.
  assert.deepEqual(connections("/srv/a/b", [["/srv/a/b/1/2/3/4", "", "db", "3306", ""]]), []);
  // Windows paths.
  assert.equal(connections("C:\\Users\\me\\sites\\shop\\", [["C:\\Users\\me\\sites\\shop", "", "db", "3306", ""]], "C:\\Users\\me").length, 1);
});

test("a space is where its terminals are, not where it was made", () => {
  const space = { folder: "/home/me", tabs: [{ id: "t1" }, { id: "t2" }] };
  const panes = [
    { tab: "t1", terminal: "a", cwd: "/home/me/sites/shop/" },
    { tab: "t2", terminal: "b", cwd: "/home/me/sites/shop" },
    { tab: "t2", terminal: "c", cwd: "/home/me/sites/mail" },
    { tab: "t2", mod: "file-editor" },
    { tab: "other", terminal: "d", cwd: "/home/me/elsewhere" },
  ];
  assert.deepEqual(spaceFolders(space, panes), ["/home/me/sites/shop", "/home/me/sites/mail"]);
  assert.deepEqual(spaceFolders(space, []), ["/home/me"]);
  assert.deepEqual(spaceFolders({ tabs: [] }, []), []);
});

test("only a saved password has a keyring entry to delete", () => {
  assert.equal(secretOf({ Secret: "space-1" }), "space-1");
  for (const c of [{ Secret: "ddev" }, { Secret: "" }, {}, null]) assert.equal(secretOf(c), "");
});

test("a noted keyring entry no saved connection of its space owns is left to delete", () => {
  const saved = { s1: [{ Secret: "s1-a" }, { Secret: "ddev" }], s2: [{ Secret: "s2-a" }] };
  const notes = [
    { space: "s1", entry: "s1-a" },
    { space: "s1", entry: "s1-lost" },
    { space: "s2", entry: "s1-a" },
    { space: "gone", entry: "gone-a" },
  ];
  assert.deepEqual(
    unclaimed(notes, (space) => saved[space] ?? []).map((n) => n.entry),
    ["s1-lost", "s1-a", "gone-a"],
  );
  assert.deepEqual(unclaimed([], () => []), []);
});

test("an edit uses a new entry only when a password is typed", () => {
  const mint = () => "new";
  const saved = { Engine: "mysql", Source: "Host", Database: "old", User: "u", Port: 3306, Secret: "kept" };
  assert.deepEqual(connection(saved, ["shop", "app", "3307", ""], mint), {
    ...saved,
    Database: "shop",
    User: "app",
    Port: 3307,
  });
  assert.equal(connection(saved, ["shop", "app", "3307", "typed"], mint).Secret, "new");
  assert.equal(connection({ ...saved, Secret: "" }, ["shop", "app", "3307", "typed"], mint).Secret, "new");
  assert.equal(connection({ ...saved, Secret: "ddev" }, ["db", "db", "3307", "typed"], mint).Secret, "new");
  assert.equal(connection({ Engine: "postgres", Source: "Host" }, ["shop", "app", "5432", ""], mint).Secret, "");
  for (const bad of [
    ["", "app", "3306", ""],
    ["shop", "", "3306", ""],
    ["shop", "app", "0", ""],
    ["shop", "app", "x", ""],
  ])
    assert.throws(() => connection(saved, bad, mint), /Enter database, user and port/);
});

test("only the selected SQL runs", () => {
  assert.equal(
    selection({ selected_range: () => ({ start: 0, end: 8 }), value: () => "SELECT 1; DELETE FROM books" }),
    "SELECT 1",
  );
});

test("inspect nested serialized PHP values with UTF-8 byte lengths", () => {
  assert.deepEqual(JSON.parse(inspect('a:1:{s:2:"é";a:1:{i:0;b:1;}}')), { é: { 0: true } });
  assert.equal(inspect("plain"), "plain");
});

test("numbers are told from text by the type each engine names", () => {
  const numbers = [
    ...["INTEGER", "INT", "REAL", "decimal(8,2)", "DOUBLE PRECISION", "UNSIGNED BIG INT", "tinyint(1)"],
    ...["INT2", "INT4", "INT8", "FLOAT4", "FLOAT8", "NUMERIC", "MONEY", "OID"],
    ...["TINYINT", "UNSIGNED INT", "UNSIGNED BIGINT", "MEDIUMINT", "DECIMAL", "DOUBLE", "FLOAT", "YEAR"],
  ];
  for (const type of numbers) assert.equal(numeric(type), true, type);
  const other = [
    ...["", null, undefined, "TEXT", "VARCHAR(20)", "BLOB", "DATETIME", "BOOLEAN", "BOOL", "BIT", "JSON"],
    ...["_INT4", "INT4RANGE", "INTERVAL", "POINT", "TIMESTAMPTZ", "UUID", "ENUM", "PRINT", "DECIMALS"],
  ];
  for (const type of other) assert.equal(numeric(type), false, String(type));
});

test("a cell draws the first line of its value, cut short", () => {
  assert.equal(cellText(null), "NULL");
  assert.equal(cellText(""), "");
  assert.equal(cellText("plain"), "plain");
  assert.equal(cellText("first\nsecond"), "first…");
  assert.equal(cellText("first\r\nsecond"), "first…");
  assert.equal(cellText("x".repeat(500)), "x".repeat(120) + "…");
  assert.equal(cellText("x".repeat(120)), "x".repeat(120));
});

test("a column fits its heading and its page, between a minimum and a cap", () => {
  const rows = [
    ["1", "Paper Moon", null, "x".repeat(400), "a\n" + "y".repeat(400)],
    ["20", "The Last Station", null, "", "b"],
  ];
  const [id, title, empty, long, lines] = columnWidths(["id", "title", "n", "body", "notes"], rows, [
    "integer",
    "text",
    "",
    "text",
    "text",
  ]);
  assert.equal(id, columnWidths(["id"], [], ["integer"])[0], "a short value leaves the heading's width");
  assert.ok(empty > COLUMN.min && empty < 60, "NULL is drawn, and fits: " + empty);
  assert.equal(long, COLUMN.max);
  assert.ok(id < 80 && id >= COLUMN.min, "id " + id);
  assert.ok(title > id && title < COLUMN.max, "title " + title);
  assert.ok(lines < 80, "only the first line counts: " + lines);
  // A long name or type widens the column by itself, and so does the key's mark.
  const named = columnWidths(["is_administrator_account", "n", "n", "id"], [["0", "0", "0", "0"]], [
    "",
    "timestamp with time zone",
    "",
    "integer",
  ]);
  assert.ok(named[0] > 150 && named[1] > 100 && named[2] === COLUMN.min, String(named));
  assert.ok(columnWidths(["id"], [], ["integer"], ["id"])[0] > columnWidths(["id"], [], ["integer"])[0]);
  // A wider value in a later row still counts, and no row is needed.
  assert.ok(columnWidths(["a"], [["x"], ["x".repeat(20)]])[0] > columnWidths(["a"], [["x"]])[0]);
  assert.deepEqual(columnWidths([], [[]]), []);
});

test("the paging says which rows are shown and how many there are", () => {
  assert.equal(rangeText(0, 100, true), "1–100");
  assert.equal(rangeText(0, 100, true, null), "1–100");
  assert.equal(rangeText(0, 100, true, 2340), "1–100 of 2,340");
  assert.equal(rangeText(23, 40, false), "2,301–2,340 of 2,340");
  assert.equal(rangeText(12, 100, true, 1234567), "1,201–1,300 of 1,234,567");
  assert.equal(rangeText(1, 100, true, 401, true), "101–200 · last count 401");
  assert.equal(rangeText(1, 20, false, 401, true), "101–120 of 120");
  assert.equal(rangeText(0, 7, false), "1–7 of 7");
  // The last page knows the total itself: a count taken before rows were deleted is not shown.
  assert.equal(rangeText(1, 30, false, 500), "101–130 of 130");
  // More rows follow than the count says: it is stale, and left out.
  assert.equal(rangeText(1, 100, true, 200), "101–200");
  assert.equal(rangeText(1, 100, true, 201), "101–200 of 201");
  assert.equal(rangeText(0, 0, false), "No rows");
  assert.equal(rangeText(2, 0, false, 250), "No more rows");
});

test("the panel is found in a layout, and the pane's copies are not taken for it", () => {
  const panel = { id: "database", hidden: true, content: { mod: "database-explorer" } };
  const stack = { id: "panel-body", type: "stack", children: [{ id: "files", content: { mod: "file-explorer" } }, panel] };
  const root = { id: "root", children: [{ id: "work" }, { id: "panel", hidden: true, children: [stack] }] };
  assert.deepEqual(
    panelPath(root).map((n) => n.id),
    ["root", "panel", "panel-body", "database"],
  );
  assert.equal(panelPath({ id: "root", children: [{ content: { mod: "database-explorer", props: { tab: "t" } } }] }), null);
  assert.equal(panelPath({ id: "root", children: [{ content: { tab: "active" } }] }), null);
  assert.equal(panelPath(null), null);
  for (const props of [{}, { bare: true }, { bare: false }]) {
    const custom = { content: { mod: "database-explorer", props } };
    assert.deepEqual(panelPath(custom), [custom]);
  }
  for (const props of [{ menu: {} }, { overlay: "o1" }, { confirm: {} }, { tab: "t", bare: true }])
    assert.equal(panelPath({ content: { mod: "database-explorer", props } }), null);
});

const sqlite = { Engine: "sqlite", Database: "/data/catalog.sqlite", Source: "File" };
const server = { Source: "Host", Port: 3306, Engine: "mysql", Database: "shop", User: "app", Secret: "space-1" };

test("a session keeps the tabs and their SQL, and nothing a request answered", () => {
  const live = [
    {
      Conn: sqlite,
      Schema: "main",
      Table: "books",
      mode: "structure",
      Sort: -2,
      Filter: "moon",
      title: "books",
      // What a live tab also holds, and must never be written.
      Page: 4,
      grid: { Columns: ["id"], Rows: [["1"]] },
      at: { row: 0, col: 0 },
      total: { Filter: "", n: 20 },
      error: "no such table",
      message: "20 rows",
    },
    {
      Conn: server,
      title: "Query 2",
      SQL: "DELETE FROM books WHERE id = 1",
      mode: "run",
      pending: { Write: "DELETE", Token: "secret-token", sql: "DELETE FROM books WHERE id = 1" },
      grid: { Columns: ["title"], Rows: [["Paper Moon"]] },
    },
  ];
  const history = [{ Conn: server, SQL: "SELECT 1", Rows: [["1"]] }];
  const kept = sessionOf(live, 1, 2, history);
  assert.deepEqual(kept, {
    v: 1,
    tabs: [
      { Conn: sqlite, Schema: "main", Table: "books", mode: "structure", Sort: -2, Filter: "moon" },
      { Conn: server, title: "Query 2", SQL: "DELETE FROM books WHERE id = 1" },
    ],
    current: 1,
    count: 2,
    history: [{ Conn: server, SQL: "SELECT 1" }],
  });
  const stored = JSON.stringify(kept);
  for (const leak of ["Paper Moon", "secret-token", "pending", "grid", "Rows", "no such table", "Page"])
    assert.ok(!stored.includes(leak), leak);
  // What comes back is what was kept, and a connection reads the same as the panel's own.
  assert.deepEqual(sessionFrom(stored), kept);
  assert.equal(JSON.stringify(sessionFrom(stored).tabs[1].Conn), JSON.stringify(server));
});

test("a connection keeps only its own fields, and never a password", () => {
  const typed = { ...server, Password: "hunter2", password: "hunter2", extra: { deep: true } };
  const [tab] = sessionOf([{ Conn: typed, title: "Query 1", SQL: "" }], 0, 1, []).tabs;
  assert.deepEqual(tab.Conn, server);
  for (const bad of [
    null,
    "mysql",
    [],
    { ...server, Engine: "oracle" },
    { ...server, Port: "3306" },
    { ...server, Port: 70000 },
    { ...server, Database: "" },
    { ...server, Secret: 7 },
    { Engine: "sqlite" },
  ])
    assert.deepEqual(sessionOf([{ Conn: bad, title: "Query 1", SQL: "SELECT 1" }], 0, 1, []).tabs, [], JSON.stringify(bad));
});

test("SQL over the cap is left out and its tab is kept, and the history is capped", () => {
  const long = "x".repeat(SESSION.sql + 1);
  const most = "y".repeat(SESSION.sql);
  const kept = sessionOf(
    [
      { Conn: sqlite, title: "Query 1", SQL: long },
      { Conn: sqlite, title: "Query 2", SQL: most },
      { Conn: sqlite, Table: "books", Filter: "f".repeat(SESSION.filter + 1), Sort: 1.5, mode: "run" },
    ],
    2,
    2,
    [{ Conn: sqlite, SQL: long }, ...Array.from({ length: 30 }, (_, i) => ({ Conn: sqlite, SQL: "SELECT " + i }))],
  );
  assert.deepEqual(
    kept.tabs.map((t) => t.SQL?.length),
    [0, SESSION.sql, undefined],
  );
  assert.deepEqual(kept.tabs[2], { Conn: sqlite, Table: "books", mode: "data", Sort: 0, Filter: "" });
  assert.equal(kept.history.length, SESSION.history);
  assert.equal(kept.history[0].SQL, "SELECT 0");
  assert.equal(kept.history.at(-1).SQL, "SELECT 19");
});

test("all the SQL together has a cap: the shown tab's goes first, the history's last", () => {
  const big = (c) => c.repeat(60 * 1024);
  const tabs = ["a", "b", "c", "d", "e"].map((c, i) => ({ Conn: sqlite, title: "Query " + (i + 1), SQL: big(c) }));
  const kept = sessionOf(tabs, 4, 5, [{ Conn: sqlite, SQL: big("h") }, { Conn: sqlite, SQL: "SELECT 1" }]);
  assert.deepEqual(
    kept.tabs.map((t) => t.SQL[0] ?? ""),
    ["a", "b", "", "", "e"],
  );
  assert.equal(kept.tabs.length, 5);
  // What is left of the room goes to the queries that fit.
  assert.deepEqual(
    kept.history.map((h) => h.SQL),
    ["SELECT 1"],
  );
  assert.deepEqual(sessionFrom(JSON.stringify(kept)), kept);
});

test("the stored session stays under Herdr's 1 MiB a value, whatever the text", () => {
  // As Herdr measures it: the value, a string, encoded as JSON.
  const stored = (kept) => Buffer.byteLength(JSON.stringify(JSON.stringify(kept)));
  for (const c of ['"', "\\", "\n", "\u0001", "é", "漢", "😀", "x"]) {
    const sql = c.repeat(Math.floor(SESSION.sql / c.length));
    const conn = { Engine: "sqlite", Database: "/" + "漢".repeat(1023), Source: "é".repeat(256) };
    const tabs = [
      ...Array.from({ length: 6 }, (_, i) => ({ Conn: conn, title: "Query " + i, SQL: sql })),
      ...Array.from({ length: 6 }, () => ({ Conn: conn, Schema: "漢".repeat(512), Table: "漢".repeat(512), Filter: "漢".repeat(1024) })),
    ];
    const history = Array.from({ length: 30 }, () => ({ Conn: conn, SQL: sql }));
    const kept = sessionOf(tabs, 0, 6, history);
    assert.equal(kept.tabs.length, SESSION.tabs);
    assert.ok(stored(kept) < 1024 * 1024, JSON.stringify(c) + " " + stored(kept));
  }
});

test("over the tab cap the oldest tabs go, never the shown one", () => {
  const tabs = Array.from({ length: SESSION.tabs + 3 }, (_, i) => ({ Conn: sqlite, title: "Query " + (i + 1), SQL: "" }));
  const kept = sessionOf(tabs, 1, tabs.length, []);
  assert.equal(kept.tabs.length, SESSION.tabs);
  assert.equal(kept.tabs[kept.current].title, "Query 2");
  assert.equal(kept.tabs[0].title, "Query 2");
  assert.equal(kept.tabs.at(-1).title, "Query " + tabs.length);
  // No tab shown: the newest stay.
  assert.equal(sessionOf(tabs, -1, 0, []).tabs[0].title, "Query 4");
});

test("stored text that is not a session of this version is an empty pane", () => {
  const empty = { v: 1, tabs: [], current: -1, count: 0, history: [] };
  const good = JSON.stringify(sessionOf([{ Conn: sqlite, title: "Query 1", SQL: "SELECT 1" }], 0, 1, []));
  for (const stored of [
    null,
    undefined,
    "",
    "{",
    "null",
    "7",
    '"tabs"',
    "[]",
    "{}",
    good.replace('"v":1', '"v":2'),
    good.replace('"v":1', '"v":"1"'),
    '{"v":1,"tabs":{"0":{}}}',
    '{"v":1,"tabs":"all"}',
  ])
    assert.deepEqual(sessionFrom(stored), empty, String(stored));
  // What is damaged inside a session is dropped by itself.
  const mixed = sessionFrom(
    JSON.stringify({
      v: 1,
      tabs: [null, 7, "x", [], {}, { Conn: sqlite }, { Conn: sqlite, Table: 9 }, { Conn: sqlite, Table: "books", Schema: 3 }, { Conn: sqlite, Table: "books" }],
      current: "last",
      count: -4,
      history: [null, { Conn: sqlite }, { Conn: sqlite, SQL: 5 }, { Conn: sqlite, SQL: "" }, { SQL: "SELECT 1" }, { Conn: sqlite, SQL: "SELECT 2" }],
    }),
  );
  assert.deepEqual(mixed, {
    v: 1,
    tabs: [
      { Conn: sqlite, title: "Query", SQL: "" },
      { Conn: sqlite, Table: "books", mode: "data", Sort: 0, Filter: "" },
    ],
    current: -1,
    count: 0,
    history: [{ Conn: sqlite, SQL: "SELECT 2" }],
  });
  assert.deepEqual(sessionFrom('{"v":1,"tabs":[],"history":"none","current":{}}'), empty);
});

test("clipboard export preserves null and escapes quotes", () => {
  const grid = { Columns: ["x", "y"], Rows: [[null, 'a"b']] };
  assert.deepEqual(JSON.parse(exportPage(grid, true)).rows, grid.Rows);
  assert.equal(exportPage(grid, false), '"x","y"\r\n,"a""b"');
});

test("a connection reads as its database, its engine by name and its port or file", () => {
  assert.deepEqual(describe({ Engine: "sqlite", Database: "/work/data/catalog.sqlite", Source: "File" }), {
    name: "catalog.sqlite",
    engine: "SQLite",
    where: "",
    from: "",
    full: "SQLite · /work/data/catalog.sqlite",
  });
  assert.equal(describe({ Engine: "sqlite", Database: "C:\\work\\catalog.db", Source: "File" }).name, "catalog.db");
  const saved = describe({ Engine: "mariadb", Source: "Host", Port: 3306, Database: "shop", User: "app", Secret: "s-1" });
  assert.deepEqual(saved, {
    name: "shop",
    engine: "MariaDB",
    where: ":3306",
    from: "",
    full: "MariaDB · shop · 127.0.0.1:3306 · user app",
  });
  const ddev = describe({ Engine: "mysql", Source: "DDEV", Port: 32768, Database: "db", User: "db", Secret: "ddev" });
  assert.deepEqual([ddev.name, ddev.engine, ddev.where, ddev.from], ["db", "MySQL", ":32768", "DDEV"]);
  assert.equal(ddev.full, "MySQL · db · 127.0.0.1:32768 · user db · DDEV");
  // A Compose service has no database until the form names one: it is called by its service.
  const compose = describe({ Engine: "postgres", Source: "/api-db-1", Port: 5400, Database: "", User: "", Secret: "" });
  assert.deepEqual([compose.name, compose.engine, compose.where, compose.from], ["api-db-1", "PostgreSQL", ":5400", ""]);
  assert.equal(compose.full, "PostgreSQL · no database yet · 127.0.0.1:5400 · api-db-1");
  // Never a password or a keyring entry's name.
  assert.ok(!saved.full.includes("s-1"));
});

test("the panel marks the table the pane of the Herdr tab looked at shows, on that connection", () => {
  const conn = { Engine: "sqlite", Database: "/work/catalog.sqlite", Source: "File" };
  const shown = { space: "s1", tab: "t1", Conn: { ...conn }, Schema: "main", Table: "books" };
  const at = { space: "s1", tab: "t1", conn, pane: true };
  assert.deepEqual(shownTable(shown, at), ["main", "books"]);
  assert.deepEqual(shownTable({ ...shown, Schema: undefined }, at), ["", "books"]);
  // A query tab, an empty pane, or nothing said at all.
  assert.equal(shownTable({ space: "s1", tab: "t1", Conn: conn }, at), null);
  assert.equal(shownTable({ space: "s1", tab: "t1" }, at), null);
  assert.equal(shownTable(null, at), null);
  // Another Herdr tab or space is looked at, the pane is gone, or no connection is open.
  assert.equal(shownTable(shown, { ...at, tab: "t2" }), null);
  assert.equal(shownTable(shown, { ...at, space: "s2" }), null);
  assert.equal(shownTable(shown, { ...at, pane: false }), null);
  assert.equal(shownTable(shown, { ...at, conn: null }), null);
  // Another connection, though its table has the same name.
  assert.equal(shownTable(shown, { ...at, conn: { ...conn, Database: "/work/other.sqlite" } }), null);
});

// A path as it is compared: forward slashes, none at the end. Docker prints "<no value>"
// for a label a container does not have.
const slashed = (s) => (s && s !== "<no value>" ? s.replace(/\\/g, "/").replace(/\/+$/, "") : "");
const under = (p, dir) => p === dir || p.startsWith(dir + "/");
// How far below a space's folder a project may be, as the sidebar looks for its containers.
const DEPTH = 3;

// A folder too wide to stand for one project: the root, a folder just under it (/srv, a
// Windows drive), a disk (/Volumes/Disk, /mnt/disk, /media/me/Disk), or a home folder or one
// holding it. A space at home has no project. A project two levels down (/opt/shop) is one.
function tooWide(folder, home, mounts) {
  const parts = folder.split("/").filter(Boolean);
  const disk =
    (["Volumes", "media"].includes(parts[0]) && parts.length <= (parts[0] === "media" ? 3 : 2)) ||
    (parts[0] === "mnt" && parts.length === 2 && (!mounts || mounts.has(folder))) ||
    (parts[0] === "run" && parts[1] === "media" && parts.length <= 4);
  return parts.length < 2 || disk || (Boolean(home) && under(home, folder));
}

// Whether a project in `dir` is the one a space in `folder` works on: the project is the
// folder or a few levels under it, or the folder is somewhere inside the project.
function near(dir, folder, home, mounts) {
  if (!dir || !folder || tooWide(folder, home, mounts)) return false;
  const below = under(dir, folder) && dir.slice(folder.length).split("/").filter(Boolean).length <= DEPTH;
  return below || (under(folder, dir) && !tooWide(dir, home, mounts));
}

// Where a space is now: the folders its terminals are in, not the one it was made in, which
// stays behind when its terminals move. `panes` is Herdr's panes(). Only a space without a
// terminal's folder falls back to its own.
export function spaceFolders(space, panes) {
  const tabs = new Set((space?.tabs ?? []).map((t) => t.id));
  const at = panes.filter((p) => p.terminal && p.cwd && tabs.has(p.tab)).map((p) => slashed(p.cwd));
  return [...new Set(at.length ? at : [slashed(space?.folder)])].filter(Boolean);
}

// The published database ports of the containers that belong to the project in one of
// `folders`. `rows`: a container's DDEV root, Compose working directory, name, the host
// ports of 3306 and 5432 and its image, which tells MariaDB from MySQL on the same port.
// `home`: the home folder, never a project. A folder that holds many projects has none.
const MANY = 4;
export function connections(folders, rows, home = "", mounts = null) {
  const at = [].concat(folders).map(slashed).filter(Boolean);
  const h = slashed(home);
  const found = [];
  for (const [root, project, name, mysql, pg, image] of rows) {
    const ddev = at.some((f) => near(slashed(root), f, h, mounts));
    // A DDEV container's Compose folder is its project's .ddev: only its root counts.
    if (!ddev && (slashed(root) || !at.some((f) => near(slashed(project), f, h, mounts)))) continue;
    for (const [port, engine] of [
      [mysql, /mariadb/i.test(image || "") ? "mariadb" : "mysql"],
      [pg, "postgres"],
    ]) {
      if (!Number(port)) continue;
      found.push({
        Source: ddev ? "DDEV" : name,
        Port: Number(port),
        Engine: engine,
        Database: ddev ? "db" : "",
        User: ddev ? "db" : "",
        Secret: ddev ? "ddev" : "",
      });
    }
  }
  return found.length > MANY ? [] : found;
}

// The keyring entry a connection owns. DDEV's fixed login and a connection without a password have none.
export function secretOf(c) {
  return c?.Secret && c.Secret !== "ddev" ? c.Secret : "";
}

// The noted keyring entries (`{ space, entry, pending }`) that no saved connection of their space
// owns after a save, replacement or removal. `savedOf(space)` is that space's list.
export function unclaimed(notes, savedOf) {
  return notes.filter((n) => !savedOf(n.space).some((c) => secretOf(c) === n.entry));
}

// The connection the form describes, from `base` and its fields. A typed password goes to a
// new entry so a discarded edit cannot overwrite the saved password. An empty field keeps what is there.
export function connection(base, [Database, User, port, password], mint) {
  const Port = Number(port);
  if (!Database || !User || !Number.isInteger(Port) || Port < 1 || Port > 65535)
    throw Error("Enter database, user and port");
  return { ...base, Database, User, Port, Secret: password ? mint() : base.Secret || "" };
}

// The engines as they are called. The values stay sqlite, mysql, mariadb and postgres.
export const ENGINE = { sqlite: "SQLite", mysql: "MySQL", mariadb: "MariaDB", postgres: "PostgreSQL" };

// How a connection reads: `name` is what it is called in a list (the database, a SQLite
// file's name, or where a service without a database yet came from), `engine` its engine as
// it is called, `where` the port or the file's folder, `from` who found it (DDEV, a Compose
// service) and `full` all of it in one line, for a tooltip and a write's review.
export function describe(c) {
  const engine = ENGINE[c.Engine] ?? c.Engine;
  if (c.Engine === "sqlite") {
    const cut = Math.max(c.Database.lastIndexOf("/"), c.Database.lastIndexOf("\\"));
    return { name: c.Database.slice(cut + 1), engine, where: "", from: "", full: engine + " · " + c.Database };
  }
  // Docker names a container with a slash before it.
  const from = c.Source && c.Source !== "Host" ? c.Source.replace(/^\//, "") : "";
  const where = ":" + c.Port;
  return {
    name: c.Database || from || engine,
    engine,
    where,
    from: c.Database ? from : "",
    full: [engine, c.Database || "no database yet", "127.0.0.1" + where, c.User && "user " + c.User, from]
      .filter(Boolean)
      .join(" · "),
  };
}

// The table the Database pane of the focused Herdr tab shows, as [schema, table], when it is
// one of `conn`: what the panel marks in its list. `shown` is what that pane left in shared
// `database.shown`: { space, tab, Conn, Schema, Table }, a connection descriptor and a
// table's name, never SQL or a password. `pane`: whether that tab still has a Database pane.
export function shownTable(shown, { space, tab, conn, pane }) {
  if (!shown?.Table || !conn || !pane || shown.space !== space || shown.tab !== tab) return null;
  return JSON.stringify(shown.Conn) === JSON.stringify(conn) ? [shown.Schema ?? "", shown.Table] : null;
}

export function selection(editor) {
  const { start, end } = editor.selected_range();
  return (start === end ? editor.value() : editor.value().slice(start, end)).trim();
}

// Whether a database type holds numbers, as a driver names it (INT4, UNSIGNED BIGINT) or as
// a SQLite table declares it (decimal(8,2)). Arrays, ranges, bits and booleans do not.
const NUMBERS =
  /\b(?:INT|INTEGER|TINYINT|SMALLINT|MEDIUMINT|BIGINT|INT2|INT4|INT8|SERIAL|SMALLSERIAL|BIGSERIAL|FLOAT|FLOAT4|FLOAT8|DOUBLE|REAL|DEC|DECIMAL|NUMERIC|NUMBER|MONEY|YEAR|OID)\b/i;
export function numeric(type) {
  return NUMBERS.test(type || "");
}

// What a cell draws of a value: its first line, as far as the widest column shows it.
const CELL = 120;
export function cellText(value) {
  if (value == null) return "NULL";
  const head = value.slice(0, CELL);
  const end = head.search(/[\r\n]/);
  const line = end < 0 ? head : head.slice(0, end);
  return line.length < value.length ? line + "…" : line;
}

// About how wide a text draws, from its characters: the interface font is not measured.
// A share of the font size for each ASCII character, 0.6 for other letters, 1 for wide scripts.
const EM = Array.from({ length: 128 }, (_, code) => {
  const c = String.fromCharCode(code);
  if (/[iljI.,:;'|! ]/.test(c)) return 0.3;
  if (/[ftr()[\]\-/"]/.test(c)) return 0.4;
  if (/[mwMW@%]/.test(c)) return 0.9;
  return /[A-Z0-9_#$&+<=>?~]/.test(c) ? 0.68 : 0.58;
});
function span(text, size) {
  let em = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    em += code < 128 ? EM[code] : code > 0x2e7f ? 1 : 0.6;
  }
  return em * size;
}

// A column is as wide as its heading and the widest value of the page need, between a
// minimum that keeps a flag readable and a cap that keeps one long text from taking the
// pane. `keys`: the primary key columns, whose headings carry a mark.
export const COLUMN = { min: 44, max: 320, pad: 16, text: 13, small: 10.5 };
export function columnWidths(columns, rows, types = [], keys = []) {
  return columns.map((name, j) => {
    // The heading: the name with room for the sort arrow, over its type.
    let width = Math.max(
      span(name, COLUMN.text) + 14,
      span((keys.includes(name) ? "PK " : "") + (types[j] || ""), COLUMN.small),
    );
    for (const row of rows) {
      if (width >= COLUMN.max) break;
      width = Math.max(width, span(cellText(row[j]), COLUMN.text));
    }
    return Math.min(COLUMN.max, Math.max(COLUMN.min, Math.ceil(width + COLUMN.pad)));
  });
}

// 2340 as 2,340.
function grouped(n) {
  return String(n).replace(/\B(?=(\d{3})+$)/g, ",");
}

// Where a page of a table is: "101–200 of 2,340". `total` is the count once it has come,
// else null. The last page says the total itself, and a count that the page contradicts
// (rows were added since) is left out.
export function rangeText(page, rows, more, total = null, cached = false) {
  const first = page * 100;
  if (!rows) return page ? "No more rows" : "No rows";
  const last = first + rows;
  const known = more ? (total > last ? total : null) : last;
  const range = grouped(first + 1) + "–" + grouped(last);
  if (known == null) return range;
  return range + (more && cached ? " · last count " : " of ") + grouped(known);
}

export function exportPage(grid, json) {
  const data = [grid.Columns, ...grid.Rows];
  if (json) return JSON.stringify({ columns: grid.Columns, rows: grid.Rows }, null, 2);
  return data
    .map((row) =>
      row
        .map((v) => {
          if (v == null) return "";
          const safe = /^[=+@\-\t\r]/.test(v) ? "'" + v : v;
          return '"' + safe.replace(/"/g, '""') + '"';
        })
        .join(","),
    )
    .join("\r\n");
}

// Decode data only. Never instantiate PHP classes or evaluate embedded content.
export function inspect(value) {
  if (value == null) return "NULL";
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {}
  let i = 0;
  function take(s) {
    if (!value.startsWith(s, i)) throw Error();
    i += s.length;
  }
  function number(end) {
    const j = value.indexOf(end, i);
    if (j <= i) throw Error();
    const n = Number(value.slice(i, j));
    if (!Number.isFinite(n)) throw Error();
    i = j + 1;
    return n;
  }
  function parse(depth) {
    if (depth > 32) throw Error();
    const type = value[i++];
    if (type === "N") {
      take(";");
      return null;
    }
    take(":");
    if (type === "b") return !!number(";");
    if (type === "i" || type === "d") return number(";");
    const count = number(":");
    if (type === "s") {
      take('"');
      const start = i;
      for (let bytes = 0; bytes < count; ) {
        const c = value.codePointAt(i);
        if (c == null) throw Error();
        bytes += c < 128 ? 1 : c < 2048 ? 2 : c < 65536 ? 3 : 4;
        i += c < 65536 ? 1 : 2;
      }
      const s = value.slice(start, i);
      take('";');
      return s;
    }
    if (type !== "a") throw Error();
    take("{");
    const a = Object.create(null);
    for (let j = 0; j < count; j++) a[parse(depth + 1)] = parse(depth + 1);
    take("}");
    return a;
  }
  try {
    const decoded = parse(0);
    if (i === value.length) return JSON.stringify(decoded, null, 2);
  } catch {}
  return value;
}

// The way to this mod's panel in a layout: every node from the root down to the block that
// shows the mod with no props or only the optional bare flag.
export function panelPath(node, mod = "database-explorer") {
  if (node?.content?.mod === mod && Object.keys(node.content.props ?? {}).every((key) => key === "bare"))
    return [node];
  for (const child of node?.children ?? []) {
    const path = panelPath(child, mod);
    if (path) return [node, ...path];
  }
  return null;
}

// What a pane keeps between restarts, in its own localStorage: which tabs are open, a table
// tab's view, sort and filter, a query tab's text, and the last successful queries. Never a
// result, a cell's value, a pending write or a password: a connection names only its keyring
// entry. `sql` is the longest text kept, in UTF-16 units: a longer one is left out, its tab
// is kept. `total` is all the SQL kept together, counted as it is written (cost()): Herdr
// refuses a stored value over 1 MiB, and at three bytes a unit the session stays well under
// it. `tabs` is how many come back.
export const SESSION = {
  version: 1,
  tabs: 12,
  sql: 64 * 1024,
  total: 200 * 1024,
  history: 20,
  filter: 1024,
  name: 512,
};
const ENGINES = ["sqlite", "mysql", "mariadb", "postgres"];
const MODES = ["data", "structure", "indexes", "relations"];
const TEXTS = { Engine: 16, Database: 1024, Source: 256, User: 256, Secret: 256 };

const text = (v, max) => (typeof v === "string" && v.length <= max ? v : null);
// What a text takes of the total: its length escaped twice, in the session and in the store.
const cost = (sql) => JSON.stringify(JSON.stringify(sql)).length;

// A connection descriptor with only its own fields, in the order it had them: the pane tells
// connections apart by their JSON. One with a field of another kind is no connection.
function descriptor(c) {
  if (!c || typeof c !== "object" || Array.isArray(c)) return null;
  const out = {};
  for (const [k, v] of Object.entries(c)) {
    if (k === "Port") {
      if (!Number.isInteger(v) || v < 0 || v > 65535) return null;
    } else if (!Object.hasOwn(TEXTS, k)) continue;
    else if (text(v, TEXTS[k]) == null) return null;
    out[k] = v;
  }
  return ENGINES.includes(out.Engine) && out.Database ? out : null;
}

// One tab as it is kept, or null: a table with its view, or a query with its text.
function keptTab(t) {
  const Conn = descriptor(t?.Conn);
  if (!Conn) return null;
  if (t.Table == null) {
    return { Conn, title: text(t.title, 40) || "Query", SQL: text(t.SQL, SESSION.sql) ?? "" };
  }
  if (!text(t.Table, SESSION.name) || (t.Schema != null && text(t.Schema, SESSION.name) == null)) return null;
  return {
    Conn,
    ...(t.Schema == null ? {} : { Schema: t.Schema }),
    Table: t.Table,
    mode: MODES.includes(t.mode) ? t.mode : "data",
    Sort: Number.isInteger(t.Sort) && Math.abs(t.Sort) <= 4096 ? t.Sort : 0,
    Filter: text(t.Filter, SESSION.filter) ?? "",
  };
}

// The session of a pane, from its tabs ({ Conn, Schema, Table, mode, Sort, Filter } or
// { Conn, title, SQL }), the index of the shown one, the query counter and the history
// ({ Conn, SQL }, newest first). Over the cap, the oldest tabs go, never the shown one.
// SQL takes of the total in this order: the shown tab's, the other tabs', then the history's.
// A tab whose text no longer fits is kept without it, a query of the history is left out.
export function sessionOf(tabs, current, count, history) {
  const list = [];
  (Array.isArray(tabs) ? tabs : []).forEach((t, i) => {
    const tab = keptTab(t);
    if (tab) list.push({ tab, shown: i === current });
  });
  while (list.length > SESSION.tabs) list.splice(list.findIndex((x) => !x.shown), 1);
  let room = SESSION.total;
  const fits = (sql) => {
    const takes = cost(sql);
    if (takes > room) return false;
    room -= takes;
    return true;
  };
  for (const { tab } of [...list.filter((x) => x.shown), ...list.filter((x) => !x.shown)])
    if (tab.SQL && !fits(tab.SQL)) tab.SQL = "";
  const queries = [];
  for (const h of Array.isArray(history) ? history : []) {
    if (queries.length === SESSION.history) break;
    const Conn = descriptor(h?.Conn);
    if (Conn && h.SQL && text(h.SQL, SESSION.sql) && fits(h.SQL)) queries.push({ Conn, SQL: h.SQL });
  }
  return {
    v: SESSION.version,
    tabs: list.map((x) => x.tab),
    current: list.findIndex((x) => x.shown),
    count: Number.isInteger(count) && count >= 0 && count < 1e6 ? count : 0,
    history: queries,
  };
}

// The session a stored text holds, through the same checks as one being kept. Text that is
// not a session of this version (damaged, or written by another one) is an empty pane.
export function sessionFrom(stored) {
  try {
    const s = JSON.parse(stored ?? "null");
    if (s && typeof s === "object" && s.v === SESSION.version && Array.isArray(s.tabs))
      return sessionOf(s.tabs, s.current, s.count, s.history);
  } catch {}
  return sessionOf([], -1, 0, []);
}

import { div, svg } from "gpui-kit";
import { EditorState, Editor, InputState, h_flex, v_flex, ScrollHandle, Scrollbar } from "gpui-base";
import { focused, shared, setShared, theme, window as app } from "herdr";
import { alias, MASK, privateCell, privateConnection, privateType } from "./privacy.js";
import { cancel, request } from "./client.js";
import {
  cellText,
  columnWidths,
  describe,
  exportPage,
  inspect,
  numeric,
  rangeText,
  selection,
  sessionFrom,
  sessionOf,
} from "./model.js";
import { CHROME, ICON, bar, button, code, empty, field, icon, mono, segmented, tint, working } from "./ui.js";

const ROW = 27;
const BAR = 12;
// Where the pane's session is, in its own localStorage: a pane's props are its Herdr tab
// and space, so each pane has a store of its own and finds it again after a restart.
const STORE = "session";
// How long after a key the SQL being typed is written. A quit does not wait for a write
// made while it closes the pane (main.js, close()), so this is what a quit can lose.
const KEEP_AFTER = 500;
// A table tab's views, as the helper calls them and as they are written.
const MODES = ["Data", "Structure", "Indexes", "Relations"].map((name) => [name.toLowerCase(), name]);
// The most of a query a tooltip of the history holds.
const TIP = 600;

// A grid, as the request it answers asked for it: the mode, page, sort and filter it is
// drawn by until the next answer, each column's width, type and whether it holds numbers.
function answer(r, mode, page, sort, filter) {
  const Rows = r.Rows || [];
  const types = r.Columns.map((_, j) => (r.Types?.[j] || "").toLowerCase());
  const keys = (mode === "data" && r.Keys) || [];
  return {
    ...r,
    Rows,
    mode,
    page,
    sort,
    filter,
    types,
    keys,
    // What each cell draws, worked out once: a draw only places it.
    texts: Rows.map((row) => row.map(cellText)),
    widths: columnWidths(r.Columns, Rows, types, keys),
    right: types.map(numeric),
  };
}

export class Viewer {
  // Made in init: the stored session is read here, and never after an await.
  constructor(props, cx) {
    this.props = props;
    this.tabs = [];
    this.count = 0;
    this.serial = 0;
    this.history = [];
    // The grid's keyboard, which a click on a cell gives it.
    this.keys = cx.focus_handle();
    const kept = sessionFrom(localStorage.getItem(STORE));
    this.count = kept.count;
    this.history = kept.history;
    // The tabs come back as they were left, and ask nothing: a table tab loads the first
    // time it is shown (draw()), a query tab only when its text changes or a button is pressed.
    for (const t of kept.tabs) this.make(t).resumed = Boolean(t.Table);
    this.current = this.tabs[kept.current] ?? this.tabs.at(-1);
    this.kept = this.session();
  }

  // A tab and the states it keeps. Nothing is asked of the database here.
  make({ Conn, Schema, Table, title, SQL = "", mode, Sort = 0, Filter = "" }) {
    const tab = {
      key: JSON.stringify([Conn, Schema, Table]),
      n: ++this.serial,
      Conn,
      Schema,
      Table,
      Page: 0,
      Sort,
      Filter,
      mode: Table ? mode || "data" : "run",
      title: Table || title || "Query " + ++this.count,
      // The rows scroll down by themselves, and across together with their header.
      scroll: ScrollHandle.new(),
      across: ScrollHandle.new(),
      filter: InputState.new({ placeholder: "Filter rows…", value: Filter }),
      typed: InputState.new({ placeholder: "Type table name" }),
    };
    // Enter in the filter field is the Filter button. The field of a write's review has no
    // such handler: Enter there never executes.
    tab.filter.on("submit", (_, cx) => {
      if (!tab.task && tab === this.current && tab.mode === "data") this.refilter(tab, cx);
      cx.notify();
    });
    this.tabs.push(tab);
    if (Table) return tab;
    tab.editor = EditorState.new({ language: "sql", value: SQL, soft_wrap: true, ...code() });
    // Whether the SQL has the keyboard: the Run key acts only then (run()).
    tab.editor.on("focus", () => void (tab.typing = true));
    tab.editor.on("blur", () => void (tab.typing = false));
    tab.editor.on("change", (_, cx) => this.edited(tab, cx));
    return tab;
  }

  // The SQL changed, typed or put there from the history (set_value sends no change
  // event): what was said of the old text goes, and the new one is saved and checked.
  edited(tab, cx) {
    tab.pending = null;
    tab.message = tab.error = "";
    const version = (tab.version = {});
    this.later(cx);
    cx.notify();
    // An edit during Execute must leave its outcome visible even if it finishes
    // before the debounce expires.
    if (tab.task?.action === "apply") return;
    cx.spawn(async (cx) => {
      await cx.sleep(650);
      if (tab.version !== version) return;
      // A request still running: the text is checked when it ends (load()).
      if (tab.task) tab.recheck = version;
      else this.validate(tab, cx);
    });
  }

  open({ Conn, Schema, Table }, cx) {
    if (!Table && shared("names.hidden")) return;
    const key = JSON.stringify([Conn, Schema, Table]);
    const old = Table && this.tabs.find((x) => x.key === key);
    if (this.current) this.current.pending = null;
    this.dirty = true;
    // A tab that came back with the pane and was never shown loads in draw().
    if (old) return void (this.current = old);
    const tab = (this.current = this.make({ Conn, Schema, Table }));
    if (Table) return this.load(tab, cx);
    tab.editor.focus();
  }

  // What is kept between restarts, as text: the tabs and the SQL in them, never what a
  // request answered (sessionOf() in model.js).
  session() {
    return JSON.stringify(
      sessionOf(
        this.tabs.map((t) => ({
          Conn: t.Conn,
          Schema: t.Schema,
          Table: t.Table,
          mode: t.mode,
          Sort: t.Sort,
          Filter: t.Filter,
          title: t.title,
          SQL: t.editor?.value(),
        })),
        this.tabs.indexOf(this.current),
        this.count,
        this.history,
      ),
    );
  }

  // Writes the session when it changed. Called from render() and from close() only, where
  // localStorage is this pane's: after an await it may answer for another copy.
  save() {
    this.dirty = false;
    const text = this.session();
    if (text === this.kept) return;
    try {
      localStorage.setItem(STORE, text);
      this.kept = text;
    } catch (e) {
      console.log("database-explorer: could not keep the open tabs: " + e);
    }
  }

  // Soon: once for a burst of typing. The next draw writes the text.
  later(cx) {
    if (this.keeping) return;
    this.keeping = true;
    cx.timer.after(KEEP_AFTER, (cx) => {
      this.keeping = false;
      this.dirty = true;
      cx.notify();
    });
  }

  active() {
    return (
      focused()?.tab === this.props.tab &&
      focused()?.space === this.props.space &&
      shared("powertools.features")?.database_explorer !== false
    );
  }

  // The check after typing pauses: only the shown tab's text, and only when there is some.
  validate(tab, cx) {
    if (this.active() && tab === this.current && this.tabs.includes(tab) && tab.editor.value().trim())
      this.load(tab, cx, "validate", tab.editor.value(), true);
  }

  load(tab, cx, Action = tab.mode, SQL = "", automatic = false) {
    if (!this.active() || tab.task) return;
    // Includes keyboard Run, delayed validation, preview and write confirmation.
    if (shared("names.hidden") && !MODES.some(([mode]) => mode === Action)) return;
    // The first request of a table tab that came back with the pane.
    const first = tab.resumed;
    tab.resumed = false;
    this.dirty = true;
    if (!automatic) tab.version = {};
    const { Conn, Schema, Table, Page, Sort, Filter, pending, version } = tab;
    const payload = { Conn, Schema, Table, Page, Sort, Filter, Action, SQL };
    if (Action === "apply") {
      if (!pending || pending.sql !== selection(tab.editor)) {
        tab.pending = null;
        tab.message = "";
        tab.error = "Selection changed. Run again to review.";
        return;
      }
      payload.Confirm = pending.Token;
      payload.Typed = tab.typed.value();
    }
    const task = (tab.task = { action: Action });
    const start = Date.now();
    tab.message = tab.error = "";
    tab.pending = null;
    tab.typed.set_value("");
    // The grid on screen stays, dimmed, while the request runs. When it ends the grid is the
    // answer's, or gone: only a validation leaves the one before it.
    let grid = Action === "validate" ? tab.grid : null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await request(payload, task);
        if (!this.tabs.includes(tab) || (version !== tab.version && Action !== "apply")) return;
        if (r.Write && Action === "run" && !shared("names.hidden") && this.active() && this.current === tab)
          tab.pending = { ...r, sql: SQL };
        if (r.Columns) {
          grid = answer(r, Action, Page, Sort, Filter);
          grid.version = version;
        }
        // The last page says how many rows there are. Before it, a count does.
        if (Action === "data" && r.More) this.countRows(tab, cx, Filter, version);
        tab.message =
          (r.Message || (r.Rows?.length || 0) + " rows" + (r.More ? " · limited" : "")) +
          " · " +
          (Date.now() - start) +
          " ms";
        if (r.Write && Action === "validate") tab.message = r.Write + " requires confirmation · " + r.Message;
        if ((Action === "run" && !r.Write) || Action === "apply") {
          this.history = [{ Conn, SQL }, ...this.history].slice(0, 20);
        }
      } catch (e) {
        // An error of a text since changed is dropped, as its answer would be. Not an
        // execution's: its write may have run.
        if (version === tab.version || Action === "apply") tab[e.message === "Cancelled" ? "message" : "error"] = e.message;
        // A kept sort is a column's number, and the table may have other columns by now:
        // without it Data works again.
        if (first && Action === "data" && e.message !== "Cancelled") tab.Sort = 0;
      } finally {
        // A write can affect other tables through triggers, even if its reply was lost.
        if (Action === "apply") for (const other of this.tabs) this.uncount(other);
        this.dirty = true;
        if (grid !== tab.grid) {
          tab.cell?.release();
          tab.cell = tab.at = null;
          // Another page starts at its first row, and other columns at the first of them.
          if (grid && this.tabs.includes(tab)) {
            tab.scroll.scroll_to_item(0);
            if (String(grid.Columns) !== String(tab.grid?.Columns)) tab.across.scroll_to_item(0);
          }
        }
        tab.grid = grid;
        tab.task = null;
        // A pause in typing that came while this ran: check the text it left now. Not after
        // an execution: the check would replace what it says, and its outcome must stay on
        // screen. That text is checked on its next change, and by Run.
        const due = tab.recheck && tab.recheck === tab.version && Action !== "apply";
        tab.recheck = null;
        if (due) this.validate(tab, cx);
        cx.notify();
      }
    });
  }

  // How many rows the table has under a filter, asked apart from the page so that a slow
  // count never holds the rows back. One count a filter: turning pages and sorting keep it,
  // Data and Filter ask again. A count that fails says nothing and is not tried again.
  countRows(tab, cx, Filter, version) {
    if (tab.total?.Filter === Filter || tab.counting?.Filter === Filter) return;
    this.uncount(tab);
    const counting = (tab.counting = { Filter, task: {} });
    const { Conn, Schema, Table } = tab;
    cx.spawn(async (cx) => {
      let n = null;
      try {
        n = (await request({ Conn, Schema, Table, Filter, Action: "count" }, counting.task)).Total ?? null;
      } catch {
        // Too slow, cancelled or refused: the range alone says where the page is.
      }
      // Another filter, a refresh or a closed tab since: this answer is for rows no longer shown.
      if (tab.counting !== counting) return;
      tab.counting = null;
      tab.total = { Filter, n, version };
      cx.notify();
    });
  }

  // Forgets the total and stops a count on its way.
  uncount(tab) {
    cancel(tab.counting?.task);
    tab.counting = tab.total = null;
  }

  // Says which table this pane shows, for the panel to mark it in its list: shared
  // `database.shown` holds { space, tab, Conn, Schema, Table } of the pane in the Herdr tab
  // looked at, a connection descriptor and a table's name as in `database.open`, never SQL
  // or a password. Written after sleep(0) when the shown tab changed, or when the value is
  // another Herdr tab's pane's. The panel also checks that the pane is still there.
  show(cx) {
    const tab = this.current;
    const { space, tab: id } = this.props;
    const mine = JSON.stringify(tab?.Table ? [tab.Conn, tab.Schema, tab.Table] : null);
    const said = shared("database.shown");
    if (this.showing || (said?.tab === id && said.space === space && this.shown === mine)) return;
    this.showing = true;
    cx.spawn(async (cx) => {
      await cx.sleep(0);
      this.showing = false;
      if (!this.active()) return;
      const now = this.current;
      this.shown = JSON.stringify(now?.Table ? [now.Conn, now.Schema, now.Table] : null);
      setShared(
        "database.shown",
        now?.Table ? { space, tab: id, Conn: now.Conn, Schema: now.Schema, Table: now.Table } : { space, tab: id },
      );
    });
  }

  // The pane is going: the panel marks nothing of it.
  unshow() {
    const said = shared("database.shown");
    if (said?.tab === this.props.tab && said.space === this.props.space) setShared("database.shown", null);
  }

  // Closes a tab of the pane, unless it waits for an answer.
  shut(item) {
    if (item.task) return;
    item.version = {};
    this.uncount(item);
    for (const state of [item.editor, item.filter, item.typed, item.cell, item.scroll, item.across]) state?.release();
    this.tabs.splice(this.tabs.indexOf(item), 1);
    if (this.current === item) this.current = this.tabs.at(-1);
    this.dirty = true;
  }

  // The pane's tabs, as the editor's: each one unit with what it is (a table or a query),
  // its title and, on the shown one and under the pointer, its close button. Then New query.
  tabStrip(t, tab, hidden) {
    const list = h_flex().id("tab-list").flex_shrink(1).min_w(0).h_full().gap(2).items_center().overflow_x_scroll();
    this.tabs.forEach((item, i) => {
      const on = item === tab;
      const title = hidden ? (item.Table ? alias("table", item.Table) : "Query " + item.n) : item.title;
      const connection = hidden ? privateConnection(item.Conn) : describe(item.Conn);
      const close = h_flex()
        .id("close" + i)
        .size(18)
        .flex_none()
        .items_center()
        .justify_center()
        .rounded(5);
      if (on || this.hot === item.n) {
        close.text_color(t.dim).child(svg(CHROME("x")).size(11).flex_none());
        if (item.task) close.opacity(0.4);
        else
          close
            .cursor_pointer()
            .tooltip("Close")
            .hover((s) => s.bg(t.raised).text_color(t.foreground))
            .active((s) => s.bg(t.hover))
            .on_click((_, cx) => {
              cx.stop_propagation();
              this.shut(item);
              cx.notify();
            });
      }
      list.child(
        h_flex()
          .id("tab" + i)
          .h(26)
          .flex_none()
          .max_w(220)
          .pl(9)
          .pr(4)
          .gap(6)
          .items_center()
          .rounded(7)
          .cursor_pointer()
          .text_color(on ? t.foreground : t.muted)
          .when(on, (el) => el.bg(t.selected))
          .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
          .tooltip((item.Table ? title : title + " · SQL") + " · " + connection.full)
          .on_hover((over, cx) => {
            if (over) this.hot = item.n;
            else if (this.hot === item.n) this.hot = null;
            cx.notify();
          })
          .on_click((_, cx) => {
            tab.pending = null;
            this.current = item;
            this.dirty = true;
            cx.notify();
          })
          .child(
            svg(item.Table ? ICON("table") : CHROME("terminal"))
              .size(12)
              .flex_none()
              .text_color(on ? t.accent : t.dim),
          )
          .child(div().min_w(0).truncate().child(title))
          .child(close),
      );
    });
    return h_flex()
      .id("tabs")
      .h(36)
      .flex_none()
      .pl(6)
      .pr(8)
      .gap(2)
      .items_center()
      .border_b(1)
      .border_color(t.border)
      .child(list)
      .child(
        icon("new", CHROME("plus"), "New SQL query on this connection", (cx) => this.open({ Conn: tab.Conn }, cx), {
          off: hidden,
        }),
      );
  }

  // Where the shown tab is: the engine, the database, the schema, and the rest in a dimmer
  // hand at the end. All of it is in the tooltip.
  where(t, tab, hidden) {
    const c = tab.Conn;
    const d = hidden ? privateConnection(c) : describe(c);
    const schema = hidden && tab.Schema ? alias("schema", tab.Schema) : tab.Schema;
    const next = () => svg(CHROME("chevron-right")).size(10).flex_none().text_color(t.dim);
    const el = h_flex()
      .id("where")
      .h(28)
      .flex_none()
      .px(12)
      .gap(5)
      .items_center()
      .text_size(11.5)
      .text_color(t.muted)
      .tooltip(d.full + (schema ? " · " + schema : ""))
      .child(svg(ICON("database")).size(12).flex_none().text_color(t.dim))
      .child(div().flex_none().child(d.engine))
      .child(next())
      .child(div().flex_shrink(1).min_w(0).truncate().text_color(t.foreground).child(d.name));
    if (schema) el.child(next()).child(div().flex_shrink(1).min_w(0).truncate().child(schema));
    if (hidden) return el;
    const rest = [d.where && "127.0.0.1" + d.where, c.User && "user " + c.User, d.from].filter(Boolean).join(" · ");
    return el.child(div().flex_1().min_w(20).truncate().text_right().text_color(t.dim).child(rest));
  }

  // A write waits for its review: what it is and the engine's warning, the connection in
  // full, the exact statement in the terminals' font, and the buttons at the end. Nothing
  // here runs on Enter.
  review(t, tab) {
    const p = tab.pending;
    // The statement's box is as tall as its lines, up to six: a scroll area has no height of
    // its own. A long line is counted as the lines it wraps into, about.
    const lines = p.sql.split("\n").reduce((n, line) => n + Math.max(1, Math.ceil(line.length / 90)), 0);
    const el = v_flex()
      .id("review")
      .flex_none()
      .mx(12)
      .mb(10)
      .p(12)
      .gap(8)
      .rounded(8)
      .border_1()
      .border_color(tint(t.blocked, "66"))
      .bg(tint(t.blocked, "12"))
      .child(
        v_flex()
          .gap(2)
          .child(div().text_size(13).font_semibold().text_color(t.blocked).child("Confirm " + p.Write))
          .child(div().text_color(t.foreground).child(p.Warning)),
      )
      .child(
        h_flex()
          .gap(6)
          .items_start()
          .text_size(11.5)
          .child(div().flex_none().text_color(t.dim).child("On"))
          .child(div().flex_1().min_w(0).text_color(t.muted).child(describe(tab.Conn).full)),
      )
      .child(
        div()
          .id("sql")
          .flex_none()
          .h(18 + 18 * Math.min(lines, 6))
          .px(10)
          .py(8)
          .line_height("18px")
          .rounded(6)
          .border_1()
          .border_color(t.border)
          .bg(t.background)
          .font_family(mono())
          .text_size(12)
          .text_color(t.foreground)
          .overflow_y_scrollbar()
          .child(p.sql),
      );
    if (p.Target)
      el.child(
        v_flex()
          .gap(3)
          .child(div().text_size(11.5).text_color(t.muted).child("Type " + p.Target + " to continue"))
          .child(field(tab.typed).w(260)),
      );
    const actions = h_flex().id("confirm").h(28).flex_none().gap(6).items_center().overflow_x_scrollbar();
    actions.child(button("back", "Cancel", () => (tab.pending = null)));
    if (p.Preview)
      actions.child(
        button("preview", "Preview rows", (cx) => this.load(tab, cx, "run", p.Preview), {
          tip: "Read the rows this would change. The statement is not run.",
        }),
      );
    actions.child(div().flex_1());
    return el.child(
      actions.child(
        button("apply", "Execute " + p.Write, (cx) => this.load(tab, cx, "apply", p.sql), {
          kind: "danger",
          tip: "Run this statement on the database",
        }),
      ),
    );
  }

  draw(root, cx) {
    if (!this.active()) {
      if (this.current) this.current.pending = null;
      return root;
    }
    const req = shared("database.open");
    if (req && req.tab === this.props.tab && req.space === this.props.space && req.time !== this.last) {
      this.last = req.time;
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        if (!this.active() || shared("database.open")?.time !== req.time) return;
        setShared("database.open", null);
        if (Date.now() - req.time < 10000) this.open(req, cx);
        cx.notify();
      });
    }
    this.show(cx);
    const tab = this.current;
    if (!tab)
      return root.child(empty("No table or query open", "Choose a table or New SQL query in the Databases panel."));
    // A table tab that came back with the pane asks for its rows the first time it is
    // shown. A refused request (the pane left meanwhile) leaves it for the next time.
    if (tab.resumed && !tab.task && !tab.asking) {
      tab.asking = true;
      cx.spawn(async (cx) => {
        await cx.sleep(0);
        tab.asking = false;
        if (tab === this.current && tab.resumed) this.load(tab, cx);
      });
    }
    const t = theme();
    // While a request runs, every control stays in its place, dimmed and doing nothing.
    const busy = Boolean(tab.task);
    const still = { still: busy };
    // A grid is drawn as what it answered (its mode and page), so a click that asks for
    // another view moves nothing until that view is there.
    const rest = (el) => el.opacity(busy ? 0.5 : 1);
    const hidden = Boolean(shared("names.hidden"));
    if (hidden) tab.pending = null;
    const { pending, grid: g } = tab;
    root.child(this.tabStrip(t, tab, hidden)).child(this.where(t, tab, hidden));
    // One spot, always there: the running request and its Cancel, else what went wrong, else
    // what the last request said. Under the editor, or under a table's toolbars.
    const status = h_flex().id("status").min_h(28).flex_none().items_center().px(12).text_size(11.5);
    const say = (text, color) => status.child(div().flex_1().min_w(0).py(4).text_color(color).child(text));
    if (busy) status.child(working("Working…", () => cancel(tab.task)));
    else if (tab.error) say(hidden ? "Database request failed" : tab.error, t.blocked);
    else if (hidden) say(tab.editor ? "SQL and history hidden · Run disabled" : "Names hidden · Browse only", t.muted);
    else if (tab.message) say(tab.message, t.muted);
    if (tab.editor && hidden) root.child(status);
    else if (tab.editor) {
      root
        .child(div().flex_none().border_t(1).border_b(1).border_color(t.border).child(Editor.new(tab.editor).h(145)))
        .child(status);
      if (!pending) {
        const run = (action) => (cx) => this.load(tab, cx, action, selection(tab.editor));
        const tools = rest(bar("actions"))
          .child(
            button("Run", "Run", run("run"), {
              ...still,
              kind: "primary",
              tip: "Run the selection, or the whole text. A write is reviewed first.",
            }),
          )
          .child(button("Validate", "Validate", run("validate"), { ...still, tip: "Ask the engine to compile it" }))
          .child(
            button("Explain", "Explain", run("explain"), { ...still, tip: "Ask for the plan, without running it" }),
          )
          .child(div().flex_1())
          .child(
            button("history", "History", () => (tab.history = !tab.history), {
              ...still,
              icon: CHROME("clock"),
              on: Boolean(tab.history),
              tip: "The last queries that ran on this connection",
            }),
          );
        root.child(tools);
        if (tab.history) root.child(rest(this.recent(t, tab, busy)));
      }
    } else {
      root.child(
        rest(bar("modes")).child(
          segmented(
            "mode",
            MODES,
            tab.mode,
            (mode, cx) => {
              tab.mode = mode;
              this.uncount(tab);
              this.load(tab, cx);
            },
            busy,
          ),
        ),
      );
      if (!hidden && (busy && g ? g.mode : tab.mode) === "data")
        root.child(
          rest(bar("filter"))
            .child(field(tab.filter).w(220))
            .child(
              button("apply-filter", "Filter", (cx) => this.refilter(tab, cx), {
                ...still,
                tip: "Show the rows that match, as SQL LIKE",
              }),
            ),
        );
      root.child(status);
    }
    if (pending) return root.child(this.review(t, tab));
    if (!g) return root;
    const data = g.mode === "data";
    const controls = rest(bar("results"));
    if (data) {
      // Both arrows are always there, so the range between them and the page never moves.
      const turn = (id, glyph, tip, by, on) =>
        controls.child(
          icon(
            id,
            CHROME(glyph),
            tip,
            (cx) => {
              tab.Page = g.page + by;
              this.load(tab, cx);
            },
            { ...still, off: !on },
          ),
        );
      turn("prev", "chevron-left", "Previous 100 rows", -1, g.page > 0);
      turn("next", "chevron-right", "Next 100 rows", 1, g.More);
      const total = tab.total?.Filter === g.filter ? tab.total.n : null;
      controls.child(
        div()
          .flex_none()
          .px(4)
          .text_size(11.5)
          .text_color(t.muted)
          .child(rangeText(g.page, g.Rows.length, g.More, total, tab.total?.version !== g.version)),
      );
    }
    controls.child(div().flex_1());
    for (const format of ["CSV", "JSON"])
      controls.child(
        button(format, "Copy " + format, (cx) => cx.write_to_clipboard(exportPage(g, format === "JSON")), {
          ...still,
          tip: "Copy this page as " + format,
        }),
      );
    const columns = hidden ? g.Columns.map((name) => alias("column", name)) : g.Columns;
    root.child(controls).child(rest(this.grid(tab, g, t, columns, hidden)));
    // The open value, in a strip under the grid: the grid's top stays where it is.
    const at = tab.cell && tab.at;
    if (!at) return root;
    const where = columns[at.col] + " · row " + ((data ? g.page * 100 : 0) + at.row + 1);
    return root
      .child(
        rest(bar("inspect"))
          .border_t(1)
          .border_color(t.border)
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(where))
          .child(
            button("raw", "Copy original", (cx) => cx.write_to_clipboard(this.raw(tab)), {
              ...still,
              tip: "Copy the value as the database gave it",
            }),
          )
          .child(icon("dismiss", CHROME("x"), "Close value", () => this.strip(tab, false), still)),
      )
      .child(hidden ? div().px(12).py(8).child(MASK) : rest(div().flex_none().child(Editor.new(tab.cell).h(135))));
  }

  // The last queries that ran on the shown tab's connection, newest first: one line each in
  // the terminals' font, the whole text in the tooltip. A click puts one back in the editor.
  recent(t, tab, busy) {
    const list = v_flex().id("recent").h(100).flex_none().mx(12).mb(6).p(3).rounded(6).border_1();
    list.border_color(t.border).overflow_y_scrollbar();
    const mine = this.history.filter((h) => JSON.stringify(h.Conn) === JSON.stringify(tab.Conn));
    if (!mine.length)
      return list.child(
        div().px(7).py(5).text_size(12).text_color(t.dim).child("No query has run on this connection yet."),
      );
    mine.forEach(({ SQL }, i) => {
      const row = h_flex().id("history" + i).h(22).flex_none().w_full().min_w(0).px(7).items_center().rounded(5);
      row
        .font_family(mono())
        .text_size(12)
        .text_color(t.muted)
        .tooltip(SQL.length > TIP ? SQL.slice(0, TIP) + "…" : SQL)
        .child(div().flex_1().min_w(0).truncate().child(SQL.replace(/\s+/g, " ").slice(0, 300)));
      if (!busy)
        row
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .active((s) => s.bg(t.selected))
          .on_click((_, cx) => {
            tab.editor.set_value(SQL);
            tab.history = false;
            this.edited(tab, cx);
          });
      list.child(row);
    });
    return list;
  }

  // Enter in the filter field, and the Filter button.
  refilter(tab, cx) {
    tab.Filter = tab.filter.value();
    tab.Page = 0;
    this.uncount(tab);
    this.load(tab, cx);
  }

  // The Run key (Cmd+Enter, Ctrl+Enter on Windows and Linux). It is bound inside the mod's
  // text fields and sent to every copy on screen, so it is this pane's only while its SQL
  // has the keyboard. It does what the Run button does and no more: a write only opens its
  // review, and while a review is open the key does nothing.
  run(cx) {
    const tab = this.current;
    if (!this.active() || !tab?.editor || !tab.typing || tab.task || tab.pending) return;
    this.load(tab, cx, "run", selection(tab.editor));
  }

  // The highlighted cell's value as the database gave it.
  raw(tab) {
    return tab.grid?.Rows[tab.at?.row]?.[tab.at.col] ?? "NULL";
  }

  // Puts the highlight on a cell, the nearest there is. An open strip shows its value.
  // `sight`: also bring its column into view, as the keys need (grid()).
  go(tab, row, col, sight = false) {
    const g = tab.grid;
    if (tab.task || !g?.Rows.length || !g.Columns.length) return false;
    row = Math.max(0, Math.min(g.Rows.length - 1, row));
    col = Math.max(0, Math.min(g.Columns.length - 1, col));
    tab.at = { row, col };
    tab.cell?.set_value(inspect(g.Rows[row][col]));
    tab.scroll.scroll_to_item(row);
    if (sight) tab.across.scroll_to_item(2);
    return true;
  }

  // Opens the highlighted cell's value in the strip under the grid, or closes the strip.
  // The highlight stays: it is where the keys go on from.
  strip(tab, open) {
    if (!open) {
      tab.cell?.release();
      tab.cell = null;
      return;
    }
    if (tab.cell || !tab.at) return;
    const value = tab.grid.Rows[tab.at.row][tab.at.col];
    tab.cell = EditorState.new({ readonly: true, soft_wrap: true, value: inspect(value), ...code() });
    // The strip takes the grid's last rows: keep the open one in sight.
    tab.scroll.scroll_to_item(tab.at.row);
  }

  // A click on a cell opens its value, or closes the strip when that value is the open one.
  // It also gives the grid the keyboard.
  pick(tab, row, col) {
    if (tab.task || !tab.grid?.Rows[row]) return;
    const same = tab.cell && tab.at?.row === row && tab.at.col === col;
    this.go(tab, row, col);
    this.strip(tab, !same);
    this.keys.focus();
  }

  // The grid's keys, while it has the keyboard: the arrows move the highlight and keep it
  // in sight, Enter or Space opens or closes its value, Escape closes it, and Cmd+C
  // (Ctrl+C on Windows and Linux) copies the value as the database gave it.
  key(e, cx) {
    const tab = this.current;
    if (!tab?.grid || tab.task || tab.pending) return;
    const m = e.modifiers ?? {};
    const at = tab.at;
    const step = { up: [-1, 0], down: [1, 0], left: [0, -1], right: [0, 1] }[e.key];
    if (e.key === "c" && (app()?.platform === "macos" ? m.platform : m.control) && !m.shift && !m.alt) {
      if (!at) return;
      cx.write_to_clipboard(this.raw(tab));
    } else if (m.platform || m.control || m.alt || m.shift) return;
    else if (step) {
      // With no highlight yet, the first key lands on the first cell.
      if (!this.go(tab, at ? at.row + step[0] : 0, at ? at.col + step[1] : 0, true)) return;
    } else if (e.key === "enter" || e.key === "space") {
      if (!at) return;
      this.strip(tab, !tab.cell);
    } else if (e.key === "escape" && tab.cell) this.strip(tab, false);
    else return;
    cx.stop_propagation();
    cx.notify();
  }

  // The header stays while the rows scroll down, and goes across with them: both are in one
  // area that scrolls across, and only the rows scroll down inside it. No draw reads a
  // scroll position. The rows' bar is drawn at the pane's edge: their own may be out of sight.
  //
  // Both areas own both axes, though each has room to move along one only. Every scroll
  // area under the pointer gets the same wheel event (no one stops it), and an area that
  // owns one axis takes a movement along the other for its own: rows that own only "down"
  // would go down on a sideways swipe, and the outer area sideways on a plain wheel. An
  // area that owns both keeps the larger movement and drops the other, as one area would.
  grid(tab, g, t, columns, hidden) {
    // Don't reveal the longest value in each column through its width.
    const widths = hidden ? columns.map(() => 132) : g.widths;
    const types = hidden ? g.types.map(privateType) : g.types;
    const data = g.mode === "data";
    const rows = "rows" + tab.n;
    const across = "across" + tab.n;
    const head = types.some(Boolean) || g.keys.length ? 40 : 30;
    // The highlighted cell, where the keys are. Its row is lit too while its value is open.
    const at = tab.at;
    const header = h_flex().h(head).flex_none().bg(t.raised).border_b(1).border_color(t.border);
    columns.forEach((name, j) => {
      const n = j + 1;
      const key = g.keys.includes(g.Columns[j]);
      const title = h_flex().gap(4).child(div().min_w(0).truncate().font_medium().child(name));
      if (data && Math.abs(g.sort) === n)
        title.child(
          svg(ICON(g.sort > 0 ? "sort-up" : "sort-down"))
            .size(10)
            .flex_none()
            .text_color(t.accent),
        );
      const type = h_flex().gap(4).text_size(10.5).text_color(t.dim);
      if (key) type.child(div().flex_none().font_semibold().text_color(t.accent).child("PK"));
      type.child(div().min_w(0).truncate().child(types[j]));
      const cell = v_flex()
        .id("sort" + j)
        .w(widths[j])
        .h_full()
        .flex_none()
        .px(7)
        .justify_center()
        .overflow_hidden()
        .tooltip([name, types[j], key && "primary key"].filter(Boolean).join(" · "))
        .child(g.right[j] ? title.justify_end() : title);
      if (head > 30) cell.child(g.right[j] ? type.justify_end() : type);
      // A heading sorts by its column, and takes the pointer only while it can.
      if (data && !tab.task)
        cell
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .active((s) => s.bg(t.selected))
          .on_click((_, cx) => {
            if (tab.task) return;
            tab.Sort = g.sort === n ? -n : n;
            tab.Page = 0;
            this.load(tab, cx);
          });
      header.child(cell);
    });
    const body = v_flex().id(rows).flex_1().min_h(0).overflow_scroll().track_scroll(tab.scroll);
    g.Rows.forEach((row, i) => {
      const here = at?.row === i;
      const line = h_flex()
        .h(ROW)
        .flex_none()
        .bg(here && tab.cell ? tint(t.accent, "1f") : i % 2 ? t.surface : t.background);
      row.forEach((v, j) => {
        const lit = here && at.col === j;
        const cell = div()
          .id("cell-" + i + "-" + j)
          .w(widths[j])
          .h_full()
          .flex_none()
          .px(7)
          .line_height(ROW + "px")
          .truncate()
          .text_color(!hidden && v == null ? t.dim : t.foreground)
          .hover((s) => s.bg(lit ? tint(t.accent, "59") : t.hover))
          .child(hidden ? privateCell(g.mode, g.Columns[j], v) : g.texts[i][j])
          .on_click((_, cx) => {
            this.pick(tab, i, j);
            cx.notify();
          });
        if (lit) cell.bg(tint(t.accent, "47"));
        line.child(g.right[j] ? cell.text_right() : cell);
      });
      body.child(line);
    });
    // Room past the last column and the last row, where the bars are drawn over the grid.
    const width = widths.reduce((sum, w) => sum + w, BAR);
    body.child(div().h(BAR).flex_none());
    // Where the highlighted column is, for the keys: an area is scrolled from code only to
    // one of its own children, and the columns are not the outer area's.
    const left = at ? widths.slice(0, at.col).reduce((sum, w) => sum + w, 0) : 0;
    return div()
      .id("grid" + tab.n)
      .relative()
      .flex_1()
      .min_h(0)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .track_focus(this.keys)
      .on_key_down((e, cx) => this.key(e, cx))
      .child(
        h_flex()
          .id(across)
          .size_full()
          .overflow_scroll()
          .track_scroll(tab.across)
          // Zero wide, at the start: what a grid with other columns is scrolled back to.
          .child(div().w(0).flex_none())
          .child(v_flex().w(width).min_w_full().h_full().flex_none().child(header).child(body))
          // The third child, drawing nothing, over the highlighted column: go() scrolls to it.
          .child(
            div()
              .absolute()
              .top(0)
              .left(left)
              .w(at ? widths[at.col] : 0)
              .h(1),
          ),
      )
      .child(Scrollbar.horizontal(across).absolute().inset_0())
      .child(Scrollbar.vertical(rows).viewport_from_layout().absolute().top(head).right(0).bottom(0).w(BAR));
  }
}

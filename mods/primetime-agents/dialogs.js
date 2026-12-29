import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { agents, terminals, panes, spaces, run, shared, setShared, closeOverlay, props } from "herdr";
import { box, clean, leadPanes, title, SORTS, sortOf, activityAll, blockedSubAgents, dayKey, freshDay, duration, progOf } from "./helpers.js";
import { figureFor, load } from "./figures.js";
import { speciesOf } from "./cast.js";

export function sortMenu(self, t) {
  const on = sortOf().id;
  return div()
    .relative()
    .w(200)
    .children(box("#4a3d6b", "#1a1428", "#100c1a"))
    .child(
      v_flex()
        .relative()
        .p(6)
        .font_family("JetBrains Mono")
        .text_size(11)
        .child(
          h_flex()
            .px(6)
            .pt(2)
            .pb(4)
            .border_b(1)
            .border_color("#342a50")
            .justify_between()
            .items_center()
            .child(div().font_bold().text_size(10).text_color(t.dim).child("SORT AGENTS"))
            .child(
              h_flex()
                .relative()
                .h(20)
                .px(6)
                .items_center()
                .justify_center()
                .cursor_pointer()
                .children(box("#4a3d6b", "#342a50", "#100c1a"))
                .hover((s) => s.text_color("#ffffff"))
                .on_click(() => closeOverlay(props().overlay))
                .child(div().font_family("JetBrains Mono").text_size(8.5).font_bold().text_color("#b0a5cc").child("ESC"))
            )
        )
        .child(
          v_flex()
            .py(2)
            .gap(2)
            .children(
              SORTS.map((s) =>
                h_flex()
                  .id(`sort-${s.id}`)
                  .h(28)
                  .px(8)
                  .gap(8)
                  .items_center()
                  .cursor_pointer()
                  .text_color(t.foreground)
                  .hover((el) => el.bg("#342a50"))
                  .on_click(() => {
                    setShared("agents.sort", s.id);
                    closeOverlay(props().overlay);
                  })
                  .child(svg(`mods/primetime-agents/${s.icon}.svg`).size(13).flex_none().text_color(t.muted))
                  .child(div().flex_1().child(s.label.toUpperCase()))
                  .when(s.id === on, (el) => el.child(div().size(6).bg(t.accent)))
              )
            )
        )
    );
}

// A pane stays on its terminal's machine (terminal.keep refuses another one's space).
function keepSpace(terminal, parent, allSpaces, allPanes, allTerms) {
  const machine = terminal?.includes("/") ? terminal.split("/")[0] : null;
  const shown = allSpaces.find((s) => s.active) ?? allSpaces[0];
  if ((shown?.machine ?? null) === machine) return shown;
  const there = allSpaces.filter((s) => (s.machine ?? null) === machine);
  if (there.length < 2) return there[0] ?? null;
  const seen = new Set([terminal]);
  let cur = parent;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    const tab = allPanes.find((p) => p.terminal === cur)?.tab;
    const space = there.find((s) => s.tabs.some((c) => c.id === tab));
    if (space) return space;
    cur = allTerms.find((x) => x.address === cur)?.parent ?? null;
  }
  return there[0] ?? null;
}

export function needsYou(self, t) {
  const now = Date.now();
  const raw = shared("primetime.changed");
  const changed = raw && typeof raw === "object" ? raw : {};
  const stamp = (a) => changed[a.address]?.at ?? null;
  const allAgents = agents();
  const allTerms = terminals();
  const placedWaiting = allAgents.filter((a) => a.status === "blocked");
  const subWaiting = blockedSubAgents(allTerms, allAgents);
  const waiting = [...placedWaiting, ...subWaiting].sort((a, b) => {
    const [sa, sb] = [stamp(a), stamp(b)];
    if (sa !== null && sb !== null) return sa - sb;
    if (sa !== null) return -1;
    if (sb !== null) return 1;
    return (a.seq ?? 0) - (b.seq ?? 0);
  });
  const mono = "JetBrains Mono";
  const paneList = panes();
  const leads = leadPanes(paneList);
  const tabs = new Map(spaces().flatMap((s) => s.tabs).map((tab) => [tab.id, tab]));
  const tabCounts = new Map();
  for (const a of placedWaiting) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
  const nameOf = (a) => {
    const tab = tabs.get(a.tab);
    const many = (tabCounts.get(a.tab) ?? 0) > 1;
    const label = tab ? title(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab)) : (clean(a.title) || a.program?.name || a.tab_name || a.address);
    return /^\d+$/.test(label) ? (a.program?.name || label) : label;
  };
  const h = Math.min(440, Math.max(150, 52 + waiting.length * 56));
  return div()
    .relative()
    .w(340)
    .h(h)
    .children(box("#4a3d6b", "#1a1428", "#100c1a"))
    .child(
      v_flex()
        .relative()
        .size_full()
        .p(8)
        .gap(6)
        .font_family(mono)
        .child(
          h_flex()
            .h(28)
            .px(6)
            .pb(4)
            .border_b(1)
            .border_color("#342a50")
            .items_center()
            .justify_between()
            .child(
              h_flex().gap(6).items_center()
                .child(div().font_family(mono).font_bold().text_size(11).text_color("#ffe29a").child("NEEDS YOU"))
                .when(waiting.length > 0, (el) => el.child(div().text_size(9.5).text_color(t.dim).child(`(${waiting.length})`)))
            )
            .child(
              h_flex()
                .relative()
                .h(20)
                .px(6)
                .items_center()
                .justify_center()
                .cursor_pointer()
                .children(box("#4a3d6b", "#342a50", "#100c1a"))
                .hover((s) => s.text_color("#ffffff"))
                .on_click(() => closeOverlay(props()?.overlay))
                .child(div().text_size(9).font_bold().text_color("#b0a5cc").child("ESC"))
            )
        )
        .child(
          v_flex()
            .flex_1()
            .min_h(0)
            .overflow_y_scrollbar()
            .gap(4)
            .when(waiting.length === 0, (el) => el.child(div().px(10).py(18).text_size(11.5).text_color(t.dim).child("All hands on deck. Nobody needs you right now.")))
            .children(waiting.map((a) => {
              const at = stamp(a);
              if (a.isSub) {
                const k = a.k;
                const name = a.name;
                const progName = k.program?.name && k.program.name !== name ? k.program.name : null;
                const sub = [a.space_name, "sub-agent", progName, at ? `waiting ${duration(now - at)}` : null].filter(Boolean).join(" · ");
                return h_flex()
                  .id(`ny-${k.address}`)
                  .relative()
                  .h(50)
                  .flex_none()
                  .px(6)
                  .gap(8)
                  .items_center()
                  .cursor_pointer()
                  .children(box("#342a50", "#1c1730", "#100c1a"))
                  .hover((s) => s.bg("#342a50"))
                  .on_click(() => {
                    run("terminal.peek", { terminal: k.address });
                    closeOverlay(props()?.overlay);
                  })
                  .child(div().flex_none().child(figureFor(a.space_name, "blocked", 34, at ? Math.max(0, now - at) : 0, speciesOf(progOf(k)))))
                  .child(v_flex().flex_1().min_w(0).gap(1)
                    .child(div().truncate().font_family(mono).font_bold().text_size(11.5).text_color(t.foreground).child(name))
                    .child(div().truncate().font_family(mono).text_size(9.5).text_color(t.muted).child(sub)))
                  .child(div().flex_none().font_family(mono).font_bold().text_size(12).text_color("#f5c451").child("→"));
              }
              const name = nameOf(a);
              const sub = [a.space_name, a.program?.name, at ? `waiting ${duration(now - at)}` : null].filter(Boolean).join(" · ");
              return h_flex()
                .id(`ny-${a.address}`)
                .relative()
                .h(50)
                .flex_none()
                .px(6)
                .gap(8)
                .items_center()
                .cursor_pointer()
                .children(box("#342a50", "#1c1730", "#100c1a"))
                .hover((s) => s.bg("#342a50"))
                .on_click(() => {
                  run("pane.focus", { pane: a.pane });
                  closeOverlay(props()?.overlay);
                })
                .child(div().flex_none().child(figureFor(a.space_name, "blocked", 34, at ? Math.max(0, now - at) : 0, speciesOf(progOf(a)))))
                .child(v_flex().flex_1().min_w(0).gap(1)
                  .child(div().truncate().font_family(mono).font_bold().text_size(11.5).text_color(t.foreground).child(name))
                  .child(div().truncate().font_family(mono).text_size(9.5).text_color(t.muted).child(sub)))
                .child(div().flex_none().font_family(mono).font_bold().text_size(12).text_color("#f5c451").child("→"));
            }))
        )
    );
}

export function workloadRows(allTerms = terminals(), allAgents = agents()) {
  const placed = new Set(allAgents.map((a) => a.address));
  const act = activityAll(allTerms, placed);
  const load = (x) => x.interns.length + x.jobs;
  return allAgents
    .map((a) => ({ a, x: act.get(a.address) }))
    .filter(({ x }) => x && load(x) > 0)
    .sort((p, q) => load(q.x) - load(p.x));
}

export function workloadHeight(rows = workloadRows()) {
  const subCount = rows.reduce((n, { x }) => n + x.interns.filter((it) => Boolean(it.address)).length, 0);
  return Math.min(440, Math.max(150, 52 + rows.length * 56 + subCount * 42));
}

export function workloadView(self, t) {
  const allTerms = terminals();
  const allAgents = agents();
  const allSpaces = spaces();
  const allPanes = panes();
  const termByAddr = new Map(allTerms.map((k) => [k.address, k]));
  const rows = workloadRows(allTerms, allAgents);
  const load = (x) => x.interns.length + x.jobs;
  const total = rows.reduce((n, { x }) => n + load(x), 0);
  const mono = "JetBrains Mono";
  const plural = (n, w) => `${n} ${w}${n === 1 ? "" : "s"}`;
  const statusColor = (st) => (st === "blocked" ? "#ff6b85" : st === "working" ? "#f5c451" : t.dim);
  const statusLabel = (st) => (st === "blocked" ? "needs you" : st);
  const h = workloadHeight(rows);
  return div()
    .relative()
    .w(340)
    .h(h)
    .children(box("#4a3d6b", "#1a1428", "#100c1a"))
    .child(
      v_flex()
        .relative()
        .size_full()
        .p(8)
        .gap(6)
        .font_family(mono)
        .child(
          h_flex()
            .h(28)
            .px(6)
            .pb(4)
            .border_b(1)
            .border_color("#342a50")
            .items_center()
            .justify_between()
            .child(
              h_flex().gap(6).items_center()
                .child(div().font_family(mono).font_bold().text_size(11).text_color("#8fe388").child("SERVER RACK"))
                .when(rows.length > 0, (el) => el.child(div().text_size(9.5).text_color(t.dim).child(`(${total} running)`)))
            )
            .child(
              h_flex()
                .relative()
                .h(20)
                .px(6)
                .items_center()
                .justify_center()
                .cursor_pointer()
                .children(box("#4a3d6b", "#342a50", "#100c1a"))
                .hover((s) => s.text_color("#ffffff"))
                .on_click(() => closeOverlay(props()?.overlay))
                .child(div().text_size(9).font_bold().text_color("#b0a5cc").child("ESC"))
            )
        )
        .child(
          v_flex()
            .flex_1()
            .min_h(0)
            .overflow_y_scrollbar()
            .gap(4)
            .when(rows.length === 0, (el) => el.child(div().px(10).py(18).text_size(11.5).text_color(t.dim).child("Quiet: no sub-agents or shell jobs running.")))
            .children(rows.flatMap(({ a, x }) => {
              const parts = [x.interns.length ? plural(x.interns.length, "sub-agent") : null, x.jobs ? `${plural(x.jobs, "shell job")}${x.long ? ` (${x.long} over a minute)` : ""}` : null].filter(Boolean).join(" · ");
              const parentRow = h_flex().id(`wl-${a.address}`).relative().h(52).flex_none().px(6).gap(8).items_center().cursor_pointer()
                .children(box("#342a50", "#1c1730", "#100c1a"))
                .hover((st) => st.bg("#342a50"))
                .on_click(() => { run("agent.focus", { terminal: a.address }); closeOverlay(props()?.overlay); })
                .child(div().flex_none().child(figureFor(a.space_name, a.status, 34, 0, speciesOf(progOf(a)))))
                .child(v_flex().flex_1().min_w(0).gap(1)
                  .child(div().truncate().font_family(mono).font_bold().text_size(11.5).text_color(t.foreground).child([a.space_name, a.program?.name].filter(Boolean).join(" · ")))
                  .child(div().truncate().font_family(mono).text_size(9.5).text_color(t.muted).child(parts)))
                .child(div().flex_none().font_family(mono).font_bold().text_size(12).text_color("#f5c451").child("→"));
              const backed = x.interns.filter((it) => Boolean(it.address));
              const treeCols = (idx) => {
                const depth = Math.min(4, Math.max(1, backed[idx].depth ?? 1));
                const cols = [];
                for (let lv = 1; lv <= depth; lv++) {
                  let hasMore = false;
                  for (let j = idx + 1; j < backed.length; j++) {
                    const jd = Math.min(4, Math.max(1, backed[j].depth ?? 1));
                    if (jd < lv) break;
                    if (jd === lv) { hasMore = true; break; }
                  }
                  cols.push(lv < depth ? (hasMore ? "│" : "") : (hasMore ? "├" : "└"));
                }
                return cols;
              };
              const subRows = backed.map((it, idx) => {
                const k = termByAddr.get(it.address);
                const space = keepSpace(it.address, k?.parent ?? a.address, allSpaces, allPanes, allTerms);
                const cols = treeCols(idx);
                const lineColor = "#4a3d6b";
                return h_flex().w_full().pl(6).flex_none().items_center()
                  .children(cols.map((sym) => {
                    const cell = div().relative().w(12).h(38).flex_none();
                    if (sym === "│") {
                      return cell.child(div().absolute().left(5).top(-4).w(1.5).h(46).bg(lineColor));
                    }
                    if (sym === "├") {
                      return cell
                        .child(div().absolute().left(5).top(-4).w(1.5).h(46).bg(lineColor))
                        .child(div().absolute().left(5).top(19).w(7).h(1.5).bg(lineColor));
                    }
                    if (sym === "└") {
                      return cell
                        .child(div().absolute().left(5).top(-4).w(1.5).h(24).bg(lineColor))
                        .child(div().absolute().left(5).top(19).w(7).h(1.5).bg(lineColor));
                    }
                    return cell;
                  }))
                  .child(
                    h_flex()
                      .id(`wl-sub-${it.address}`)
                      .flex_1()
                      .min_w(0)
                      .h(38)
                      .px(6)
                      .gap(6)
                      .items_center()
                      .cursor_pointer()
                      .bg("#151622")
                      .border_1()
                      .border_color(it.status === "blocked" ? "#ff6b8588" : "#342a50")
                      .hover((st) => st.bg("#26283b"))
                      .tooltip(`${it.name} · ${it.status} · click to peek`)
                      .on_click(() => {
                        run("terminal.peek", { terminal: it.address });
                        closeOverlay(props()?.overlay);
                      })
                      .child(div().flex_none().child(figureFor(a.space_name, it.status, 24, 0, it.species)))
                      .child(v_flex().flex_1().min_w(0).gap(0)
                        .child(div().truncate().font_family(mono).font_bold().text_size(10.5).text_color(t.foreground).child(it.name))
                        .child(div().truncate().font_family(mono).text_size(8.5).text_color(statusColor(it.status)).child(statusLabel(it.status))))
                      .when(Boolean(space), (el) => el.child(
                        div()
                          .id(`wl-keep-${it.address}`)
                          .flex_none()
                          .px(6)
                          .h(20)
                          .flex()
                          .items_center()
                          .justify_center()
                          .border_1()
                          .border_color("#4a3d6b")
                          .bg("#1a1428")
                          .font_family(mono)
                          .font_bold()
                          .text_size(8.5)
                          .text_color("#8fe388")
                          .cursor_pointer()
                          .hover((st) => st.bg("#342a50").border_color("#8fe388").text_color("#ffffff"))
                          .tooltip("Keep as its own desk & tab")
                          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                          .on_click((_e, cx) => {
                            cx.stop_propagation();
                            if (!space.active) run("space.select", { id: space.id });
                            run("terminal.keep", { terminal: it.address });
                            closeOverlay(props()?.overlay);
                          })
                          .child("KEEP")
                      ))
                  );
              });
              return [parentRow, ...subRows];
            }))
        )
    );
}

export function todayView(self, t) {
  const raw = shared("primetime.today");
  const d = raw && raw.day === dayKey() ? raw : freshDay();
  const top = Object.entries(d.bySpace ?? {}).sort((p, q) => q[1] - p[1])[0];
  const list = agents();
  const mono = "JetBrains Mono";
  const hm = (ms) => { const m = Math.round(ms / 60000); return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`; };
  const day = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][new Date().getDay()];
  const line = (label, value) => h_flex().justify_between().px(10).py(4)
    .child(div().text_size(11.5).text_color(t.muted).child(label))
    .child(div().text_size(12).font_family(mono).font_bold().text_color(t.foreground).child(value));
  return div()
    .relative()
    .w(300)
    .children(box("#4a3d6b", "#1a1428", "#100c1a"))
    .child(
      v_flex()
        .relative()
        .p(8)
        .gap(4)
        .font_family(mono)
        .child(
          h_flex()
            .h(28)
            .px(6)
            .pb(4)
            .border_b(1)
            .border_color("#342a50")
            .items_center()
            .justify_between()
            .child(
              h_flex().gap(6).items_center()
                .child(div().font_family(mono).font_bold().text_size(11).text_color("#ffe29a").child("TODAY STATS"))
                .child(div().text_size(9.5).text_color(t.dim).child(`${day} ${d.day}`))
            )
            .child(
              h_flex()
                .relative()
                .h(20)
                .px(6)
                .items_center()
                .justify_center()
                .cursor_pointer()
                .children(box("#4a3d6b", "#342a50", "#100c1a"))
                .hover((s) => s.text_color("#ffffff"))
                .on_click(() => closeOverlay(props()?.overlay))
                .child(div().text_size(9).font_bold().text_color("#b0a5cc").child("ESC"))
            )
        )
        .child(
          v_flex().gap(2).pt(2)
            .child(line("Quests cleared", String(d.shipped)))
            .child(line("Time agents worked", hm(d.workMs)))
            .child(line("Busiest floor", top ? `${top[0]} · ${hm(top[1])}` : "none yet"))
            .child(line("Working now", String(list.filter((a) => a.status === "working").length)))
            .child(line("Waiting on you", String(list.filter((a) => a.status === "blocked").length + blockedSubAgents(terminals(), list).length)))
        )
    );
}

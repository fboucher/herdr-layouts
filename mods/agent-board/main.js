// Agent Board: Kanban-style columns for agents (Needs you, Working, Done)
// with a top bar and collapsible live terminal drawer.

import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  agents,
  checking,
  focused,
  layout,
  layoutOptions,
  machines,
  openOverlay,
  panes,
  props,
  run,
  setAgentOrder,
  setShared,
  shared,
  spaces,
  terminals,
  theme,
  window as win,
} from "herdr";

const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const urgency = (s) => RANK[s] ?? 0;

const cleanTitle = (s) =>
  (s ?? "")
    .replace(
      /^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u,
      "",
    )
    .trim();

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function withAlpha(hex, alpha) {
  if (typeof hex !== "string" || !hex.startsWith("#") || hex.length < 7) return hex;
  return hex.slice(0, 7) + alpha;
}

function age(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const minutes = Math.floor(ms / 60000);
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.floor(hours / 24)}d`;
}

function programIcon(program, size, color) {
  if (!program?.icon) return null;
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(color)
    : image(program.icon).size(size).flex_none();
}

function own(el) {
  return el
    .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
    .on_mouse_down("right", (_e, cx) => cx.stop_propagation());
}

function buildMetadata(list, allPanes, allSpaces) {
  const paneById = new Map(allPanes.map((p) => [p.pane, p]));
  const spaceById = new Map(allSpaces.map((s) => [s.id, s]));
  const tabById = new Map(allSpaces.flatMap((s) => s.tabs).map((tab) => [tab.id, tab]));
  const leadByTab = new Map();
  for (const p of allPanes) {
    if (!p.terminal) continue;
    const cur = leadByTab.get(p.tab);
    if (!cur || (!cur.program?.agent && (p.program?.agent || (!cur.focused && p.focused)))) {
      leadByTab.set(p.tab, p);
    }
  }
  const tabCounts = new Map();
  for (const a of list) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);

  const meta = new Map();
  for (const a of list) {
    const pane = paneById.get(a.pane);
    const space = spaceById.get(a.space);
    const tab = tabById.get(a.tab);
    const many = tabCounts.get(a.tab) > 1;
    const lead = many ? a : leadByTab.get(a.tab);
    const progName = lead?.program?.name;
    const live = cleanTitle(lead?.title);
    const isPath = /^[~/]|^[A-Za-z]:\\/.test((lead?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
    const telling =
      live &&
      live !== (lead?.terminal ?? lead?.address) &&
      live !== progName &&
      !isPath &&
      !live.includes("@") &&
      live.toLowerCase() !== lead?.program?.key;

    let label = "";
    if (a.pane_name) label = a.pane_name;
    else if (tab) label = (tab.name === progName || !tab.named || many) && telling ? live : tab.name;
    else label = live || a.title || a.program?.name || a.address;

    const isAutoNumber = /^\d+$/.test(label);
    const displayTitle = isAutoNumber
      ? a.program?.name || a.space_name || `Agent ${label}`
      : label;

    const machine = a.address.includes("/") ? a.address.split("/")[0] : (space?.machine ?? null);
    const branch = pane?.branch || space?.branch || null;
    const cwd = pane?.cwd || space?.folder || null;

    meta.set(a.address, {
      title: displayTitle,
      spaceName: a.space_name || space?.name || "Space",
      branch,
      cwd,
      machine,
      programName: a.program?.name || a.app || "Agent",
    });
  }
  return meta;
}

function buildBoardData(changed, showIdle, machineFilter) {
  const allAgents = agents();
  const allTerminals = terminals();
  const listed = new Map(allAgents.map((a) => [a.address, a.status]));

  const families = new Map();
  for (const k of allTerminals) {
    if (!k.parent || k.state !== "live") continue;
    if (!families.has(k.parent)) families.set(k.parent, []);
    families.get(k.parent).push(k);
  }

  const collectKids = (parent) => {
    const kids = families.get(parent) ?? [];
    return kids.flatMap((k) => {
      const st = listed.get(k.address) ?? (k.status === "error" ? "blocked" : k.status === "done" ? "idle" : k.status);
      return [{ terminal: k, status: st }, ...collectKids(k.address)];
    });
  };

  const helpersMap = new Map(allAgents.map((a) => [a.address, collectKids(a.address)]));
  const nested = new Set([...helpersMap.values()].flatMap((ks) => ks.map((k) => k.terminal.address)));

  const effectiveState = (a) => {
    const kids = helpersMap.get(a.address) ?? [];
    return [a.status, ...kids.map((k) => (k.status === "done" ? "idle" : k.status))].reduce(
      (top, next) => (urgency(next) > urgency(top) ? next : top),
      a.status,
    );
  };

  const filtered = allAgents
    .filter((a) => a.pinned || !nested.has(a.address))
    .filter((a) => {
      if (!machineFilter) return true;
      const m = a.address.includes("/") ? a.address.split("/")[0] : null;
      if (machineFilter === "__local__") return m === null;
      return m === machineFilter;
    });

  const sinceOf = (a) => a.since ?? changed[a.address]?.at ?? 0;

  const sortCards = (cards) =>
    cards.sort(
      (x, y) =>
        Number(Boolean(y.agent.pinned)) - Number(Boolean(x.agent.pinned)) ||
        (x.agent.status === "done" ? 0 : 1) - (y.agent.status === "done" ? 0 : 1) ||
        sinceOf(y.agent) - sinceOf(x.agent) ||
        y.agent.seq - x.agent.seq,
    );

  const needsYou = [];
  const working = [];
  const done = [];

  for (const a of filtered) {
    const state = effectiveState(a);
    const card = { agent: a, state, helpers: helpersMap.get(a.address) ?? [] };
    if (state === "blocked") needsYou.push(card);
    else if (state === "working") working.push(card);
    else if (state === "done" || (state === "idle" && showIdle)) done.push(card);
  }

  sortCards(needsYou);
  sortCards(working);
  sortCards(done);

  return { needsYou, working, done, listed, allAgents };
}

export default class AgentBoard extends View {
  init(_props, cx) {
    this.part = props()?.part ?? "board";
    this.hovered = null;
    try {
      this.changed = JSON.parse(localStorage.getItem("agent-board.changed") ?? "{}");
    } catch {
      this.changed = {};
    }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) {
      this.changed = {};
    }
    if (!checking() && (this.part === "board" || this.part === "terminal-header")) {
      cx.timer.every(30000, (cx) => {
        if (win()?.visible && agents().length) cx.notify();
      });
    }
  }

  trackChanges(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      const prev = this.changed[a.address];
      if (prev?.s === s) continue;
      this.changed[a.address] = { s, at: a.since ?? now };
      dirty = true;
    }
    if (!dirty || checking()) return;
    const activeSet = new Set(list.map((a) => a.address));
    for (const [addr, entry] of Object.entries(this.changed)) {
      if (!activeSet.has(addr) && now - entry.at > 14 * 86400000) delete this.changed[addr];
    }
    localStorage.setItem("agent-board.changed", JSON.stringify(this.changed));
  }

  focusAgent(a) {
    run("agent.focus", { terminal: a.address });
    const drawer = findNode(layout(), "terminal-drawer");
    if (drawer?.hidden) run("layout.show", { id: "terminal-drawer" });
  }

  statusBadge(t, status) {
    if (status === "blocked") {
      return h_flex()
        .h(20)
        .px(7)
        .gap(5)
        .flex_none()
        .items_center()
        .rounded_full()
        .bg(withAlpha(t.blocked, "26"))
        .text_color(t.blocked)
        .text_size(11)
        .font_semibold()
        .child(div().size(6).rounded_full().bg(t.blocked))
        .child("Needs you");
    }
    if (status === "working") {
      return h_flex()
        .h(20)
        .px(7)
        .gap(5)
        .flex_none()
        .items_center()
        .rounded_full()
        .bg(withAlpha(t.working, "22"))
        .text_color(t.working)
        .text_size(11)
        .font_medium()
        .child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.working).spin(900))
        .child("Working");
    }
    if (status === "done") {
      return h_flex()
        .h(20)
        .px(7)
        .gap(5)
        .flex_none()
        .items_center()
        .rounded_full()
        .bg(withAlpha(t.done, "24"))
        .text_color(t.done)
        .text_size(11)
        .font_semibold()
        .child(div().size(6).rounded_full().bg(t.done))
        .child("Finished");
    }
    return h_flex()
      .h(20)
      .px(7)
      .gap(5)
      .flex_none()
      .items_center()
      .rounded_full()
      .bg(t.raised)
      .text_color(t.muted)
      .text_size(11)
      .child(div().size(6).rounded_full().border(1.5).border_color(t.idle ?? t.dim))
      .child("Idle");
  }

  renderBar(t) {
    const w = win() ?? {};
    const windows = w.platform === "windows";
    const mac = w.platform === "macos" && w.titlebar === "none" && !w.fullscreen;
    const opts = layoutOptions();
    const showIdle = opts.show_idle !== false;
    const machineFilter = shared("agent-board.machine") ?? null;
    const data = buildBoardData(this.changed, showIdle, null);
    const machineList = machines();
    const drawer = findNode(layout(), "terminal-drawer");
    const drawerOpen = drawer ? !drawer.hidden : false;

    const btn = (id, iconName, label, action, active = false) =>
      own(h_flex())
        .id(id)
        .h(28)
        .px(8)
        .gap(6)
        .flex_none()
        .items_center()
        .justify_center()
        .rounded(7)
        .cursor_pointer()
        .text_size(12)
        .when(active, (el) => el.bg(t.selected).text_color(t.foreground))
        .when(!active, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .accessibility_label(label)
        .tooltip(label)
        .on_click(action)
        .child(svg(`mods/workspace-chrome/${iconName}.svg`).size(14).flex_none());

    const windowBtn = (id, iconName, label, command) =>
      own(h_flex())
        .id(id)
        .size(windows ? 28 : 22)
        .flex_none()
        .items_center()
        .justify_center()
        .rounded(windows ? 6 : 11)
        .when(!windows, (el) => el.bg(t.raised))
        .text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .cursor_pointer()
        .accessibility_label(label)
        .tooltip(label)
        .on_click(() => run(command))
        .child(svg(`mods/tabs/win-${iconName}.svg`).size(windows ? 15 : 13));

    const summaryPill = (id, label, count, color, firstCard) =>
      own(h_flex())
        .id(id)
        .h(24)
        .px(8)
        .gap(5)
        .flex_none()
        .items_center()
        .rounded_full()
        .text_size(11.5)
        .when(count > 0, (el) => el.bg(withAlpha(color, "20")).text_color(color).font_medium())
        .when(count === 0, (el) => el.bg(t.raised).text_color(t.dim))
        .when(Boolean(firstCard), (el) =>
          el
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click(() => this.focusAgent(firstCard.agent)),
        )
        .child(div().size(6).rounded_full().bg(count > 0 ? color : t.dim))
        .child(`${count} ${label}`);

    const filterPill = (id, label, value, iconName = null) => {
      const active = machineFilter === value;
      return own(h_flex())
        .id(id)
        .h(24)
        .px(8)
        .gap(5)
        .flex_none()
        .items_center()
        .rounded(6)
        .text_size(11.5)
        .cursor_pointer()
        .when(active, (el) => el.bg(t.selected).text_color(t.foreground).font_medium())
        .when(!active, (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
        .on_click(() => setShared("agent-board.machine", active ? null : value))
        .when(Boolean(iconName), (el) => el.child(svg(`mods/workspace-chrome/${iconName}.svg`).size(12).flex_none()))
        .child(label);
    };

    return h_flex()
      .size_full()
      .items_center()
      .pl(mac ? 78 : 12)
      .pr(10)
      .gap(10)
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .flex_none()
          .child(image("frame/welcome/herdr.png").size(18).rounded(4).flex_none())
          .child(div().text_size(13).font_semibold().text_color(t.foreground).child("Agent Board")),
      )
      .child(
        h_flex()
          .gap(6)
          .items_center()
          .flex_none()
          .child(summaryPill("pill-blocked", "needs you", data.needsYou.length, t.blocked, data.needsYou[0]))
          .child(summaryPill("pill-working", "working", data.working.length, t.working, data.working[0]))
          .child(summaryPill("pill-done", "done", data.done.length, t.done, data.done[0])),
      )
      .when(machineList.length > 1, (el) =>
        el.child(
          h_flex()
            .ml(6)
            .p(2)
            .gap(2)
            .items_center()
            .rounded(8)
            .bg(t.raised)
            .flex_none()
            .child(filterPill("filter-all", "All", null))
            .children(
              machineList.map((m) =>
                filterPill(
                  `filter-${m.name ?? "local"}`,
                  m.name ?? "Local",
                  m.name ?? "__local__",
                  m.name ? "server" : "monitor",
                ),
              ),
            ),
        ),
      )
      .child(div().flex_1())
      .child(
        own(h_flex())
          .id("ab-new-agent")
          .h(28)
          .px(10)
          .gap(5)
          .flex_none()
          .items_center()
          .rounded(7)
          .bg(t.solid)
          .text_color(t.solid_foreground)
          .text_size(12)
          .font_medium()
          .cursor_pointer()
          .hover((s) => s.opacity(0.9))
          .tooltip("Start new agent or terminal")
          .on_click(() => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }))
          .child(svg("mods/workspace-chrome/plus.svg").size(13).flex_none())
          .child("New"),
      )
      .child(btn("ab-palette", "search", "Command palette", () => run("app.palette")))
      .child(
        btn(
          "ab-drawer",
          "panel-bottom",
          drawerOpen ? "Hide terminal drawer" : "Show terminal drawer",
          () => run("layout.toggle", { id: "terminal-drawer" }),
          drawerOpen,
        ),
      )
      .child(btn("ab-layout", "layers", "Switch layout (Ctrl+Shift+L)", () => run("layout.switch")))
      .child(btn("ab-settings", "settings", "Settings", () => run("app.settings")))
      .when(Boolean(w.buttons), (el) =>
        el.child(
          h_flex()
            .ml(4)
            .gap(windows ? 4 : 6)
            .items_center()
            .flex_none()
            .child(windowBtn("ab-min", "min", "Minimize", "window.minimize"))
            .child(
              windowBtn(
                "ab-max",
                w.maximized ? "restore" : "max",
                w.maximized ? "Restore" : "Maximize",
                "window.maximize",
              ),
            )
            .child(windowBtn("ab-close", "close", "Close window", "window.close")),
        ),
      );
  }

  renderTerminalHeader(t) {
    const allAgents = agents();
    const focusAddr = focused()?.agent;
    const active = allAgents.find((a) => a.address === focusAddr) ?? allAgents[0] ?? null;

    if (!active) {
      return h_flex()
        .size_full()
        .px(14)
        .items_center()
        .justify_between()
        .bg(t.chrome)
        .border_b(1)
        .border_color(t.border)
        .text_size(12)
        .text_color(t.dim)
        .child(
          h_flex()
            .gap(8)
            .items_center()
            .child(svg("mods/workspace-chrome/terminal.svg").size(14).flex_none().text_color(t.dim))
            .child("No active agent selected — click + New above to start an agent."),
        )
        .child(
          div()
            .id("th-hide-empty")
            .p(4)
            .rounded(6)
            .text_color(t.dim)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .cursor_pointer()
            .tooltip("Hide terminal drawer")
            .on_click(() => run("layout.hide", { id: "terminal-drawer" }))
            .child(svg("mods/workspace-chrome/x.svg").size(13)),
        );
    }

    const meta = buildMetadata([active], panes(), spaces()).get(active.address);
    const pic = programIcon(active.program, 15, t.foreground);

    const actionBtn = (id, label, iconName, onClick) =>
      h_flex()
        .id(id)
        .h(24)
        .px(8)
        .gap(5)
        .flex_none()
        .items_center()
        .rounded(6)
        .text_size(11.5)
        .text_color(t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(onClick)
        .when(Boolean(iconName), (el) => el.child(svg(`mods/workspace-chrome/${iconName}.svg`).size(12).flex_none()))
        .when(Boolean(label), (el) => el.child(label));

    return h_flex()
      .size_full()
      .px(12)
      .gap(8)
      .items_center()
      .bg(t.chrome)
      .border_b(1)
      .border_color(t.border)
      .text_size(12.5)
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().font_semibold().text_color(t.foreground).truncate().max_w(260).child(meta.title))
      .child(div().text_color(t.dim).child("·"))
      .child(div().text_color(t.muted).truncate().max_w(180).child(meta.spaceName))
      .when(Boolean(meta.branch), (el) =>
        el.child(
          h_flex()
            .gap(4)
            .items_center()
            .px(6)
            .h(20)
            .rounded(5)
            .bg(t.raised)
            .text_size(11)
            .text_color(t.muted)
            .flex_none()
            .child(svg("mods/workspace-chrome/git-branch.svg").size(11).flex_none())
            .child(div().max_w(140).truncate().child(meta.branch)),
        ),
      )
      .when(Boolean(meta.machine), (el) =>
        el.child(
          h_flex()
            .gap(4)
            .items_center()
            .px(6)
            .h(20)
            .rounded(5)
            .bg(withAlpha(t.accent, "22"))
            .text_size(11)
            .text_color(t.accent)
            .font_medium()
            .flex_none()
            .child(svg("mods/workspace-chrome/server.svg").size(11).flex_none())
            .child(meta.machine),
        ),
      )
      .child(this.statusBadge(t, active.status))
      .child(div().flex_1())
      .child(
        actionBtn("th-open-main", "Open workspace", "layers", () => {
          run("pane.focus", { pane: active.pane });
          run("layout.switch", { name: "main" });
        }),
      )
      .child(
        div()
          .id("th-hide")
          .p(4)
          .rounded(6)
          .text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .cursor_pointer()
          .tooltip("Hide terminal drawer")
          .on_click(() => run("layout.hide", { id: "terminal-drawer" }))
          .child(svg("mods/workspace-chrome/x.svg").size(13)),
      );
  }

  renderCard(t, card, colKey, meta, focusedAddr, listed, now, compact) {
    const { agent: a, helpers } = card;
    const info = meta.get(a.address);
    const isFocused = a.address === focusedAddr;
    const isHovered = this.hovered === a.address;
    const pic = programIcon(a.program, 16, t.foreground);
    const since = a.since ?? this.changed[a.address]?.at ?? null;
    const elapsed = since ? age(now - since) : "";

    const borderColor = isFocused
      ? t.accent
      : colKey === "blocked"
        ? withAlpha(t.blocked, "77")
        : colKey === "done" && a.status === "done"
          ? withAlpha(t.done, "66")
          : t.border;

    const cardBg = isFocused ? t.surface ?? t.raised : t.background;

    const chip = (text, iconName = null, color = t.muted, bg = t.raised) =>
      h_flex()
        .h(20)
        .px(6)
        .gap(4)
        .items_center()
        .rounded(5)
        .bg(bg)
        .text_size(11)
        .text_color(color)
        .max_w(170)
        .when(Boolean(iconName), (el) => el.child(svg(`mods/workspace-chrome/${iconName}.svg`).size(11).flex_none()))
        .child(div().min_w(0).truncate().child(text));

    return v_flex()
      .id(`card-${a.address}`)
      .w_full()
      .flex_none()
      .p(compact ? 9 : 12)
      .gap(compact ? 6 : 8)
      .rounded(10)
      .bg(cardBg)
      .border_1()
      .border_color(borderColor)
      .shadow_sm()
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_hover((over, cx) => {
        if (over) this.hovered = a.address;
        else if (this.hovered === a.address) this.hovered = null;
        cx.notify();
      })
      .on_click((e) => {
        if (e.click_count === 2) {
          run("terminal.peek", { terminal: a.address });
        } else {
          this.focusAgent(a);
        }
      })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        openOverlay({
          mod: "menu",
          kind: "popup",
          width: 220,
          props: { tab: "pane", target: { pane: a.pane, terminal: a.address } },
        });
      })
      // Top row: program icon, title, pin, elapsed time
      .child(
        h_flex()
          .w_full()
          .gap(8)
          .items_center()
          .when(Boolean(pic), (el) => el.child(pic))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(13)
              .font_semibold()
              .text_color(a.status === "idle" && !isFocused ? t.muted : t.foreground)
              .child(info.title),
          )
          .when(a.pinned || isHovered, (el) =>
            el.child(
              div()
                .id(`card-pin-${a.address}`)
                .p(3)
                .rounded(5)
                .flex_none()
                .text_color(a.pinned ? t.accent : t.dim)
                .hover((s) => s.bg(t.raised).text_color(t.foreground))
                .tooltip(a.pinned ? "Unpin" : "Pin to top of column")
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  run("terminal.pin", { terminal: a.address, pinned: !a.pinned });
                })
                .child(svg(`mods/workspace-chrome/${a.pinned ? "pin-off" : "pin"}.svg`).size(12)),
            ),
          )
          .when(Boolean(elapsed), (el) =>
            el.child(div().flex_none().text_size(11).text_color(t.dim).child(elapsed)),
          ),
      )
      // Middle row: space, branch, machine, status pill
      .child(
        h_flex()
          .w_full()
          .flex_wrap()
          .gap(6)
          .items_center()
          .child(chip(info.spaceName, "folder", t.muted, t.raised))
          .when(Boolean(info.branch), (el) => el.child(chip(info.branch, "git-branch", t.muted, t.raised)))
          .when(Boolean(info.machine), (el) =>
            el.child(chip(info.machine, "server", t.accent, withAlpha(t.accent, "20"))),
          )
          .when(!compact && info.programName !== info.title, (el) =>
            el.child(div().text_size(11).text_color(t.dim).child(info.programName)),
          )
          .when(colKey === "done", (el) => el.child(div().flex_1()).child(this.statusBadge(t, a.status))),
      )
      // Helpers / sub-agents (if any)
      .when(helpers.length > 0, (el) =>
        el.child(
          v_flex()
            .w_full()
            .pt(6)
            .gap(4)
            .border_t(1)
            .border_color(t.border)
            .children(
              helpers.map(({ terminal: k, status }) => {
                const kPic = programIcon(k.program, 13, t.muted);
                const kName = k.name || k.template || k.program?.name || k.address;
                return h_flex()
                  .id(`card-helper-${a.address}-${k.address}`)
                  .h(24)
                  .px(6)
                  .gap(6)
                  .rounded(6)
                  .items_center()
                  .bg(t.chrome)
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => {
                    cx.stop_propagation();
                    if (listed.has(k.address)) run("agent.focus", { terminal: k.address });
                    else run("terminal.peek", { terminal: k.address });
                  })
                  .when(Boolean(kPic), (e) => e.child(kPic))
                  .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(kName))
                  .child(this.statusBadge(t, status));
              }),
            ),
        ),
      );
  }

  renderColumn(t, spec, cards, meta, focusedAddr, listed, now, compact) {
    const headerIcon =
      spec.key === "working" && cards.length > 0
        ? svg("mods/workspace-chrome/spinner.svg").size(13).flex_none().text_color(spec.color).spin(900)
        : spec.key === "done"
          ? svg("mods/workspace-chrome/circle-check.svg").size(14).flex_none().text_color(spec.color)
          : div().size(8).rounded_full().flex_none().bg(cards.length > 0 ? spec.color : t.dim);

    return v_flex()
      .flex_1()
      .min_w(0)
      .h_full()
      .min_h(0)
      .rounded(12)
      .bg(t.chrome)
      .border_1()
      .border_color(spec.key === "blocked" && cards.length > 0 ? withAlpha(t.blocked, "55") : t.border)
      // Column header
      .child(
        h_flex()
          .h(40)
          .px(12)
          .gap(8)
          .flex_none()
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(headerIcon)
          .child(
            div()
              .text_size(13)
              .font_semibold()
              .text_color(cards.length > 0 && spec.key === "blocked" ? t.blocked : t.foreground)
              .child(spec.title),
          )
          .child(
            h_flex()
              .h(20)
              .px(7)
              .items_center()
              .justify_center()
              .rounded_full()
              .bg(cards.length > 0 ? withAlpha(spec.color, "22") : t.raised)
              .text_size(11.5)
              .font_semibold()
              .text_color(cards.length > 0 ? spec.color : t.dim)
              .child(String(cards.length)),
          )
          .child(div().flex_1())
          .when(Boolean(spec.hint), (el) => el.child(div().text_size(11).text_color(t.dim).child(spec.hint))),
      )
      // Cards list
      .child(
        v_flex()
          .id(`col-${spec.key}`)
          .flex_1()
          .min_h(0)
          .p(10)
          .gap(8)
          .overflow_y_scrollbar()
          .mode("hover")
          .when(cards.length === 0, (el) =>
            el.child(
              v_flex()
                .flex_1()
                .py(28)
                .px(16)
                .gap(6)
                .items_center()
                .justify_center()
                .text_size(12)
                .text_color(t.dim)
                .child(spec.empty),
            ),
          )
          .children(
            cards.map((card) =>
              this.renderCard(t, card, spec.key, meta, focusedAddr, listed, now, compact),
            ),
          ),
      );
  }

  renderBoard(t) {
    const opts = layoutOptions();
    const showIdle = opts.show_idle !== false;
    const compact = opts.card_density === "compact";
    const machineFilter = shared("agent-board.machine") ?? null;
    const now = Date.now();
    const data = buildBoardData(this.changed, showIdle, machineFilter);
    this.trackChanges(data.allAgents, now);

    const ordered = [...data.needsYou, ...data.working, ...data.done];
    setAgentOrder(ordered.map((c) => c.agent.address));

    const meta = buildMetadata(
      ordered.map((c) => c.agent),
      panes(),
      spaces(),
    );
    const focusedAddr = focused()?.agent ?? null;

    const columns = [
      {
        key: "blocked",
        title: "Needs you",
        color: t.blocked,
        cards: data.needsYou,
        hint: data.needsYou.length > 0 ? "Action required" : "",
        empty: "No agents waiting on you",
      },
      {
        key: "working",
        title: "Working",
        color: t.working,
        cards: data.working,
        hint: data.working.length > 0 ? "In progress" : "",
        empty: "No agents currently working",
      },
      {
        key: "done",
        title: "Done",
        color: t.done,
        cards: data.done,
        hint: showIdle ? "Finished & idle" : "Unread only",
        empty: "Finished agents show up here",
      },
    ];

    return h_flex()
      .size_full()
      .min_h(0)
      .p(12)
      .gap(12)
      .bg(t.canvas ?? t.background)
      .children(
        columns.map((col) =>
          this.renderColumn(t, col, col.cards, meta, focusedAddr, data.listed, now, compact),
        ),
      );
  }

  render() {
    const t = theme();
    if (this.part === "bar") return this.renderBar(t);
    if (this.part === "terminal-header") return this.renderTerminalHeader(t);
    return this.renderBoard(t);
  }
}

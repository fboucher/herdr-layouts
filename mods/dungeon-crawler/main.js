// Dungeon Crawler: every agent is a hero, every tab a room, every space a floor.
// One mod, four parts picked by props.part: banner (top), party (left), pane (pane header), dungeon (bottom).

import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, checking, closeOverlay, knownAgents, openOverlay, panes, props, run, setAgentOrder, spaces, updates, window as win } from "herdr";
import { Dungeon, CLASSES, STATE, heroOf, classOf, idleLabel, openRecruit } from "./dungeon.js";

const ART = "mods/dungeon-crawler/art";
const GOLD = "#e8a33d";
const TEXT = "#efe6d0";
const MUTED = "#8a82a6";
const EDGE = "#3b3650";
const EDGE_HI = "#4a4468";
const PANEL = "#17141f";
const CARD = "#1d1a28";
const RAISED = "#2a2540";
const TITLE = "Cinzel";
const UI = "Alegreya Sans";
const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"];
const roman = (n) => ROMAN[n] ?? String(n + 1);
const alpha = (hex, a) => (hex.length === 7 ? hex + a : hex);
const stop = (_e, cx) => cx.stop_propagation();

/** A hero's face: the head of its standing sprite, cropped in a small square. */
function portrait(h, size) {
  const k = size / 28;
  return div().w(size).h(size).flex_none().relative().overflow_hidden().rounded(3)
    .bg("#0f0d16").border_1().border_color(alpha(CLASSES[h.cls].color, "aa"))
    .child(image(`${ART}/heros/${h.cls}${h.look}/idle_a.png`).absolute().left(-8 * k).top(-5 * k).w(48 * k).h(66 * k));
}

function hpBar(color, frac, w) {
  return div().w(w).h(5).rounded(2).bg("#0a0810").border_1().border_color(EDGE)
    .child(div().h_full().w(Math.max(2, (w - 2) * frac)).rounded(2).bg(color));
}

const HP = { working: 0.7, blocked: 0.25, done: 1, idle: 1 };

function stateLabel(st, a) {
  const s = STATE[st] ?? STATE.idle;
  const el = div().text_size(14).font_family(UI).text_color(s.color);
  if (st === "working") return el.frames(["⚔ in combat", "⚔ in combat.", "⚔ in combat..", "⚔ in combat..."], 400);
  if (st === "blocked") return el.child("☠ trapped!").loop("opacity", { from: 0.4, to: 1, period: 700 });
  if (st === "done") return el.child("♦ found loot");
  const idle = a ? idleLabel(a) : "training";
  return el.frames([`✦ ${idle}`, `✦ ${idle}.`, `✦ ${idle}..`, `✦ ${idle}...`], 600);
}

function iconButton(id, glyph, onClick, color) {
  return div().id(id).w(24).h(22).rounded(3).flex_none().flex().items_center().justify_center()
    .text_size(13).text_color(color ?? MUTED)
    .hover((s) => s.bg(EDGE).text_color(GOLD))
    .on_mouse_down("left", stop).on_click(() => onClick()).child(glyph);
}

export default class DungeonCrawler extends View {
  init(p, cx) {
    this.part = props()?.part ?? "banner";
    this.now = Date.now();
    if (this.part === "dungeon") {
      this.world = new Dungeon();
      this.world.init(cx);
    }
    if (this.part === "recruit") {
      this.known = null;
      cx.spawn(async (cx) => {
        try { this.known = await knownAgents(); } catch { this.known = []; }
        cx.notify();
      });
      return;
    }
    if (!checking()) {
      cx.timer.every(this.part === "dungeon" ? 1000 : 30000, (cx) => {
        const t = Date.now();
        if (this.part === "dungeon") {
          if (this.world.walkDone(t) && win()?.visible) cx.notify();
          if (t - this.now >= 30000) this.now = t;
        } else {
          this.now = t;
          if (win()?.visible) cx.notify();
        }
      });
    }
  }

  // ── banner ───────────────────────────────────────────────────────────────
  plaque(label, value, color) {
    return v_flex().px(11).h(36).justify_center().rounded(4)
      .bg("#0f0d16").border_1().border_color(EDGE_HI)
      .child(div().text_size(10).font_family(TITLE).text_color(MUTED).child(label.toUpperCase()))
      .child(div().text_size(15).font_family(UI).font_semibold().text_color(color).child(value));
  }

  renderBanner() {
    const sp = spaces();
    const list = agents();
    const idx = Math.max(0, sp.findIndex((s) => s.active));
    const count = (s) => list.filter((a) => a.status === s).length;
    const blocked = count("blocked");
    const clock = new Date(this.now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    const first = list.find((a) => a.status === "blocked");
    return h_flex().size_full().px(16).pl(84).gap(10).items_center()
      .bg("#1c1827").border_b(2).border_color(EDGE_HI)
      .child(h_flex().gap(10).items_center()
        .child(image(`${ART}/props/skull.png`).w(24).h(18))
        .child(v_flex()
          .child(div().text_size(17).font_family(TITLE).font_semibold().text_color(GOLD).child("DUNGEON CRAWLER"))
          .child(div().text_size(12).font_family(UI).text_color(MUTED).child(sp[idx] ? `floor ${roman(idx)} · ${sp[idx].name}` : "the stairs are dark"))))
      .child(div().w(12))
      .child(this.plaque("Depth", `${sp.length ? idx + 1 : 0} / ${sp.length}`, TEXT))
      .child(this.plaque("Party", `${list.length}`, TEXT))
      .child(this.plaque("In combat", `${count("working")}`, STATE.working.color))
      .child(this.plaque("Loot", `${count("done")}`, STATE.done.color))
      .child(div().flex_1())
      .when(blocked > 0, (el) => el.child(
        div().id("trap-alert").h(30).px(12).rounded(4).flex_none().flex().items_center()
          .bg(alpha("#ff6a5a", "2e")).border_1().border_color("#ff6a5a")
          .text_size(14).font_family(UI).font_semibold().text_color("#ff8a7a")
          .loop("opacity", { from: 0.55, to: 1, period: 900 })
          .on_mouse_down("left", stop)
          .on_click(() => first && run("agent.focus", { terminal: first.address }))
          .child(`☠ ${blocked} hero${blocked > 1 ? "es" : ""} trapped`)))
      .child(div().text_size(15).font_family(UI).text_color(MUTED).child(clock));
  }

  // ── party ────────────────────────────────────────────────────────────────
  bigButton(id, label, onClick) {
    return div().id(id).flex_1().h(30).rounded(4).flex().items_center().justify_center()
      .bg(RAISED).border_1().border_color(EDGE_HI).text_size(14).font_family(UI).text_color(TEXT)
      .hover((s) => s.bg(EDGE).border_color(GOLD).text_color(GOLD))
      .on_click(onClick).child(label);
  }

  // The machine picker and Settings, as Herdr's sidebar has them: the machine of the
  // floor you're on (or this computer), its menu, and a gear with a dot when an update waits.
  partyFooter() {
    const machine = spaces().find((s) => s.active)?.machine ?? null;
    const glyph = (name, size) => svg(`mods/workspace-chrome/${name}.svg`).size(size).flex_none();
    const { app, mode } = updates();
    const update = Boolean(app.ready || (app.available && !(mode === "auto" && app.downloading)));
    return h_flex().h(36).flex_none().px(8).gap(6).items_center().justify_between().border_t(1).border_color(EDGE)
      .child(h_flex().id("dc-machines").h(26).min_w(0).px(8).gap(8).items_center().rounded(4)
        .text_size(14).font_family(UI).text_color(MUTED)
        .hover((s) => s.bg(RAISED).text_color(GOLD)).cursor_pointer()
        .on_click(() => openOverlay({ mod: "sheet-side", kind: "popup", width: 220, height: 320, props: { menu: "machines" } }))
        .child(glyph(machine ? "server" : "monitor", 15))
        .child(div().min_w(0).truncate().child(machine ?? "This computer"))
        .child(glyph("chevron-down", 13)))
      .child(div().id("dc-settings").relative().w(26).h(26).flex_none().flex().items_center().justify_center().rounded(4)
        .text_color(MUTED).hover((s) => s.bg(RAISED).text_color(GOLD)).cursor_pointer()
        .tooltip(update ? "Settings · an update is ready" : "Settings")
        .on_click(() => run("app.settings"))
        .child(glyph("settings", 15))
        .when(update, (el) => el.child(div().absolute().top(3).right(3).size(5).rounded_full().bg(GOLD))));
  }

  renderParty() {
    const sp = spaces();
    const list = agents();
    const byTab = {};
    for (const a of list) (byTab[a.tab] ??= []).push(a);
    setAgentOrder(list.map((a) => a.address));
    const floors = sp.map((s, i) => {
      const edge = s.status === "blocked" ? "#ff6a5a" : s.active ? GOLD : EDGE;
      return v_flex().id(`floor-${s.id}`).gap(3).p(8).rounded(4)
        .bg(s.active ? RAISED : CARD).border_1().border_color(edge)
        .hover((st) => st.bg(RAISED))
        .on_click(() => run("space.select", { id: s.id }))
        .child(h_flex().gap(8).items_center()
          .child(div().text_size(12).font_family(TITLE).font_semibold().text_color(GOLD).child(`FLOOR ${roman(i)}`))
          .child(div().flex_1().truncate().text_size(14).font_family(UI).text_color(TEXT).child(s.name))
          .when(s.status, (el) => el.child(div().w(8).h(8).rounded_full().bg(STATE[s.status]?.color ?? MUTED))))
        .children(s.tabs.map((tab) => {
          const here = tab.active && s.active;
          return v_flex().id(`room-${tab.id}`).gap(3).px(6).py(3).rounded(3)
            .bg(here ? EDGE : "#00000000").hover((st) => st.bg(EDGE))
            .on_click(() => { run("space.select", { id: s.id }); run("tab.select", { id: tab.id }); })
            .child(h_flex().gap(6).items_center()
              .child(div().text_size(10).text_color(MUTED).child("▪"))
              .child(div().flex_1().truncate().text_size(13).font_family(UI).text_color(here ? TEXT : "#a8a0c4").child(`Room ${tab.name}`)))
            .children((byTab[tab.id] ?? []).map((a) => {
              const h = heroOf(a);
              return h_flex().id(`m-${a.address}`).gap(7).pl(10).items_center()
                .on_mouse_down("left", stop)
                .on_click(() => run("agent.focus", { terminal: a.address }))
                .child(portrait(h, 24))
                .child(v_flex().flex_1().min_w(0)
                  .child(div().truncate().text_size(13).font_family(UI).font_semibold().text_color(TEXT).child(h.name))
                  .child(div().truncate().text_size(11).font_family(UI).text_color(CLASSES[h.cls].color).child(`${CLASSES[h.cls].name} · ${STATE[a.status]?.label}`)))
                .child(hpBar(STATE[a.status]?.color ?? MUTED, HP[a.status] ?? 1, 34));
            }));
        }));
    });
    return v_flex().size_full().bg(PANEL)
      .child(h_flex().h(36).px(12).items_center().border_b(1).border_color(EDGE)
        .child(div().flex_1().text_size(13).font_family(TITLE).font_semibold().text_color(GOLD).child("THE PARTY"))
        .child(div().text_size(13).font_family(UI).text_color(MUTED).child(`${list.length} hero${list.length === 1 ? "" : "es"}`)))
      .child(v_flex().id("party-scroll").flex_1().gap(6).p(8).overflow_y_scrollbar()
        .children(floors)
        .when(!sp.length, (el) => el.child(div().p(12).text_size(14).font_family(UI).text_color(MUTED).child("The stairs are dark. Descend with + Floor."))))
      .child(h_flex().gap(6).p(8).border_t(1).border_color(EDGE)
        .child(this.bigButton("btn-hero", "+ Hero", () => openRecruit()))
        .child(this.bigButton("btn-room", "+ Room", () => run("tab.new", {})))
        .child(this.bigButton("btn-floor", "+ Floor", () => run("space.new", {}))))
      .child(this.partyFooter());
  }

  // ── pane header ──────────────────────────────────────────────────────────
  renderPane() {
    const { pane, terminal } = props() ?? {};
    const p = panes().find((x) => x.pane === pane);
    const a = agents().find((x) => x.pane === pane);
    const h = heroOf(a ?? { address: terminal ?? pane ?? "", program: p?.program, app: p?.app });
    return h_flex().size_full().px(8).gap(8).items_center()
      .bg("#1d1a28").border_b(1).border_color(EDGE_HI)
      .child(portrait(h, 22))
      .child(div().text_size(14).font_family(UI).font_semibold().text_color(TEXT).child(h.title))
      .child(a ? stateLabel(a.status, a) : div().text_size(13).font_family(UI).text_color(MUTED).child("on guard"))
      .child(div().flex_1().truncate().text_size(13).font_family(UI).text_color(MUTED).child([p?.title, p?.branch ? `⎇ ${p.branch}` : null].filter(Boolean).join("  ")))
      .child(iconButton(`sr-${pane}`, "▯", () => run("pane.split", { pane, direction: "right" })))
      .child(iconButton(`sd-${pane}`, "▭", () => run("pane.split", { pane, direction: "down" })))
      .child(iconButton(`z-${pane}`, "⤢", () => run("pane.zoom", { pane })))
      .child(iconButton(`x-${pane}`, "✕", () => run("pane.close", { pane }), "#c8584a"));
  }

  // ── recruit dialog ───────────────────────────────────────────────────────
  renderRecruit() {
    const pick = (argv) => { run("tab.new", argv ? { argv } : {}); const o = props()?.overlay; if (o) closeOverlay(o); };
    const row = (id, h, title, sub, enabled, argv) =>
      h_flex().id(id).gap(10).px(10).py(7).items_center().rounded(4).bg(CARD).border_1().border_color(EDGE)
        .opacity(enabled ? 1 : 0.45)
        .when(enabled, (el) => el.hover((s) => s.bg(RAISED).border_color(GOLD)).on_click(() => pick(argv)))
        .child(portrait(h, 34))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(16).font_family(UI).font_semibold().text_color(TEXT).child(title))
          .child(div().truncate().text_size(13).font_family(UI).text_color(CLASSES[h.cls].color).child(sub)));
    const hero = (cls) => ({ cls, look: 0 });
    const list = this.known ?? [];
    return v_flex().size_full().bg(PANEL).p(14).gap(8)
      .child(div().text_size(16).font_family(TITLE).font_semibold().text_color(GOLD).child("RECRUIT A HERO"))
      .child(div().text_size(13).font_family(UI).text_color(MUTED).child("Pick the agent to send into the dungeon. It starts in a new room."))
      .child(v_flex().id("recruit-list").flex_1().gap(6).overflow_y_scrollbar()
        .child(row("rec-shell", hero("fighter"), "Shell", "Fighter · a plain terminal on guard", true, null))
        .children(list.map((k) => {
          const cls = classOf(k, null);
          return row(`rec-${k.key}`, hero(cls), k.name, `${CLASSES[cls].name} · ${k.installed ? "installed" : "not installed"}`, k.installed, k.run);
        }))
        .when(this.known === null, (el) => el.child(div().p(8).text_size(13).font_family(UI).text_color(MUTED).child("Looking for agents…")))
        .when(this.known !== null && !list.length, (el) => el.child(div().p(8).text_size(13).font_family(UI).text_color(MUTED).child("No agents found in programs.json."))));
  }

  render(cx) {
    switch (this.part) {
      case "recruit": return this.renderRecruit();
      case "party": return this.renderParty();
      case "pane": return this.renderPane();
      case "dungeon": return this.world.render(cx, this);
      default: return this.renderBanner();
    }
  }
}

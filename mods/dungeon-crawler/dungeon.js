// The dungeon (bottom strip): seven rooms side by side, 3000x400 logical px, baked by tools/gen_art.py.
// Every agent is a hero. Its class (from its program) decides its room; working = fighting a monster
// there, idle = resting at the campfire, blocked = trapped (red ring, "!"), done = a chest full of loot.
// Heroes walk between rooms. Frames swap natively (two stacked images with opposite opacity loops),
// walking is a native left/top transition: the only timer is a 1 s check for finished walks.

import { div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, panes, run, setAgentOrder, focused, openOverlay } from "herdr";

const ART = "mods/dungeon-crawler/art";
const WORLD = { w: 3000, h: 400 };
const PANEL = 262;
const GOLD = "#e8a33d";
const stop = (_e, cx) => cx.stop_propagation();

export const hash = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

// ── the rooms ──────────────────────────────────────────────────────────────
const RW = 1500 / 7; // art px
const roomX = (i) => Math.floor(i * RW) * 2;
const ROOM_W = RW * 2;

/** Opens the recruit dialog: every agent installed here, each with the class it plays in the dungeon. */
export const openRecruit = () => openOverlay({ mod: "dungeon-crawler", props: { part: "recruit" }, kind: "dialog", width: 380, height: 460 });

export const ROOMS = [
  { key: "archery", name: "Archery Hall", cls: "ranger" },
  { key: "sanctum", name: "Arcane Sanctum", cls: "mage" },
  { key: "forge", name: "Dwarven Forge", cls: "artificer" },
  { key: "camp", name: "Rest Cavern", cls: null },
  { key: "chapel", name: "Chapel of Light", cls: "cleric" },
  { key: "den", name: "Thieves' Den", cls: "rogue" },
  { key: "guard", name: "Guardroom", cls: "fighter" },
];
const ROOM_OF = Object.fromEntries(ROOMS.filter((r) => r.cls).map((r, _) => [r.cls, ROOMS.indexOf(r)]));
const ENEMIES = { archery: ["goblin", "bat"], sanctum: ["bat", "slime"], forge: ["slime", "goblin"], chapel: ["skeleton", "bat"], den: ["spider", "goblin"], guard: ["skeleton", "goblin"] };

const SPOTS_REL = [[0.28, 300], [0.5, 350], [0.18, 358], [0.62, 306], [0.74, 352], [0.4, 378]];
const spotsOf = (room) => SPOTS_REL.map(([fx, y]) => [Math.round(roomX(room) + fx * ROOM_W), y]);
const FIRE = [1500, 286];
const REST = [[1440, 334], [1566, 338], [1396, 304], [1606, 308], [1500, 364], [1350, 342], [1656, 346]];

// Torches and candles (art px of the wall, same as the generator) and live glows (logical px).
const TORCHES = [[roomX(0) / 2 + 92, 46], [roomX(1) / 2 + 108, 52], [roomX(6) / 2 + 88, 52], [roomX(4) / 2 + 83, 58], [roomX(4) / 2 + 130, 58]];
const GLOWS = [
  { at: [FIRE[0], 250], size: 220, color: "#ffa12b", period: 700 },
  { at: [roomX(2) + 140 + 70 + 0, 150], size: 190, color: "#ff7a1f", period: 620 },
  { at: [roomX(1) + 256, 286], size: 220, color: "#a060ff", period: 2200 },
  { at: [roomX(1) + 146, 156], size: 70, color: "#6ac8ff", period: 1900 },
  { at: [roomX(4) + 214, 100], size: 190, color: "#9ec0ff", period: 3200 },
  { at: [roomX(5) + 202, 68], size: 130, color: "#5af07a", period: 1700 },
];
const SCONCE_GLOW = TORCHES.map(([x, y]) => ({ at: [x * 2, y * 2 - 12], size: 90, color: "#ff9a3c", period: 480 + (x % 5) * 70 }));

// ── heroes ─────────────────────────────────────────────────────────────────
export const CLASSES = {
  mage: { name: "Wizard", color: "#b890f0", verb: "casts" },
  artificer: { name: "Artificer", color: "#e0b060", verb: "hammers" },
  cleric: { name: "Cleric", color: "#f0d878", verb: "smites" },
  ranger: { name: "Ranger", color: "#8cbf62", verb: "shoots" },
  rogue: { name: "Rogue", color: "#6ba0d4", verb: "stabs" },
  fighter: { name: "Fighter", color: "#e0584a", verb: "slashes" },
};
const NAMES = ["Grimbold", "Mira", "Thok", "Elowen", "Brannoc", "Zella", "Korin", "Vex", "Sable", "Dunstan", "Ysolde", "Rurik", "Nyx", "Orsk", "Hilda", "Tamsin"];
export const STATE = {
  working: { label: "in combat", color: "#f0a63a" },
  blocked: { label: "trapped!", color: "#ff6a5a" },
  done: { label: "found loot", color: "#8cd66a" },
  idle: { label: "resting", color: "#9a92b4" },
  guard: { label: "on guard", color: "#9aa4b1" },
};

export function classOf(program, app) {
  const s = `${program?.key ?? ""} ${program?.name ?? ""} ${app ?? ""}`.toLowerCase();
  if (program?.shell) return "fighter";
  if (/claude/.test(s)) return "mage";
  if (/codex/.test(s)) return "artificer";
  if (/gemini/.test(s)) return "cleric";
  if (/opencode|\bpi\b|amp|cursor/.test(s)) return "ranger";
  return "rogue";
}

export function heroOf(a) {
  const h = hash(a.address ?? "");
  const cls = classOf(a.program, a.app);
  return { cls, look: h % 3, name: NAMES[(h >>> 3) % NAMES.length], title: `${NAMES[(h >>> 3) % NAMES.length]} the ${CLASSES[cls].name}`, prog: a.program?.name ?? a.app ?? "shell" };
}

const dist = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);

/** Two stacked frames that swap natively: no timer, no redraw. */
function swap(dirA, dirB, w, h, period, live) {
  const A = image(dirA).absolute().left(0).top(0).w(w).h(h);
  const B = image(dirB).absolute().left(0).top(0).w(w).h(h);
  if (!live) return [A];
  return [A.loop("opacity", { from: -6, to: 7, period, easing: "linear" }), B.loop("opacity", { from: 7, to: -6, period, easing: "linear" })];
}

export class Dungeon {
  init(cx) {
    this.w = 1400; this.h = WORLD.h;
    this.camX = null; this.manual = false; this.lastFocus = null;
    this.mob = new Map();
    this.prev = null;
    this.drag = null;
    this.gotoAt = null;
    try { this.log = JSON.parse(localStorage.getItem("dungeon.chronicle") ?? "[]"); } catch { this.log = []; }
    this.live = true;
  }

  // ── chronicle ────────────────────────────────────────────────────────────
  say(text, kind, address) {
    try { this.log = JSON.parse(localStorage.getItem("dungeon.chronicle") ?? "[]"); } catch {}
    this.log.unshift({ at: Date.now(), text, kind, address });
    this.log = this.log.slice(0, 30);
    try { localStorage.setItem("dungeon.chronicle", JSON.stringify(this.log)); } catch {}
  }

  watch(list) {
    const now = new Map(list.map((a) => [a.address, a.status]));
    if (this.prev) {
      for (const a of list) {
        const was = this.prev.get(a.address);
        const h = heroOf(a);
        const room = ROOMS[a.status === "idle" ? 3 : ROOM_OF[h.cls]]?.name ?? "Dungeon";
        const quest = a.tab_name && !/^\d+$/.test(a.tab_name) ? ` “${a.tab_name.slice(0, 30)}”` : "";
        if (was === undefined) this.say(`[${room}] ${h.title} (${h.prog}) enters the dungeon`, a.status, a.address);
        else if (was !== a.status && !(a.status === "idle" && was === "done")) {
          const v = { working: `starts a fight${quest}`, blocked: "is trapped, needs help!", done: `found loot${quest}`, idle: "rests by the fire" }[a.status];
          this.say(`[${room}] ${h.title} ${v}`, a.status, a.address);
        }
      }
      for (const [addr] of this.prev) if (!now.has(addr)) this.say("[Gate] a hero leaves the dungeon", "idle", null);
    }
    this.prev = now;
  }

  // ── units and movement ───────────────────────────────────────────────────
  pos(m, t) {
    if (m.leg && t < m.leg.t1) {
      const k = Math.max(0, (t - m.leg.t0) / (m.leg.t1 - m.leg.t0));
      return { x: m.leg.a[0] + (m.leg.b[0] - m.leg.a[0]) * k, y: m.leg.a[1] + (m.leg.b[1] - m.leg.a[1]) * k, leg: m.leg };
    }
    return { x: m.x, y: m.y, leg: null };
  }

  units(list, t) {
    const taken = new Set();
    const goals = new Map();
    const want = list.map((a) => {
      const h = heroOf(a);
      const group = a.guard ? "guard" : a.status === "idle" ? "camp" : ROOM_OF[h.cls];
      const spots = group === "camp" ? REST : spotsOf(typeof group === "number" ? group : 6);
      return { a, h, group, spots };
    });
    for (const u of want) { // keep a hero on its spot while its group stays the same
      const m = this.mob.get(u.a.address);
      if (m && m.group === u.group && !taken.has(m.goal.join())) { taken.add(m.goal.join()); goals.set(u.a.address, m.goal); }
    }
    for (const u of want) {
      if (goals.has(u.a.address)) continue;
      const gset = u.group === "guard" ? spotsOf(6) : u.spots;
      let g = gset.find((p) => !taken.has(p.join()));
      if (!g) { const k = taken.size; const b = gset[k % gset.length]; g = [b[0] + 20 * (1 + Math.floor(k / gset.length)), b[1] + 6]; }
      taken.add(g.join());
      goals.set(u.a.address, g);
    }
    const out = [];
    const alive = new Set();
    for (const u of want) {
      const addr = u.a.address;
      alive.add(addr);
      const goal = goals.get(addr);
      let m = this.mob.get(addr);
      if (!m) { m = { x: goal[0], y: goal[1], goal, group: u.group, leg: null }; this.mob.set(addr, m); }
      else if (m.goal.join() !== goal.join()) {
        const here = this.pos(m, t);
        const d = dist([here.x, here.y], goal);
        m.leg = d < 4 ? null : { a: [here.x, here.y], b: goal, t0: t, t1: t + (d / 78) * 1000 };
        m.x = goal[0]; m.y = goal[1]; m.goal = goal; m.group = u.group;
      }
      if (m.leg && t >= m.leg.t1) m.leg = null;
      const p = this.pos(m, t);
      out.push({ a: u.a, h: u.h, x: p.x, y: p.y, leg: p.leg, group: u.group, goal });
    }
    for (const k of [...this.mob.keys()]) if (!alive.has(k)) this.mob.delete(k);
    return out;
  }

  unit(u, selected, t) {
    const { a, h } = u;
    const st = a.guard ? "guard" : a.status;
    const dir = `${ART}/heros/${h.cls}${h.look}`;
    const walking = Boolean(u.leg);
    const goingLeft = walking && u.leg.b[0] < u.leg.a[0];
    const anim = walking ? [goingLeft ? "walkl" : "walkr", 360]
      : st === "working" ? ["work", 640] : st === "idle" ? ["rest", 1800] : ["idle", 1400];
    const [name, period] = anim;
    const sitting = name === "rest";
    let el = div().id(`hero-${a.address}`).absolute().left(Math.round(walking ? u.leg.b[0] : u.x)).top(Math.round(walking ? u.leg.b[1] : u.y)).w(0).h(0);
    const dur = walking ? Math.max(16, u.leg.t1 - t) : 16;
    el = el.transition("left", { duration: dur, easing: "linear" }).transition("top", { duration: dur, easing: "linear" });

    // shadow and rings
    el = el.child(div().absolute().left(-20).top(-6).w(40).h(12).rounded_full().bg("#00000066"));
    if (selected) el = el.child(div().absolute().left(-27).top(-11).w(54).h(22).rounded_full().border_2().border_color("#7dff6a"));
    if (st === "blocked" && !walking) el = el.child(div().absolute().left(-27).top(-11).w(54).h(22).rounded_full().border_2().border_color("#ff4a3a").loop("opacity", { from: 0.2, to: 1, period: 460 }));
    if (st === "done" && !walking) el = el.child(div().absolute().left(-27).top(-11).w(54).h(22).rounded_full().border_2().border_color(GOLD).loop("opacity", { from: 0.4, to: 1, period: 1100 }));

    // the sprite
    const bob = walking ? { from: 0, to: -3, period: 360 } : null;
    let body = div().absolute().left(-24).top(-64).w(48).h(66)
      .children(swap(`${dir}/${name}_a.png`, `${dir}/${name}_b.png`, 48, 66, period, true));
    if (bob) body = body.loop("top", { from: -64, to: -67, period: 360 });
    el = el.child(body);
    el = el.child(div().id(`click-${a.address}`).absolute().left(-24).top(-64).w(48).h(66).cursor_pointer()
      .tooltip(`${h.title} · ${h.prog} · ${STATE[st]?.label}\n${a.space_name ?? ""} › ${a.tab_name ?? ""}`)
      .on_mouse_down("left", stop)
      .on_click(() => (a.guard ? run("pane.focus", { pane: a.pane }) : run("agent.focus", { terminal: a.address }))));

    const head = sitting ? -46 : -66;
    if (st === "blocked" && !walking) {
      el = el.child(image(`${ART}/props/bang.png`).absolute().left(-14).top(head - 38).w(27).h(33).loop("top", { from: head - 38, to: head - 46, period: 500 }));
      el = el.child(div().absolute().left(20).top(head - 2).h(22).px(7).rounded(3).bg("#ede0c0").border_2().border_color("#3a2418")
        .flex().items_center().whitespace_nowrap().text_size(14).text_color("#7a1f1f").font_family("Alegreya Sans").font_semibold()
        .frames(["Help!", "Help!", "Trapped!", "Trapped!"], 900));
    }
    if (st === "done" && !walking) {
      el = el.child(image(`${ART}/props/ques.png`).absolute().left(-14).top(head - 38).w(27).h(33).loop("top", { from: head - 36, to: head - 44, period: 900 }));
      for (const [dx, p, c] of [[-22, 1000, "#ffe9a0"], [22, 1300, "#fff2c0"], [4, 1700, "#ffd060"]]) {
        el = el.child(div().absolute().left(dx).top(head + 40).size(3).bg(c).loop("top", { from: head + 40, to: head - 6, period: p }).loop("opacity", { from: 1, to: 0, period: p }));
      }
    }
    if (st === "idle" && !walking) {
      el = el.child(div().absolute().left(14).top(head).text_size(15).font_semibold().text_color("#bfb6e0").font_family("Alegreya Sans")
        .loop("top", { from: head + 8, to: head - 16, period: 2600 }).loop("opacity", { from: 1, to: 0, period: 2600 }).child("z"));
    }
    if (selected) {
      el = el.child(div().absolute().left(-17).top(head - 8).w(34).h(6).bg("#120d16").border_1().border_color("#000000")
        .child(div().h_full().w(st === "blocked" ? 9 : 30).bg(st === "blocked" ? "#ff6a5a" : "#7dff6a")));
    }
    return el;
  }

  /** The monster a working hero fights, its hit flash (in step with the swing) and the damage numbers. */
  enemy(u, t) {
    const room = ROOMS[ROOM_OF[u.h.cls]]?.key ?? "guard";
    const pool = ENEMIES[room] ?? ENEMIES.guard;
    const kind = pool[(hash(u.a.address) + Math.floor(t / 45000)) % pool.length];
    const dir = `${ART}/mobs/${kind}`;
    const ex = Math.round(u.x + 56), ey = Math.round(u.y);
    const flying = kind === "bat";
    let el = div().id(`foe-${u.a.address}`).absolute().left(ex).top(ey).w(0).h(0);
    el = el.child(div().absolute().left(-18).top(-5).w(36).h(10).rounded_full().bg("#00000055"));
    let spr = div().absolute().left(-24).top(flying ? -62 : -46).w(48).h(48)
      .children(swap(`${dir}_a.png`, `${dir}_b.png`, 48, 48, 900, true));
    spr = spr.child(image(`${dir}_hit.png`).absolute().left(0).top(0).w(48).h(48).loop("opacity", { from: 7, to: -6, period: 640, easing: "linear" }));
    spr = spr.loop("left", { from: -24, to: -21, period: 640, easing: "linear" });
    el = el.child(spr);
    el = el.child(div().absolute().left(-10).top(-74).text_size(15).font_semibold().text_color("#ffd060").font_family("Alegreya Sans")
      .loop("top", { from: -66, to: -100, period: 1280 }).loop("opacity", { from: 1, to: 0, period: 1280 }).child(`-${3 + (hash(u.a.address) % 9)}`));
    return el;
  }

  chest(u) {
    return div().id(`chest-${u.a.address}`).absolute().left(Math.round(u.x + 30)).top(Math.round(u.y)).w(0).h(0)
      .child(image(`${ART}/props/chest_open.png`).absolute().left(-24).top(-26).w(48).h(30))
      .child(div().absolute().left(-8).top(-32).size(3).bg("#ffe9a0").loop("top", { from: -26, to: -50, period: 900 }).loop("opacity", { from: 1, to: 0, period: 900 }));
  }

  // ── world parts ──────────────────────────────────────────────────────────
  glow(g) {
    const s = g.size;
    return div().absolute().left(g.at[0] - s / 2).top(g.at[1] - s / 2).size(s).rounded_full().bg(`${g.color}12`)
      .loop("opacity", { from: 0.45, to: 1, period: g.period });
  }

  flame(x, y, w, h, a, b, period, k) {
    return div().absolute().left(x).top(y).w(w).h(h).children(swap(a, b, w, h, period + k * 13, true));
  }

  decor() {
    const out = [];
    for (const g of [...GLOWS, ...SCONCE_GLOW]) out.push(this.glow(g));
    for (const [i, [x, y]] of TORCHES.entries())
      out.push(this.flame(x * 2 - 6, (y - 2) * 2 - 22, 12, 24, `${ART}/props/torch_a.png`, `${ART}/props/torch_b.png`, 300, i));
    out.push(this.flame(FIRE[0] - 24, FIRE[1] - 38, 48, 39, `${ART}/props/fire_a.png`, `${ART}/props/fire_b.png`, 260, 0));
    // embers rising from the fire and the forge
    [[FIRE[0], FIRE[1] - 30, "#ffb43a"], [roomX(2) + 266, 150, "#ff9a2a"]].forEach(([x, y, c], n) => {
      for (let k = 0; k < 4; k++) {
        const p = 1800 + k * 430 + n * 90;
        out.push(div().absolute().left(x - 12 + k * 7).top(y).size(3).bg(c)
          .loop("top", { from: y, to: y - 70 - k * 14, period: p, easing: "linear" })
          .loop("left", { from: x - 12 + k * 7, to: x - 6 + k * 9, period: p, easing: "linear" })
          .loop("opacity", { from: 1, to: 0, period: p, easing: "linear" }));
      }
    });
    // two bats crossing the ceiling
    [[40, 9000], [70, 13000]].forEach(([y, p], n) => {
      out.push(div().absolute().left(0).top(y).w(48).h(48).children(swap(`${ART}/mobs/bat_a.png`, `${ART}/mobs/bat_b.png`, 48, 48, 260 + n * 40, true))
        .loop("left", { from: n ? WORLD.w : -60, to: n ? -60 : WORLD.w, period: p, easing: "linear" }));
    });
    return out;
  }

  hitboxes() {
    return ROOMS.map((r, i) => {
      let el = div().id(`room-${r.key}`).absolute().left(roomX(i)).top(0).w(Math.round(ROOM_W)).h(180)
        .tooltip(`${r.name}\ndouble-click to recruit a hero`)
        .on_click((e) => { if (e.click_count === 2) openRecruit(); });
      return el;
    });
  }

  cam(vw) {
    const max = Math.max(0, WORLD.w - vw);
    return Math.max(0, Math.min(max, this.camX ?? (WORLD.w / 2 - vw / 2)));
  }

  chronicle() {
    const tone = { blocked: "#ff8a7a", done: "#a8e68a", working: "#f5c26a", idle: "#b8b0d4" };
    return v_flex().absolute().left(10).top(8).gap(2).children(this.log.slice(0, 4).map((e, i) => {
      const tag = e.text.match(/^\[[^\]]+\]/)?.[0] ?? "";
      const d = new Date(e.at);
      return h_flex().id(`ev-${i}-${e.at}`).gap(6).px(7).h(21).items_center().rounded(3).bg("#0a0810c8").whitespace_nowrap().cursor_pointer()
        .opacity(i === 0 ? 1 : 0.92 - i * 0.16)
        .on_mouse_down("left", stop)
        .on_click(() => { if (e.address) run("agent.focus", { terminal: e.address }); })
        .font_family("Alegreya Sans").text_size(15)
        .child(div().text_color("#7a7290").child(`${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`))
        .child(div().text_color(tone[e.kind] ?? GOLD).child(tag))
        .child(div().text_color("#efe6d0").child(e.text.slice(tag.length).trim()));
    }));
  }

  // ── command panel (left) ─────────────────────────────────────────────────
  minimap(units, vw) {
    const mw = PANEL - 24, k = mw / WORLD.w, mh = Math.round(WORLD.h * k);
    const col = { blocked: "#ff5a4a", done: GOLD, working: "#7dff6a", idle: "#cfc8da", guard: "#9aa4b1" };
    return div().id("minimap").relative().w(mw).h(mh).flex_none().cursor_pointer().border_1().border_color("#4a4468")
      .tooltip("Click to move the camera")
      .on_mouse_down("left", (e, cx) => {
        const lx = e.local_position?.x;
        if (typeof lx === "number") { this.camX = (lx / mw) * WORLD.w - vw / 2; this.manual = true; cx.notify(); }
        cx.stop_propagation();
      })
      .child(image(`${ART}/monde/minimap.png`).absolute().left(0).top(0).w(mw).h(mh))
      .children(units.map((u) => div().absolute().left(u.x * k - 2).top(u.y * k - 3).size(4).bg(col[u.a.guard ? "guard" : u.a.status] ?? "#fff").border_1().border_color("#000000")))
      .child(div().absolute().left((this.cam(vw) / WORLD.w) * mw).top(0).w((vw / WORLD.w) * mw).h(mh).border_1().border_color("#ffffff"));
  }

  panel(units, sel, vw) {
    const btn = (id, label, fn) => div().id(id).flex_1().h(26).rounded(3).items_center().justify_center().flex()
      .bg("#2a2540").border_1().border_color("#4a4468").text_size(15).font_family("Alegreya Sans").text_color("#efe6d0")
      .hover((s) => s.bg("#3a3358").border_color(GOLD).text_color(GOLD)).on_mouse_down("left", stop).on_click(fn).child(label);
    let card;
    if (sel) {
      const { a, h } = sel;
      const st = STATE[a.guard ? "guard" : a.status] ?? STATE.idle;
      const room = ROOMS[a.guard ? 6 : a.status === "idle" ? 3 : ROOM_OF[h.cls]]?.name ?? "";
      card = h_flex().gap(10).items_center().flex_1().min_h(0)
        .child(div().w(64).h(88).flex_none().relative().rounded(4).bg("#14111e").border_1().border_color("#4a4468").overflow_hidden()
          .child(image(`${ART}/heros/${h.cls}${h.look}/idle_a.png`).absolute().left(8).top(12).w(48).h(66)))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().truncate().text_size(18).font_family("Cinzel").font_semibold().text_color(GOLD).child(h.name))
          .child(div().truncate().text_size(14).font_family("Alegreya Sans").text_color(CLASSES[h.cls].color).child(`${CLASSES[h.cls].name} · ${h.prog}`))
          .child(div().truncate().text_size(14).font_family("Alegreya Sans").text_color(st.color).child(`${st.label} · ${room}`))
          .child(div().truncate().text_size(13).font_family("Alegreya Sans").text_color("#8a82a6").child(`${a.space_name ?? ""} › ${a.tab_name ?? ""}`)));
    } else {
      card = div().flex_1().items_center().flex().text_size(14).font_family("Alegreya Sans").text_color("#8a82a6").child("No hero selected.");
    }
    return v_flex().w(PANEL).h_full().flex_none().gap(8).p(12).bg("#17141f").border_r(2).border_color("#3b3650")
      .child(div().text_size(12).font_family("Cinzel").font_semibold().text_color("#8a82a6").child("MAP OF THE DUNGEON"))
      .child(this.minimap(units, vw))
      .child(div().h(1).bg("#3b3650"))
      .child(div().text_size(12).font_family("Cinzel").font_semibold().text_color("#8a82a6").child("SELECTED HERO"))
      .child(card)
      .child(btn("recruit", "+ Recruit a hero", () => openRecruit()))
      .child(h_flex().gap(6).child(btn("go", "Go", () => sel && run(sel.a.guard ? "pane.focus" : "agent.focus", sel.a.guard ? { pane: sel.a.pane } : { terminal: sel.a.address })))
        .child(btn("next", "Next hero", () => run("agent.next"))));
  }

  // ── render ───────────────────────────────────────────────────────────────
  render(cx, view) {
    const t = Date.now();
    const RANK = { blocked: 0, done: 1, working: 2, idle: 3 };
    const list = agents().map((a) => ({ ...a }));
    this.watch(list);
    const order = [...list].sort((a, b) => RANK[a.status] - RANK[b.status] || b.seq - a.seq);
    setAgentOrder(order.map((a) => a.address));
    const guards = panes().filter((p) => p.terminal && p.program?.shell && !p.status).slice(0, 5)
      .map((p) => ({ address: p.terminal, pane: p.pane, guard: true, status: "idle", program: p.program, tab_name: p.title, space_name: "", focused: p.focused }));
    const units = this.units([...order, ...guards], t);

    // the selected hero follows the focus; the camera glides to it
    const f = focused();
    const sel = units.find((u) => u.a.address === (f?.agent ?? f?.terminal)) ?? units.find((u) => u.a.focused) ?? null;
    const vw = Math.max(200, this.w - PANEL);
    if (sel && sel.a.address !== this.lastFocus) { this.lastFocus = sel.a.address; this.manual = false; this.camX = sel.x - vw / 2; }
    else if (sel?.leg && !this.manual) this.camX = sel.x - vw / 2;
    const camX = this.cam(vw);

    // depth: by feet y
    const things = [];
    for (const u of units) {
      things.push({ z: u.y, el: this.unit(u, u === sel, t) });
      if (!u.a.guard && !u.leg && u.a.status === "working") things.push({ z: u.y - 1, el: this.enemy(u, t) });
      if (!u.a.guard && !u.leg && u.a.status === "done") things.push({ z: u.y - 1, el: this.chest(u) });
    }
    things.sort((p, q) => p.z - q.z);

    const top = 0;
    const glide = this.drag ? { duration: 16, easing: "linear" } : { duration: 650, easing: "ease-in-out" };
    const world = div().id("world").absolute().top(top).left(-camX).w(WORLD.w).h(WORLD.h)
      .transition("left", glide)
      .children([0, 1, 2].map((k) => image(`${ART}/monde/tile-${k}.png`).absolute().left(k * 1000).top(0).w(1000).h(WORLD.h)))
      .children(this.decor())
      .children(this.hitboxes())
      .children(things.map((th) => th.el));

    return h_flex().id("dungeon").size_full().bg("#0d0b12")
      .on_size_change((s, cx) => {
        if (Math.abs(s.width - this.w) > 10 || s.height !== this.h) { this.w = s.width; this.h = s.height; cx.notify(); }
      })
      .child(this.panel(units, sel, vw))
      .child(div().id("view").flex_1().h_full().relative().overflow_hidden().bg("#0d0b12")
        .on_scroll_wheel((e, cx) => { this.camX = this.cam(vw) - (Math.abs(e.delta.x) > Math.abs(e.delta.y) ? e.delta.x : e.delta.y); this.manual = true; cx.notify(); })
        .when(!this.drag, (e) => e.cursor_grab()).when(Boolean(this.drag), (e) => e.cursor_grabbing())
        .on_mouse_down("left", (e, cx) => { this.drag = { x0: e.position.x, cam0: this.cam(vw) }; cx.notify(); })
        .on_mouse_move((e, cx) => {
          if (!this.drag) return;
          const x = Math.max(0, Math.min(Math.max(0, WORLD.w - vw), this.drag.cam0 - (e.position.x - this.drag.x0)));
          if (Math.abs(x - this.cam(vw)) < 1) return;
          this.camX = x; this.manual = true; cx.notify();
        })
        .on_mouse_up("left", (_e, cx) => { if (this.drag) { this.drag = null; cx.notify(); } })
        .on_hover((over, cx) => { if (!over && this.drag) { this.drag = null; cx.notify(); } })
        .child(world)
        .child(this.chronicle()));
  }

  /** True when a walk has finished since the last render: the caller redraws so the hero stops walking. */
  walkDone(t) {
    for (const m of this.mob.values()) if (m.leg && t >= m.leg.t1) return true;
    return false;
  }
}

// The dungeon (bottom strip): six class rooms and the Dragon's Lair, 3600x300 logical px, baked by tools/gen_art.py.
// Every agent is a hero. Its class (from its program) decides its home room. Idle = training there
// (archery, brewing, studying, praying...), working = off to the Dragon's Lair to fight monsters and the
// boss, blocked = trapped (red ring, "!"), done = a chest full of loot.
// Heroes walk between rooms. Frames swap natively (two stacked images with opposite opacity loops),
// walking is a native left/top transition: the only timer is a 1 s check for finished walks.

import { div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, run, setAgentOrder, focused, openOverlay } from "herdr";

const ART = "mods/dungeon-crawler/art";
const WORLD = { w: 3600, h: 300 };
const CROP = 0;
const PANEL = 262;
const GOLD = "#e8a33d";
const stop = (_e, cx) => cx.stop_propagation();

export const hash = (s) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
};

// ── the rooms ──────────────────────────────────────────────────────────────
// Logical px, 2 per art px of tools/gen_art.py. Dormitory on the far left, the lair on the far right.
const DORM = 0, POST = 7, LAIR = 8;
const roomX = (i) => ROOMS[i].x0;
const roomW = (i) => ROOMS[i].x1 - ROOMS[i].x0;

/** Opens the recruit dialog: every agent installed here, each with the class it plays in the dungeon. */
export const openRecruit = () => openOverlay({ mod: "dungeon-crawler", props: { part: "recruit" }, kind: "dialog", width: 380, height: 460 });

export const ROOMS = [
  { key: "dorm", name: "Dormitory", cls: null, x0: 0, x1: 400 },
  { key: "library", name: "Library", cls: "mage", x0: 400, x1: 740 },
  { key: "alchemy", name: "Alchemy Lab", cls: "artificer", x0: 740, x1: 1080 },
  { key: "training", name: "Training Hall", cls: "fighter", x0: 1080, x1: 1420 },
  { key: "archery", name: "Archery Range", cls: "ranger", x0: 1420, x1: 1760 },
  { key: "chapel", name: "Chapel of Light", cls: "cleric", x0: 1760, x1: 2100 },
  { key: "den", name: "Thieves' Den", cls: "rogue", x0: 2100, x1: 2440 },
  { key: "post", name: "Gate Post", cls: null, x0: 2440, x1: 2700 },
  { key: "lair", name: "Dragon's Lair", cls: null, x0: 2700, x1: 3600 },
];
const ROOM_OF = Object.fromEntries(ROOMS.filter((r) => r.cls).map((r) => [r.cls, ROOMS.indexOf(r)]));
const MINIONS = ["goblin", "skeleton", "slime", "spider"];
const BOSS = { x: roomX(LAIR) + 560, y: 282, w: 280, h: 136 };

const GEN = [[0.3, 214], [0.55, 262], [0.2, 278], [0.7, 226], [0.42, 290], [0.8, 270]];
const SPOTS_REL = {
  library: GEN, chapel: GEN, den: GEN,
  alchemy: [[0.3, 262], [0.82, 262], [0.56, 276], [0.16, 284], [0.9, 226], [0.3, 222]],
  training: [[0.42, 226], [0.45, 276], [0.25, 250], [0.16, 284], [0.3, 214], [0.55, 288]],
  archery: [[0.1, 214], [0.18, 258], [0.08, 284], [0.28, 232], [0.3, 284], [0.38, 262]],
};
const spotsOf = (room) => SPOTS_REL[ROOMS[room].key].map(([fx, y]) => [Math.round(roomX(room) + fx * roomW(room)), y]);
const BED_SPOTS = [[36, 96], [100, 96], [164, 96], [36, 126], [100, 126], [164, 126]].map(([x, y]) => [x * 2, y * 2 - 6]); // art centres of the beds, see gen_art.py
const LAIR_SPOTS = [[200, 222], [330, 256], [230, 282], [380, 218], [140, 262], [300, 240], [400, 278]].map(([x, y]) => [roomX(LAIR) + x, y]);
const TARGET_X = roomX(4) + 304;        // the straw targets of the archery range
const GATE = roomX(POST) + 130;         // the gate between the post and the lair; two guards stand beside it

// Torches and candles (art px of the wall, same as the generator) and live glows (logical px).
const TORCHES = [[100, 36], [285, 36], [455, 36], [625, 36], [795, 36], [1242, 36], [1328, 36], [1460, 36], [1590, 36]]; // wall sconces, art px
const GLOWS = [
  { at: [72, 60], size: 130, color: "#8aa0ff", period: 3500 },
  { at: [930, 152], size: 170, color: "#5af07a", period: 1400 },
  { at: [930, 224], size: 120, color: "#ff8a2a", period: 520 },
  { at: [546, 164], size: 110, color: "#ffcf70", period: 800 },
  { at: [1930, 140], size: 170, color: "#9ec0ff", period: 3200 },
  { at: [2302, 64], size: 130, color: "#5af07a", period: 1700 },
  { at: [GATE, 112], size: 200, color: "#ff5a1f", period: 900 },
  { at: [roomX(LAIR) + 720, 190], size: 320, color: "#ff5a1f", period: 900 },
  { at: [roomX(LAIR) + 400, 250], size: 240, color: "#ff4a10", period: 1500 },
];
const SCONCE_GLOW = TORCHES.map(([x, y]) => ({ at: [x * 2, (y - CROP) * 2 - 12], size: 90, color: "#ff9a3c", period: 480 + (x % 5) * 70 }));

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
  idle: { label: "training", color: "#9a92b4" },
  guard: { label: "on guard", color: "#9aa4b1" },
};

/** What an idle hero does: its class activities alternate with a trip to bed, one step every 75 s (activity, bed, activity, bed).
 *  pose: the sprite pose, fx: the props and effects drawn around it (see Dungeon.fx). */
const ACT = {
  mage: [{ pose: "idle", fx: "tome", label: "studying a spell tome", log: "studies a spell tome" }, { pose: "work", fx: "spell", label: "practising spells", log: "practises spells" }],
  artificer: [{ pose: "work", fx: "brew", label: "brewing a potion", log: "brews a potion" }, { pose: "work", fx: "forge", label: "tinkering at the bench", log: "tinkers at the bench" }],
  cleric: [{ pose: "rest", fx: "pray", label: "praying at the altar", log: "prays at the altar" }, { pose: "work", fx: "bless", label: "practising blessings", log: "practises blessings" }],
  ranger: [{ pose: "work", fx: "arrows", label: "practising archery", log: "practises archery" }, { pose: "idle", fx: "sharpen", label: "sharpening arrows", log: "sharpens arrows" }],
  rogue: [{ pose: "idle", fx: "juggle", label: "juggling daggers", log: "juggles daggers" }, { pose: "work", fx: "throw", label: "throwing daggers", log: "throws daggers" }],
  fighter: [{ pose: "work", fx: "spar", label: "sparring a mannequin", log: "spars with a mannequin" }, { pose: "work", fx: "drill", label: "drilling swordwork", log: "drills swordwork" }],
};
const SLEEP = { pose: "sleep", fx: "zzz", label: "sleeping", log: "goes to bed", sleep: true };
const actOf = (a, cls, t) => {
  const n = (Math.floor(t / 75000) + (hash(a.address ?? "") % 4)) % 4;
  return n % 2 ? SLEEP : ACT[cls][n / 2];
};

export const idleLabel = (a) => actOf(a, classOf(a.program, a.app), Date.now()).label;

export function classOf(program, app) {
  const s = `${program?.key ?? ""} ${program?.name ?? ""} ${app ?? ""}`.toLowerCase();
  if (program?.shell) return "fighter";
  if (/claude/.test(s)) return "mage";
  if (/codex/.test(s)) return "artificer";
  if (/gemini/.test(s)) return "cleric";
  if (/opencode|\bpi\b|amp|cursor/.test(s)) return "ranger";
  return "rogue";
}

export const homeRoom = (a, cls, t = Date.now()) => (a.status === "working" ? LAIR : a.status === "idle" && actOf(a, cls, t).sleep ? DORM : ROOM_OF[cls]);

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
        const room = ROOMS[homeRoom(a, h.cls)]?.name ?? "Dungeon";
        const quest = a.tab_name && !/^\d+$/.test(a.tab_name) ? ` “${a.tab_name.slice(0, 30)}”` : "";
        if (was === undefined) this.say(`[${room}] ${h.title} (${h.prog}) enters the dungeon`, a.status, a.address);
        else if (was !== a.status && !(a.status === "idle" && was === "done")) {
          const v = { working: `starts a fight${quest}`, blocked: "is trapped, needs help!", done: `found loot${quest}`, idle: actOf(a, h.cls, Date.now()).log }[a.status];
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
      const group = homeRoom(a, h.cls, t);
      const spots = group === LAIR ? LAIR_SPOTS : group === DORM ? BED_SPOTS : spotsOf(group);
      return { a, h, group, spots };
    });
    for (const u of want) { // keep a hero on its spot while its group stays the same
      const m = this.mob.get(u.a.address);
      if (m && m.group === u.group && !taken.has(m.goal.join())) { taken.add(m.goal.join()); goals.set(u.a.address, m.goal); }
    }
    for (const u of want) {
      if (goals.has(u.a.address)) continue;
      const gset = u.spots;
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
        m.leg = d < 4 ? null : { a: [here.x, here.y], b: goal, t0: t, t1: t + (d / 150) * 1000 };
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
    const act = st === "idle" && !walking ? actOf(a, h.cls, t) : null;
    const PERIOD = { work: 640, rest: 1800, idle: 1400, sleep: 2600 };
    const anim = walking ? [goingLeft ? "walkl" : "walkr", 360]
      : st === "working" ? ["work", 640] : act ? [act.pose, PERIOD[act.pose]] : ["idle", 1400];
    const [name, period] = anim;
    const sitting = name === "rest", sleeping = name === "sleep";
    let el = div().id(`hero-${a.address}`).absolute().left(Math.round(walking ? u.leg.b[0] : u.x)).top(Math.round(walking ? u.leg.b[1] : u.y)).w(0).h(0);
    const dur = walking ? Math.max(16, u.leg.t1 - t) : 16;
    el = el.transition("left", { duration: dur, easing: "linear" }).transition("top", { duration: dur, easing: "linear" });

    // shadow and rings
    if (!sleeping) el = el.child(div().absolute().left(-20).top(-6).w(40).h(12).rounded_full().bg("#00000066"));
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
      .tooltip(`${h.title} · ${h.prog} · ${act?.label ?? STATE[st]?.label}\n${a.space_name ?? ""} › ${a.tab_name ?? ""}`)
      .on_mouse_down("left", stop)
      .on_click(() => (a.guard ? run("pane.focus", { pane: a.pane }) : run("agent.focus", { terminal: a.address }))));

    const head = sleeping ? -26 : sitting ? -46 : -66;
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
    if (act) for (const f of this.fx(act.fx, head, u.x)) el = el.child(f);
    if (selected) {
      el = el.child(div().absolute().left(-17).top(head - 8).w(34).h(6).bg("#120d16").border_1().border_color("#000000")
        .child(div().h_full().w(st === "blocked" ? 9 : 30).bg(st === "blocked" ? "#ff6a5a" : "#7dff6a")));
    }
    return el;
  }

  /** Props and effects around an idle hero (coordinates relative to its feet; it faces right). */
  fx(kind, head, ux) {
    const out = [];
    const sp = (x, y, c, p, rise, n = 0) => out.push(div().absolute().left(x).top(y).size(3).bg(c)
      .loop("top", { from: y, to: y - rise, period: p + n * 130, easing: "linear" }).loop("opacity", { from: 1, to: 0, period: p + n * 130, easing: "linear" }));
    const fly = (y, len, p, w, c) => out.push(div().absolute().left(16).top(y).w(w).h(2).bg(c)
      .loop("left", { from: 16, to: 16 + len, period: p, easing: "linear" }).loop("opacity", { from: 1, to: 0.1, period: p, easing: "linear" }));
    const hy = head + 30; // hand height
    switch (kind) {
      case "tome":
        out.push(image(`${ART}/props/tome.png`).absolute().left(-6).top(head - 22).w(42).h(15).loop("top", { from: head - 22, to: head - 30, period: 1900 }));
        [-4, 8, 20].forEach((x, n) => sp(x, head - 24, "#9ad8ff", 1500, 34, n));
        break;
      case "spell":
        [[26, -40, "#7ad0f0"], [34, -34, "#d8f4ff"], [30, -48, "#b890f0"], [22, -30, "#7ad0f0"]].forEach(([x, y, c], n) => sp(x, y, c, 900, 22, n));
        break;
      case "brew":
        [[24, -44, "#5af07a"], [34, -38, "#b0ffc0"], [40, -46, "#5af07a"]].forEach(([x, y, c], n) => sp(x, y, c, 900, 26, n));
        break;
      case "forge":
        [[24, -32, "#ffb43a"], [30, -34, "#ffd060"], [36, -30, "#ff8a2a"], [28, -28, "#fff0a0"]].forEach(([x, y, c], n) => sp(x, y, c, 560, 26, n));
        break;
      case "pray":
        out.push(div().absolute().left(-18).top(head - 70).w(36).h(110).bg("#fff0a01c").loop("opacity", { from: 0.25, to: 1, period: 2200 }));
        [-8, 2, 10].forEach((x, n) => sp(x, head + 10, "#fff2c0", 1700, 60, n));
        break;
      case "bless":
        out.push(div().absolute().left(-27).top(-11).w(54).h(22).rounded_full().border_2().border_color("#ffe9a0").loop("opacity", { from: 1, to: 0, period: 900 }));
        [-14, 16, 2].forEach((x, n) => sp(x, head + 30, "#ffe9a0", 1100, 50, n));
        break;
      case "arrows":
        { const len = Math.max(60, Math.min(330, TARGET_X - ux - 30));
          fly(hy - 2, len, 760, 20, "#d8d8d8");
          fly(hy + 5, len, 980, 20, "#c8b890"); }
        break;
      case "sharpen":
        [[22, hy - 6], [26, hy - 10], [20, hy - 12]].forEach(([x, y], n) => out.push(div().absolute().left(x).top(y).size(2).bg("#ffffff").loop("opacity", { from: 1, to: 0, period: 300 + n * 90 })));
        break;
      case "juggle":
        [[-8, 700], [6, 820], [20, 940]].forEach(([x, p]) => out.push(div().absolute().left(x).top(head - 6).w(3).h(10).bg("#c8ccd8")
          .loop("top", { from: head + 6, to: head - 40, period: p }).loop("opacity", { from: 1, to: 0.3, period: p })));
        break;
      case "throw":
        fly(hy - 4, 150, 620, 9, "#e8ecf8");
        fly(hy + 4, 150, 840, 9, "#c8ccd8");
        break;
      case "zzz":
        [[18, 2600], [32, 3300], [10, 3900]].forEach(([x, p], n) => out.push(div().absolute().left(x).top(head - 6 - n * 4).text_size(15 + n * 2).font_semibold().text_color("#bfb6e0").font_family("Alegreya Sans")
          .loop("top", { from: head - 4, to: head - 40, period: p }).loop("opacity", { from: 1, to: 0, period: p }).child("z")));
        break;
    }
    return out;
  }

  /** The monster a working hero fights, its hit flash (in step with the swing) and the damage numbers. */
  enemy(u, t) {
    const kind = MINIONS[(hash(u.a.address) + Math.floor(t / 45000)) % MINIONS.length];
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

  /** Ashmaw, the boss of the lair: awake and breathing fire while anyone fights, asleep otherwise. */
  boss(awake) {
    if (!awake) return null;
    const d = `${ART}/mobs/dragon`;
    let el = div().id("boss").absolute().left(BOSS.x).top(BOSS.y).w(0).h(0);
    el = el.child(div().absolute().left(40).top(-8).w(230).h(16).rounded_full().bg("#00000066"));
    el = el.child(div().absolute().left(0).top(-BOSS.h).w(BOSS.w).h(BOSS.h)
      .children(swap(`${d}_a.png`, `${d}_b.png`, BOSS.w, BOSS.h, 2600, true))
      .child(image(`${d}_hit.png`).absolute().left(0).top(0).w(BOSS.w).h(BOSS.h).loop("opacity", { from: 1.6, to: -9, period: 1500, easing: "linear" })));
    el = el.child(div().absolute().left(60).top(-BOSS.h - 24).text_size(15).font_family("Cinzel").font_semibold().text_color("#ff8a6a").whitespace_nowrap().child("Ashmaw the Dragon"));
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
    return div().absolute().left(g.at[0] - s / 2).top(g.at[1] - s / 2).size(s).rounded_full().bg(`${g.color}0b`)
      .loop("opacity", { from: 0.45, to: 1, period: g.period });
  }

  flame(x, y, w, h, a, b, period, k) {
    return div().absolute().left(x).top(y).w(w).h(h).children(swap(a, b, w, h, period + k * 13, true));
  }

  decor() {
    const out = [];
    for (const g of [...GLOWS, ...SCONCE_GLOW]) out.push(this.glow(g));
    for (const [i, [x, y]] of TORCHES.entries())
      out.push(this.flame(x * 2 - 6, (y - 2 - CROP) * 2 - 22, 12, 24, `${ART}/props/torch_a.png`, `${ART}/props/torch_b.png`, 300, i));
    // the cauldron: fire underneath, bubbles on the brew
    out.push(this.flame(910, 200, 40, 32, `${ART}/props/fire_a.png`, `${ART}/props/fire_b.png`, 260, 0));
    [[-14, 1200], [2, 1500], [14, 1000], [-4, 1800]].forEach(([dx, p], n) => out.push(div().absolute().left(930 + dx).top(150).size(4).rounded_full().bg(n % 2 ? "#b0ffc0" : "#5af07a")
      .loop("top", { from: 152, to: 130, period: p, easing: "linear" }).loop("opacity", { from: 1, to: 0, period: p, easing: "linear" })));
    // embers rising from the lava
    [[roomX(LAIR) + 300, 250, "#ff6a1a"], [roomX(LAIR) + 740, 230, "#ff8a2a"]].forEach(([x, y, c], n) => {
      for (let k = 0; k < 4; k++) {
        const p = 1800 + k * 430 + n * 90;
        out.push(div().absolute().left(x - 12 + k * 7).top(y).size(3).bg(c)
          .loop("top", { from: y, to: y - 70 - k * 14, period: p, easing: "linear" })
          .loop("left", { from: x - 12 + k * 7, to: x - 6 + k * 9, period: p, easing: "linear" })
          .loop("opacity", { from: 1, to: 0, period: p, easing: "linear" }));
      }
    });
    return out;
  }

  /** The two gate guards: not heroes, just standing by the lair gate, breathing. */
  gateGuards() {
    return [[-70, "a", "b"], [70, "la", "lb"]].map(([dx, fa, fb], i) => div().id(`gate-guard-${i}`).absolute().left(GATE + dx).top(240).w(0).h(0)
      .child(div().absolute().left(-20).top(-6).w(40).h(12).rounded_full().bg("#00000066"))
      .child(div().absolute().left(-24).top(-64).w(48).h(66).children(swap(`${ART}/props/guard_${fa}.png`, `${ART}/props/guard_${fb}.png`, 48, 66, 1800 + i * 300, true)))
      .child(div().absolute().left(-24).top(-64).w(48).h(66).tooltip("Gate guard\nkeeps the dragon in")));
  }

  hitboxes() {
    return ROOMS.map((r, i) => {
      let el = div().id(`room-${r.key}`).absolute().left(roomX(i)).top(0).w(roomW(i)).h(130)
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
    const btn = (id, label, fn, grow = true) => div().id(id).when(grow, (e) => e.flex_1()).when(!grow, (e) => e.flex_none()).h(26).rounded(3).items_center().justify_center().flex()
      .bg("#2a2540").border_1().border_color("#4a4468").text_size(15).font_family("Alegreya Sans").text_color("#efe6d0")
      .hover((s) => s.bg("#3a3358").border_color(GOLD).text_color(GOLD)).on_mouse_down("left", stop).on_click(fn).child(label);
    let card;
    if (sel) {
      const { a, h } = sel;
      const st = STATE[a.guard ? "guard" : a.status] ?? STATE.idle;
      const room = ROOMS[homeRoom(a, h.cls)]?.name ?? "";
      card = h_flex().gap(10).items_center().flex_1().min_h(0)
        .child(div().w(64).h(88).flex_none().relative().rounded(4).bg("#14111e").border_1().border_color("#4a4468").overflow_hidden()
          .child(image(`${ART}/heros/${h.cls}${h.look}/idle_a.png`).absolute().left(8).top(12).w(48).h(66)))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().truncate().text_size(18).font_family("Cinzel").font_semibold().text_color(GOLD).child(h.name))
          .child(div().truncate().text_size(14).font_family("Alegreya Sans").text_color(CLASSES[h.cls].color).child(`${CLASSES[h.cls].name} · ${h.prog}`))
          .child(div().truncate().text_size(14).font_family("Alegreya Sans").text_color(st.color).child(`${a.status === "idle" && !a.guard ? actOf(a, h.cls, Date.now()).label : st.label} · ${room}`))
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
      .child(btn("recruit", "+ Recruit a hero", () => openRecruit(), false))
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
    const units = this.units(order, t);

    // the selected hero follows the focus; the camera glides to it
    const lead = (u) => (!u.a.guard && u.a.status === "working" ? 190 : 0); // show the dragon beside a fighting hero
    const f = focused();
    const sel = units.find((u) => u.a.address === (f?.agent ?? f?.terminal)) ?? units.find((u) => u.a.focused) ?? null;
    const vw = Math.max(200, this.w - PANEL);
    if (sel && sel.a.address !== this.lastFocus) { this.lastFocus = sel.a.address; this.manual = false; this.camX = sel.x + lead(sel) - vw / 2; }
    else if (sel?.leg && !this.manual) this.camX = sel.x + lead(sel) - vw / 2;
    const camX = this.cam(vw);

    // depth: by feet y
    const things = [];
    for (const u of units) {
      things.push({ z: u.y, el: this.unit(u, u === sel, t) });
      if (!u.a.guard && !u.leg && u.a.status === "working") things.push({ z: u.y - 1, el: this.enemy(u, t) });
      if (!u.a.guard && !u.leg && u.a.status === "done") things.push({ z: u.y - 1, el: this.chest(u) });
    }
    const boss = this.boss(units.some((u) => u.a.status === "working"));
    if (boss) things.push({ z: BOSS.y - 12, el: boss });
    this.gateGuards().forEach((el, i) => things.push({ z: 240, el }));
    things.sort((p, q) => p.z - q.z);

    const top = 0;
    const glide = this.drag ? { duration: 16, easing: "linear" } : { duration: 650, easing: "ease-in-out" };
    const world = div().id("world").absolute().top(top).left(-camX).w(WORLD.w).h(WORLD.h)
      .transition("left", glide)
      .children([0, 1, 2].map((k) => image(`${ART}/monde/tile-${k}.png`).absolute().left(k * 1200).top(0).w(1200).h(WORLD.h)))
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

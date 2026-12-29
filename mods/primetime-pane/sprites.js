// The Prime Time Dungeon cast, as plain data: no UI imports, so the same rectangles draw the mod
// (cast.js) and the pictures in the README (tools/render_cast.mjs).
//
// Canvas units are 368 x 240. The body sits in the right 250 units; the 118 on the left are room for
// props, so changing moods never moves the character. A rect is [x, y, w, h, color, radius?].
// A layer is { rects, loop? } where loop is [property, { from, to, period, easing }] in canvas units.

export const ROOM = 118;
export const WIDTH = ROOM + 250;
export const HEIGHT = 240;

const INK = "#1a1020";
const WHITE = "#ffffff";
const GOLD = "#f5c451";
const GOLD_DARK = "#b98a2e";

// One character per agent program.
export const CAST = {
  waffles: { name: "Duchess Waffles", role: "Loot Appraiser", blurb: "A pug princess who is not impressed" },
  clover: { name: "Professor Clover", role: "Quality Inspector", blurb: "A goat who has read the whole rulebook, then eaten it" },
  pickle: { name: "Pickle", role: "Potion Brewer", blurb: "An axolotl who tastes their own potions" },
  drift: { name: "Drift", role: "Aether Architect", blurb: "A jellyfish who floats above the floor plan" },
  hoot: { name: "Postmaster Hoot", role: "Quest Courier", blurb: "An owl who calls in by hologram" },
  gloop: { name: "Gloop", role: "Cleanup Crew", blurb: "A slime with a swallowed key" },
  juniper: { name: "Juniper", role: "Intern", blurb: "A new crawler who has not found a comb yet" },
};

const AGENTS = [
  { match: (k) => k.includes("hermes"), species: "hoot" },
  { match: (k) => k.includes("claude"), species: "waffles" },
  { match: (k) => k.includes("codex"), species: "clover" },
  { match: (k) => k.includes("opencode"), species: "pickle" },
  { match: (k) => k.includes("antigravity") || k === "agy", species: "drift" },
  { match: (k) => k === "omp" || k.includes("oh my pi"), species: "gloop" },
];
export function agentOf(key) {
  const k = String(key ?? "").toLowerCase();
  const hit = AGENTS.find((a) => a.match(k));
  return hit ? { ...hit, role: CAST[hit.species].role } : null;
}
export const speciesOf = (key) => agentOf(key)?.species ?? "juniper";

// Each body: where its eyes go, where its arms hang, what colour they are, and its rectangles.
const BODIES = {
  clover: {
    eye: "#ffd97a", pupil: INK, eyes: [[82, 58, 28, 24], [140, 58, 28, 24]],
    arm: "#8796ad", arms: [32, 194, 24],
    legs: [[74, 196, 30, 40, "#8796ad", 8], [146, 196, 30, 40, "#8796ad", 8], [74, 224, 30, 14, "#3a3450", 4], [146, 224, 30, 14, "#3a3450", 4]],
    rects: [
      // curled horns, drooping ears, long face, beard
      [62, 8, 34, 16, "#e8cf9a", 8], [46, 12, 22, 34, "#e8cf9a", 11], [56, 36, 22, 14, "#cfae72", 7], [154, 8, 34, 16, "#e8cf9a", 8], [182, 12, 22, 34, "#e8cf9a", 11], [172, 36, 22, 14, "#cfae72", 7],
      [30, 62, 50, 20, "#8796ad", 10], [170, 62, 50, 20, "#8796ad", 10], [42, 68, 30, 8, "#e6a3ad", 4], [178, 68, 30, 8, "#e6a3ad", 4],
      [68, 20, 114, 108, "#a9b6c9", 40], [60, 118, 130, 84, "#a9b6c9", 34],
      [90, 90, 70, 46, "#d7deea", 22], [104, 100, 9, 12, "#4a3d6b", 4], [137, 100, 9, 12, "#4a3d6b", 4], [110, 122, 30, 5, INK, 2], [112, 134, 26, 22, "#eef1f7", 8], [119, 150, 12, 14, "#eef1f7", 5],
      // forelock and a brass bell on a blue collar
      [106, 12, 38, 22, "#eef1f7", 11],
      [70, 158, 110, 12, "#2f5fa8", 5], [112, 166, 26, 24, GOLD, 10], [122, 180, 6, 8, INK, 2],
      // round spectacles
      [78, 54, 36, 4, GOLD_DARK, 2], [78, 82, 36, 4, GOLD_DARK, 2], [76, 56, 4, 28, GOLD_DARK, 2], [112, 56, 4, 28, GOLD_DARK, 2],
      [136, 54, 36, 4, GOLD_DARK, 2], [136, 82, 36, 4, GOLD_DARK, 2], [134, 56, 4, 28, GOLD_DARK, 2], [170, 56, 4, 28, GOLD_DARK, 2], [114, 64, 22, 4, GOLD_DARK],
    ],
  },
  pickle: {
    eye: INK, pupil: WHITE, eyes: [[78, 66, 22, 24], [150, 66, 22, 24]],
    arm: "#f7a8c4", arms: [30, 198, 22],
    legs: [[70, 200, 38, 34, "#e989ab", 14], [142, 200, 38, 34, "#e989ab", 14]],
    rects: [
      // three feathery gills on each side, broad head, soft belly, tail
      ...[[14, 26], [6, 62], [14, 98]].flatMap(([x, y]) => [[x, y, 52, 14, "#d9487d", 7], [x - 4, y - 6, 20, 26, "#f2689a", 10], [250 - x - 52, y, 52, 14, "#d9487d", 7], [250 - x - 16, y - 6, 20, 26, "#f2689a", 10]]),
      [178, 172, 52, 26, "#e989ab", 13],
      [42, 26, 166, 112, "#f7a8c4", 52], [68, 120, 114, 84, "#f7a8c4", 36], [90, 140, 70, 58, "#ffd9e6", 28],
      [104, 100, 42, 7, "#7a2448", 3], [112, 104, 26, 10, "#7a2448", 5], [60, 96, 20, 10, "#f2689a", 5], [170, 96, 20, 10, "#f2689a", 5],
      [104, 36, 10, 8, "#d9487d", 4], [126, 32, 8, 8, "#d9487d", 4], [142, 42, 8, 6, "#d9487d", 3],
    ],
  },
  juniper: {
    eye: WHITE, pupil: "#4a2a18", eyes: [[92, 68, 24, 26], [136, 68, 24, 26]],
    arm: "#6c9bd8", arms: [42, 184, 24],
    legs: [[86, 188, 34, 44, "#6c9bd8", 9], [132, 188, 34, 44, "#6c9bd8", 9], [97, 190, 6, 38, "#dbe9ff"], [143, 190, 6, 38, "#dbe9ff"], [76, 224, 48, 16, "#f29cb4", 8], [128, 224, 48, 16, "#f29cb4", 8]],
    rects: [
      // a wild cloud of gray hair sticking out every way, then the face
      ...[[52, 26, 46], [44, 58, 40], [50, 88, 34], [160, 26, 46], [170, 58, 40], [170, 88, 34], [76, 10, 44], [132, 8, 46], [104, 2, 42]].map(([x, y, d]) => [x, y, d, d, "#c3c6d2", d / 2]),
      ...[[34, 40, 30, 10], [30, 76, 30, 9], [40, 108, 26, 9], [188, 36, 32, 10], [196, 72, 28, 9], [184, 112, 28, 9], [88, -4, 10, 24], [122, -10, 10, 24], [156, -2, 10, 24], [56, 12, 26, 10], [170, 12, 28, 10]].map(([x, y, w, h]) => [x, y, w, h, "#dfe1ea", 5]),
      [74, 36, 104, 100, "#c98d63", 38], [112, 98, 28, 6, "#7a3a2a", 3], [84, 96, 16, 9, "#e0776a", 4], [152, 96, 16, 9, "#e0776a", 4],
      [72, 26, 42, 24, "#dfe1ea", 12], [104, 20, 46, 24, "#c3c6d2", 12], [142, 28, 40, 22, "#dfe1ea", 11], [92, 58, 24, 6, "#c3c6d2", 3], [136, 58, 24, 6, "#c3c6d2", 3],
      // striped pajamas with buttons, orange scarf
      [70, 130, 110, 72, "#6c9bd8", 20], ...[82, 102, 142, 162].map((x) => [x, 136, 6, 62, "#dbe9ff", 3]),
      [122, 150, 8, 8, WHITE, 4], [122, 168, 8, 8, WHITE, 4], [122, 186, 8, 8, WHITE, 4],
      [78, 124, 94, 22, "#f08a3c", 10], [146, 138, 22, 40, "#f08a3c", 7], [146, 170, 22, 8, "#c96a22"],
      // ear defenders for loud floors, band over the hair, with a little boom mic
      [62, 2, 126, 10, "#2b2338", 5], [56, 6, 14, 60, "#2b2338", 6], [180, 6, 14, 60, "#2b2338", 6],
      [42, 56, 36, 50, "#e8483f", 15], [172, 56, 36, 50, "#e8483f", 15], [50, 66, 18, 30, "#2b2338", 8], [182, 66, 18, 30, "#2b2338", 8],
      [62, 102, 6, 18, "#2b2338", 3], [62, 116, 34, 6, "#2b2338", 3], [90, 113, 12, 12, "#2b2338", 6],
    ],
  },
  waffles: {
    eye: "#3a1c0e", pupil: "#0d0605", lid: "#fbe9cc", shine: true, eyes: [[72, 60, 36, 36], [142, 60, 36, 36]],
    arm: "#e8c391", arms: [30, 196, 24],
    legs: [[76, 200, 40, 34, "#e8c391", 15], [134, 200, 40, 34, "#e8c391", 15], [86, 222, 3, 10, "#a97c4f"], [98, 222, 3, 10, "#a97c4f"], [144, 222, 3, 10, "#a97c4f"], [156, 222, 3, 10, "#a97c4f"]],
    rects: [
      // curly tail, then the cape: velvet with a darker fold each side and an ermine hem
      [194, 108, 38, 38, "#d9ae78", 19], [204, 118, 18, 18, "#6b3fa0", 9], [206, 122, 14, 14, "#e8c391", 7],
      [30, 120, 190, 94, "#5a2f8c", 34], [46, 120, 158, 90, "#7b4bb8", 30], [52, 140, 10, 58, "#4a2475", 5], [188, 140, 10, 58, "#4a2475", 5],
      [32, 194, 186, 22, "#fbf9ff", 11], ...[50, 80, 110, 140, 170, 196].map((x) => [x, 199, 6, 11, "#2b2338", 3]),
      // body and fluffy chest
      [66, 126, 118, 84, "#e8c391", 40], [88, 142, 74, 60, "#fbe9cc", 30],
      // folded ears behind a wide head with jowls
      [28, 28, 50, 62, "#3d2a22", 22], [172, 28, 50, 62, "#3d2a22", 22], [36, 44, 28, 40, "#57392d", 14], [186, 44, 28, 40, "#57392d", 14],
      [48, 28, 154, 108, "#e8c391", 50], [42, 80, 60, 56, "#e8c391", 28], [148, 80, 60, 56, "#e8c391", 28],
      // the black mask: eye patches, muzzle, two round cheeks
      [62, 50, 56, 54, "#4a3025", 26], [132, 50, 56, 54, "#4a3025", 26], [80, 90, 90, 40, "#3d2a22", 20], [76, 100, 52, 34, "#4a3025", 17], [122, 100, 52, 34, "#4a3025", 17],
      // forehead wrinkles, nose with a shine, frown, one tooth, tongue
      [100, 38, 50, 5, "#c2945f", 2], [108, 47, 34, 5, "#c2945f", 2], [122, 52, 6, 18, "#c2945f", 3],
      [106, 90, 38, 22, "#14101f", 11], [113, 93, 12, 5, "#8a86a8", 2], [122, 110, 6, 10, "#14101f"], [100, 118, 50, 5, "#14101f", 2], [96, 121, 8, 9, "#14101f", 3], [146, 121, 8, 9, "#14101f", 3], [132, 122, 9, 10, "#ffffff", 2], [108, 123, 18, 11, "#f07c95", 6],
      // whisker dots and lashes
      ...[[88, 108], [96, 114], [158, 108], [150, 114]].map(([x, y]) => [x, y, 4, 4, "#a97c4f", 2]),
      [64, 58, 12, 5, "#14101f", 2], [174, 58, 12, 5, "#14101f", 2],
      // pearls and a heart pendant
      ...[72, 86, 100, 114, 128, 142, 156, 168].map((x, i) => [x, 136 + [0, 4, 7, 9, 9, 7, 4, 0][i], 12, 12, "#fbf9ff", 6]),
      [112, 154, 15, 15, "#e0405a", 7], [123, 154, 15, 15, "#e0405a", 7], [117, 161, 16, 16, "#e0405a", 5], [117, 158, 5, 5, "#ff9bab", 2],
      // the tiara, worn slightly to one side
      [100, 26, 90, 13, GOLD_DARK, 4], [102, 24, 86, 10, GOLD, 4],
      [104, 8, 11, 20, GOLD, 5], [122, 2, 11, 26, GOLD, 5], [141, -8, 14, 36, GOLD, 6], [163, 2, 11, 26, GOLD, 5], [180, 10, 11, 18, GOLD, 5],
      [105, 4, 9, 9, "#fbf9ff", 4], [123, -3, 9, 9, "#fbf9ff", 4], [142, -15, 12, 12, "#e0405a", 6], [164, -3, 9, 9, "#fbf9ff", 4], [181, 5, 9, 9, "#fbf9ff", 4],
      [142, 14, 12, 14, "#4fd8f0", 6], [111, 27, 7, 7, "#e0405a", 3], [173, 27, 7, 7, "#8fe388", 3],
    ],
    front: [
      { rects: [[196, 0, 4, 18, "#ffffff", 2], [189, 7, 18, 4, "#ffffff", 2]], loop: ["opacity", { from: 0, to: 1, period: 900, easing: "ease-in-out" }] },
      { rects: [[108, -2, 3, 12, "#fff1b8", 1], [104, 3, 12, 3, "#fff1b8", 1]], loop: ["opacity", { from: 1, to: 0, period: 1300, easing: "ease-in-out" }] },
    ],
  },
  drift: {
    eye: "#1c0f45", pupil: "#35c9ee", lid: "#2a1766", shine: true, eyes: [[76, 70, 34, 40], [146, 70, 34, 40]],
    arm: "#b79cff", arms: [12, 220, 18],
    // each tentacle is three beads that sway a little later than the one above
    legs: [],
    tentacles: [[52, "#9b7cf5"], [86, "#7dd3fc"], [120, "#c4a8ff"], [154, "#7dd3fc"], [188, "#9b7cf5"]].flatMap(([x, c], i) =>
      [0, 1, 2].map((k) => ({
        rects: [[x - 2 + k * 2, 148 + k * 27, 24 - k * 4, 34, c + ["ff", "e0", "bb"][k], 11]].concat(k === 2 ? [[x + 2, 225, 16, 14, "#e9fbff", 7]] : []),
        loop: ["left", { from: -(k + 1) * 3, to: (k + 1) * 3, period: 1500 + i * 130 + k * 90, easing: "ease-in-out" }],
      }))),
    behind: [
      { rects: [[14, -10, 222, 190, "#8f6bff24", 95], [28, 4, 194, 164, "#7df0ff1f", 82]], loop: ["opacity", { from: 0.35, to: 1, period: 1900, easing: "ease-in-out" }] },
    ],
    rects: [
      // the bell: a rim, three shells of colour growing lighter inward, and a scalloped frill
      [28, 2, 194, 164, "#5b3fc4", 82], [28, 90, 194, 58, "#5b3fc4", 22], [36, 8, 178, 148, "#8260e6", 74], [36, 90, 178, 52, "#8260e6", 18], [50, 16, 150, 122, "#a184fb", 62], [66, 30, 118, 96, "#b79cff", 48],
      ...[28, 60, 92, 124, 156, 188].map((x, i) => [x, 134 + (i % 2) * 5, 36, 24, "#cdb8ff", 12]),
      ...[34, 66, 98, 130, 162, 194].map((x, i) => [x + 4, 142 + (i % 2) * 5, 20, 8, "#7df0ffaa", 4]),
      // glass shine and freckles of light
      [58, 24, 52, 24, "#ffffffb0", 12], [52, 52, 14, 22, "#ffffff80", 7], [118, 20, 14, 12, "#ffffffb0", 6],
      [170, 40, 9, 9, "#e9fbff", 4], [186, 66, 6, 6, "#e9fbff", 3], [160, 26, 5, 5, "#e9fbff", 2], [50, 96, 7, 7, "#e9fbff", 3], [194, 98, 8, 8, "#e9fbff", 4],
      // blush and a small open smile
      [58, 110, 24, 12, "#ff8fd0cc", 6], [172, 110, 24, 12, "#ff8fd0cc", 6], [114, 112, 26, 14, "#2a1766", 7], [120, 119, 14, 7, "#ff8fd0", 3],
      // a gold star on the brow
      [123, 38, 9, 34, GOLD, 4], [110, 51, 35, 9, GOLD, 4], [117, 45, 21, 21, GOLD, 7], [123, 50, 9, 9, "#fff6cf", 4],
    ],
    front: [
      { rects: [[2, 40, 10, 10, "#7df0ff", 5], [232, 120, 8, 8, "#f5c451", 4]], loop: ["top", { from: -14, to: 18, period: 2300, easing: "ease-in-out" }] },
      { rects: [[228, 22, 7, 7, "#ff8fd0", 3], [6, 118, 6, 6, "#e9fbff", 3]], loop: ["top", { from: 16, to: -12, period: 1900, easing: "ease-in-out" }] },
    ],
  },
  hoot: {
    eye: "#ffb52e", pupil: INK, eyes: [[68, 48, 40, 40], [142, 48, 40, 40]],
    arm: "#7a5236", arms: [14, 208, 30],
    legs: [[74, 200, 40, 16, "#f0a030", 6], [136, 200, 40, 16, "#f0a030", 6]],
    rects: [
      [38, 2, 30, 42, "#8c6142", 10], [182, 2, 30, 42, "#8c6142", 10],
      [36, 18, 178, 186, "#8c6142", 76], [58, 36, 62, 66, "#f1dfbd", 30], [130, 36, 62, 66, "#f1dfbd", 30],
      [62, 108, 126, 92, "#e8d0a5", 48],
      ...[[86, 134], [118, 128], [150, 134], [100, 158], [134, 158], [118, 180]].map(([x, y]) => [x, y, 14, 7, "#a9794f", 3]),
      [113, 86, 24, 16, "#f0a030", 5], [118, 100, 14, 10, "#c9771a", 4],
      // postal cap and satchel strap
      [70, 2, 110, 26, "#2f5fa8", 12], [58, 24, 134, 10, "#21457c", 5], [114, 8, 22, 12, GOLD, 3],
      [48, 112, 14, 60, "#4d3320", 4], [166, 150, 50, 40, "#4d3320", 8], [166, 150, 50, 14, "#69472d", 7], [186, 162, 10, 10, GOLD, 3],
    ],
  },
  gloop: {
    eye: INK, pupil: WHITE, eyes: [[78, 92, 24, 32], [150, 92, 24, 32]],
    arm: "#4ecb71", arms: [6, 218, 26],
    legs: [[18, 196, 60, 26, "#35a657", 13], [172, 196, 60, 26, "#35a657", 13]],
    rects: [
      [62, 30, 126, 90, "#5fdc82", 60], [34, 62, 182, 140, "#5fdc82", 66], [20, 120, 210, 94, "#4ecb71", 36],
      [70, 46, 40, 18, "#d6ffdf", 9], [56, 72, 14, 14, "#d6ffdf", 7],
      // things it swallowed: a key and a coin
      [156, 158, 26, 26, "#ffe08a88", 13], [176, 168, 30, 7, "#ffe08a88"], [196, 175, 7, 9, "#ffe08a88"],
      [58, 160, 22, 22, "#f5c45199", 11],
      [110, 134, 34, 12, "#1d6b36", 6], [70, 126, 18, 9, "#f29c9c", 4], [164, 126, 18, 9, "#f29c9c", 4],
      [116, 8, 8, 26, "#35a657", 3], [110, 2, 20, 16, "#8ff0a8", 8],
    ],
  },
};

export const BLOCKED_SCOWL = 60 * 1000;
export const IDLE_SNOOZE = 120 * 1000;
export const IDLE_URGE = 300 * 1000;

export function mood(status, waited = 0) {
  if (status === "working") return "stab";
  if (status === "blocked") return waited < BLOCKED_SCOWL ? "angry" : "scowl";
  if (status === "done") return "happy";
  if (status === "idle") {
    if (waited >= IDLE_URGE) return "urge";
    if (waited >= IDLE_SNOOZE) return "snooze";
  }
  return "content";
}

const loop = (from, to, period, easing = "ease-in-out") => ({ from, to, period, easing });

function face(b, m) {
  const out = [];
  for (const [x, y, w, h] of b.eyes) {
    if (m === "happy") out.push([x, y + h * 0.35, w * 0.22, h * 0.45, b.lid ?? INK, 3], [x + w * 0.78, y + h * 0.35, w * 0.22, h * 0.45, b.lid ?? INK, 3], [x + w * 0.15, y + h * 0.2, w * 0.7, h * 0.24, b.lid ?? INK, 4]);
    else if (m === "content" || m === "snooze") out.push([x - 2, y + h * 0.55, w + 4, 7, b.lid ?? INK, 3]);
    else {
      const grow = m === "urge" ? 6 : 0;
      out.push([x - grow / 2, y - grow / 2, w + grow, h + grow, b.eye, Math.min(w, h) / 2]);
      const p = Math.min(w, h) * (m === "urge" ? 0.3 : 0.52);
      out.push([x + (w - p) / 2, y + (h - p) / 2 + 2, p, p, b.pupil, p / 2]);
      if (b.shine) out.push([x + w / 2 + p * 0.12, y + h / 2 + p * 0.2 + 2, p * 0.16, p * 0.16, WHITE, 2]);
      out.push([x + w / 2 - p / 2 + 2, y + h / 2 - p / 2 + 4, p * 0.3, p * 0.3, b.pupil === WHITE ? INK : WHITE, 2]);
    }
    // A scowl gets brows.
    if (m === "scowl") out.push([x - 4, y - 12, w + 8, 8, "#e0405a", 3]);
  }
  return out;
}

// Props in the room on the left: what the character is busy with.
function props(m, fast) {
  if (m === "stab") {
    // A scrying slate, lid towards the viewer with the show's little TV on it.
    return [
      { rects: [[30, 104, 190, 34, "#7df0ff", 16]], loop: ["opacity", loop(0.05, 0.22, fast(900))] },
      { rects: [[50, 134, 150, 58, "#3b3350", 9], [55, 139, 140, 48, "#4a4066", 6], [50, 134, 150, 5, "#6c5f93", 2], [30, 188, 190, 14, "#2a2440", 6]] },
      { rects: [[107, 153, 36, 26, GOLD, 6], [113, 158, 24, 16, "#2a2440", 3], [117, 146, 4, 9, GOLD], [130, 146, 4, 9, GOLD], [121, 162, 8, 8, "#ff5d7a", 4]], loop: ["opacity", loop(0.55, 1, 1400)] },
      { rects: [[52, 76, 7, 7, "#7df0ff", 3], [196, 70, 6, 6, "#f5c451", 3]], loop: ["opacity", loop(0.1, 1, fast(520), "linear")] },
      { rects: [[78, 62, 6, 6, "#c792ea", 3], [164, 82, 7, 7, "#8fe388", 3]], loop: ["opacity", loop(1, 0.1, fast(670), "linear")] },
    ];
  }
  if (m === "angry" || m === "scowl") {
    const bar = (x) => [[x, 8, 18, 54, "#ffcf4a", 6], [x, 72, 18, 18, "#ffcf4a", 9]];
    return [{ rects: m === "scowl" ? [...bar(-88), ...bar(-58)] : bar(-72), loop: ["opacity", loop(0.25, 1, m === "scowl" ? 280 : 560, "linear")] }];
  }
  if (m === "happy") {
    // A gold trophy, with sparks around it.
    return [
      { rects: [[-84, 112, 52, 40, GOLD, 8], [-92, 116, 10, 22, GOLD_DARK, 4], [-34, 116, 10, 22, GOLD_DARK, 4], [-64, 150, 12, 22, GOLD_DARK], [-78, 170, 40, 12, "#6e4a24", 3], [-74, 118, 8, 24, "#ffe9a8", 3]] },
      { rects: [[-96, 62, 8, 26, "#ffe9a8", 3], [-105, 71, 26, 8, "#ffe9a8", 3], [-32, 82, 7, 22, "#7df0ff", 3], [-40, 90, 22, 7, "#7df0ff", 3]], loop: ["opacity", loop(0.15, 1, 420)] },
      { rects: [[-58, 38, 10, 10, "#ff5d7a", 2], [-18, 40, 9, 9, "#8fe388", 2], [-90, 30, 9, 9, "#c792ea", 2]], loop: ["top", loop(-8, 26, 900, "linear")] },
    ];
  }
  if (m === "urge") {
    // The floor's countdown timer is ringing.
    return [
      { rects: [[-88, 116, 58, 58, "#e0405a", 29], [-80, 124, 42, 42, "#1a1020", 21], [-61, 130, 5, 18, "#ffcf4a", 2], [-61, 144, 14, 5, "#ffcf4a", 2], [-90, 104, 20, 14, "#ffcf4a", 7], [-48, 104, 20, 14, "#ffcf4a", 7], [-84, 172, 9, 14, "#8a2b3c"], [-42, 172, 9, 14, "#8a2b3c"]], loop: ["left", loop(-3, 3, 100, "linear")] },
      { rects: [[-100, 124, 5, 22, "#ffcf4a", 2], [-20, 124, 5, 22, "#ffcf4a", 2], [-108, 116, 5, 38, "#e0405a", 2], [-12, 116, 5, 38, "#e0405a", 2]], loop: ["opacity", loop(0.2, 1, 200, "linear")] },
    ];
  }
  const campfire = [
    { rects: [[-90, 178, 66, 12, "#6e4a24", 5], [-84, 170, 54, 10, "#8a5e30", 4]] },
    { rects: [[-78, 136, 42, 38, "#ff7b39", 18], [-70, 120, 24, 30, "#ff7b39", 10]], loop: ["opacity", loop(0.75, 1, 340)] },
    { rects: [[-69, 148, 24, 26, "#ffd166", 11], [-62, 136, 10, 18, "#ffd166", 5]], loop: ["top", loop(-3, 4, 420)] },
  ];
  if (m === "snooze") {
    const z = (x, y, w, c) => {
      const t = Math.max(3, Math.round(w * 0.2));
      return [[x, y, w, t, c, 2], [x + w * 0.52, y + w * 0.26, t + 1, t + 1, c], [x + w * 0.24, y + w * 0.52, t + 1, t + 1, c], [x, y + w - t, w, t, c, 2]];
    };
    return [...campfire, { rects: [...z(-74, 78, 16, "#b4befe"), ...z(-52, 46, 22, "#e6dcff"), ...z(-26, 10, 28, "#7df0ff")], loop: ["top", loop(0, -16, 1800, "ease-out")] }];
  }
  return [
    ...campfire,
    // a marshmallow on a stick, and embers rising
    { rects: [[-52, 112, 56, 5, "#a9794f", 2], [-64, 104, 20, 20, "#fff3df", 7]] },
    { rects: [[-74, 100, 5, 5, "#ffd166", 2], [-44, 90, 4, 4, "#ff7b39", 2]], loop: ["top", loop(8, -26, 1500, "linear")] },
  ];
}

function arms(b, m, fast) {
  const [LX, RX, W] = b.arms, c = b.arm;
  const arm = (x, y, h, l) => ({ rects: [[x, y, W, h, c, W / 2]], ...(l ? { loop: ["top", l] } : {}) });
  // Loops move a layer's rects by an offset from where they are drawn.
  if (m === "stab") return [arm(LX, 122, 42, loop(0, -12, fast(240))), arm(RX, 110, 42, loop(0, 12, fast(240)))];
  if (m === "angry" || m === "scowl") return [arm(LX, 122, 42), arm(RX, 52, 84, loop(-7, 11, m === "scowl" ? 260 : 480))];
  if (m === "happy") return [arm(LX, 56, 82, loop(-10, 10, 300)), arm(RX, 56, 82, loop(10, -10, 300))];
  if (m === "urge") return [arm(LX, 120, 42, loop(0, -8, 180)), arm(RX, 112, 42, loop(0, 8, 180))];
  return [arm(LX, 122, 42), arm(RX, 122, 42)];
}

// Postmaster Hoot works remotely: the same owl, projected by a gadget on the floor. Every colour becomes a
// see-through cyan by its brightness.
function holo(rect) {
  const [x, y, w, h, c, r] = rect;
  const [cr, cg, cb] = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
  const t = Math.min(1, (cr * 0.3 + cg * 0.6 + cb * 0.1) / 230);
  const mix = [[10, 200], [78, 252], [120, 255]].map(([lo, hi]) => Math.round(lo + (hi - lo) * t).toString(16).padStart(2, "0"));
  return [x, y, w, h, `#${mix.join("")}b8`, r ?? 0];
}
const PROJECTOR = [
  { rects: [[66, 214, 118, 22, "#2b3348", 10], [78, 208, 94, 12, "#4a5470", 6], [100, 205, 50, 8, "#9ff6ff", 4], [80, 222, 8, 8, "#ff5d7a", 4], [160, 222, 8, 8, "#8fe388", 4]] },
  { rects: [[96, 192, 58, 16, "#7df0ff55", 6], [78, 178, 94, 16, "#7df0ff30", 6], [60, 164, 130, 16, "#7df0ff1c", 6]], loop: ["opacity", { from: 0.35, to: 1, period: 700, easing: "ease-in-out" }] },
];
const SCANLINES = [
  { rects: Array.from({ length: 11 }, (_, i) => [40, 12 + i * 18, 170, 3, "#0b1b3a66"]), loop: ["top", { from: 0, to: 18, period: 1300, easing: "linear" }] },
  { rects: [[30, 90, 190, 6, "#d8fbff66", 3]], loop: ["top", { from: -80, to: 100, period: 2600, easing: "linear" }] },
];

// The layers of one character in one mood: `legs` stay planted, `body` bobs by `bob`.
export function frame(species, m, pace = 1) {
  const b = BODIES[species] ?? BODIES.waffles;
  const fast = (ms) => Math.round(ms / Math.max(1, Math.min(2, pace)));
  const floats = species === "drift";
  const hop = m === "happy";
  const legs = b.legs.map((r, i) => ({
    rects: [r],
    ...(floats ? { loop: ["top", loop(i % 2 ? -5 : 3, i % 2 ? 3 : -5, 1100 + i * 90)] } : hop ? { loop: ["top", loop(i % 2 ? -7 : 0, i % 2 ? 0 : -7, 600)] } : {}),
  }));
  legs.push(...(b.tentacles ?? []));
  const [a, z] = arms(b, m, fast);
  const trunk = { rects: [...b.rects, ...face(b, m)] };
  const body = [...(b.behind ?? []), ...(floats ? [trunk, a, z] : [a, z, trunk]), ...(b.front ?? []), ...props(m, fast)];
  const bob = hop ? loop(0, -18, 300)
    : m === "urge" ? loop(0, 3, 160, "linear")
    : m === "snooze" ? loop(0, 8, 1800)
    : m === "stab" ? loop(0, 3, fast(480))
    : loop(0, floats ? 12 : 7, floats ? 1600 : 1200, "ease-out");
  if (species === "hoot") {
    const beam = { rects: [a, trunk, z].flatMap((l) => l.rects).map(holo), loop: ["opacity", { from: 0.72, to: 1, period: 170, easing: "linear" }] };
    const owl = [a, z].map((l) => ({ ...l, rects: l.rects.map(holo) }));
    // The projector stays on the floor; the picture above it bobs.
    return { legs: PROJECTOR, body: [...owl, beam, ...SCANLINES, ...props(m, fast)], bob };
  }
  return { legs, body, bob };
}

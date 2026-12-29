// Draws the cast (sprites.js) with native elements. Every motion is a .loop(): no timers, no
// re-renders, and it only runs while the character is on screen.
import { div } from "gpui-kit";
import { frame, mood, ROOM, WIDTH, HEIGHT } from "./sprites.js";

export { agentOf, speciesOf, mood, BLOCKED_SCOWL, IDLE_SNOOZE, IDLE_URGE } from "./sprites.js";

export const duckWidth = (height) => Math.round((height * WIDTH) / HEIGHT);
// Where the body's middle sits across the canvas (0..1): other figures centre here.
export const DUCK_CENTER = (ROOM + 125) / WIDTH;

// The moods a figure set can pick, in the order the editor shows them.
export const MOODS = [
  { id: "stab", label: "Working" },
  { id: "angry", label: "Waving" },
  { id: "scowl", label: "Waving, urgent" },
  { id: "happy", label: "Celebrating" },
  { id: "content", label: "Campfire break" },
  { id: "snooze", label: "Snoozing" },
  { id: "urge", label: "Countdown ringing" },
];

export function duck(status, height, waited = 0) {
  return duckMood(mood(status, waited), height);
}

// One mood; `still` draws it without any motion.
// `pace` (1 to 2) speeds the work up when more is going on at the desk (sub-agents, shell jobs).
export function duckMood(m, height, { still = false, species = "waffles", pace = 1 } = {}) {
  const { legs, body, bob } = frame(species, m, pace);
  const s = height / HEIGHT;
  const px = (v) => v * s;
  const motion = (el, l) => {
    if (still || !l) return el;
    const [prop, policy] = l;
    return el.loop(prop, prop === "opacity" ? policy : { ...policy, from: px(policy.from), to: px(policy.to) });
  };
  // A layer is a zero-size anchor its rects hang from, so a loop moves (or fades) them together.
  const layer = (l) => motion(div().absolute().left(0).top(0).w(px(1)).h(px(1)).children(
    l.rects.map(([x, y, w, h, c, r]) => {
      const el = div().absolute().left(px(x)).top(px(y)).w(px(w)).h(px(h)).bg(c);
      return r ? el.rounded(px(r)) : el;
    })), l.loop);
  const group = motion(div().absolute().left(px(ROOM)).top(0).w(px(250)).h(px(207)).children(body.map(layer)), ["top", bob]);
  const feet = div().absolute().left(px(ROOM)).top(0).w(px(250)).h(px(HEIGHT)).children(legs.map(layer));
  return div().relative().flex_none().w(px(WIDTH)).h(px(HEIGHT))
    .child(div().absolute().left(0).top(0).w(px(WIDTH)).h(px(HEIGHT)).child(feet).child(group));
}

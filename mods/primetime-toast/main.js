// Prime Time Dungeon Toast Notification
// Restyled notifications with 3D notched pixel frame, monospace typography, square indicators, and pixel buttons.

import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, run, theme } from "herdr";

const MONO = "JetBrains Mono, Menlo, monospace";

const notch = (c, [l, r, t, b]) => [
  div().absolute().left(l + 2).right(r + 2).top(t).bottom(b).bg(c),
  div().absolute().left(l).right(r).top(t + 2).bottom(b + 2).bg(c),
];
const box = (frame, fill, shadow) => [
  ...notch(shadow, [2, 0, 2, 0]),
  ...notch(frame, [0, 2, 0, 2]),
  ...notch(fill, [2, 4, 2, 4]),
];

const LEVEL_CONFIG = {
  error: { badge: "ERR", tone: "blocked", fallback: "#ff6b85" },
  warning: { badge: "WARN", tone: "working", fallback: "#ffe29a" },
  success: { badge: "OK", tone: "ansi2", fallbackTone: "done", fallback: "#8fe388" },
  info: { badge: "INFO", tone: "accent", fallback: "#f5c451" },
};

function opaqueHex(color, fallback) {
  if (typeof color !== "string") return fallback;
  const trimmed = color.trim();
  if (/^#[\da-f]{6}(?:[\da-f]{2})?$/i.test(trimmed)) return trimmed.slice(0, 7);
  if (/^#[\da-f]{3}[\da-f]?$/i.test(trimmed)) {
    const [, r, g, b] = trimmed;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  return fallback;
}

export function resolveLevel(level, t = {}) {
  const { badge, tone, fallbackTone, fallback } =
    Object.hasOwn(LEVEL_CONFIG, level) ? LEVEL_CONFIG[level] : LEVEL_CONFIG.info;
  const color = opaqueHex(t?.[tone], fallbackTone ? opaqueHex(t?.[fallbackTone], fallback) : fallback);
  return { badge, color, bg: color + "22", border: color + "66" };
}

export function resolveToastPalette(t = {}) {
  const frame = opaqueHex(t?.dim, "#4a3d6b");
  const shadow = opaqueHex(t?.chrome, "#100c1a");
  return {
    frame,
    fill: opaqueHex(t?.popover, "#1a1428"),
    shadow,
    buttonFrame: frame,
    buttonFill: opaqueHex(t?.raised, "#342a50"),
    buttonShadow: shadow,
    body: opaqueHex(t?.muted, "#b0a5cc"),
    buttonHover: opaqueHex(t?.foreground, "#ffffff"),
    copied: opaqueHex(t?.ansi2, opaqueHex(t?.done, "#8fe388")),
    copy: opaqueHex(t?.accent, "#f5c451"),
  };
}

export default class Toast extends View {
  render(cx) {
    const t = theme();
    const p = props() ?? {};
    const lvl = resolveLevel(p.level, t);
    const palette = resolveToastPalette(t);
    const login = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/.exec(p.body ?? "");
    const command = login ? `hc machine login ${login[1]}` : null;

    return h_flex()
      .id("primetime-toast")
      .size_full()
      .relative()
      .children(box(palette.frame, palette.fill, palette.shadow))
      .cursor_pointer()
      .hover((s) => s.opacity(0.96))
      .on_click(() => {
        if (p.action?.name) run(p.action.name, p.action.args ?? {});
        closeOverlay(p.overlay);
      })
      .child(
        h_flex()
          .relative()
          .size_full()
          .px(12)
          .py(8)
          .gap(10)
          .items_center()
          .child(
            p.icon
              ? image(p.icon).w(18).h(18).flex_none()
              : h_flex()
                  .gap(5)
                  .items_center()
                  .flex_none()
                  // The host of the show reads every announcement.
                  .child(image("mods/primetime-brand/logo.png").size(26).flex_none())
                  .child(
                    div()
                      .px(4)
                      .py(1)
                      .bg(lvl.bg)
                      .border_1()
                      .border_color(lvl.border)
                      .font_family(MONO)
                      .font_bold()
                      .text_size(8.5)
                      .text_color(lvl.color)
                      .child(lvl.badge),
                  ),
          )
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .overflow_hidden()
              .gap(1)
              .child(
                div()
                  .truncate()
                  .font_bold()
                  .font_family(MONO)
                  .text_size(11.5)
                  .text_color(lvl.color)
                  .child(login ? `${login[1]} NEEDS LOGIN` : p.title ?? ""),
              )
              .when(!login && Boolean(p.body), (el) =>
                el.child(
                  div()
                    .truncate()
                    .font_family(MONO)
                    .text_size(10)
                    .text_color(palette.body)
                    .child(p.body ?? ""),
                ),
              )
              .when(Boolean(login), (el) =>
                el.child(
                  h_flex()
                    .gap(8)
                    .items_center()
                    .child(
                      div()
                        .flex_1()
                        .min_w(0)
                        .truncate()
                        .tooltip(command)
                        .font_family(MONO)
                        .text_size(10)
                        .text_color(palette.body)
                        .child(command),
                    )
                    .child(
                      h_flex()
                        .id("toast-login-copy")
                        .relative()
                        .h(22)
                        .px(6)
                        .items_center()
                        .children(box(palette.buttonFrame, palette.buttonFill, palette.buttonShadow))
                        .cursor_pointer()
                        .hover((s) => s.text_color(palette.buttonHover))
                        .on_click((_e, cx) => {
                          cx.stop_propagation();
                          cx.write_to_clipboard(command);
                          this.copied = true;
                          cx.notify();
                        })
                        .child(
                          div()
                            .font_family(MONO)
                            .font_bold()
                            .text_size(9)
                            .text_color(this.copied ? palette.copied : palette.copy)
                            .child(this.copied ? "COPIED" : "COPY"),
                        ),
                    ),
                ),
              ),
          ),
      );
  }
}

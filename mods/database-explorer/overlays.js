// A saved connection's right-click menu and the question before forgetting it. Each is a
// short-lived copy of this mod, opened by the panel with props read once in init:
//   popup   { menu: { space, conn, label } }
//   dialog  { confirm: { space, conn, label } }
// Neither changes anything: the saved list is the panel's. A choice leaves
// { op: "edit" | "forget", space, conn, time } in shared "database.connection" for it.
// `conn` is the descriptor, as in "database.open": never a password.
//
// A third copy has only { overlay }: `mod.open`, which the command palette's Databases entry
// runs (mod.json). It draws nothing: it shows the panel and closes itself (Launch).
import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { closeOverlay, layout, notify, openOverlay, run, setShared, shared, theme } from "herdr";
import { panelPath, secretOf } from "./model.js";
import { CHROME, ICON } from "./ui.js";

const MOD = "database-explorer";
const ROW = 31;
const ask = (op, { space, conn }) => setShared("database.connection", { op, space, conn, time: Date.now() });

// A SQLite file has nothing to edit: it is forgotten and opened again.
function rows(m) {
  const forget = {
    label: "Forget…",
    icon: ICON("forget"),
    act: () => openOverlay({ mod: MOD, kind: "dialog", width: 440, height: 188, props: { confirm: m } }),
  };
  if (m.conn?.Engine === "sqlite") return [forget];
  return [{ label: "Edit…", icon: CHROME("square-pen"), act: () => ask("edit", m) }, { ...forget, rule: true }];
}
export const menuHeight = (m) => rows(m).reduce((h, r) => h + ROW + (r.rule ? 9 : 0), 36);

// Keep the focus target when Hide Names replaces an already open menu or dialog.
function hiddenOverlay(handle, overlay, t) {
  return div()
    .id("hidden-connection")
    .track_focus(handle)
    .on_key_down((e, cx) => {
      if (e.key !== "escape") return;
      cx.stop_propagation();
      closeOverlay(overlay);
    })
    .p(10)
    .text_color(t.muted)
    .child("Names hidden · Esc to close");
}

export class Menu {
  constructor(p, cx) {
    this.p = p;
    this.at = 0;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  render() {
    const t = theme();
    if (shared("names.hidden")) return hiddenOverlay(this.handle, this.p.overlay, t);
    const { menu, overlay } = this.p;
    const list = rows(menu);
    const choose = (r) => {
      closeOverlay(overlay);
      r.act();
    };
    return v_flex()
      .id("menu")
      .track_focus(this.handle)
      .w_full()
      .min_h(0)
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % list.length;
        else if (e.key === "up") this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "enter") choose(list[this.at]);
        else if (e.key === "escape") closeOverlay(overlay);
        else return;
        cx.notify();
      })
      .child(div().px(8).pt(3).pb(4).text_size(11).text_color(t.dim).truncate().child(menu.label))
      .children(
        list.map((r, i) =>
          v_flex()
            .flex_none()
            .when(Boolean(r.rule), (el) => el.child(div().mx(7).my(4).h(1).bg(t.border)))
            .child(
              h_flex()
                .id("mi-" + i)
                .h(ROW)
                .px(8)
                .gap(9)
                .rounded(7)
                .items_center()
                .text_color(t.foreground)
                .when(this.at === i, (el) => el.bg(t.selected))
                .hover((s) => s.bg(t.hover))
                .on_click(() => choose(r))
                .child(svg(r.icon).size(14).flex_none().text_color(t.muted))
                .child(div().flex_1().min_w(0).truncate().child(r.label)),
            ),
        ),
      );
  }
}

// The command palette's Databases entry. A palette entry runs one app command, or a command
// of its own mod that only a copy on screen hears, and the panel is a hidden child of the
// side panel's stack until it is opened. So the entry opens this mod (`mod.open`), and the
// copy shows the panel, as the tab bar's button does, and goes. It always shows, never hides:
// the key toggles (the tab bar's `toggle-database`).
export class Launch {
  constructor(p) {
    closeOverlay(p.overlay);
    if (shared("powertools.features")?.database_explorer === false)
      return void notify({ title: "Database Explorer is off", body: "Turn it on in Power Tools Settings → Features." });
    const path = panelPath(layout());
    if (!path) return void notify({ title: "This layout has no Databases panel" });
    // From the root down: every stack on the way shows the child that leads to the panel.
    path.forEach((node, i) => {
      if (node.type === "stack") run("layout.select", { stack: node.id, child: path[i + 1].id });
      if (node.hidden) run("layout.show", { id: node.id });
    });
  }

  render() {
    return div();
  }
}

export class Confirm {
  constructor(p, cx) {
    this.p = p;
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  render() {
    const t = theme();
    if (shared("names.hidden")) return hiddenOverlay(this.handle, this.p.overlay, t);
    const { confirm: c, overlay } = this.p;
    const yes = () => {
      closeOverlay(overlay);
      ask("forget", c);
    };
    const button = (id, label, bg, fg, border, act) =>
      h_flex()
        .id(id)
        .h(32)
        .px(14)
        .items_center()
        .rounded(8)
        .border_1()
        .border_color(border)
        .bg(bg)
        .text_color(fg)
        .cursor_pointer()
        .hover((s) => s.opacity(0.88))
        .on_click(act)
        .child(label);
    return v_flex()
      .id("confirm")
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        // Not the Enter that chose this in the menu, still held down.
        if (e.key === "enter") {
          if (!e.is_held) yes();
        } else if (e.key === "escape") closeOverlay(overlay);
        else return;
        cx.stop_propagation();
      })
      .size_full()
      .min_h(0)
      .p(18)
      .gap(12)
      .rounded(8)
      .bg(t.popover)
      .text_size(13)
      .child(
        h_flex()
          .items_center()
          .gap(8)
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(15)
              .font_semibold()
              .text_color(t.foreground)
              .child("Forget “" + c.label + "”?"),
          )
          .child(div().flex_none().text_size(11).text_color(t.dim).child("Esc")),
      )
      .child(
        div()
          .flex_1()
          .min_h(0)
          .text_color(t.muted)
          .child(
            "The saved connection is removed from this space. " +
              (secretOf(c.conn) ? "Its password is deleted from the system keyring. " : "") +
              "The database is not touched.",
          ),
      )
      .child(
        h_flex()
          .justify_end()
          .gap(8)
          .text_size(12)
          .child(button("no", "Cancel", t.raised, t.foreground, t.input, () => closeOverlay(overlay)))
          .child(button("yes", "Forget", t.solid, t.solid_foreground, t.solid, yes)),
      );
  }
}

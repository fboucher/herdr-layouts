import { usageView as view } from "../../../../docs/tests/usage-host.mjs";
import * as mode from "./usage-mode.js";
import { prepareRemote } from "./remote-run.js";
import test from "node:test";
import assert from "node:assert/strict";
import { events, functionsFrom } from "../../../../docs/tests/mod-view.mjs";
import * as registry from "./usage-agents.js";
import * as subscriptions from "./subscriptions.js";
import * as limits from "./limits.js";
import * as reduce from "./reduce.js";
import * as rules from "./model-rules.js";
import { chartForecast, HOUR_MS, WEEK_MS } from "./pace.js";

const { subscriptionReadings, quotaId, quotaPrefs, HIDDEN_QUOTAS, QUOTA_LINKS } = subscriptions;
const { AGENTS, AGY_QUOTA_NETWORK, COPILOT_QUOTA_NETWORK } = registry;
const now = Date.now(), resets = now + 3 * 24 * HOUR_MS;
const pi = { v: 1, provider: "claude", source: "pi", account: "example", at: now - 1000, week: { pct: 42, resets } };
const id = quotaId(pi);
const claude = { at: now - HOUR_MS, week: { pct: 38, resets }, fiveHour: { pct: 10, resets: now + HOUR_MS },
  weeks: [{ resets: resets - WEEK_MS, peak: 84 }] };
const prefs = { links: { [id]: "claude" } };

test("source, account and provider are separate until explicitly linked", () => {
  const other = { ...pi, account: "other" }, codex = { ...pi, provider: "codex" };
  const rows = subscriptionReadings({ claude }, [pi, other, codex], {}, now);
  assert.deepEqual(rows.map(x => x.id), ["claude", id, quotaId(other), quotaId(codex)]);
  const links = { [id]: "claude", [quotaId(codex)]: "claude" };
  const shown = subscriptionReadings({ claude }, [pi, other, codex], { links, masked: true }, now);
  assert.deepEqual(shown.map(x => x.id), ["claude", quotaId(other), quotaId(codex)]);
  assert.doesNotMatch(shown[1].name, /other/);
  assert.equal(shown[0].week.pct, 42);
  assert.equal(shown[0].source, "Pi");
  assert.equal(shown[0].shortAt, claude.at);
  assert.equal(shown[0].shortSource, "Claude Code");
  assert.equal(shown[0].fiveHour.pct, 10);
  assert.deepEqual(shown[0].weeks, claude.weeks);
  assert.equal(claude.week.pct, 38);
  assert.equal(subscriptionReadings({ claude }, [pi], { ...prefs, hidden: { claude: true } }, now).length, 0);
});

test("same-provider files can link without a native agent, keeping the live reading over an expired one", () => {
  const alt = { ...pi, source: "other", at: now - 100, week: { pct: 100, resets: now } };
  const links = { [quotaId(alt)]: id };
  const [combined] = subscriptionReadings({}, [alt, pi], { links }, now);
  assert.equal(combined.week.pct, 42);
  assert.equal(combined.id, id);
  const [alone] = subscriptionReadings({}, [alt], { links }, now);
  assert.equal(alone.id, quotaId(alt));
});

test("a linked quota is split among its agent's projects, an unlinked one is not, and an observation right at reset counts", () => {
  const data = { claude, rows: [{ a: "claude", t: now - HOUR_MS, p: "project", T: 200, cost: 50, est: 0 }] };
  const result = reduce.importedViews(data, [pi], prefs, now).claude;
  assert.equal(result.pct, 42);
  assert.equal(result.source, "Pi");
  assert.equal(result.split, true);
  assert.equal(result.tok, 200);
  assert.deepEqual(result.pts, [["project", 42]]);
  assert.equal(result.tops.at(-1).at(-1), 42);
  // The built-in reading stays a point of the week, under the linked one.
  assert.deepEqual(result.readings, [[claude.at, 38], [pi.at, 42]]);
  for (const extra of [0, 1000]) {
    const sample = { ...pi, week: { pct: 41, resets: pi.at + WEEK_MS + extra } };
    const displayed = reduce.importedViews(data, [sample], {}, now + 3 * HOUR_MS)[id];
    assert.equal(displayed.tops.at(-1).at(-1), 41);
    assert.deepEqual(displayed.pts, []);
    assert.equal(displayed.split, undefined);
    assert.equal(displayed.tok, 0);
  }
});

test("a linked reading joins the built-in week: noise keeps the higher, a drop is held ten minutes, then is a reset", () => {
  const minute = 60_000;
  const trail = [[now - 20 * HOUR_MS, 20], [now - 10 * HOUR_MS, 31]];
  const samples = [[now - 50 * minute, 36], [now - 30 * minute, 38]];
  const native = { at: now - 30 * minute, week: { pct: 38, resets, trail, samples, restarts: [] } };
  const cli = (pct, at, more = {}) => ({ provider: "codex", source: "CLI", key: "login", at, week: { pct, resets: resets + 4000, ...more } });
  const links = { [quotaId(cli(0, now))]: "codex" };
  const read = q => subscriptionReadings({ codex: native }, [q], { links }, now)[0];
  const rows = [{ a: "codex", t: now - 12 * HOUR_MS, p: "one", T: 300, cost: 3, est: 3 }, { a: "codex", t: now - 2 * HOUR_MS, p: "two", T: 100, cost: 1, est: 1 }];
  const chart = q => reduce.importedViews({ rows, codex: native }, [q], { links }, now).codex;

  // Newer and higher: the linked reading, on the built-in trail and samples.
  const up = read(cli(44, now - minute));
  assert.deepEqual([up.week.pct, up.at, up.source, up.weekFrom], [44, now - minute, "CLI", quotaId(cli(0, now))]);
  assert.deepEqual(up.week.trail, [...trail, [native.at, 38]]);
  assert.deepEqual(up.week.samples, samples);
  const view = chart(cli(44, now - minute));
  assert.equal(view.split, true);
  assert.deepEqual(view.readings.map(x => x[1]), [20, 31, 36, 38, 44]);
  assert.deepEqual(view.pts.map(x => x[0]), ["one", "two"]);
  assert.equal(view.pts[0][1] + view.pts[1][1], 44);
  assert.equal(view.cost, 4);
  assert.equal(native.week.pct, 38);
  assert.equal(native.week.trail.length, 2);

  // Under it by less than three points: the higher stays, dated by the newer reading.
  const noise = read(cli(36.5, now - minute));
  assert.deepEqual([noise.week.pct, noise.at, noise.source], [38, now - minute, "CLI"]);
  assert.deepEqual(noise.week.restarts, []);

  // Three points or more under it, less than ten minutes after: held, the built-in reading stays.
  const held = read(cli(12, native.at + 9 * minute));
  assert.deepEqual([held.week.pct, held.at, held.source, held.weekFrom], [38, native.at, "Codex", "codex"]);
  assert.deepEqual(held.week.trail, trail);
  assert.equal(chart(cli(12, native.at + 9 * minute)).pct, 38);

  // Ten minutes after: a reset of the limit. The chart falls there, and no burst is read across it.
  const at = native.at + 10 * minute;
  const reset = read(cli(12, at));
  assert.deepEqual([reset.week.pct, reset.at, reset.source], [12, at, "CLI"]);
  assert.deepEqual(reset.week.restarts, [[at, 38]]);
  assert.deepEqual(reset.week.samples, []);
  const fallen = chart(cli(12, at));
  assert.deepEqual(fallen.readings.slice(-2), [[at - 1, 38], [at, 12]]);
  assert.deepEqual(fallen.restarts, [[at, 38]]);
  assert.equal(fallen.tops.at(-1).at(-1), 12);

  // The same rule when the built-in reading is the newer one.
  const older = cli(41, native.at - 20 * minute);
  assert.deepEqual([read(older).week.pct, read(older).at, read(older).source], [38, native.at, "Codex"]);
  assert.deepEqual(read(older).week.restarts, [[native.at, 41]]);
  assert.equal(read(cli(40, native.at - 20 * minute)).week.pct, 40);
  // A reset the built-in row saw itself after the linked reading leaves that reading out.
  const own = { at: native.at, week: { ...native.week, pct: 4, restarts: [[native.at - 5 * minute, 38]] } };
  const before = subscriptionReadings({ codex: own }, [cli(41, native.at - 20 * minute)], { links }, now)[0];
  assert.equal(before.week, own.week);
  assert.deepEqual([before.at, before.source], [native.at, "Codex"]);

  // The widget's row says what the chart says.
  const widget = q => limits.widgetRows(null, { at: native.at, week: { ...native.week, at: native.at, windowMs: WEEK_MS } }, now, null, null, [q], { links })[0];
  assert.equal(widget(cli(12, native.at + 9 * minute)).pct, 38);
  assert.equal(widget(cli(12, at)).pct, 12);
  assert.equal(widget(cli(44, now - minute)).pct, 44);
});

test("a joined week ends at the earlier reset: the built-in trail stays in the chart and the first to run out is reselected", () => {
  let wall = now;
  // The linked reading's reset is two hours later: the chart still starts with the built-in window.
  const first = [now - 4 * 24 * HOUR_MS + 30 * 60_000, 3];
  const own = { at: now - HOUR_MS, week: { pct: 38, resets, trail: [first] } };
  const later = { ...pi, at: now - 1000, week: { pct: 42, resets: resets + 2 * HOUR_MS } };
  const view = reduce.importedViews({ rows: [], claude: own }, [later], prefs, now).claude;
  assert.deepEqual([view.pct, view.end], [42, resets]);
  assert.deepEqual(view.readings, [first, [own.at, 38], [later.at, 42]]);
  // An older, higher linked reading runs out an hour before the built-in one: 60, then 59.
  const live = { at: now - 60_000, week: { pct: 59, resets: now + 2 * HOUR_MS } };
  const q = { ...pi, at: now - 30 * 60_000, week: { pct: 60, resets: now + HOUR_MS } };
  const mod = panel({ [QUOTA_LINKS]: prefs.links }, { Date: class extends Date { static now() { return wall; } } });
  const data = { rows: [], claude: live };
  mod.snap = JSON.parse(JSON.stringify({ at: now, weeks: { claude: reduce.weekView(data, now) },
    imports: reduce.importedViews(data, [q], prefs, now) }));
  for (const [hours, values] of [[0, [60]], [1, [59]], [2, []]]) {
    wall = now + hours * HOUR_MS;
    assert.deepEqual(Array.from(mod.reading().rulers, x => x.block.pct), values);
    const [row] = limits.widgetRows({ ...live, ...live.week }, null, wall, null, null, [q], prefs);
    assert.ok(values.length ? row.pct === values[0] : row.reset);
  }
  // Copilot's month, the same.
  const start = now - 27 * 24 * HOUR_MS;
  const cache = { cacheKey: "test", at: now - 60_000, month: { pct: 59, resets: now + 2 * HOUR_MS, start } };
  const cli = { at: now - 30 * 60_000, pct: 60, resets: now + HOUR_MS, start };
  const opts = { copilotOnline: true, links: { [subscriptions.cliId(cli)]: subscriptions.copilotTarget(cache) } };
  const month = reduce.onlineViews(cache, [cli], opts, now).copilot;
  assert.deepEqual([month.pct, month.end], [60, now + HOUR_MS]);
  const next = month.fallbacks[0];
  assert.deepEqual([next.time, next.view.pct, next.view.end, next.view.source], [now + HOUR_MS, 59, now + 2 * HOUR_MS, "Cache"]);
});

test("a linked reading of another window starts that window, with the projects since its start", () => {
  const native = { at: now - 30 * HOUR_MS, week: { pct: 80, resets: now + 6 * HOUR_MS, trail: [[now - 40 * HOUR_MS, 70]] } };
  const cli = { provider: "codex", source: "CLI", key: "login", at: now - 60_000, week: { pct: 5, resets: now + WEEK_MS - 2 * HOUR_MS } };
  const links = { [quotaId(cli)]: "codex" };
  const rows = [{ a: "codex", t: now - 20 * HOUR_MS, p: "before", T: 900, cost: 9, est: 9 }, { a: "codex", t: now - HOUR_MS, p: "after", T: 100, cost: 1, est: 1 }];
  const view = reduce.importedViews({ rows, codex: native }, [cli], { links }, now).codex;
  assert.deepEqual([view.pct, view.end, view.source, view.split], [5, cli.week.resets, "CLI", true]);
  assert.deepEqual(view.readings, [[cli.at, 5]]);
  assert.deepEqual(view.pts, [["after", 5]]);
  // When that window is over, the built-in one that is still live comes back, whole.
  assert.equal(subscriptionReadings({ codex: native }, [{ ...cli, week: { pct: 5, resets: now - 1 } }], { links }, now)[0].week, native.week);
});

function panel(state, more = {}) {
  const source = new URL("main.js", import.meta.url);
  const mod = view(source, { ...mode, prepareRemote, layoutOptions: () => ({}), ...registry, ...subscriptions, ...limits, ...reduce, ...rules, seenList: rules.seen,
    HOUR_MS, WEEK_MS, AGENT_LIST: AGENTS, shared: key => state[key], appHome: () => "/fixture",
    setShared: (key, value) => { state[key] = value; }, machines: () => [], publishLimits() {}, ...more });
  Object.assign(mod, { version: 1, pending: new Set(), shapes: new Map(), save: async () => {} });
  return mod;
}

test("online permissions are independent, revocable and gated by the agent on every machine", async () => {
  const calls = [], state = {};
  const doc = { rows: [], limits: { agy: claude }, quotas: [pi] };
  const answer = { code: 0, stdout: JSON.stringify(doc) };
  const mod = panel(state, { machines: () => [{ name: "test", layout: "ready" }],
    exec: async (_cmd, args) => { calls.push(args.slice(1)); return answer; },
    readTextFile: async () => "collector", runRemote: async (_exec, _machine, _text, flags) => { calls.push(flags); return answer; } });
  const collect = async flags => {
    await mod.collect(events().cx);
    assert.equal(mod.failed, null);
    assert.deepEqual(calls.splice(0).map(args => Array.from(args)), [flags, [...flags, "--no-quotas"]]);
  };
  await collect([]);
  assert.deepEqual(Array.from(mod.weekly()), [id]);
  state[AGY_QUOTA_NETWORK] = true;
  await collect(["--agy-quota-network"]);
  assert.deepEqual(Array.from(mod.weekly()), ["agy", id]);
  assert.equal(mod.reading().rulers.find(x => x.agent === "agy" && !x.week).block.pct, 10);
  assert.equal(mod.earlierGroups().length, 1);
  state[AGY_QUOTA_NETWORK] = false;
  assert.deepEqual(Array.from(mod.weekly()), [id]);
  assert.equal(mod.earlierGroups().length, 0);
  state[COPILOT_QUOTA_NETWORK] = true;
  await collect(["--copilot-quota-network"]);
  state[AGY_QUOTA_NETWORK] = true;
  await collect(["--agy-quota-network", "--copilot-quota-network"]);
  state["agent-usage.agy"] = state["agent-usage.copilot"] = false;
  await collect(["--no-copilot", "--no-agy"]);
  state[HIDDEN_QUOTAS] = { [id]: true };
  assert.deepEqual(Array.from(mod.weekly()), []);
});

test("the standalone controls use the settings keys and require a second click to link", () => {
  const dashboard = "agent-usage.limits";
  const state = { [dashboard]: { quotas: [pi] } }, controls = new Map(), details = new Map(), viewState = {};
  const node = new Proxy({}, { get: () => () => node });
  const el = () => node;
  const { subscriptionSettings } = functionsFrom(new URL("settings-subscriptions.js", import.meta.url),
    { ...mode, ...subscriptions, ...registry, h_flex: el, v_flex: el,
      section: el, pathRow: el, caption: el,
      row: (_t, name, detail) => { details.set(name, detail); return node; },
      toggle: (_t, id, _label, _on, click) => { controls.set(id, click); return node; },
      button: (_t, id, _label, click) => { controls.set(id, click); return node; },
      shared: key => state[key], setShared: (key, value) => { state[key] = value; },
      home: () => "/demo", appHome: () => "/demo user's app", app: () => null },
    ["subscriptionSettings"]);
  const click = key => {
    controls.clear();
    subscriptionSettings(viewState, {});
    controls.get(key)({ notify() {}, timer: { after() {} }, write_to_clipboard(s) { state.copy = s; } });
  };
  click("link-" + id);
  assert.match(details.get("Claude · Pi · example"), /^Unlinked/);
  assert.match(details.get("Antigravity CLI"), /require an online check/);
  assert.equal(state[QUOTA_LINKS], undefined);
  click("confirm-claude");
  assert.equal(state[QUOTA_LINKS][id], "claude");
  click("unlink-" + id);
  assert.equal(state[QUOTA_LINKS][id], undefined);
  const missing = quotaId({ ...pi, source: "other" });
  state[QUOTA_LINKS] = { [missing]: id };
  click("link-" + id); // No longer reserved by the missing source.
  click("back-subscriptions");
  click("unlink-" + missing);
  assert.deepEqual(Object.keys(state[QUOTA_LINKS]), []);
  const receiver = { ...pi, account: "receiver" }, dest = quotaId(receiver);
  const former = { ...pi, source: "other" };
  state[QUOTA_LINKS] = { [dest]: missing };
  state[dashboard].quotas = [pi, receiver, former];
  assert.ok(!subscriptions.linkTargets(pi, state[dashboard].quotas, state[QUOTA_LINKS]).includes(dest));
  state[dashboard].quotas = [pi, receiver];
  click("link-" + id);
  click("confirm-" + dest);
  assert.match(details.get("Claude · Pi · receiver"), /removes.*unavailable link/);
  assert.deepEqual({ ...state[QUOTA_LINKS] }, { [id]: dest });
  state[dashboard].quotas.push(former);
  assert.equal(subscriptionReadings({}, state[dashboard].quotas, quotaPrefs(k => state[k]), now).length, 2);
  click("unlink-" + id);
  state[COPILOT_QUOTA_NETWORK] = true;
  state[dashboard].copilot = { cacheKey: "test", at: now };
  state[dashboard].online = [{ machine: null, at: now, pct: 21, resets }];
  click("link-cli:copilot:");
  click("confirm-copilot");
  assert.equal(state[QUOTA_LINKS]["cli:copilot:"], subscriptions.copilotTarget(state[dashboard].copilot));
  state[dashboard].online = [];
  click("unlink-cli:copilot:");
  assert.deepEqual(Object.keys(state[QUOTA_LINKS]), []);
  state[COPILOT_QUOTA_NETWORK] = false;
  click("visible-claude");
  assert.equal(state[HIDDEN_QUOTAS].claude, true);
  assert.equal(state["agent-usage.claude"], undefined);
  click("online-codex");
  const live = { source: "CLI", provider: "codex", machine: null, key: "login", at: now, week: { pct: 21, resets } };
  state[subscriptions.CODEX_SOURCES] = [live];
  click("link-" + quotaId(live));
  controls.clear();
  subscriptionSettings(viewState, {});
  const confirm = controls.get("confirm-codex");
  state[subscriptions.CODEX_SOURCES] = [{ ...live, key: "another" }];
  confirm({ notify() {} });
  assert.equal(state[QUOTA_LINKS][quotaId(live)], undefined);
  state[subscriptions.CODEX_SOURCES] = [live];
  click("link-" + quotaId(live));
  click("confirm-codex");
  assert.equal(state[QUOTA_LINKS][quotaId(live)], "codex");
  click("online-codex");
  click("unlink-" + quotaId(live));
  click("online-copilot");
  assert.equal(quotaPrefs(k => state[k]).copilotOnline, true);
  assert.equal(state[AGY_QUOTA_NETWORK], undefined);
  state["agent-usage.copilot"] = false;
  subscriptionSettings(viewState, {});
  assert.match(details.get("Copilot"), /Online checks are paused/);
  assert.equal(state[COPILOT_QUOTA_NETWORK], true);
  assert.equal(controls.has("agent-claude"), false);
  click("claude");
  assert.match(JSON.parse(state.copy).statusLine.command, /claude-statusline\.mjs/);
  const command = JSON.parse(state.copy).statusLine.command;
  click("claude-guide");
  click("claude-example");
  assert.equal(JSON.parse(state.copy).statusLine.command, command + " -- node /path/to/previous.mjs");
  click("claude-format");
  assert.ok(state.copy.includes("rate_limits.five_hour.resets_at × 1000 → fiveHourResets"));
  assert.ok(state.copy.includes("rate_limits.seven_day.used_percentage → sevenDay"));
  assert.deepEqual(Object.keys(JSON.parse(state.copy.split("Example cache\n")[1])),
    ["sevenDay", "sevenDayResets", "fiveHour", "fiveHourResets"]);
  click("claude-guide");
  click("pi");
  assert.match(state.copy, /pi-quotas\.js$/);
  viewState.helpers = { claude: false, pi: false };
  controls.clear();
  subscriptionSettings(viewState, {});
  for (const id of ["pi", "claude", "claude-guide"]) assert.equal(controls.has(id), false);
});

test("setup shows and copies each path, protects private roots, and keeps the filenames visible", () => {
  const cases = [
    { platform: "linux", root: "/mount/Custom Herdr/", user: "/home/fixture", sep: "/" },
    { platform: "macos", root: "/fixtures/an app's folder", user: "/fixtures/test user/", sep: "/" },
    { platform: "windows", root: "D:\\Custom App\\", user: "C:\\People\\fixture", sep: "\\" },
    { platform: "windows", root: "\\\\files\\team", user: "C:\\People\\fixture", sep: "\\" },
  ];
  for (const { platform, root, user, sep } of cases) {
    const node = new Proxy({}, { get: (_, method) => (a, b) => {
      if (method === "when" && a) b(node);
      return node;
    } });
    const el = () => node;
    const actions = new Map(), shown = [], prefs = {}, viewState = {};
    let copied;
    const { subscriptionSettings } = functionsFrom(new URL("settings-subscriptions.js", import.meta.url), {
      ...mode, ...subscriptions, ...registry, h_flex: el, v_flex: el, toggle: el, section: el,
      caption: (_t, text) => { shown.push(text); return node; },
      app: () => ({ platform }), appHome: () => root, home: () => user,
      shared: key => prefs[key],
      row: el, pathRow: (_t, name, detail) => { shown.push(name, detail); return node; },
      button: (_t, key, _label, click) => { actions.set(key, click); return node; },
    }, ["subscriptionSettings"]);
    const render = () => {
      actions.clear();
      shown.length = 0;
      subscriptionSettings(viewState, {});
    };
    const click = key => {
      assert.ok(actions.has(key), key);
      actions.get(key)({ notify() {}, timer: { after() {} }, write_to_clipboard(s) { copied = s; } });
      render();
    };
    const path = (base, ...parts) => [base.replace(/[\\/]$/, ""), ...parts].join(sep);
    const source = path(root, "mods", "agent-usage", "pi-quotas.js");
    const destination = path(user, ".pi", "agent", "extensions", "pi-quotas.js");
    render();
    assert.ok(shown.includes(source));
    click("setup-pi");
    assert.ok(shown.includes(source));
    assert.ok(shown.includes(destination));
    click("pi");
    assert.equal(copied, source);
    click("pi-destination");
    assert.equal(copied, destination);
    click("pi-reload");
    assert.equal(copied, "/reload");
    prefs["names.hidden"] = true;
    render();
    assert.ok(shown.includes("…/mods/agent-usage/pi-quotas.js"));
    assert.ok(shown.includes("~/.pi/agent/extensions/pi-quotas.js"));
    assert.doesNotMatch(shown.join(" "), /fixture|Custom|files\\team/);
    click("pi");
    assert.equal(copied, source);
    click("pi-destination");
    assert.equal(copied, destination);
    click("back-subscriptions");
    click("setup-claude");
    assert.ok(shown.includes("~/.claude/settings.json"));
    assert.ok(shown.includes("…/mods/agent-usage/claude-statusline.mjs"));
    prefs["names.hidden"] = false;
    render();
    const helper = path(root, "mods", "agent-usage", "claude-statusline.mjs");
    assert.ok(shown.includes(path(user, ".claude", "settings.json")));
    assert.ok(shown.includes(helper));
    click("claude-path");
    assert.equal(copied, helper);
    click("claude");
    const command = JSON.parse(copied).statusLine.command;
    if (platform === "windows") assert.equal(command, 'node "' + helper.replaceAll("\\", "/") + '"');
    else assert.equal(command, "node '" + helper.replaceAll("'", "'\\''") + "'");
    click("claude-guide");
    assert.equal(shown.some(x => x.includes(".cmd or .bat")), platform === "windows");
    assert.ok(actions.has("claude-format"));
    click("claude-guide");
    assert.equal(viewState.setup, "claude");
    click("back-subscriptions");
    assert.ok(actions.has("setup-pi"));
  }
});

test("linked Codex keeps the plan and all native limits of other durations", () => {
  const q = { ...pi, provider: "codex", fiveHour: { pct: 10, resets: now + 2 * HOUR_MS } };
  const links = { [quotaId(q)]: "codex" };
  for (const minutes of [60, 1440]) {
    const short = { pct: 100, resets: now + 600000, windowMinutes: minutes };
    const codex = { at: now - 5000, plan: "plus", primary: short, secondary: { ...short, pct: 20, windowMinutes: 300 } };
    const mod = panel({ [QUOTA_LINKS]: links });
    const data = { rows: [], codex };
    mod.snap = { at: now, weeks: { codex: reduce.weekView(data, now, "codex") }, codex,
      imports: reduce.importedViews(data, [q], { links }, now) };
    const { rulers } = mod.reading();
    assert.equal(rulers[0].plan, "Plus");
    assert.deepEqual(Array.from(rulers, r => r.block.pct), [42, 10, 100]);
    const [widget] = limits.widgetRows(null, { at: codex.at, shorts: [short, codex.secondary]
      .map(x => ({ ...x, windowMs: x.windowMinutes * 60000 })) }, now, null, null, [q], { links });
    assert.equal(widget.pct, 100);
    assert.equal(widget.label, minutes === 60 ? "Codex 1h" : "Codex 1d");
  }
});

test("linked panel and widget reselect still-live weekly and five-hour windows on expiry", () => {
  let wall = now;
  // Weeks whose resets are over three hours apart are two windows: the newest live one wins.
  const live = { at: now - 60000, week: { pct: 57, resets: now + 8 * HOUR_MS }, fiveHour: { pct: 60, resets: now + 9 * HOUR_MS } };
  const q = { ...pi, week: { pct: 56, resets: now + 4 * HOUR_MS }, fiveHour: { pct: 98, resets: now + 5 * HOUR_MS } };
  const mod = panel({ [QUOTA_LINKS]: prefs.links }, { Date: class extends Date { static now() { return wall; } } });
  const data = { rows: [], claude: live };
  mod.snap = JSON.parse(JSON.stringify({ at: now, weeks: { claude: reduce.weekView(data, now) },
    imports: reduce.importedViews(data, [q], prefs, now) }));
  for (const [hours, values] of [[0, [56, 98]], [4, [57, 98]], [5.01, [57, 60]], [8, [60]], [9, []]]) {
    wall = now + hours * HOUR_MS;
    const r = mod.reading();
    assert.deepEqual(Array.from(r.rulers, x => x.block.pct), values);
    const [row] = limits.widgetRows({ ...live, ...live.week }, null, wall, null, null, [q], prefs);
    assert.ok(values.length ? values.includes(row.pct) : row.reset && r.waiting.includes("claude"));
  }
});

test("online Copilot stays separate per host until linked, including in restored views", async () => {
  const start = resets - 30 * 24 * HOUR_MS;
  const cache = { cacheKey: "test", at: now - HOUR_MS, tb: true, entitlement: 1000, month: { pct: 90, resets, start } };
  const cli = { at: now, pct: 10, resets, start, entitlement: 1000 };
  const state = { [COPILOT_QUOTA_NETWORK]: true };
  const answer = pct => ({ code: 0, stdout: JSON.stringify({ rows: [], cacheAt: now, limits: { copilot: cache, copilotOnline: { ...cli, pct } } }) });
  const mod = panel(state, { machines: () => [{ name: "test-machine", layout: "ready" }],
    exec: async () => answer(10), readTextFile: async () => "collector", runRemote: async () => answer(20) });
  await mod.collect(events().cx);
  assert.equal(mod.failed, null);
  const values = () => Array.from(mod.reading().rulers, x => x.block.pct);
  assert.deepEqual(values(), [90, 10, 20]);
  assert.equal(mod.reading().rulers[1].plan, null);
  state["names.hidden"] = true;
  assert.ok(!mod.reading().rulers.some(r => r.name.includes("test-machine")));
  state[QUOTA_LINKS] = { [subscriptions.cliId(cli)]: subscriptions.copilotTarget(cache) };
  await mod.collect(events().cx);
  assert.deepEqual(values(), [10, 20]);
  assert.equal(mod.snap.weeks.copilot.pct, 90);
  assert.equal(mod.snap.accounts.copilot.tb, true);
  assert.deepEqual(limits.widgetRows(null, null, now, { ...cache.month, at: cache.at, cacheKey: cache.cacheKey }, null, [],
    quotaPrefs(k => state[k]), mod.snap.online).map(r => r.pct), [10, 20]);
  const stored = JSON.stringify(mod.snap);
  state[COPILOT_QUOTA_NETWORK] = false;
  assert.deepEqual(values(), [90]);
  const restored = panel(state, { home: () => "/fixture", readTextFile: async () => stored });
  await restored.restore(events().cx);
  assert.deepEqual(Array.from(restored.reading().rulers, r => r.block.pct), [90]);
});

test("explicit Copilot links select Free balances independently with original precision and age", () => {
  const balance = (remaining, at) => ({ at, resets, start: resets - 30 * 24 * HOUR_MS, remaining, entitlement: 200, pct: 100 - remaining / 2 });
  const cache = { cacheKey: "test", at: now - HOUR_MS, free: { chat: balance(197.1, now - HOUR_MS), completions: balance(180, now - HOUR_MS) } };
  const cli = { at: now, free: { chat: balance(197, now) } };
  const opts = { copilotOnline: true, links: { [subscriptions.cliId(cli)]: subscriptions.copilotTarget(cache) } };
  const merge = () => reduce.onlineViews(cache, [cli], opts, now).copilot.free;
  assert.equal(merge().chat.remaining, 197.1);
  assert.equal(merge().chat.at, cache.at);
  assert.equal(merge().completions.at, cache.at);
  cli.free = { completions: balance(120, now) };
  assert.equal(merge().chat.at, cache.at);
  assert.equal(merge().completions.remaining, 120);
  assert.equal(merge().completions.at, now);
  assert.equal(limits.widgetRows(null, null, now, cache, null, [], opts, [cli])[0].source, "Cache");
});

test("a linked premium reading keeps live Free balances and their original source until reset", () => {
  const start = now - 24 * HOUR_MS;
  const chat = { at: now - HOUR_MS, resets: now + 60_000, start, pct: 25, remaining: 150, entitlement: 200 };
  const cache = { cacheKey: "test", at: chat.at, free: { chat, completions: { ...chat, resets: now + 120_000 } } };
  const cli = { at: now, pct: 42, resets, start };
  const opts = { copilotOnline: true, links: { [subscriptions.cliId(cli)]: subscriptions.copilotTarget(cache) } };
  const view = reduce.onlineViews(cache, [cli], opts, now).copilot;
  assert.equal(view.pct, 42);
  assert.equal(view.source, "CLI");
  assert.deepEqual(view.free?.chat, { ...chat, source: "Cache" });
  assert.equal(view.free.completions.at, chat.at);
  const row = time => limits.widgetRows(null, null, time, cache, null, [], opts, [cli])[0];
  assert.equal(row(now).label, "Copilot Chat");
  assert.equal(row(now + 60_000).label, "Copilot Completions");
  assert.equal(row(now + 120_000).pct, 42);
  assert.equal(subscriptions.copilotReadings(cache, [cli], { copilotOnline: true }, now)[1].free, undefined);
  const freeOnly = { ...cache, at: now + 1, resets: chat.resets, pct: null };
  assert.equal(subscriptions.copilotReadings(freeOnly, [cli], opts, now)[0].pct, 42);
  const unlimited = [{ at: now, unlimited: true }];
  assert.equal(limits.widgetRows(null, null, now, cache, null, [], opts, unlimited)[0].label, "Copilot Chat");
  assert.deepEqual(limits.widgetRows(null, null, now + 120_000, cache, null, [], opts, unlimited), []);
});

test("linked Copilot falls back to the remaining live balance on expiry", () => {
  let wall = now;
  const start = now - 27 * 24 * HOUR_MS;
  const cached = { cacheKey: "test", at: now - 5000, month: { pct: 80, resets: now + 120000, start } };
  const cli = { at: now, pct: 81, resets: now + 60000, start };
  const links = { [subscriptions.cliId(cli)]: subscriptions.copilotTarget(cached) };
  const state = { [COPILOT_QUOTA_NETWORK]: true, [QUOTA_LINKS]: links };
  const mod = panel(state, { Date: class extends Date { static now() { return wall; } } });
  mod.snap = { at: now, accounts: reduce.onlineViews(cached, [cli], { copilotOnline: true, links }, now) };
  assert.equal(mod.reading().rulers[0].block.pct, 81);
  wall += 60000;
  assert.equal(mod.reading().rulers[0].block.pct, 80);
  wall += 60000;
  assert.deepEqual(Array.from(mod.reading().waiting), ["copilot"]);
});

test("a Copilot confirmation cannot follow the newest cache to a different machine or login", () => {
  const local = { at: now - 1000, cacheKey: "first", tb: true, entitlement: 100, month: { pct: 42, resets } };
  const doc = copilot => ({ rows: [], limits: { copilot } });
  const pick = remote => reduce.prepare([{ machine: null, doc: doc(local) },
    { machine: "remote", doc: doc(remote) }], now).copilot;
  const cli = { at: now, pct: 12, entitlement: 100, resets };
  const id = subscriptions.cliId(cli);
  const links = { [id]: subscriptions.copilotTarget(local) };
  const resolve = cache => subscriptions.copilotReadings(cache, [cli], { copilotOnline: true, links }, now);
  const selected = pick({ ...local, at: now, tb: false });
  assert.equal(selected.cacheMachine, "remote");
  assert.equal(reduce.weekView({ copilot: selected, rows: [] }, now, "copilot").cacheMachine, "remote");
  assert.equal(resolve(local).length, 1);
  for (const other of [selected, { ...local, cacheKey: "second" }, { ...local, cacheKey: undefined }]) {
    const separate = resolve(other);
    assert.deepEqual(separate.map(q => q.id), ["copilot", id]);
    assert.equal(separate[1].tb, undefined);
  }
  links[id] = "copilot";
  assert.equal(resolve(local).length, 2);
  assert.equal(resolve(null)[0].id, id);
});

test("status distinguishes permissions and failed, pending and completed checks on each host", () => {
  const state = {}, shared = key => state[key], set = (key, value) => { state[key] = value; };
  const provider = registry.ONLINE_QUOTAS.find(q => q.id === "copilot");
  const { checkStatus } = functionsFrom(new URL("settings-subscriptions.js", import.meta.url),
    { ...subscriptions, shared }, ["checkStatus"]);
  const status = (masked = false, at = now) => checkStatus(provider, true, masked, at);
  assert.match(status(), /checks off/);
  set(provider.key, true);
  assert.match(status(), /first check/);
  const check = () => subscriptions.beginCheck(shared, set, "copilot", "private-host");
  const first = check();
  assert.match(status(), /Checking/);
  first({ at: now - 60_000 });
  assert.match(status(), /private-host · quota received 1 min ago/);
  const slow = check(), newer = check();
  slow({ at: now });
  assert.match(status(), /Checking.*last success 1 min ago/);
  newer(null);
  assert.match(status(), /No quota returned.*last success 1 min ago/);
  assert.match(status(), /retry/);
  assert.doesNotMatch(status(true), /private-host/);
  subscriptions.beginCheck(shared, set, "copilot");
  assert.match(status(), /This computer · Checking/);
  assert.match(status(false, now + 240_000), /interrupted/);
  assert.match(status(), /private-host · No quota returned/);
  set(provider.key, false);
  assert.doesNotMatch(status(), /success|received|Checking/);
});

test("linking shows the destination, warns about hidden rows and rechecks the cache before saving", () => {
  const other = { ...pi, account: "private-profile", at: now - 5000, fiveHour: claude.fiveHour };
  const target = quotaId(other);
  const data = { quotas: [pi, other], copilot: { at: now, cacheMachine: "private-host", cacheKey: "first" },
    online: [{ at: now, machine: null, pct: 12, resets }] };
  const state = { "agent-usage.limits": data, [COPILOT_QUOTA_NETWORK]: true, [HIDDEN_QUOTAS]: { [target]: true } };
  const actions = new Map(), labels = new Map(), rows = new Map(), page = {}, words = [];
  const node = new Proxy({}, { get: () => () => node });
  const el = () => node;
  const { subscriptionSettings } = functionsFrom(new URL("settings-subscriptions.js", import.meta.url),
    { ...mode, ...subscriptions, ...registry, h_flex: el, v_flex: el, pathRow: el, toggle: el,
      section: (_t, title, detail) => { words.push(title, detail); return node; },
      caption: (_t, text) => { words.push(text); return node; },
      row: (_t, name, detail) => { rows.set(name, detail); return node; },
      button: (_t, id, label, action) => { actions.set(id, action); labels.set(id, label); return node; },
      shared: key => state[key], setShared: (key, value) => { state[key] = value; },
      home: () => "/demo", appHome: () => "/demo", app: () => null }, ["subscriptionSettings"]);
  const render = () => {
    actions.clear(); rows.clear(); words.length = 0;
    subscriptionSettings(page, {});
  };
  const click = key => { assert.ok(actions.has(key), key); actions.get(key)(events().cx); render(); };
  render();
  assert.match(words.join(" "), /statusLine command.*Custom statusline.*Only use Copy JSON/);
  assert.match(rows.get("3. Using multiple Pi profiles?"), /PI_HERDR_ACCOUNT.*overwrite/);
  assert.match(words.join(" "), /1–24 lowercase/);
  click("link-" + id);
  assert.equal(rows.has("Copilot"), false);
  assert.match(rows.get(subscriptions.subscriptionName(target)), /Hidden.*turn Show on/);
  assert.match(labels.get("confirm-" + target), /link and show/);
  assert.equal(state[HIDDEN_QUOTAS][target], true);
  click("confirm-" + target);
  assert.equal(state[HIDDEN_QUOTAS][target], undefined);
  assert.match(rows.get(subscriptions.subscriptionName(target)), /Includes Claude · Pi · example.*Show controls/);
  assert.doesNotMatch(rows.get(subscriptions.subscriptionName(target)), /Unlinked/);
  assert.match(rows.get(subscriptions.subscriptionName(target)), /Weekly from Claude · Pi · example, five-hour from Claude · Pi · private-profile/);
  assert.match(rows.get("Copilot"), /private-host/);
  click("link-cli:copilot:");
  assert.match(rows.get("Copilot"), /private-host/);
  data.copilot.cacheKey = "second";
  click("confirm-copilot");
  assert.equal(state[QUOTA_LINKS]["cli:copilot:"], undefined);
  state["names.hidden"] = true;
  render();
  assert.doesNotMatch([...rows].flat().join(" "), /private-host|example|private-profile/);
  data.quotas = []; data.online = [];
  render();
  assert.match(words.join(" "), /Additional sources.*press R.*No additional readings/);
});

test("no charts or forecast space with hidden or short-only limits, and one way back to Settings", () => {
  const state = { [HIDDEN_QUOTAS]: { claude: true } }, words = [], actions = {};
  const el = () => {
    let key;
    const node = new Proxy({}, { get: (_, method) => a => {
      if (method === "id") key = a;
      if (method === "child" && typeof a === "string") words.push(a);
      if (method === "on_click") actions[key] = a;
      return node;
    } });
    return node;
  };
  const mod = panel(state, { h_flex: el, v_flex: el, div: el });
  mod.snap = { at: now, weeks: { claude: reduce.weekView({ claude, rows: [] }, now) } };
  assert.equal(mod.reading().allHidden, true);
  assert.equal(mod.fit().chart, 0);
  assert.equal(mod.fit().headlineH, 0);
  mod.rulers({});
  assert.deepEqual(words, ["Limits hidden", "Manage subscriptions"]);
  mod.openSettings = tab => { state.tab = tab; };
  actions["manage-subscriptions"]();
  assert.equal(state.tab, "subscriptions");
  state[HIDDEN_QUOTAS] = {};
  assert.ok(mod.fit().chart > 0);
  mod.version++;
  mod.snap.weeks.claude = { none: true, fiveHour: claude.fiveHour };
  assert.equal(mod.reading().allHidden, false);
  assert.equal(mod.reading().rulers.length, 1);
  assert.equal(mod.fit().chart, 0);
  assert.equal(mod.fit().headlineH, 0);
});

test("Agy keeps separate live windows and timestamps when another machine has only a partial reading", () => {
  const data = (machine, agy) => ({ machine, doc: { rows: [], limits: { agy } } });
  const a = data("one", { at: now - 10_000, week: { pct: 12, resets }, fiveHour: { pct: 9, resets: now - 1 } });
  const b = data("two", { at: now - 5000, fiveHour: { pct: 77, resets: now + HOUR_MS } });
  const expired = data(null, { at: now, week: { pct: 100, resets: now - 50 }, fiveHour: { pct: 100, resets: now - 20 } });
  for (const docs of [[a, b, expired], [expired, b, a]]) {
    const merged = reduce.prepare(docs, now);
    const w = reduce.weekView(merged, now, "agy");
    assert.deepEqual([w.pct, w.at, w.weekMachine], [12, now - 10_000, "one"]);
    assert.deepEqual([w.fiveHour.pct, w.shortAt, w.shortMachine], [77, now - 5000, "two"]);
    const newer = data(null, { at: now, week: { pct: 31, resets }, fiveHour: { pct: 5, resets: now + HOUR_MS } });
    const updated = reduce.prepare([...docs, newer], now).agy;
    assert.deepEqual([updated.week.pct, updated.fiveHour.pct, updated.at, updated.shortAt], [31, 5, now, now]);
  }
});

test("duplicate Codex five-hour slots choose the live slot in Settings, widget and both dashboard paths", () => {
  const live = { pct: 41, resets: now + HOUR_MS, windowMinutes: 300 };
  const old = { ...live, pct: 100, resets: now - 10 };
  for (const [primary, secondary] of [[old, live], [live, old]]) {
    const codex = { at: now, primary, secondary };
    const shorts = [primary, secondary].map(x => ({ ...x, windowMs: 300 * 60_000 }));
    const [row] = subscriptions.pollReadings(null, { shorts }, now, null, null, [], {}, []);
    assert.equal(row.fiveHour.pct, 41);
    assert.equal(limits.widgetRows(null, { shorts }, now)[0].pct, 41);
    const data = { rows: [], codex };
    const q = { ...pi, provider: "codex" };
    const links = { [quotaId(q)]: "codex" };
    assert.equal(reduce.importedViews(data, [q], { links }, now).codex.fiveHour.pct, 41);
    const mod = panel({});
    mod.snap = { at: now, codex, weeks: { codex: reduce.weekView(data, now, "codex") } };
    assert.deepEqual(Array.from(mod.reading().rulers, r => r.block.pct), [41]);
  }
});

test("narrow chart controls expose focus, names, and wrap in both directions", () => {
  const controls = new Map();
  const el = () => {
    const props = {};
    const node = new Proxy({}, { get: (_, method) => arg => {
      if (method === "id") controls.set(arg, props);
      props[method] = arg;
      return node;
    } });
    return node;
  };
  const mod = panel({}, { h_flex: el, div: el, agentIcon: el });
  mod.dims = { width: 250 };
  mod.weekly = () => ["claude", "codex", "agy"];
  mod.focused = () => mod.focus ?? "claude";
  mod.reading = () => ({ weeks: {} });
  for (const [n, label, expected] of [[-1, "Previous chart", "agy"], [1, "Next chart", "claude"]]) {
    mod.switcher({});
    const props = controls.get("usage-chart-" + n);
    assert.equal(props.tab_index, 0);
    assert.equal(props.role, "button");
    assert.equal(props.accessibility_label, label);
    assert.equal(typeof props.focus, "function");
    props.on_click({}, events().cx);
    assert.equal(mod.focus, expected);
  }
});

test("settings schedule one redraw per pending check deadline and ignore superseded wakeups", async () => {
  const checks = [{ id: "copilot", host: null, started: now - 10_000 }];
  const { scheduleCheckDeadline } = functionsFrom(new URL("settings-subscriptions.js", import.meta.url),
    { ...subscriptions, shared: () => checks }, ["scheduleCheckDeadline"]);
  const view = {}, pending = [], waits = [];
  let updates = 0;
  const cx = { spawn: fn => waits.push(fn({ sleep: ms => new Promise(resolve => pending.push({ ms, resolve })),
    notify: () => updates++ })) };
  const schedule = at => scheduleCheckDeadline(view, cx, at);
  schedule(now);
  schedule(now);
  assert.deepEqual(pending.map(x => x.ms), [140_000]);
  checks.push({ id: "agy", started: now - 100_000 });
  schedule(now);
  assert.equal(pending[1].ms, 50_000);
  pending[1].resolve();
  await waits[1];
  assert.equal(updates, 1);
  checks[0].ok = true;
  schedule(now + 50_000);
  pending[0].resolve();
  await waits[0];
  assert.equal(updates, 1);
  assert.equal(pending.length, 2);
});

test("Codex CLI reads each machine separately and replaces stale session windows only after linking", async () => {
  const local = { provider: "codex", source: "CLI", key: "login", at: now, week: { pct: 21, resets },
    fiveHour: { pct: 29, resets: now + HOUR_MS } };
  const native = { at: now - 48 * HOUR_MS, week: { pct: 11, resets },
    primary: { windowMinutes: 300, pct: 80, resets: now - HOUR_MS } };
  const state = { [registry.CODEX_QUOTA_NETWORK]: true };
  const response = limits => ({ code: 0, stdout: JSON.stringify({ rows: [], limits }) });
  const calls = [];
  const mod = panel(state, {
    machines: () => [{ name: "workstation", layout: "ready" }],
    exec: async (_cmd, args) => { calls.push(args.slice(1)); return response({ codex: native, codexOnline: local }); },
    readTextFile: async () => "collector",
    runRemote: async (_exec, _machine, _text, flags) => {
      calls.push(flags);
      return response({ codexOnline: { ...local, week: { pct: 90, resets } } });
    },
  });
  const localId = quotaId(local), remoteId = quotaId({ ...local, machine: "workstation" });
  await mod.collect(events().cx);
  assert.equal(mod.failed, null);
  assert.deepEqual(calls.map(a => Array.from(a)), [["--codex-quota-network"], ["--codex-quota-network", "--no-quotas"]]);
  assert.equal(mod.reading().weeks.codex.pct, 11);
  assert.equal(mod.reading().weeks[localId].pct, 21);
  assert.equal(mod.reading().weeks[remoteId].pct, 90);
  assert.doesNotMatch(subscriptions.subscriptionName(remoteId, true), /workstation|login/);
  state[QUOTA_LINKS] = { [localId]: "codex" };
  await mod.collect(events().cx);
  assert.equal(mod.failed, null);
  const codex = mod.reading().weeks.codex;
  assert.equal(codex.pct, 21);
  assert.equal(codex.fiveHour.pct, 29);
  assert.equal(codex.tok, 0);
  assert.equal(mod.reading().weeks[remoteId].pct, 90);
  assert.equal(mod.reading().weeks[localId], undefined);
  assert.equal(mod.snap.weeks.codex.pct, 11);
  const restored = panel(state, { home: () => "/fixture", readTextFile: async () => JSON.stringify(mod.snap) });
  await restored.restore(events().cx);
  assert.equal(restored.reading().weeks.codex.pct, 21);
  const poll = subscriptions.beginCodexCheck(k => state[k], (k, v) => { state[k] = v; });
  poll({ codexOnline: { ...local, at: now + 100, week: { pct: 22, resets } } });
  const { cx, settle } = events();
  restored.followCodex(cx);
  await settle();
  assert.equal(restored.reading().weeks.codex.pct, 22);
  state[registry.CODEX_QUOTA_NETWORK] = false;
  assert.equal(mod.reading().weeks.codex.pct, 11);
  assert.equal(mod.reading().weeks[remoteId], undefined);
});

test("Codex keeps window ages on partial replies, rejects late and revoked checks and isolates login changes", () => {
  const state = { [registry.CODEX_QUOTA_NETWORK]: true };
  const get = k => state[k], set = (k, v) => { state[k] = v; };
  const start = () => subscriptions.beginCodexCheck(get, set);
  const first = { provider: "codex", source: "CLI", key: "first", at: now - 1000, week: { pct: 11, resets } };
  const second = { ...first, at: now, week: undefined, fiveHour: { pct: 0, resets: now + HOUR_MS } };
  const read = () => quotaPrefs(get).codexSources[0];
  const late = start();
  start()({ codexOnline: first });
  start()({ codexOnline: second });
  late({ codexOnline: { ...first, key: "obsolete" } });
  start()(null);
  assert.equal(read().at, first.at);
  assert.equal(read().shortAt, now);
  assert.equal(read().fiveHour.pct, 0);
  assert.equal(read().week.pct, 11);
  const old = quotaId(read());
  state[QUOTA_LINKS] = { [old]: "codex" };
  start()({ codexOnline: { ...first, key: "next" } });
  assert.equal(read().fiveHour, undefined);
  assert.notEqual(quotaId(read()), old);
  assert.deepEqual(subscriptions.linkTargets({ ...first, key: null }, [], {}), []);
  start()({ codexSignedOut: true });
  assert.equal(read(), undefined);
  const revoked = start();
  state["agent-usage.codex"] = false;
  revoked({ codexOnline: first });
  state["agent-usage.codex"] = true;
  assert.equal(read(), undefined);
});

test("restored CLI forecasts use the current view time while native forecasts stay at the snapshot", () => {
  const at = now - 4 * HOUR_MS;
  const fiveHour = { pct: 20, resets: now + 5 * HOUR_MS };
  const cli = { provider: "codex", source: "CLI", key: "login", at: now, fiveHour };
  const state = { [registry.CODEX_QUOTA_NETWORK]: true, [subscriptions.CODEX_SOURCES]: [cli] };
  const mod = panel(state, { Date: class extends Date { static now() { return now; } } });
  mod.snap = { at, weeks: { claude: { none: true, fiveHour } } };
  for (const week of [undefined, { pct: 30, resets }]) {
    cli.week = week;
    mod.buildCodexViews(mod.snap, quotaPrefs(k => state[k]));
    const { rulers } = mod.reading();
    const short = rulers.find(r => r.agent === quotaId(cli) && !r.week);
    assert.equal(short.block.pace.runsOutAt, now + 2 * HOUR_MS);
    assert.equal(short.forecastAt, now);
    assert.equal(rulers.find(r => r.agent === "claude").block.pace.runsOutAt, at + 2 * HOUR_MS);
    if (week) assert.deepEqual(rulers.find(r => r.week).block, limits.limitBlock(30, resets, WEEK_MS, now));
  }
});

test("a native week linked to a live CLI short window keeps the chart and headline on snapshot time", () => {
  const at = now - 4 * HOUR_MS;
  const cli = { provider: "codex", source: "CLI", key: "login", at: now,
    fiveHour: { pct: 20, resets: now + 5 * HOUR_MS } };
  const state = { [registry.CODEX_QUOTA_NETWORK]: true, [subscriptions.CODEX_SOURCES]: [cli],
    [QUOTA_LINKS]: { [quotaId(cli)]: "codex" } };
  const mod = panel(state, { Date: class extends Date { static now() { return now; } } });
  mod.snap = { at, codex: { at }, weeks: { codex: { at, end: resets, pct: 30 } } };
  mod.buildCodexViews(mod.snap, quotaPrefs(k => state[k]));
  const [week, short] = mod.reading().rulers;
  assert.equal(week.view.now, at);
  assert.equal(week.forecastAt, at);
  assert.deepEqual(week.view.pace, week.block.pace);
  assert.equal(short.forecastAt, now);
  assert.equal(short.block.pace.runsOutAt, now + 2 * HOUR_MS);
});

test("a linked Copilot reading keeps the cache entry's trail and the CLI's projects", () => {
  const start = resets - 30 * 24 * HOUR_MS;
  const month = { pct: 30, resets, start, trail: [[now - 48 * HOUR_MS, 12]], restarts: [], samples: [] };
  const cache = { cacheKey: "test", at: now - 2 * HOUR_MS, tb: true, entitlement: 1000, month };
  const cli = { at: now - 60_000, pct: 34, resets, start, entitlement: 1000 };
  const cliKey = subscriptions.cliId(cli);
  const opts = { copilotOnline: true, links: { [cliKey]: subscriptions.copilotTarget(cache) } };
  const rows = [{ a: "copilot", t: now - 3 * HOUR_MS, p: "site", T: 500, cost: 0, est: 0, pr: 40 }];
  const view = reduce.onlineViews(cache, [cli], opts, now, { rows, credits: true }).copilot;
  assert.deepEqual([view.pct, view.source, view.split, view.credits, view.tb], [34, "CLI", true, true, true]);
  assert.deepEqual(view.readings, [[now - 48 * HOUR_MS, 12], [cache.at, 30], [cli.at, 34]]);
  assert.deepEqual(view.pts, [["site", 34]]);
  assert.equal(view.pr, 40);
  // A reading three points or more under the cache's, read within ten minutes of it, is held.
  const early = { ...cli, at: cache.at + 60_000, pct: 4 };
  const held = reduce.onlineViews(cache, [early], opts, now, { rows }).copilot;
  assert.deepEqual([held.pct, held.source, held.at], [30, "Cache", cache.at]);
  assert.equal(limits.widgetRows(null, null, now, { ...month, at: cache.at, cacheKey: cache.cacheKey }, null, [], opts, [early])[0].pct, 30);
  // A caller without the rows, and a CLI that is not linked, get no split.
  const bare = reduce.onlineViews(cache, [cli], opts, now).copilot;
  assert.deepEqual([bare.pct, bare.split, bare.pts], [34, undefined, []]);
  const separate = reduce.onlineViews(cache, [cli], { copilotOnline: true }, now, { rows });
  assert.deepEqual([separate.copilot, separate[cliKey].split, separate[cliKey].pts], [undefined, undefined, []]);
});

test("a linked Codex reading is drawn with its projects, also from a restored snapshot before the first scan", async () => {
  const hour = new Date(now - 2 * HOUR_MS);
  const rows = [{ agent: "codex", project: "/code/app", d: reduce.dayString(hour.getTime()), h: hour.getHours(), model: "gpt-5.4",
    in: 100, out: 50, cost: 2, est: true, n: 1 }];
  const native = { at: now - 3 * HOUR_MS, week: { pct: 11, resets, trail: [[now - 30 * HOUR_MS, 6]] } };
  const local = { provider: "codex", source: "CLI", key: "login", at: now, week: { pct: 21, resets } };
  const state = { [registry.CODEX_QUOTA_NETWORK]: true, [QUOTA_LINKS]: { [quotaId(local)]: "codex" } };
  const words = [];
  const el = () => {
    const node = new Proxy({}, { get: (_, method) => a => {
      if (method === "child" && typeof a === "string") words.push(a);
      return node;
    } });
    return node;
  };
  const host = { h_flex: el, v_flex: el, div: el };
  const mod = panel(state, { ...host, exec: async () => ({ code: 0, stdout: JSON.stringify({ rows, limits: { codex: native, codexOnline: local } }) }) });
  await mod.collect(events().cx);
  assert.equal(mod.failed, null);
  const key = Object.keys(mod.snap.projects)[0];
  const check = view => {
    assert.deepEqual([view.pct, view.source, view.split, view.tok, view.cost], [21, "CLI", true, 150, 2]);
    assert.deepEqual(view.pts, [[key, 21]]);
    assert.deepEqual(view.readings, [[now - 30 * HOUR_MS, 6], [native.at, 11], [now, 21]]);
  };
  check(mod.reading().weeks.codex);
  // The snapshot stays offline for Codex: its own reading, and the rows that split a linked one.
  assert.equal(mod.snap.weeks.codex.pct, 11);
  assert.deepEqual(mod.snap.codexRows.keys, [key]);
  mod.side({}, "codex", 1);
  assert.ok(words.includes("Burning now") && !words.some(x => x.includes("No project breakdown")));
  const stored = JSON.stringify(mod.snap);
  const restored = panel(state, { ...host, home: () => "/fixture", readTextFile: async () => stored });
  await restored.restore(events().cx);
  check(restored.reading().weeks.codex);
  // A snapshot from before the rows were kept shows the reading without them, until the scan.
  const older = panel(state, { home: () => "/fixture", readTextFile: async () => JSON.stringify({ ...mod.snap, codexRows: undefined }) });
  await older.restore(events().cx);
  assert.deepEqual([older.reading().weeks.codex.pct, older.reading().weeks.codex.pts], [21, []]);
  // Unlinked, the online reading is a row of its own with no projects.
  state[QUOTA_LINKS] = {};
  await mod.collect(events().cx);
  assert.equal(mod.snap.codexRows, undefined);
  const alone = mod.reading().weeks[quotaId(local)];
  assert.deepEqual([alone.pct, alone.split, alone.pts], [21, undefined, []]);
  words.length = 0;
  mod.side({}, quotaId(local), 1);
  assert.ok(words.some(x => x.includes("No project breakdown")));
});

test("the rows kept for a linked chart are the window's, summed by hour and project", () => {
  const rows = [
    { a: "codex", t: now - 12 * HOUR_MS, p: "one", T: 300, cost: 1.5, est: 1.5 },
    { a: "codex", t: now - 12 * HOUR_MS, p: "one", T: 100, cost: 0.5, est: 0.5 },
    { a: "codex", t: now - 2 * HOUR_MS, p: "two", T: 100, cost: 1, est: 1 },
    { a: "claude", t: now - 2 * HOUR_MS, p: "two", T: 900, cost: 9, est: 0 },
    { a: "codex", t: now - 9 * 24 * HOUR_MS, p: "old", T: 5, cost: 5, est: 5 },
    { a: "codex", t: null, day: now - 24 * HOUR_MS, p: "daily", T: 5, cost: 5, est: 5 },
  ];
  const digest = reduce.windowDigest(rows, "codex", now);
  assert.deepEqual(digest, { keys: ["one", "two"], cells: [[now - 12 * HOUR_MS, 0, 2, 400, 2], [now - 2 * HOUR_MS, 1, 1, 100, 1]] });
  const native = { at: now - HOUR_MS, week: { pct: 30, resets } };
  const cli = { provider: "codex", source: "CLI", key: "login", at: now, week: { pct: 40, resets } };
  const view = from => reduce.importedViews({ rows: from, codex: native }, [cli], { links: { [quotaId(cli)]: "codex" } }, now).codex;
  assert.deepEqual(view(reduce.digestRows(JSON.parse(JSON.stringify(digest)), "codex")), view(rows));
  assert.deepEqual(view(rows).pts, [["one", 26.67], ["two", 13.33]]);
  // Costs under a cent keep their order: rounded away, the restored week would go by tokens.
  const cheap = [{ a: "codex", t: now - 3 * HOUR_MS, p: "many", T: 4000, cost: 0.00004, est: 0.00004 },
    { a: "codex", t: now - 2 * HOUR_MS, p: "few", T: 24, cost: 0.000048, est: 0.000048 }];
  const kept = reduce.digestRows(JSON.parse(JSON.stringify(reduce.windowDigest(cheap, "codex", now))), "codex");
  assert.deepEqual(view(kept).pts.map(x => x[0]), ["few", "many"]);
  assert.deepEqual(view(kept).pts, view(cheap).pts);
  assert.deepEqual(reduce.digestRows(undefined, "codex"), []);
  assert.deepEqual(reduce.digestRows({ keys: ["one"], cells: [[now, 3, 1, 1, 1], "x", [null, 0, 1, 1, 1]] }, "codex"), []);
});

test("schedule changes update a restored chart and ruler without replacing the snapshot", () => {
  const at = new Date(2026, 0, 6, 13).getTime(), end = new Date(2026, 0, 12).getTime();
  const state = {}, mod = panel(state, { chartForecast, Date: class extends Date { static now() { return at; } } });
  const w = reduce.weekView({ rows: [], claude: { at, week: { pct: 25, resets: end } } }, at);
  mod.snap = { weeks: { claude: w }, at };
  const original = mod.reading().weeks.claude;
  state["agent-usage.forecastSchedule"] = Array.from({ length: 7 }, (_, i) => i < 5 ? [[540, 720], [840, 1080]] : []);
  const { weeks, rulers } = mod.reading();
  assert.notEqual(weeks.claude.pace.projected, original.pace.projected);
  assert.equal(weeks.claude.pace.projected, rulers[0].block.pace.projected);
  assert.equal(weeks.claude.projection[1][1], 25);
  assert.equal(weeks.claude.projection.at(-1)[1], weeks.claude.pace.projected);
  assert.equal(weeks.claude.tops, original.tops);
  delete state["agent-usage.forecastSchedule"];
  assert.equal(mod.reading().weeks.claude, original);
});

test("an early imported reading stays in history without extending the forecast window", () => {
  const at = new Date(2026, 0, 5, 8).getTime();
  const start = at + 5 * 60_000, resets = start + WEEK_MS;
  const file = { ...pi, at, week: { pct: 14.28, resets } };
  const imports = reduce.importedViews({ rows: [] }, [file], {}, at);
  const w = imports[quotaId(file)];
  assert.ok(w.start < at);
  assert.deepEqual(w.readings, [[at, 14.28]]);
  const ruler = limits.limitBlock(14.28, resets, WEEK_MS, at);
  assert.equal(ruler.pace.runsOutAt, null);
  assert.deepEqual(w.pace, ruler.pace);
  assert.deepEqual(w.even.slice(0, 2), [[w.start, 0], [start, 0]]);
  assert.deepEqual(w.projection.slice(0, 2), [[at, 14.28], [start, 14.28]]);
  assert.equal(w.projection.at(-1)[0], resets);

  // Restored views may have saved the old, extended forecast.
  const state = {};
  const mod = panel(state, { chartForecast, Date: class extends Date { static now() { return at; } } });
  mod.snap = { at, imports: { [w.agent]: { ...w, windowStart: undefined, pace: null } } };
  assert.deepEqual(mod.reading().weeks[w.agent].pace, ruler.pace);
  state["agent-usage.forecastSchedule"] = Array(7).fill([[0, 1440]]);
  const custom = mod.reading();
  assert.deepEqual(custom.weeks[w.agent].pace, custom.rulers[0].block.pace);
  assert.deepEqual(custom.weeks[w.agent].even.slice(0, 2), [[w.start, 0], [start, 0]]);
});

test("a monthly chart and its ruler agree when an online reading precedes the month", () => {
  const start = new Date(2026, 0, 1, 8, 5).getTime(), at = start - 60_000;
  const month = { start, resets: new Date(2026, 1, 1, 8, 5).getTime(), pct: 2 };
  const w = reduce.weekView({ rows: [], copilot: { source: "CLI", at, month } }, at, "copilot");
  const mod = panel({}, { Date: class extends Date { static now() { return at; } } });
  mod.snap = { at, weeks: { copilot: w } };
  const b = mod.reading().rulers[0].block;
  assert.equal(b.start, start);
  assert.deepEqual(w.pace, b.pace);
});

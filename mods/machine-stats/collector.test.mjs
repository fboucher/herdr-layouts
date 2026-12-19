// node --test packages/machine-stats/mods/machine-stats/collector.test.mjs
// The collector in main.js, run under node with a stand-in for Herdr: "herdr", "gpui-kit" and
// "gpui-base" resolve to the small modules below, and every command goes to `h.exec`.
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

const STUBS = {
  herdr: `const h = () => globalThis.__herdr;
    export const machines = () => h().machines;
    export const shared = (k) => h().shared[k];
    export const setShared = (k, v) => { h().writes += 1; if (v == null) delete h().shared[k]; else h().shared[k] = v; };
    export const theme = () => ({});
    export const props = () => ({});
    export const window = () => ({ active: h().active !== false, visible: true, platform: h().platform ?? "macos" });
    export const checking = () => false;
    export const layoutOptions = () => h().options;
    export const settings = () => ({});
    export const exec = (cmd, args, opts) => h().exec(cmd, args, opts ?? {});
    export const run = () => {};
    export const spaces = () => [];`,
  "gpui-kit": `const el = () => new Proxy(function () {}, { get: (_t, p) => (p === "then" ? undefined : () => el()) });
    export class View {}
    export const div = el, svg = el;`,
  "gpui-base": `const el = () => new Proxy(function () {}, { get: (_t, p) => (p === "then" ? undefined : () => el()) });
    export const v_flex = el, h_flex = el, Popover = { new: el };`,
};
const hooks = `const STUBS = ${JSON.stringify(STUBS)};
export async function resolve(spec, ctx, next) {
  if (Object.hasOwn(STUBS, spec)) return { url: "data:text/javascript," + encodeURIComponent(STUBS[spec]), shortCircuit: true };
  return next(spec, ctx);
}`;
register("data:text/javascript," + encodeURIComponent(hooks));

const { default: MachineStats } = await import("./main.js");
const { UNAME, SH, WIN_ONCE, WIN_EXTRA } = await import("./parse.js");
const { currentStats, HEARTBEAT_MS, STATS_KEY } = await import("./stats-row.js");

const LINUX = "os=linux\ncpu=10\nram=20\ndisk=30\n";
const flush = () => new Promise((r) => setImmediate(r));

// One collector with a clock of its own. `answer(cmd, args, on)` gives a command's result;
// `herdr` is what else the stand-in says from the start (`platform`).
async function start(answer, machineNames, saved = {}, herdr = {}) {
  const calls = [];
  globalThis.__herdr = {
    machines: machineNames.map((name) => ({ name, layout: "ready" })),
    shared: { ...saved }, writes: 0, options: {}, ...herdr,
    exec: (cmd, args, { on }) => { calls.push({ cmd, args, on: on ?? null }); return answer(cmd, args, on ?? null); },
  };
  let now = 1_000_000;
  const realNow = Date.now;
  Date.now = () => now;
  const tasks = [];
  const timers = new Set();
  const cx = {
    timer: { every(_ms, fn) { timers.add(fn); return { cancel: () => timers.delete(fn) }; } },
    sleep: flush, spawn: (fn) => tasks.push(fn(cx)),
  };
  const view = new MachineStats();
  view.init({}, cx);
  const settle = async () => { for (let i = 0; i < 5; i++) await flush(); await Promise.all(tasks); };
  return {
    h: globalThis.__herdr, calls, cx, view, settle, timers,
    tick: () => view.tick(cx),
    advance: (ms) => { now += ms; },
    stop: async () => { await view.close(); Date.now = realNow; },
  };
}

const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const ok = (stdout) => Promise.resolve({ code: 0, stdout, stderr: "" });

test("a read begun before a machine left is dropped, even if the machine is back when it ends", async () => {
  const pending = [];
  const c = await start((cmd, args, on) => {
    if (args?.[1] === UNAME) return ok("Linux\n");
    if (args?.[1] === SH && on === "box") { const d = deferred(); pending.push(d); return d.promise; }
    if (args?.[1] === SH) return ok(LINUX);
    return Promise.resolve({ code: 1, stdout: "", stderr: "" });
  }, ["box"]);
  try {
    for (let i = 0; i < 5; i++) await flush(); // this computer is read; the box's read stays pending
    assert.equal(pending.length, 1, "the box's read started");

    c.h.machines = [];               // the box leaves...
    c.tick();
    c.h.machines = [{ name: "box", layout: "ready" }]; // ...and comes back before the read ends
    c.tick();                        // still busy: no second read yet
    assert.equal(pending.length, 1);

    pending[0].resolve({ code: 0, stdout: "os=linux\ncpu=99\nram=99\ndisk=99\n", stderr: "" });
    for (let i = 0; i < 5; i++) await flush();
    assert.equal(c.h.shared["machine-stats"]?.machines?.box, undefined, "the old read isn't shown");

    c.tick();                        // the next tick reads it again, at once
    for (let i = 0; i < 5; i++) await flush();
    assert.equal(pending.length, 2);
    pending[1].resolve({ code: 0, stdout: "os=linux\ncpu=5\nram=6\ndisk=7\n", stderr: "" });
    for (let i = 0; i < 5; i++) await flush();
    assert.equal(c.h.shared["machine-stats"].machines.box.cpu, 5);
  } finally {
    await c.stop();
  }
});

test("a failed Windows setup call isn't kept: it is asked again after the backoff, then read", async () => {
  let powershell = 0;
  const TYPEPERF = [
    '"(PDH-CSV 4.0)","\\\\W\\Processor Information(_Total)\\% Processor Utility","\\\\W\\Memory\\Available Bytes","\\\\W\\LogicalDisk(C:)\\% Free Space"',
    '"12/07/2026 09:12:01.157","19.4","32186875904","2.9"',
  ].join("\r\n");
  const c = await start((cmd, args, on) => {
    if (on === null) return args?.[1] === UNAME ? ok("Linux\n") : ok(LINUX);
    if (cmd === "sh") return Promise.resolve({ code: 127, stdout: "", stderr: "sh: not found" });
    if (cmd === "cmd") return ok("\r\nMicrosoft Windows [Version 10.0.26100]\r\n");
    if (cmd === "powershell" && args.at(-1) === WIN_EXTRA) return ok("");
    if (cmd === "powershell") {
      assert.equal(args.at(-1), WIN_ONCE);
      powershell += 1;
      // The first call fails as Get-CimInstance -ErrorAction Stop does: the drive, then exit 1.
      return powershell === 1 ? Promise.resolve({ code: 1, stdout: "drive=C:\r\n", stderr: "Get-CimInstance : Invalid class" }) : ok("drive=C:\r\nram_total=68634124288\r\n");
    }
    if (cmd === "typeperf") return ok(TYPEPERF);
    return Promise.resolve({ code: 1, stdout: "", stderr: "" }); // nvidia-smi: no NVIDIA GPU
  }, ["win"]);
  try {
    await c.settle();
    assert.equal(powershell, 1);
    const failed = c.h.shared["machine-stats"].machines.win;
    assert.match(failed.error, /powershell/);
    assert.equal(failed.ram, undefined);

    c.advance(10_000); c.tick(); await c.settle();   // inside the backoff (2 x 10 s): not asked
    assert.equal(powershell, 1);

    c.advance(11_000); c.tick(); await c.settle();   // past it: asked again, then read
    assert.equal(powershell, 2);
    const win = c.h.shared["machine-stats"].machines.win;
    assert.equal(win.error, undefined);
    assert.equal(win.os, "windows");
    assert.equal(Math.round(win.ram), 53);
    assert.equal(Math.round(win.disk), 97);
  } finally {
    await c.stop();
  }
});

test("a sample saved before Herdr restarted isn't shown before the first fresh read", async () => {
  let release;
  const first = new Promise((r) => { release = r; });
  const saved = { [STATS_KEY]: { machines: { "": { os: "linux", cpu: 77, ram: 77, disk: 77, at: 999_000 } } } };
  const c = await start((cmd, args) => (args?.[1] === UNAME ? ok("Linux\n") : first), [], saved);
  try {
    await flush();
    assert.equal(c.h.shared[STATS_KEY], undefined, "cleared when the collector starts");
    release({ code: 0, stdout: LINUX, stderr: "" });
    await c.settle();
    assert.equal(currentStats(c.h.shared[STATS_KEY], null).cpu, 10);
  } finally {
    await c.stop();
  }
});

test("closing the collector (the mod removed) takes its figures away", async () => {
  const c = await start((cmd, args) => ok(args?.[1] === UNAME ? "Linux\n" : LINUX), []);
  await c.settle();
  assert.equal(c.h.shared[STATS_KEY].machines[""].cpu, 10);
  await c.stop();
  assert.equal(c.h.shared[STATS_KEY], undefined);
});

test("unchanged figures are published again each minute, so they stay current", async () => {
  const c = await start((cmd, args) => ok(args?.[1] === UNAME ? "Linux\n" : LINUX), []);
  try {
    await c.settle();
    const writes = c.h.writes;
    for (let i = 0; i < 5; i++) { c.advance(10_000); c.tick(); await c.settle(); }
    assert.equal(c.h.writes, writes, "same figures: no writes inside the minute");
    c.advance(10_000); c.tick(); await c.settle();
    assert.equal(c.h.writes, writes + 1);
    // Ten minutes on, the row still has figures: the stamp kept up.
    for (let i = 0; i < 60; i++) { c.advance(10_000); c.tick(); await c.settle(); }
    assert.equal(currentStats(c.h.shared[STATS_KEY], null, Date.now()).cpu, 10);
  } finally {
    await c.stop();
  }
});

test("off has no timer, stops a hidden copy and rejects old results after re-enable", async () => {
  const options = { machine_stats: false }, pending = deferred();
  let first = true;
  const c = await start((_cmd, args) => {
    if (args[1] === UNAME) return ok("Linux\n");
    if (first) { first = false; return pending.promise; }
    return ok(LINUX);
  }, [], { "powertools.features": options });
  try {
    assert.equal(c.timers.size, 0);
    assert.equal(c.calls.length, 0);
    options.machine_stats = true;
    c.view.render(c.cx);
    await flush(); await flush();
    assert.equal(c.timers.size, 1);
    assert.equal(c.calls.length, 2);
    options.machine_stats = false;
    for (const tick of c.timers) tick(c.cx);
    assert.equal(c.timers.size, 0);
    options.machine_stats = true;
    c.view.render(c.cx);
    c.view.render(c.cx);
    await flush(); await flush();
    pending.resolve({ code: 0, stdout: LINUX.replace("cpu=10", "cpu=99") });
    await c.settle();
    assert.equal(c.timers.size, 1);
    assert.equal(c.h.shared[STATS_KEY].machines[""].cpu, 10);
    options.machine_stats = false;
    c.tick();
    assert.equal(c.h.shared[STATS_KEY], undefined);
    assert.equal(c.timers.size, 0);
  } finally { await c.stop(); }
});

test("Stats refresh reads the shared interval, falling back to ten seconds", async () => {
  const prefs = { machine_stats: false };
  const c = await start(() => assert.fail("off"), [], { "powertools.features": prefs });
  try {
    assert.equal(c.view.intervalMs(), 10000);
    for (const seconds of [10, 30, 60]) {
      prefs.stats_interval = String(seconds);
      assert.equal(c.view.intervalMs(), seconds * 1000);
    }
  } finally { await c.stop(); }
});

test("a Mac's disk kinds: a volume that goes takes its kind along, a new one is asked about", async () => {
  const fulls = [];
  let vols = ["vol=100|50|SSD|/", "vol=200|100|HDD|/Volumes/Backup"];
  const c = await start((cmd, args, on) => {
    if (args?.[1] === UNAME) return ok(on ? "Darwin\n" : "Linux\n");
    if (args?.[1] === SH && on === "mac") {
      const full = args[3] === "full";
      fulls.push(full);
      // diskutil's kinds come only on a full read.
      return ok(["os=mac", "cpu=1", "ram=2", "disk=3", ...vols.map((v) => (full ? v : v.replace(/\|(SSD|HDD)\|/, "||")))].join("\n"));
    }
    return ok(LINUX);
  }, ["mac"]);
  const kinds = () => Object.fromEntries(c.h.shared[STATS_KEY].machines.mac.more.disks.map((d) => [d.mount, d.kind]));
  const next = async () => { c.advance(10_000); c.tick(); await c.settle(); };
  try {
    await c.settle();
    assert.deepEqual(kinds(), { "/": "SSD", "/Volumes/Backup": "HDD" });
    await next();                                    // not full: the kinds are the kept ones
    assert.deepEqual(kinds(), { "/": "SSD", "/Volumes/Backup": "HDD" });
    vols = ["vol=100|50|SSD|/"];                     // the backup disk is unplugged...
    await next();
    vols = ["vol=100|50|SSD|/", "vol=500|400|SSD|/Volumes/Backup"]; // ...and another one mounts there
    await next();
    assert.equal(kinds()["/Volumes/Backup"], null, "not the old disk's HDD");
    await next();                                    // that new mount made this read a full one
    assert.deepEqual(kinds(), { "/": "SSD", "/Volumes/Backup": "SSD" });
    assert.deepEqual(fulls, [true, false, false, false, true]);
    await next();
    assert.equal(fulls.at(-1), false, "and back to plain reads");
  } finally {
    await c.stop();
  }
});

test("a full read that can't tell a kind or the CPU keeps what an earlier one did", async () => {
  let vols = ["vol=100|50|HDD|/"];
  let failing = false;
  const c = await start((cmd, args, on) => {
    if (args?.[1] === UNAME) return ok(on ? "Darwin\n" : "Linux\n");
    if (args?.[1] === SH && on === "mac") {
      const full = args[3] === "full";
      // diskutil and sysctl answering nothing: no cpu_name, no disk_kind, no volume kinds.
      const told = full && !failing;
      return ok([
        "os=mac", "cpu=1", "ram=2", "disk=3",
        ...(told ? ["cpu_name=Apple M2", "disk_kind=HDD"] : []),
        ...vols.map((v) => (told ? v : v.replace(/\|(SSD|HDD)\|/, "||"))),
      ].join("\n"));
    }
    return ok(LINUX);
  }, ["mac"]);
  const more = () => c.h.shared[STATS_KEY].machines.mac.more;
  const next = async () => { c.advance(10_000); c.tick(); await c.settle(); };
  try {
    await c.settle();
    assert.equal(more().diskKind, "HDD");
    vols = ["vol=100|50|HDD|/", "vol=500|400|SSD|/Volumes/Stick"];
    failing = true;
    await next();                                    // the new mount: next read is a full one...
    await next();                                    // ...whose diskutil fails
    assert.equal(more().diskKind, "HDD");
    assert.equal(more().cpuName, "Apple M2");
    assert.equal(more().disks.find((d) => d.mount === "/").kind, "HDD");
    await next();                                    // and the plain reads after it keep them too
    assert.equal(more().diskKind, "HDD");
    assert.equal(more().disks.find((d) => d.mount === "/").kind, "HDD");
  } finally {
    await c.stop();
  }
});

// A Windows machine ("win") whose commands answer when the test lets them (`hold`, `release`);
// this computer answers at once. `asked(c)` is what the machine was asked, in order. With `here`
// the Windows machine is this computer (Herdr on Windows), and there is no other.
const TYPEPERF_WIN = [
  '"(PDH-CSV 4.0)","\\\\W\\Processor Information(_Total)\\% Processor Utility","\\\\W\\Memory\\Available Bytes","\\\\W\\LogicalDisk(C:)\\% Free Space","\\\\W\\LogicalDisk(C:)\\Free Megabytes"',
  '"12/07/2026 09:12:01.157","19.4","32186875904","2.9","27000"',
].join("\r\n");
const kindOf = (cmd, args) => (cmd === "powershell" ? (args.at(-1) === WIN_EXTRA ? "extra" : "once") : cmd);
// WIN_EXTRA's answer with every part got through.
const EXTRAS = "cpu_name=Intel(R) Core(TM) i7-10700 CPU @ 2.90GHz\r\ngot_cpu=1\r\ndisk_kind=SSD\r\ngot_disk=1\r\nkind_C=SSD\r\ngot_kinds=1\r\nlabel_C=System\r\nsize_C=1000000000000\r\ngot_volumes=1\r\nswap_total_mb=9728\r\ngot_swap=1\r\n";
function windowsBox(answers = {}, here = false) {
  const says = {
    sh: { code: 127, stdout: "", stderr: "sh: not found" },
    cmd: { code: 0, stdout: "\r\nMicrosoft Windows [Version 10.0.26100]\r\n", stderr: "" },
    once: { code: 0, stdout: "drive=C:\r\nram_total=68634124288\r\n", stderr: "" },
    extra: { code: 0, stdout: EXTRAS, stderr: "" },
    typeperf: { code: 0, stdout: TYPEPERF_WIN, stderr: "" },
    "nvidia-smi": { code: 1, stdout: "", stderr: "" }, // no NVIDIA GPU
    ...answers,
  };
  const held = new Set();
  let waiting = [];
  const say = (kind) => (typeof says[kind] === "function" ? says[kind]() : Promise.resolve(says[kind]));
  return {
    answer: (cmd, args, on) => {
      if (on === null && !here) return ok(args?.[1] === UNAME ? "Linux\n" : LINUX);
      const kind = kindOf(cmd, args);
      return held.has(kind) ? new Promise((resolve) => waiting.push({ kind, resolve })) : say(kind);
    },
    hold: (kind) => held.add(kind),
    release: (kind) => {
      held.delete(kind);
      const now = waiting.filter((w) => w.kind === kind);
      waiting = waiting.filter((w) => w.kind !== kind);
      for (const w of now) w.resolve(say(kind));
    },
  };
}
const asked = (c, on = "win") => c.calls.filter((x) => x.on === on).map((x) => kindOf(x.cmd, x.args));
// Lets every answer given so far run its course, without waiting for a command still held.
const turns = async () => { for (let i = 0; i < 10; i++) await flush(); };
const winRow = (c) => c.h.shared[STATS_KEY]?.machines?.win;

test("a Windows machine's row doesn't wait for the card's extras: they are asked on their own, between two reads", async () => {
  const box = windowsBox();
  box.hold("extra");
  const c = await start(box.answer, ["win"]);
  try {
    await turns();
    assert.deepEqual(asked(c), ["sh", "cmd", "once", "typeperf", "nvidia-smi"], "the row's own commands, and no more");
    assert.equal(Math.round(winRow(c).ram), 53, "the row has its figures before the extras are even asked");
    c.advance(1000); c.tick(); await turns();
    assert.deepEqual(asked(c).slice(5), ["extra"], "asked after the first good read");
    c.advance(1000); c.tick(); await turns();
    assert.deepEqual(asked(c).slice(5), ["extra"], "one at a time");
    c.advance(10_000); c.tick(); await turns();    // the next read is due while the extras still run
    assert.deepEqual(asked(c).slice(6), ["typeperf", "nvidia-smi"], "a read doesn't wait for them");
    assert.equal(winRow(c).more.cpuName, null);
    box.release("extra"); await turns();
    c.advance(10_000); c.tick(); await c.settle();
    assert.match(winRow(c).more.cpuName, /i7-10700/, "the card has them from the read after they came");
    assert.equal(winRow(c).more.diskKind, "SSD");
    c.advance(10 * 60_000); c.tick(); await c.settle();
    c.advance(1000); c.tick(); await c.settle();
    assert.equal(asked(c).filter((k) => k === "extra").length, 1, "and they are kept once they came");
  } finally {
    await c.stop();
  }
});

test("the card's Windows extras can fail or time out: the row stays, and they are asked again ten minutes on", async () => {
  let extra = 0;
  const box = windowsBox({
    // The first one times out, as exec does: it rejects.
    extra: () => { extra += 1; return extra === 1 ? Promise.reject(new Error("timed out")) : ok(EXTRAS); },
  });
  const c = await start(box.answer, ["win"]);
  const second = async () => { c.advance(1000); c.tick(); await c.settle(); };
  try {
    await c.settle();
    await second();
    assert.equal(extra, 1);
    assert.equal(winRow(c).error, undefined, "the row doesn't need them");
    assert.equal(Math.round(winRow(c).ram), 53);
    assert.equal(winRow(c).more.cpuName, null);
    for (let i = 0; i < 5; i++) { c.advance(10_000); c.tick(); await c.settle(); await second(); }
    assert.equal(extra, 1, "not asked at every read");
    c.advance(10 * 60_000); c.tick(); await c.settle();  // a read is due: it goes first
    await second();
    assert.equal(extra, 2, "asked again ten minutes on");
    c.advance(10_000); c.tick(); await c.settle();
    assert.match(winRow(c).more.cpuName, /i7-10700/);
    assert.equal(winRow(c).more.diskKind, "SSD");
  } finally {
    await c.stop();
  }
});

test("a part of the extras whose query failed is asked for again, and what came isn't lost", async () => {
  // PowerShell exits 0 either way: each part is in a try. First the volumes fail (no label, no
  // size), then the CPU's name does: after the two tries the card has both.
  let extra = 0;
  const first = EXTRAS.replace(/label_C=.*\r\nsize_C=.*\r\ngot_volumes=1\r\n/, "");
  const second = EXTRAS.replace(/cpu_name=.*\r\ngot_cpu=1\r\n/, "");
  const box = windowsBox({ extra: () => { extra += 1; return ok(extra === 1 ? first : second); } });
  const c = await start(box.answer, ["win"]);
  const round = async (ms) => { c.advance(ms); c.tick(); await c.settle(); c.advance(1000); c.tick(); await c.settle(); };
  try {
    await c.settle();
    await round(0);
    assert.equal(extra, 1);
    c.advance(10_000); c.tick(); await c.settle();
    assert.match(winRow(c).more.cpuName, /i7-10700/);
    assert.equal(winRow(c).more.disks.find((d) => d.mount === "C:").label, null, "the part that failed");
    await round(10_000);
    assert.equal(extra, 1, "not before ten minutes are over");
    await round(10 * 60_000);
    assert.equal(extra, 2, "asked again: a part was still missing");
    c.advance(10_000); c.tick(); await c.settle();
    assert.equal(winRow(c).more.disks.find((d) => d.mount === "C:").label, "System", "the part that came this time");
    assert.match(winRow(c).more.cpuName, /i7-10700/, "and the one that failed this time is kept from before");
    await round(10 * 60_000);
    assert.equal(extra, 2, "every part has come once: not asked again");
  } finally {
    await c.stop();
  }
});

test("typeperf ending with an error doesn't fail the read when its sample is there", async () => {
  // One counter without valid data (-1, the uptime here) makes typeperf exit nonzero; the other
  // figures are good. No sample at all is still a failed read.
  const sample = [
    '"(PDH-CSV 4.0)","\\\\W\\Processor Information(_Total)\\% Processor Utility","\\\\W\\Memory\\Available Bytes","\\\\W\\LogicalDisk(C:)\\% Free Space","\\\\W\\System\\System Up Time"',
    '"12/07/2026 09:12:01.157","19.4","32186875904","2.9","-1"',
    "Exiting, please wait...", "", "Error:", "The data is not valid.", "",
  ].join("\r\n");
  let stdout = sample;
  const box = windowsBox({ typeperf: () => Promise.resolve({ code: 3221228486, stdout, stderr: "" }) });
  const c = await start(box.answer, ["win"]);
  try {
    await c.settle();
    assert.equal(winRow(c).error, undefined);
    assert.deepEqual([Math.round(winRow(c).cpu), Math.round(winRow(c).ram), Math.round(winRow(c).disk), winRow(c).more.uptime], [19, 53, 97, null]);
    stdout = "Error: No valid counters.\r\n";
    c.advance(10_000); c.tick(); await c.settle();
    assert.match(winRow(c).error, /typeperf exited 3221228486/);
    assert.equal(Math.round(winRow(c).cpu), 19, "the last figures stay, dimmed");
  } finally {
    await c.stop();
  }
});

test("the extras are asked only after a good read, never while a read fails", async () => {
  let failing = true;
  const box = windowsBox({ typeperf: () => Promise.resolve(failing ? { code: 1, stdout: "", stderr: "" } : { code: 0, stdout: TYPEPERF_WIN, stderr: "" }) });
  const c = await start(box.answer, ["win"]);
  try {
    await c.settle();
    assert.match(winRow(c).error, /typeperf/);
    for (let i = 0; i < 3; i++) { c.advance(1000); c.tick(); await c.settle(); }
    assert.ok(!asked(c).includes("extra"), "the row has no figures yet");
    failing = false;
    c.advance(60_000); c.tick(); await c.settle();       // past the backoff: a good read
    assert.equal(winRow(c).error, undefined);
    c.advance(1000); c.tick(); await c.settle();
    assert.equal(asked(c).filter((k) => k === "extra").length, 1);
  } finally {
    await c.stop();
  }
});

// detect() runs sh, then cmd, then PowerShell; the read then runs typeperf and nvidia-smi, and
// the extras come later. Whatever is running when the answer stops being wanted, nothing starts
// after it.
const disable = (c) => { c.h.shared["powertools.features"] = { machine_stats: false }; c.tick(); };
const enable = async (c) => {
  c.h.shared["powertools.features"].machine_stats = true;
  c.view.render(c.cx);
  await c.settle();
};
for (const [why, stop, resume, setup = []] of [
  ["the switch goes off", disable, enable, ["sh", "cmd", "once"]],
  ["Herdr leaves the front", (c) => { c.h.active = false; c.tick(); }, (c) => { c.h.active = true; c.tick(); }],
  ["the machine leaves", (c) => { c.h.machines = []; c.tick(); }, (c) => { c.h.machines = [{ name: "win", layout: "ready" }]; c.tick(); }],
]) {
  for (const [step, sofar, after] of [
    ["sh", ["sh"], ["sh", "cmd", "once", "typeperf", "nvidia-smi"]],
    ["cmd", ["sh", "cmd"], ["sh", "cmd", "once", "typeperf", "nvidia-smi"]],
    // Only disabling the feature clears a completed setup.
    ["once", ["sh", "cmd", "once"], [...setup, "typeperf", "nvidia-smi"]],
  ]) {
    test(`when ${why} while a Windows machine's ${step} call runs, no other command starts`, async () => {
      const box = windowsBox();
      box.hold(step);
      const c = await start(box.answer, ["win"]);
      try {
        await turns();
        assert.deepEqual(asked(c), sofar);
        stop(c);
        box.release(step); await turns();
        for (let i = 0; i < 3; i++) { c.advance(1000); c.tick(); await turns(); }
        assert.deepEqual(asked(c), sofar, "nothing after it: no cmd, no PowerShell, no extras, no typeperf, no nvidia-smi");
        assert.equal(winRow(c), undefined);
        await resume(c); await c.settle();
        assert.deepEqual(asked(c).slice(sofar.length), after, "wanted again: it goes on from what it kept");
        assert.equal(Math.round(winRow(c).ram), 53);
      } finally {
        await c.stop();
      }
    });
  }

  test(`when ${why} while a Windows machine's extras call runs, no read starts, and the extras aren't asked meanwhile`, async () => {
    const box = windowsBox({ extra: { code: 1, stdout: "", stderr: "" } });
    box.hold("extra");
    const c = await start(box.answer, ["win"]);
    try {
      await turns();
      c.advance(1000); c.tick(); await turns();
      assert.deepEqual(asked(c), ["sh", "cmd", "once", "typeperf", "nvidia-smi", "extra"]);
      stop(c);
      box.release("extra"); await turns();           // it fails: due again in ten minutes
      c.advance(11 * 60_000); c.tick(); await turns();
      c.advance(1000); c.tick(); await turns();
      assert.equal(asked(c).length, 6, "no typeperf, no nvidia-smi, and no second try of the extras");
      await resume(c); await c.settle();
      assert.deepEqual(asked(c).slice(6), [...setup, "typeperf", "nvidia-smi"], "a read first");
      c.advance(1000); c.tick(); await c.settle();
      assert.deepEqual(asked(c).slice(8 + setup.length), ["extra"], "then the extras, on their own");
    } finally {
      await c.stop();
    }
  });
}

test("Herdr on Windows: when the switch goes off while this computer's own PowerShell call runs, nothing starts after it", async () => {
  const box = windowsBox({}, true);
  box.hold("once");
  const c = await start(box.answer, [], {}, { platform: "windows" });
  try {
    await turns();
    assert.deepEqual(asked(c, null), ["once"], "no sh and no cmd first: this computer is Windows by Herdr's own word");
    disable(c);
    box.release("once"); await turns();
    for (let i = 0; i < 3; i++) { c.advance(1000); c.tick(); await turns(); }
    assert.deepEqual(asked(c, null), ["once"], "no extras, no typeperf, no nvidia-smi");
    await enable(c);
    assert.deepEqual(asked(c, null).slice(1), ["once", "typeperf", "nvidia-smi"], "on again: fresh setup");
    assert.equal(Math.round(c.h.shared[STATS_KEY].machines[""].ram), 53);
    c.advance(1000); c.tick(); await c.settle();
    assert.deepEqual(asked(c, null).slice(4), ["extra"]);
  } finally {
    await c.stop();
  }
});

test("a Windows in another language: the row reads typeperf's header by the names WIN_ONCE said it would carry", async () => {
  // A German Windows: typeperf writes "ü" and "ä" in code page 850, and they arrive as U+FFFD.
  const local = { 0: "\\Prozessorinformationen(*)\\Prozessorauslastung", 3: "\\Arbeitsspeicher\\Verfügbare Bytes", 4: "\\Logischer Datenträger(*)\\Freier Speicherplatz (%)" };
  const seen = { 0: "Prozessorinformationen\tProzessorauslastung", 3: "Arbeitsspeicher\tVerf\uFFFDgbare Bytes", 4: "Logischer Datentr\uFFFDger\tFreier Speicherplatz (%)" };
  const once = ["drive=C:", "ram_total=68634124288", ...Array.from({ length: 9 }, (_, i) => `counter_${i}=${local[i] ?? ""}${seen[i] ? `\r\nseen_${i}=${seen[i]}` : ""}`), ""].join("\r\n");
  const typeperf = [
    '"(PDH-CSV 4.0) (W. Europe Standard Time)(-60)","\\\\W\\Prozessorinformationen(_Total)\\Prozessorauslastung","\\\\W\\Arbeitsspeicher\\Verf\uFFFDgbare Bytes","\\\\W\\Logischer Datentr\uFFFDger(C:)\\Freier Speicherplatz (%)"',
    '"12.11.2026 09:12:01.157","19,4","32186875904,000000","2,9"',
  ].join("\r\n");
  const box = windowsBox({ once: { code: 0, stdout: once, stderr: "" }, typeperf: { code: 0, stdout: typeperf, stderr: "" } });
  const c = await start(box.answer, ["win"]);
  try {
    await c.settle();
    // typeperf was asked by the local names, less the counters this machine doesn't have.
    assert.deepEqual(c.calls.find((x) => x.cmd === "typeperf").args.slice(0, -2), [local[0], local[3], local[4]]);
    const win = winRow(c);
    assert.equal(win.error, undefined);
    assert.deepEqual([Math.round(win.cpu), Math.round(win.ram), Math.round(win.disk)], [19, 53, 97]);
  } finally {
    await c.stop();
  }
});

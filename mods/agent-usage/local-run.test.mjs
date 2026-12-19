import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { usageHost } from "../../../../docs/tests/usage-host.mjs";

const source = new URL("local-run.js", import.meta.url);
const appHome = () => "D:\\Demo App's $home";

test("native Windows gives Node the original path directly", async () => {
  const calls = [];
  const { runLocal } = usageHost(source, { appHome, exec: (cmd, args, opts) => calls.push([cmd, ...args, opts.timeout]) });
  await runLocal(["--limits"], 20_000);
  assert.deepEqual(calls, [["node", appHome() + "/mods/agent-usage/collect.mjs", "--limits", 20_000]]);
});

test("WSL converts a literal path before Node and stops on a failed or empty conversion",
  { skip: process.platform === "win32" }, async t => {
    const dir = mkdtempSync(join(tmpdir(), "usage app's $home-"));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const script = join(dir, "collect.mjs");
    writeFileSync(script, "console.log(JSON.stringify(process.argv.slice(2)))");
    const flags = ["--limits", "--no-claude", "--codex-quota-network"];
    // Stand in for wslpath only. The actual shell and Node handle both paths and every flag.
    const launch = (output, status) => {
      const sh = ([option, body, ...args], { timeout }) => {
        const stub = `wslpath() {
  [ "$#" = 3 ] && [ "$1" = -a ] && [ "$2" = -u ] && [ "$3" = "$EXPECTED" ] || return 2
  printf '%s\\n' "$OUTPUT"
  return "$STATUS"
}`;
        return spawnSync("sh", [option, stub + "\n" + body, ...args], {
          encoding: "utf8", timeout, env: { ...process.env, OUTPUT: output, STATUS: String(status),
            EXPECTED: appHome() + "\\mods\\agent-usage\\collect.mjs" },
        });
      };
      return usageHost(source, { appHome, settings: () => ({ wsl: "Debian" }), sh }).runLocal(flags, 5000);
    };
    const ok = await launch(script, 0);
    assert.equal(ok.status, 0, ok.stderr);
    assert.deepEqual(JSON.parse(ok.stdout), flags);
    for (const bad of [await launch(script, 1), await launch("", 0), await launch("relative", 0)]) {
      assert.equal(bad.status, 1);
      assert.equal(bad.stdout, "");
    }
  });

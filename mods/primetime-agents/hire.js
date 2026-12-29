import { panes, focused, spaces, run, exec, knownAgents } from "herdr";
import { find } from "./helpers.js";
import { hire } from "./crew.js";

// Offered when Herdr can't say what is installed.
const USUAL = ["claude", "codex", "opencode", "agy", "hermes"].map(key => ({ key, run: [key] }));

export function openHire(self, cx) {
  const h = self.hiring;
  h.open = !h.open;
  h.error = "";
  if (h.open) {
    // Kept until submit: switching floors must not send the folder to another machine.
    const sp = h.space = spaces().find((x) => x.active);
    const cwd = panes().find((p) => p.focused)?.cwd;
    self.repoInput.set_value(sp?.folder || cwd || "");
    self.ticketInput.set_value("");
    const request = h.request = {};
    h.agents = null;
    knownAgents({ on: sp?.machine }).then(all => all.filter(a => a.installed), () => USUAL).then(agents => {
      if (h.request !== request) return; // The form was opened again, maybe for another machine.
      h.agents = agents;
      if (!agents.some(a => a.key === h.program)) h.program = agents[0]?.key;
      cx.notify();
    });
  }
  cx.notify();
}

export async function doHire(self, cx) {
  const h = self.hiring;
  const agent = h.agents?.find(a => a.key === h.program);
  if (h.busy || !agent) return;
  const space = h.space;
  h.busy = true;
  h.error = "";
  cx.notify();
  try {
    const { path, branch } = await hire(exec, { ticket: self.ticketInput.value(), repo: self.repoInput.value(), machine: space?.machine });
    run("tab.new", { name: branch, folder: path, argv: agent.run, space: space?.id });
    h.open = false;
    self.ticketInput.set_value("");
  } catch (e) { h.error = String(e?.message ?? e); }
  h.busy = false;
  cx.notify();
}

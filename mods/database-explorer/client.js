import { exec, readTextFile, writeTextFile } from "herdr";
import { connections } from "./model.js";

export async function request(payload, task = {}) {
  // A private temporary directory keeps SQL and passwords out of process arguments.
  let path;
  try {
    path = (await exec("herdr-db", ["new"])).stdout.trim();
  } catch {
    throw Error("Install herdr-db on PATH. See Database Explorer setup in the Power Tools docs.");
  }
  if (!path) throw Error("Could not create database request");
  const text = JSON.stringify(payload);
  let result;
  try {
    await writeTextFile(path, text, null);
    task.path = path;
    if (task.cancelled) await writeTextFile(path + ".cancel", "", null);
    task.inFlight = true;
    const response = await exec("herdr-db", [path], { timeout: 20000 });
    if (response.code) throw Error("Database helper stopped. Check the database before retrying a write.");
    result = JSON.parse(response.stdout);
    task.inFlight = false;
  } catch (error) {
    // The helper normally unlinks the request before processing it. If launch failed,
    // blank only our own snapshot, including a partial write. Never recreate a consumed file.
    try {
      const remaining = await readTextFile(path);
      if (remaining && text.startsWith(remaining)) await writeTextFile(path, "", remaining);
    } catch {
      throw Error("Database request failed. Check the database and temporary request file before retrying: " + path);
    }
    throw error;
  } finally {
    task.path = null;
  }
  if (result.Error) throw Error(result.Error);
  return result;
}

// Best effort: the helper stops when it sees the file beside its request.
export function cancel(task) {
  if (!task) return;
  task.cancelled = true;
  if (task.path) writeTextFile(task.path + ".cancel", "", null).catch(() => {});
}

// Keep Docker's binding arrays intact. A service with several distinct eligible
// ports needs an explicit choice through Add a server.
function published(bindings) {
  if (!Array.isArray(bindings)) return "";
  const ports = new Set();
  for (const { HostIp, HostPort } of bindings) {
    if (HostIp !== "127.0.0.1" && HostIp !== "0.0.0.0") continue;
    if (!/^[1-9]\d{0,4}$/.test(HostPort) || Number(HostPort) > 65535) return "";
    ports.add(HostPort);
  }
  return ports.size === 1 ? [...ports][0] : "";
}

function containerRow(line) {
  const [root, project, name, ports, image] = line.split("\t").map((field) => JSON.parse(field));
  return [root, project, name, published(ports?.["3306/tcp"]), published(ports?.["5432/tcp"]), image];
}

// `folders`: where the space's terminals are (spaceFolders() in model.js).
export async function discover(folders, home) {
  if (!folders.length) return [];
  const labels = ["com.ddev.approot", "com.docker.compose.project.working_dir"];
  const format = [
    ...labels.map((l) => '{{json (index .Config.Labels "' + l + '")}}'),
    "{{json .Name}}",
    "{{json .NetworkSettings.Ports}}",
    "{{json .Config.Image}}",
  ].join("\t");
  const list = await exec("docker", ["ps", "-q"], { timeout: 4000 });
  const ids = list.stdout
    .trim()
    .split(/\s+/)
    .filter((id) => /^[a-f0-9]+$/.test(id));
  if (!ids.length) return [];
  const result = await exec("docker", ["inspect", "--format", format, ...ids], { timeout: 5000 });
  // Only consult the Linux mount table when /mnt could affect the match.
  let mounts = null;
  if (folders.some((f) => f.startsWith("/mnt/"))) {
    const info = await readTextFile("/proc/self/mountinfo").catch(() => null);
    if (info) {
      mounts = new Set(
        info
          .trim()
          .split("\n")
          .map((line) =>
            line.split(" ")[4]?.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8))),
          ),
      );
    }
  }
  return connections(folders, result.stdout.trimEnd().split("\n").map(containerRow), home, mounts);
}

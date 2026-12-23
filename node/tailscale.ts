// Reads and, for one case, ends the tailscale command's serve state. A server runs `tailscale serve`
// in the foreground for its own port. Nothing here resets or replaces another mapping.
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const RECORD = "tailscale-serve.json";

interface ServeStatus {
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  TCP?: Record<string, unknown>;
}

// The name of this computer on the tailnet, without the trailing dot. Throws with the reason when
// tailscale is missing, not running or not logged in.
export async function tailnetName(): Promise<string> {
  let value: unknown;
  try {
    value = await tailscaleJson(["status", "--json"]);
  } catch (err) {
    throw new Error(`--tailscale needs tailscale running on this computer: ${reason(err)}`);
  }
  const name = (value as { Self?: { DNSName?: unknown } }).Self?.DNSName;
  if (typeof name !== "string" || name === "") {
    throw new Error(
      "--tailscale needs this computer to have a tailnet name. Check tailscale status.",
    );
  }
  return name.replace(/\.$/, "");
}

// The HTTPS ports that tailscale already uses on this name, each with what it serves. A TCP service
// on a port counts as a use too.
export async function servedPorts(name: string): Promise<Map<number, string>> {
  let status: ServeStatus;
  try {
    status = (await tailscaleJson(["serve", "status", "--json"])) as ServeStatus;
  } catch (err) {
    throw new Error(`cannot read tailscale serve status, so nothing was changed: ${reason(err)}`);
  }
  const ports = new Map<number, string>();
  for (const [key, web] of Object.entries(status.Web ?? {})) {
    const match = /^(.*):(\d+)$/.exec(key);
    if (match?.[1] !== name) continue;
    ports.set(Number(match[2]), web.Handlers?.["/"]?.Proxy ?? "something else");
  }
  for (const key of Object.keys(status.TCP ?? {})) {
    if (!ports.has(Number(key))) ports.set(Number(key), "a TCP service");
  }
  return ports;
}

// What a server that runs `tailscale serve` records, so a later command can end that serve if the
// server was killed before it could stop it. The record names the server and its serve process.
export interface ServeRecord {
  serverPid: number;
  childPid: number;
  port: number;
}

export async function writeServeRecord(stateDir: string, record: ServeRecord): Promise<void> {
  await writeFile(join(stateDir, RECORD), `${JSON.stringify(record)}\n`, { mode: 0o600 });
}

export async function clearServeRecord(stateDir: string): Promise<void> {
  await rm(join(stateDir, RECORD), { force: true });
}

// Ends the serve of a killed server, and only that one. It acts when the recorded server is gone,
// and the recorded serve process still runs with a command line that names its tailscale serve and
// its port. Returns the port it ended, or undefined when there was nothing of ours to end.
export async function reclaimOrphanServe(stateDir: string): Promise<number | undefined> {
  let record: ServeRecord;
  try {
    record = JSON.parse(await readFile(join(stateDir, RECORD), "utf8")) as ServeRecord;
  } catch {
    return undefined;
  }
  if (isAlive(record.serverPid)) return undefined; // a live server owns this serve
  let ended: number | undefined;
  const command = commandOf(record.childPid);
  if (command?.includes("tailscale") && command.includes(`serve --https=${record.port} `)) {
    process.kill(record.childPid, "SIGINT"); // tailscale removes its mapping on SIGINT
    if (!(await gone(record.childPid, 5000))) process.kill(record.childPid, "SIGKILL");
    ended = record.port;
  }
  await clearServeRecord(stateDir);
  return ended;
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

// The command line of a process, from /proc. Undefined where /proc does not exist or the process
// is gone.
function commandOf(pid: number): string | undefined {
  try {
    return readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").join(" ");
  } catch {
    return undefined;
  }
}

async function gone(pid: number, withinMs: number): Promise<boolean> {
  const until = Date.now() + withinMs;
  while (Date.now() < until) {
    if (!isAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return !isAlive(pid);
}

function tailscaleJson(args: string[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile("tailscale", args, { timeout: 5000 }, (err, out) => {
      if (err) return reject(err);
      try {
        resolve(JSON.parse(out) as unknown);
      } catch {
        reject(new Error("the output was not JSON"));
      }
    });
  });
}

function reason(err: unknown): string {
  return err instanceof Error ? (err.message.split("\n")[0] ?? "unknown error") : String(err);
}

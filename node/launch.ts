// Finds the background server, or starts it, so no command needs a manual `nitpick serve`.
// Only one command at a time starts or replaces a server: it holds start.lock in the state folder.
// A running server keeps its settings. A flag that the command gives and the server does not have
// is refused, with the server's settings, so the user can stop it first.
import { spawn } from "node:child_process";
import { closeSync, openSync, writeSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { request, ServerNotRunning, type Reply } from "./client.js";
import {
  defaultsFor,
  flagsOf,
  type Paths,
  type PortRange,
  type Requested,
  type Settings,
} from "./config.js";
import { takeLock } from "./lock.js";
import { compareVersions, VERSION } from "./version.js";

const SERVE_SCRIPT = fileURLToPath(new URL("./cli.js", import.meta.url));
const START_LOCK = "start.lock";
const LOG_FILE = "server.log";
const STEP_MS = 10_000; // one stop of a server
const START_MS = 20_000; // one start: tailscale gets its 10 s to name the address, then its serve is stopped
const CALLER_MS = 30_000; // a command waits this long for another command's stop and start
const POLL_MS = 100;
const PROBE_RETRY_MS = 2_000; // a server that drops a request mid-way gets this long to answer

// The server could not be asked this time. It is not the same as no server.
const UNKNOWN = Symbol("unknown");

// A running server as its status reports it.
export interface Running extends Settings {
  origin: string;
  version: string;
  timeoutMs?: number; // the idle limit in force after this command asked for its own, if any
}

const OLD_SERVER = (socketPath: string) =>
  `a nitpick server from an older version is running on ${socketPath}, and this command cannot ` +
  "stop it. Stop it where it was started (Ctrl-C in its terminal, or nitpick stop), then run the " +
  "command again.";

// Makes sure a server answers with the settings the command asked for, starting one if needed.
// A --timeout is then handed over: the server keeps the longest one it is given.
export async function ensureServer(paths: Paths, requested: Requested): Promise<Running> {
  for (;;) {
    const running = await ensureRunning(paths, requested);
    if (requested.timeoutMs === undefined) return running;
    const reply = await request(paths.socketPath, {
      cmd: "timeout",
      ms: requested.timeoutMs,
    }).catch((err) => (err instanceof ServerNotRunning ? undefined : Promise.reject(err)));
    // A server that timed out between the two calls is closing: look again, which starts a new one.
    if (reply === undefined || reply.timedOut === true) {
      await sleep(POLL_MS);
      continue;
    }
    if (reply.ok !== true) throw new Error(String(reply.error ?? "the server refused the timeout"));
    return { ...running, timeoutMs: Number(reply.timeoutMs) };
  }
}

// Asks the server to keep the longest of its limits: this one is raised to ms if longer.
async function raiseTimeout(paths: Paths, ms: number): Promise<void> {
  await request(paths.socketPath, { cmd: "timeout", ms });
}

async function ensureRunning(paths: Paths, requested: Requested): Promise<Running> {
  const deadline = Date.now() + CALLER_MS;
  for (;;) {
    const seen = await observe(paths.socketPath);
    if (seen !== UNKNOWN && seen !== undefined) {
      const running = statusOf(seen, paths);
      if (compareVersions(running.version, VERSION) >= 0) {
        const problem = conflictWith(requested, running);
        // A server that a command without server flags started is replaced under the start lock.
        if (problem && !running.implicit) throw new Error(problem);
        if (!problem) {
          if (compareVersions(running.version, VERSION) > 0) {
            warn(`the running server is version ${running.version}, newer than ${VERSION}.`);
          }
          return running;
        }
      }
    }
    if (seen !== UNKNOWN) {
      const lock = await takeLock(join(paths.stateDir, START_LOCK));
      if (lock) {
        try {
          const started = await startUnderLock(paths, requested);
          if (started) return started;
        } finally {
          await lock.release();
        }
      }
    }
    if (Date.now() > deadline) {
      throw new Error("the nitpick server did not answer or start in time. Run the command again.");
    }
    await sleep(POLL_MS);
  }
}

// Under the start lock, looks again, then starts or replaces the server. Undefined when the server
// could not be read, so the caller looks again.
async function startUnderLock(paths: Paths, requested: Requested): Promise<Running | undefined> {
  const seen = await observe(paths.socketPath);
  if (seen === UNKNOWN) return undefined;
  if (seen === undefined) return launch(paths, defaultsFor(requested));

  const running = statusOf(seen, paths);
  if (compareVersions(running.version, VERSION) >= 0) {
    const problem = conflictWith(requested, running);
    if (!problem) return running; // a current server started while this command waited
    if (!running.implicit) throw new Error(problem);
    warn("replacing the server that a command without server flags started, with the flags given.");
    return replaceWith(paths, running, defaultsFor(requested));
  }
  warn(`the server was version ${running.version}; restarting it as ${VERSION}.`);
  return replaceWith(paths, running, olderReplacement(requested, running));
}

// Stops the running server and starts settings in its place, keeping the limit it had.
async function replaceWith(paths: Paths, running: Running, settings: Settings): Promise<Running> {
  await stopRunning(paths);
  const started = await launch(paths, settings);
  if (running.timeoutMs !== undefined) await raiseTimeout(paths, running.timeoutMs);
  return { ...started, timeoutMs: running.timeoutMs };
}

// An older server is replaced with its own port, unless the command asked for another one. A range
// keeps the old port when the old port is in it.
function olderReplacement(requested: Requested, running: Running): Settings {
  const asked = requested.port;
  const keep =
    asked === undefined ||
    asked === "auto" ||
    (typeof asked === "object" && inRange(running.port, asked));
  return {
    port: keep ? running.port : typeof asked === "number" ? asked : 0,
    portRange: !keep && typeof asked === "object" ? asked : undefined,
    publicUrl: requested.publicUrl ?? running.publicUrl,
    tailscale: (requested.tailscale ?? false) || running.tailscale,
    implicit: requested.implicit === true,
  };
}

function inRange(port: number, range: PortRange): boolean {
  return port >= range.from && port <= range.to;
}

// The message for a flag that the running server does not have. Undefined when all match.
// A port range is met by a running port inside it; the port itself is then not compared.
export function conflictWith(requested: Requested, running: Settings): string | undefined {
  const asked: string[] = [];
  let clash = false;
  if (typeof requested.port === "number") {
    asked.push(`--port ${requested.port}`);
    clash ||= requested.port !== running.port;
  }
  if (typeof requested.port === "object") {
    asked.push(`--port ${requested.port.from}-${requested.port.to}`);
    clash ||= !inRange(running.port, requested.port);
  }
  if (requested.publicUrl !== undefined) {
    asked.push(`--public-url ${requested.publicUrl}`);
    clash ||= requested.publicUrl !== running.publicUrl;
  }
  if (requested.tailscale === true) {
    asked.push("--tailscale");
    clash ||= !running.tailscale;
  }
  if (!clash) return undefined;
  return (
    `a nitpick server is already running with ${flagsOf(running)}, and this command asked for ` +
    `${asked.join(" ")}. Run nitpick stop, then run the command again.`
  );
}

// Asks the running server to stop, and waits until its socket is gone. False when none runs.
export async function stopRunning(paths: Paths): Promise<boolean> {
  const reply = await probe(paths.socketPath);
  if (!reply) return false;
  // A server that timed out is already closing; there is nothing to ask it.
  if (reply.timedOut !== true) {
    statusOf(reply, paths);
    await request(paths.socketPath, { cmd: "stop" }).catch(() => undefined);
  }
  const deadline = Date.now() + STEP_MS;
  while (Date.now() < deadline) {
    // An error here means the socket is closing, so the server is still going down.
    const alive = await probe(paths.socketPath).then(
      (found) => found !== undefined,
      () => true,
    );
    if (!alive) return true;
    await sleep(POLL_MS);
  }
  throw new Error(`the nitpick server did not stop within ${STEP_MS / 1000} seconds`);
}

// The server's reply to `status`, or undefined when no server answers. A reply that is cut off
// by a closing server is retried for a short time.
export async function probe(socketPath: string): Promise<Reply | undefined> {
  const until = Date.now() + PROBE_RETRY_MS;
  for (;;) {
    try {
      return await request(socketPath, { cmd: "status" });
    } catch (err) {
      if (err instanceof ServerNotRunning) return undefined;
      if (Date.now() > until) throw err;
      await sleep(POLL_MS);
    }
  }
}

// A server that timed out is closing, so it is not a server that can be used: it reads as unknown
// until its socket is gone, and then the caller starts a new one.
async function observe(socketPath: string): Promise<Reply | undefined | typeof UNKNOWN> {
  try {
    const reply = await probe(socketPath);
    return reply?.timedOut === true ? UNKNOWN : reply;
  } catch {
    return UNKNOWN;
  }
}

// The settings in a status reply. A server from before `status` refuses the command.
function statusOf(reply: Reply, paths: Paths): Running {
  const ok =
    reply.ok === true &&
    typeof reply.version === "string" &&
    typeof reply.origin === "string" &&
    typeof reply.port === "number" &&
    typeof reply.tailscale === "boolean";
  if (!ok) throw new Error(OLD_SERVER(paths.socketPath));
  return {
    version: reply.version as string,
    origin: reply.origin as string,
    port: reply.port as number,
    publicUrl: typeof reply.publicUrl === "string" ? reply.publicUrl : undefined,
    tailscale: reply.tailscale as boolean,
    timeoutMs: typeof reply.timeoutMs === "number" ? reply.timeoutMs : undefined,
    implicit: reply.implicit === true,
  };
}

// Starts a server with these settings and waits until it answers. Returns its status.
async function launch(paths: Paths, settings: Settings): Promise<Running> {
  await mkdir(paths.stateDir, { recursive: true, mode: 0o700 });
  const logPath = join(paths.stateDir, LOG_FILE);
  const log = openSync(logPath, "a", 0o600);
  writeSync(log, `--- ${new Date().toISOString()} starting nitpick ${VERSION}\n`);
  // Set once the new process exits or cannot start.
  const exit: { reason?: string } = {};
  const port = settings.portRange
    ? `${settings.portRange.from}-${settings.portRange.to}`
    : settings.port === 0
      ? "auto"
      : String(settings.port);
  const args = [SERVE_SCRIPT, "serve", "--port", port];
  if (settings.implicit) args.push("--implicit");
  if (settings.publicUrl) args.push("--public-url", settings.publicUrl);
  if (settings.tailscale) args.push("--tailscale");
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: ["ignore", log, log],
    env: process.env,
  });
  child.once("error", (err) => (exit.reason = err.message));
  child.once("exit", (code) => (exit.reason ??= `it exited with code ${code}`));
  child.unref();
  closeSync(log);

  const deadline = Date.now() + START_MS;
  while (Date.now() < deadline && exit.reason === undefined) {
    const seen = await observe(paths.socketPath);
    if (seen !== undefined && seen !== UNKNOWN) {
      warn(`started the server in the background. Its log: ${logPath}`);
      return statusOf(seen, paths);
    }
    await sleep(POLL_MS);
  }
  const seen = await observe(paths.socketPath);
  if (seen !== undefined && seen !== UNKNOWN) return statusOf(seen, paths);
  const detail = exit.reason ? ` (${exit.reason})` : "";
  throw new Error(
    `the nitpick server did not start${detail}. Last lines of ${logPath}:\n${await logTail(logPath)}`,
  );
}

// The lines of the last start, from its header line on.
async function logTail(path: string): Promise<string> {
  const lines = await readFile(path, "utf8").then(
    (text) => text.split("\n"),
    () => [],
  );
  let start = 0;
  lines.forEach((line, i) => {
    if (line.startsWith("--- ")) start = i;
  });
  return lines.slice(start).slice(-15).join("\n");
}

function warn(message: string): void {
  process.stderr.write(`nitpick: ${message}\n`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

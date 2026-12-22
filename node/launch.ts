// Finds the background server, or starts it, so no command needs a manual `nitpick serve`.
// Only one command at a time starts or replaces a server: it holds start.lock in the state folder.
// A server older than this install is stopped, and its port and public address are kept.
import { spawn } from "node:child_process";
import { closeSync, openSync, writeSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { request, ServerNotRunning, type Reply } from "./client.js";
import type { Config } from "./config.js";
import { takeLock } from "./lock.js";
import { compareVersions, VERSION } from "./version.js";

const SERVE_SCRIPT = fileURLToPath(new URL("./cli.js", import.meta.url));
const START_LOCK = "start.lock";
const LOG_FILE = "server.log";
const STEP_MS = 10_000; // one start, or one stop, of a server
const CALLER_MS = 30_000; // a command waits this long for another command's stop and start
const POLL_MS = 100;
const PROBE_RETRY_MS = 2_000; // a server that drops a request mid-way gets this long to answer

// The server could not be asked this time. It is not the same as no server.
const UNKNOWN = Symbol("unknown");

const OLD_SERVER = (socketPath: string) =>
  `a nitpick server from an older version is running on ${socketPath}, and this command cannot ` +
  "stop it. Stop it where it was started (Ctrl-C in its terminal, or systemctl --user stop " +
  "nitpick.service), then run the command again.";

// Makes sure a server of this version answers, starting or replacing one when needed.
export async function ensureServer(config: Config): Promise<void> {
  const deadline = Date.now() + CALLER_MS;
  for (;;) {
    const seen = await observe(config.socketPath);
    if (seen !== UNKNOWN && seen !== undefined) {
      const running = versionOf(seen, config);
      const order = compareVersions(running, VERSION);
      if (order >= 0) {
        if (order > 0) warn(`the running server is version ${running}, newer than ${VERSION}.`);
        return;
      }
    }
    if (seen !== UNKNOWN) {
      const lock = await takeLock(join(config.stateDir, START_LOCK));
      if (lock) {
        try {
          if (await startUnderLock(config)) return;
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

// Under the start lock, looks again, then starts or replaces the server. False when the server
// could not be read, so the caller looks again.
async function startUnderLock(config: Config): Promise<boolean> {
  const seen = await observe(config.socketPath);
  if (seen === UNKNOWN) return false;
  if (seen === undefined) {
    await launch(config, process.env);
    return true;
  }
  const running = versionOf(seen, config);
  if (compareVersions(running, VERSION) >= 0) return true; // a current server started meanwhile
  warn(`the server was version ${running}; restarting it as ${VERSION}.`);
  await stopRunning(config);
  await launch(config, inheritedEnv(seen));
  return true;
}

// Asks the running server to stop, and waits until its socket is gone. False when none runs.
export async function stopRunning(config: Config): Promise<boolean> {
  const reply = await probe(config.socketPath);
  if (!reply) return false;
  versionOf(reply, config);
  await request(config.socketPath, { cmd: "stop" }).catch(() => undefined);
  const deadline = Date.now() + STEP_MS;
  while (Date.now() < deadline) {
    // An error here means the socket is closing, so the server is still going down.
    const alive = await probe(config.socketPath).then(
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

async function observe(socketPath: string): Promise<Reply | undefined | typeof UNKNOWN> {
  try {
    return await probe(socketPath);
  } catch {
    return UNKNOWN;
  }
}

// The version a running server reports. A server from before `status` refuses the command.
function versionOf(reply: Reply, config: Config): string {
  if (reply.ok !== true || typeof reply.version !== "string") {
    throw new Error(OLD_SERVER(config.socketPath));
  }
  return reply.version;
}

// The environment for a replacement: the old server's port and public address, so its pages keep
// the same links. Other settings come from the command's environment and the setup file.
function inheritedEnv(old: Reply): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (typeof old.port === "number" && old.port > 0) env.NITPICK_PORT = String(old.port);
  if (typeof old.publicUrl === "string") env.NITPICK_PUBLIC_URL = old.publicUrl;
  return env;
}

async function launch(config: Config, env: NodeJS.ProcessEnv): Promise<void> {
  await mkdir(config.stateDir, { recursive: true, mode: 0o700 });
  const logPath = join(config.stateDir, LOG_FILE);
  const log = openSync(logPath, "a", 0o600);
  writeSync(log, `--- ${new Date().toISOString()} starting nitpick ${VERSION}\n`);
  // Set once the new process exits or cannot start.
  const exit: { reason?: string } = {};
  const child = spawn(process.execPath, [SERVE_SCRIPT, "serve"], {
    detached: true,
    stdio: ["ignore", log, log],
    env,
  });
  child.once("error", (err) => (exit.reason = err.message));
  child.once("exit", (code) => (exit.reason ??= `it exited with code ${code}`));
  child.unref();
  closeSync(log);

  const deadline = Date.now() + STEP_MS;
  while (Date.now() < deadline && exit.reason === undefined) {
    if (await up(config.socketPath)) {
      warn(`started the server in the background. Its log: ${logPath}`);
      return;
    }
    await sleep(POLL_MS);
  }
  if (await up(config.socketPath)) return;
  const detail = exit.reason ? ` (${exit.reason})` : "";
  throw new Error(
    `the nitpick server did not start${detail}. Last lines of ${logPath}:\n${await logTail(logPath)}`,
  );
}

async function up(socketPath: string): Promise<boolean> {
  const seen = await observe(socketPath);
  return seen !== undefined && seen !== UNKNOWN;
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

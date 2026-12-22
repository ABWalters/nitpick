// Finds the background server, or starts it, so no command needs a manual `nitpick serve`.
// One command at a time starts a server: it takes a lock folder in the state folder. A server
// older than this install is asked to stop, then a new one starts.
import { spawn } from "node:child_process";
import { closeSync, openSync, writeSync } from "node:fs";
import { mkdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { request, ServerNotRunning, type Reply } from "./client.js";
import type { Config } from "./config.js";
import { compareVersions, VERSION } from "./version.js";

const SERVE_SCRIPT = fileURLToPath(new URL("./cli.js", import.meta.url));
const LOCK_DIR = "start.lock";
const LOG_FILE = "server.log";
const WAIT_MS = 10_000;
const POLL_MS = 100;
const LOCK_STALE_MS = 30_000; // a lock older than this came from a command that died

const OLD_SERVER = (socketPath: string) =>
  `a nitpick server from an older version is running on ${socketPath}, and this command cannot ` +
  "stop it. Stop it where it was started (Ctrl-C in its terminal, or systemctl --user stop " +
  "nitpick.service), then run the command again.";

// Makes sure a server of this version answers, starting or replacing one when needed.
export async function ensureServer(config: Config): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const reply = await probe(config.socketPath);
    if (reply) {
      const running = versionOf(reply, config);
      const order = compareVersions(running, VERSION);
      if (order >= 0) {
        if (order > 0) warn(`the running server is version ${running}, newer than ${VERSION}.`);
        return;
      }
      if (await takeLock(config.stateDir)) {
        try {
          warn(`the server was version ${running}; restarting it as ${VERSION}.`);
          await stopRunning(config);
          await launch(config);
        } finally {
          await releaseLock(config.stateDir);
        }
        return;
      }
    } else if (await takeLock(config.stateDir)) {
      try {
        await launch(config);
      } finally {
        await releaseLock(config.stateDir);
      }
      return;
    }
    if (Date.now() > deadline) {
      throw new Error("another nitpick command is starting the server. Run the command again.");
    }
    await sleep(POLL_MS);
  }
}

// Asks the running server to stop, and waits until its socket is gone. False when none runs.
export async function stopRunning(config: Config): Promise<boolean> {
  const reply = await probe(config.socketPath);
  if (!reply) return false;
  versionOf(reply, config);
  await request(config.socketPath, { cmd: "stop" }).catch(() => undefined);
  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    // An error here means the socket is closing, so the server is still going down.
    const alive = await probe(config.socketPath).then(
      (found) => found !== undefined,
      () => true,
    );
    if (!alive) return true;
    await sleep(POLL_MS);
  }
  throw new Error(`the nitpick server did not stop within ${WAIT_MS / 1000} seconds`);
}

// The server's reply to `status`, or undefined when no server answers.
export async function probe(socketPath: string): Promise<Reply | undefined> {
  try {
    return await request(socketPath, { cmd: "status" });
  } catch (err) {
    if (err instanceof ServerNotRunning) return undefined;
    throw err;
  }
}

// The version a running server reports. A server from before `status` refuses the command.
function versionOf(reply: Reply, config: Config): string {
  if (reply.ok !== true || typeof reply.version !== "string") {
    throw new Error(OLD_SERVER(config.socketPath));
  }
  return reply.version;
}

async function launch(config: Config): Promise<void> {
  await mkdir(config.stateDir, { recursive: true, mode: 0o700 });
  const logPath = join(config.stateDir, LOG_FILE);
  const log = openSync(logPath, "a", 0o600);
  writeSync(log, `--- ${new Date().toISOString()} starting nitpick ${VERSION}\n`);
  // Set once the new process exits or cannot start.
  const exit: { reason?: string } = {};
  const child = spawn(process.execPath, [SERVE_SCRIPT, "serve"], {
    detached: true,
    stdio: ["ignore", log, log],
    env: process.env,
  });
  child.once("error", (err) => (exit.reason = err.message));
  child.once("exit", (code) => (exit.reason ??= `it exited with code ${code}`));
  child.unref();
  closeSync(log);

  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline && exit.reason === undefined) {
    if (await probe(config.socketPath)) {
      warn(`started the server in the background. Its log: ${logPath}`);
      return;
    }
    await sleep(POLL_MS);
  }
  if (await probe(config.socketPath)) return;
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

// Returns true when this command holds the lock. A stale lock is removed by the next attempt.
async function takeLock(stateDir: string): Promise<boolean> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const lock = join(stateDir, LOCK_DIR);
  try {
    await mkdir(lock);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
  }
  try {
    const age = Date.now() - (await stat(lock)).mtimeMs;
    if (age > LOCK_STALE_MS) await rm(lock, { recursive: true, force: true });
  } catch {
    // The holder released it between the two calls. The next attempt sees that.
  }
  return false;
}

async function releaseLock(stateDir: string): Promise<void> {
  await rm(join(stateDir, LOCK_DIR), { recursive: true, force: true });
}

function warn(message: string): void {
  process.stderr.write(`nitpick: ${message}\n`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Starts the page server (HTTP on loopback) and the agent socket. Both share one store.
// One server at a time may use a state folder: it holds server.lock there. With --tailscale it also
// runs `tailscale serve` in the foreground as its child, on the same port over HTTPS, so the mapping
// lasts as long as the server.
import { readFile } from "node:fs/promises";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { flagsOf, type Config, type Settings } from "./config.js";
import { startAgentSocket, type AgentSocket } from "./agent.js";
import { formatDuration } from "./duration.js";
import { createHandler } from "./http.js";
import { Hub } from "./hub.js";
import { IdleTimer } from "./idle.js";
import { takeLock, type Lock } from "./lock.js";
import { MAX_PAGE_BYTES } from "./limits.js";
import { allowedHosts } from "./security.js";
import { KeyedLock } from "./keyed-lock.js";
import type { OutsideLinks } from "./publish.js";
import type { Context, RenderHook } from "./service.js";
import { Store } from "./store.js";
import {
  clearServeRecord,
  reclaimOrphanServe,
  servedPorts,
  tailnetName,
  writeServeRecord,
} from "./tailscale.js";

const SERVER_LOCK = "server.lock";
const LOOPBACK = "127.0.0.1";
const WILDCARD = new Set(["0.0.0.0", "::", ""]);
// tailscale must print this server's https address within this long, or the start fails. A login
// URL while Serve is not enabled does not count, so this is the limit on waiting for the user.
const TAILSCALE_READY_MS = 10000;
const TAILSCALE_STOP_MS = 5000;
const FREE_PORT_TRIES = 50;

export interface RunningServer {
  port: number;
  origin: string;
  publicUrl: string | undefined;
  tailscale: boolean;
  timeoutMs: number | undefined; // the idle limit in force, if any
  socketPath: string | undefined; // undefined when the server has no agent socket
  context: Context; // what the service functions run on, for a host that calls them directly
  close(): Promise<void>;
}

export interface ServerOptions {
  // Called when the server should shut down: `nitpick stop`, a signal, tailscale serve ending, or
  // the idle timeout passing.
  onStop?: () => void;
  timeoutMs?: number; // stop after this long with no activity; without it, run until stopped
  implicit?: boolean; // started by a command that gave no server flags
  host?: string; // the address to listen on; loopback when omitted
  allowedHosts?: string[]; // host names that requests may carry, besides loopback and the link's
  maxPageBytes?: number; // the largest page accepted; 5 MiB when omitted
  render?: RenderHook; // rebuilds a page by its source when its latest version is loaded
  outsideLinks?: OutsideLinks; // a link out of the page's folder: refused (the default), or a warning
  onWarnings?: (id: string, warnings: string[]) => void; // the warnings of each checked version
  socket?: boolean; // false: no agent socket, so only the host's own calls reach the server
}

// What a `wait` that the server ends for its timeout is told. `restart` is the exact flags of the
// server that ended, with its real port, so the same links come back. A port picked by a range or
// by auto could differ on the next start, and the unsent drafts in the browser would be orphaned.
export function timedOutMessage(limit: string, restart: string): string {
  return (
    `the nitpick server timed out: it shut down after ${limit} with no activity (its --timeout). ` +
    "Its pages and rounds are kept. Run the command again with " +
    `${restart} to keep the same links, and add --timeout for a new limit.`
  );
}

export async function startServer(
  config: Config,
  options: ServerOptions = {},
): Promise<RunningServer> {
  const lock = await takeLock(join(config.stateDir, SERVER_LOCK));
  if (!lock) {
    throw new Error(
      `another nitpick server is using the state folder ${config.stateDir}. Stop it with nitpick stop.`,
    );
  }
  try {
    return await listen(config, options, lock);
  } catch (err) {
    await lock.release();
    throw err;
  }
}

async function listen(config: Config, options: ServerOptions, lock: Lock): Promise<RunningServer> {
  const warn = (message: string) => console.error(`nitpick: ${message}`);
  const store = await Store.open(config.stateDir, warn);
  const script = await readFile(new URL("../browser/nitpick.js", import.meta.url), "utf8");

  // Checked before anything listens, so a refusal leaves nothing behind.
  // A killed server may have left its serve running. Ending it is safe on every start, because
  // reclaimOrphanServe acts only on the serve this state folder recorded.
  const ended = await reclaimOrphanServe(config.stateDir);
  if (ended !== undefined)
    warn(`ended a tailscale serve on port ${ended} left by a killed server.`);

  let tailnet: string | undefined;
  let used = new Map<number, string>();
  if (config.tailscale) {
    tailnet = await tailnetName();
    used = await servedPorts(tailnet);
  }

  const http = createHttpServer();
  const host = options.host ?? LOOPBACK;
  const bound = await listenPort(http, config, used, tailnet, host);
  const origin = originOf(config.publicUrl, bound, tailnet, host);
  const stop = options.onStop ?? (() => {});
  let agent: AgentSocket | undefined;
  // Runs once the limit passes with no activity. The blocked waits are told first, so they can
  // say why, and then the server shuts down the same way as `nitpick stop`.
  const idle = new IdleTimer(() => {
    const limit = formatDuration(idle.limitMs ?? 0);
    warn(`no activity for ${limit}, so the server stops. Its pages and rounds are kept.`);
    void (async () => {
      const restart = flagsOf({
        port: bound,
        publicUrl: config.publicUrl,
        tailscale: config.tailscale,
      });
      await agent?.endWaits(timedOutMessage(limit, restart));
      stop();
    })();
  });
  const ctx: Context = {
    store,
    hub: new Hub(),
    idle,
    closing: false,
    origin,
    stop,
    port: bound,
    publicUrl: config.publicUrl,
    tailscale: config.tailscale,
    implicit: options.implicit === true,
    maxPageBytes: options.maxPageBytes ?? MAX_PAGE_BYTES,
    outsideLinks: options.outsideLinks ?? "refuse",
    onWarnings: options.onWarnings,
    render: options.render,
    locks: new KeyedLock(),
  };
  http.on("request", createHandler(ctx, allowedHosts(origin, options.allowedHosts ?? []), script));

  let serve: TailscaleServe | undefined;
  try {
    if (tailnet) serve = await startTailscaleServe(bound, tailnet, config.stateDir, stop);
    if (options.socket !== false) agent = await startAgentSocket(config.socketPath, ctx);
  } catch (err) {
    await serve?.stop();
    await closeHttp(http);
    throw err;
  }
  // The limit starts now, once the server is up, so a failed start never arms it.
  if (options.timeoutMs !== undefined) idle.raise(options.timeoutMs);
  return {
    port: bound,
    origin,
    publicUrl: ctx.publicUrl,
    tailscale: config.tailscale,
    timeoutMs: idle.limitMs,
    socketPath: agent === undefined ? undefined : config.socketPath,
    context: ctx,
    async close() {
      // Order matters: the mapping goes first, then the lock, then the socket. A replacement can
      // only start once the socket is gone, and it must not see this server's mapping.
      idle.stop();
      await serve?.stop();
      await lock.release();
      await agent?.close();
      await closeHttp(http);
    },
  };
}

// The address that links use. With --tailscale it is the tailnet name on the server's port. With
// --public-url it is that address as given, and your own proxy must serve it. Otherwise it is the
// address the server listens on, so a link works from where the server is reached. A wildcard
// address is reached on loopback.
export function originOf(
  publicUrl: string | undefined,
  port: number,
  tailnet: string | undefined,
  host: string,
): string {
  if (tailnet) return `https://${tailnet}${port === 443 ? "" : `:${port}`}`;
  if (publicUrl) return publicUrl;
  const reached = WILDCARD.has(host) ? LOOPBACK : host;
  const shown = reached.includes(":") ? `[${reached}]` : reached;
  return `http://${shown}:${port}`;
}

// Listens on the port that the settings name, and returns the port it got. A range takes its first
// free port, skipping any that tailscale serves. An explicit port must be free, and a port that
// tailscale serves is refused rather than replaced. Port 0 takes any free port: with tailscale one
// that tailscale does not serve, otherwise the system's choice.
async function listenPort(
  server: Server,
  config: Settings,
  used: Map<number, string>,
  tailnet: string | undefined,
  host: string,
): Promise<number> {
  if (config.portRange) {
    const { from, to } = config.portRange;
    for (let port = from; port <= to; port++) {
      if (used.has(port)) continue;
      if (await tryListen(server, port, host)) return port;
    }
    const skipped = config.tailscale ? ", skipping the ports that tailscale serves" : "";
    throw new Error(
      `no free port from ${from} to ${to}${skipped}. Try a wider range, or --port auto ` +
        "for any free port.",
    );
  }
  let port = config.port;
  if (port === 0 && config.tailscale) port = await freePort(used);
  const other = used.get(port);
  if (other !== undefined) {
    throw new Error(
      `Tailscale already serves port ${port} on https://${tailnet}:${port} for ${other}. ` +
        "Not replacing it. Use another --port, or --port auto. Look at the mappings with: " +
        "tailscale serve status",
    );
  }
  try {
    await listenOn(server, port, host);
  } catch (err) {
    throw inUseError(err, port);
  }
  return (server.address() as AddressInfo).port;
}

// Tries one port of a range. False when another process has it; other errors are thrown.
async function tryListen(server: Server, port: number, host: string): Promise<boolean> {
  try {
    await listenOn(server, port, host);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EADDRINUSE") return false;
    throw err;
  }
}

// A loopback port that tailscale does not already use. The port is free when it was checked.
async function freePort(used: Map<number, string>): Promise<number> {
  for (let attempt = 0; attempt < FREE_PORT_TRIES; attempt++) {
    const probe = createNetServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    if (!used.has(port)) return port;
  }
  throw new Error("no free port that tailscale does not already use. Try again or pick --port.");
}

interface TailscaleServe {
  stop(): Promise<void>;
}

// Runs `tailscale serve` in the foreground: HTTPS on the tailnet, same port, to this server. Resolves
// once tailscale prints this server's own https address. If it does not in time, or it exits first,
// the start fails with its output, and no mapping is left. If it ends later, the server stops too,
// so the mapping never outlives it. The serve process is recorded, so a killed server's serve can be
// ended by a later command.
function startTailscaleServe(
  port: number,
  tailnet: string,
  stateDir: string,
  stopServer: () => void,
): Promise<TailscaleServe> {
  const target = `http://127.0.0.1:${port}`;
  const address = `https://${tailnet}`;
  const child = spawn("tailscale", ["serve", `--https=${port}`, target], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let ready = false;
  let timedOut = false;
  let stopping = false;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  if (child.pid !== undefined) {
    void writeServeRecord(stateDir, { serverPid: process.pid, childPid: child.pid, port });
  }

  return new Promise<TailscaleServe>((resolve, reject) => {
    let settled = false;
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void clearServeRecord(stateDir);
      reject(new Error(message));
    };
    // Ready only when tailscale names this server's address. Other output, such as a login URL
    // while Serve is not enabled, is shown but is not ready.
    const markReady = () => {
      if (ready || settled) return;
      ready = true;
      settled = true;
      clearTimeout(timer);
      resolve({
        stop: () => stopChild(child, exited, () => (stopping = true), stateDir),
      });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      void stopChild(child, exited, () => (stopping = true), stateDir).then(() =>
        fail(
          `tailscale serve did not print ${address} within ${TAILSCALE_READY_MS / 1000}s, ` +
            `so nothing is served. Its output: ${output.trim() || "(none)"}`,
        ),
      );
    }, TAILSCALE_READY_MS);
    const relay = (chunk: Buffer) => {
      const text = chunk.toString();
      output += text;
      process.stderr.write(`nitpick: tailscale: ${text}`);
      if (!ready && output.includes(address)) markReady();
    };
    child.stdout?.on("data", relay);
    child.stderr?.on("data", relay);
    child.once("error", (err) => fail(`cannot run tailscale: ${err.message}`));
    child.once("exit", (code) => {
      if (!ready) {
        // A timeout kills the child; its failure is reported once the kill has finished.
        if (!timedOut) fail(`tailscale serve exited with code ${code}: ${output.trim()}`);
        return;
      }
      if (!stopping) {
        process.stderr.write("nitpick: tailscale serve stopped, so the server stops too\n");
        void clearServeRecord(stateDir);
        stopServer();
      }
    });
  });
}

// Ends the foreground serve. SIGINT lets tailscale remove its mapping; SIGKILL is the fallback.
async function stopChild(
  child: ChildProcess,
  exited: Promise<void>,
  mark: () => void,
  stateDir: string,
): Promise<void> {
  mark();
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGINT");
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<"late">((resolve) => {
      timer = setTimeout(() => resolve("late"), TAILSCALE_STOP_MS);
    });
    const outcome = await Promise.race([exited.then(() => "done" as const), late]);
    clearTimeout(timer); // a timer left running would keep the process alive for its full length
    if (outcome === "late") {
      child.kill("SIGKILL");
      await exited;
    }
  }
  await clearServeRecord(stateDir);
}

// Rejects with the system's error, so the caller can tell a busy port from another failure.
// Each attempt removes the listener it did not use, so a range of busy ports adds none that stay.
function listenOn(server: Server, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onListening = () => {
      server.off("error", onError);
      resolve();
    };
    const onError = (err: Error) => {
      server.off("listening", onListening);
      reject(err);
    };
    server.once("listening", onListening);
    server.once("error", onError);
    server.listen(port, host);
  });
}

function inUseError(err: unknown, port: number): unknown {
  if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") return err;
  return new Error(
    `port ${port} is already in use. Choose another with --port <n>, a range such as ` +
      "--port 8787-8800, or --port auto for any free port.",
  );
}

function closeHttp(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

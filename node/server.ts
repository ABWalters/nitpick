// Starts the page server (HTTP on loopback) and the agent socket. Both share one store.
// One server at a time may use a state folder: it holds server.lock there. With --tailscale it also
// runs `tailscale serve` in the foreground as its child, so the mapping lasts as long as the server.
import { readFile } from "node:fs/promises";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import type { Config } from "./config.js";
import { startAgentSocket, type AgentSocket } from "./agent.js";
import { createHandler } from "./http.js";
import { Hub } from "./hub.js";
import { takeLock, type Lock } from "./lock.js";
import { allowedHosts } from "./security.js";
import type { Context } from "./service.js";
import { Store } from "./store.js";
import { servedElsewhere, TAILSCALE_PORT, tailnetName } from "./tailscale.js";

const SERVER_LOCK = "server.lock";
const TAILSCALE_READY_MS = 3000; // a foreground serve that runs this long has started
const TAILSCALE_STOP_MS = 5000;

export interface RunningServer {
  port: number;
  origin: string;
  host: string | undefined;
  tailscale: boolean;
  socketPath: string;
  close(): Promise<void>;
}

export interface ServerOptions {
  // Called when the server should shut down: `nitpick stop`, a signal, or tailscale serve ending.
  onStop?: () => void;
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
  // Checked before anything listens, so a refusal leaves nothing behind.
  const tailnet = config.tailscale ? await tailscaleHost(config.host) : undefined;
  const store = await Store.open(config.stateDir, warn);
  const script = await readFile(new URL("../browser/nitpick.js", import.meta.url), "utf8");
  const http = createHttpServer();
  await listenLoopback(http, config.port);
  const port = (http.address() as AddressInfo).port;

  const host = tailnet ?? config.host;
  const origin = tailnet
    ? `https://${tailnet}${TAILSCALE_PORT === 443 ? "" : `:${TAILSCALE_PORT}`}`
    : host
      ? `http://${host}:${port}`
      : `http://127.0.0.1:${port}`;
  const stop = options.onStop ?? (() => {});
  const ctx: Context = {
    store,
    hub: new Hub(),
    origin,
    stop,
    port,
    host,
    tailscale: config.tailscale,
  };
  http.on("request", createHandler(ctx, allowedHosts(origin), script));

  let serve: TailscaleServe | undefined;
  let agent: AgentSocket;
  try {
    if (tailnet) serve = await startTailscaleServe(port, stop);
    agent = await startAgentSocket(config.socketPath, ctx);
  } catch (err) {
    await serve?.stop();
    await closeHttp(http);
    throw err;
  }
  return {
    port,
    origin,
    host,
    tailscale: config.tailscale,
    socketPath: config.socketPath,
    async close() {
      // Order matters: the mapping goes first, then the lock, then the socket. A replacement can
      // only start once the socket is gone, and it must not see this server's mapping.
      await serve?.stop();
      await lock.release();
      await agent.close();
      await closeHttp(http);
    },
  };
}

// The tailnet name to serve on. A --host that is not that name is refused, and so is a mapping that
// already exists: it is left alone.
async function tailscaleHost(requested: string | undefined): Promise<string> {
  const name = await tailnetName();
  if (requested !== undefined && requested !== name) {
    throw new Error(
      `--host ${requested} is not this computer's tailnet name, ${name}. ` +
        "With --tailscale, use that name or leave --host out.",
    );
  }
  const other = await servedElsewhere(name);
  if (other !== undefined) {
    throw new Error(
      `Tailscale already serves https://${name} for ${other}. Not replacing it. ` +
        "Look at it with: tailscale serve status. Remove it yourself if it is stale.",
    );
  }
  return name;
}

interface TailscaleServe {
  stop(): Promise<void>;
}

// Runs `tailscale serve` in the foreground for this port. Resolves once it has started. If it
// ends later, the server stops too, so the mapping never outlives it.
function startTailscaleServe(port: number, stopServer: () => void): Promise<TailscaleServe> {
  const target = `http://127.0.0.1:${port}`;
  const child = spawn("tailscale", ["serve", `--https=${TAILSCALE_PORT}`, target], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let ready = false;
  let stopping = false;
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));

  return new Promise<TailscaleServe>((resolve, reject) => {
    // Ready when the output names the https address, or when it has run for a few seconds.
    const markReady = () => {
      if (ready) return;
      ready = true;
      clearTimeout(timer);
      resolve({ stop: () => stopChild(child, exited, () => (stopping = true)) });
    };
    const timer = setTimeout(markReady, TAILSCALE_READY_MS);
    const relay = (chunk: Buffer) => {
      const text = chunk.toString();
      output += text;
      process.stderr.write(`nitpick: tailscale: ${text}`);
      if (!ready && /https:\/\//.test(output)) markReady();
    };
    child.stdout?.on("data", relay);
    child.stderr?.on("data", relay);
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(new Error(`cannot run tailscale: ${err.message}`));
    });
    child.once("exit", (code) => {
      if (!ready) {
        clearTimeout(timer);
        reject(new Error(`tailscale serve exited with code ${code}: ${output.trim()}`));
        return;
      }
      if (!stopping) {
        process.stderr.write("nitpick: tailscale serve stopped, so the server stops too\n");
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
): Promise<void> {
  mark();
  if (child.exitCode !== null || child.signalCode !== null) return;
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

function listenLoopback(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const failed = (err: NodeJS.ErrnoException) => {
      reject(
        err.code === "EADDRINUSE"
          ? new Error(
              `port ${port} is already in use. Choose another with --port <n>, or --port auto ` +
                "for any free port.",
            )
          : err,
      );
    };
    server.once("error", failed);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", failed);
      resolve();
    });
  });
}

function closeHttp(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}

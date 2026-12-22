// Starts the page server (HTTP on loopback) and the agent socket.
// Both share one store. One server at a time may use a state folder: it holds server.lock there.
import { readFile } from "node:fs/promises";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { Config } from "./config.js";
import { startAgentSocket, type AgentSocket } from "./agent.js";
import { createHandler } from "./http.js";
import { Hub } from "./hub.js";
import { takeLock, type Lock } from "./lock.js";
import { allowedHosts } from "./security.js";
import type { Context } from "./service.js";
import { Store } from "./store.js";

const SERVER_LOCK = "server.lock";

export interface RunningServer {
  port: number;
  origin: string;
  socketPath: string;
  close(): Promise<void>;
}

export interface ServerOptions {
  onStop?: () => void; // called when `nitpick stop` asks the server to shut down
}

export async function startServer(
  config: Config,
  options: ServerOptions = {},
): Promise<RunningServer> {
  const lock = await takeLock(join(config.stateDir, SERVER_LOCK));
  if (!lock) {
    throw new Error(
      `another nitpick server is using the state folder ${config.stateDir}. Stop it with ` +
        "nitpick stop, or use another folder with NITPICK_STATE_DIR.",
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
  const http = createHttpServer();
  await listenLoopback(http, config.port);
  const port = (http.address() as AddressInfo).port;

  const origin = config.publicUrl ?? `http://127.0.0.1:${port}`;
  const stop = options.onStop ?? (() => {});
  const ctx: Context = {
    store,
    hub: new Hub(),
    origin,
    stop,
    port,
    publicUrl: config.publicUrl,
  };
  http.on("request", createHandler(ctx, allowedHosts(origin), script));

  let agent: AgentSocket;
  try {
    agent = await startAgentSocket(config.socketPath, ctx);
  } catch (err) {
    await closeHttp(http);
    throw err;
  }
  return {
    port,
    origin,
    socketPath: config.socketPath,
    async close() {
      // The lock goes first. Once the socket is gone a replacement may start on this folder.
      await lock.release();
      await agent.close();
      await closeHttp(http);
    },
  };
}

function listenLoopback(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const failed = (err: NodeJS.ErrnoException) => {
      reject(
        err.code === "EADDRINUSE"
          ? new Error(
              `port ${port} is already in use. If another nitpick server holds it, stop that ` +
                "server with nitpick stop. Otherwise choose another port with: " +
                "nitpick setup --port <number>",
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

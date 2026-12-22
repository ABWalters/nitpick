// Starts the page server (HTTP on loopback) and the agent socket.
// Both share one store.
import { readFile } from "node:fs/promises";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Config } from "./config.js";
import { startAgentSocket, type AgentSocket } from "./agent.js";
import { createHandler, SCRIPT_PATH } from "./http.js";
import { Hub } from "./hub.js";
import { allowedHosts } from "./security.js";
import type { Context } from "./service.js";
import { Store } from "./store.js";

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
  const warn = (message: string) => console.error(`nitpick: ${message}`);
  const store = await Store.open(config.stateDir, warn);
  const script = await readFile(new URL("../browser/nitpick.js", import.meta.url), "utf8");
  const http = createHttpServer();
  await listenLoopback(http, config.port);
  const port = (http.address() as AddressInfo).port;

  const origin = config.publicUrl ?? `http://127.0.0.1:${port}`;
  const stop = options.onStop ?? (() => {});
  const ctx: Context = { store, hub: new Hub(), origin, stop };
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
              `port ${port} is already in use by another program or another nitpick server. ` +
                "Pick another port with: nitpick setup --port <number>",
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

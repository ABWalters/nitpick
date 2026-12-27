// A nitpick server run inside another program, with no daemon. A host starts one per page run,
// with its own state folder, and publishes pages to it. The HTTP routes and the agent socket call
// the same service functions, so a page and its rounds behave as they do under the nitpick command.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { publicUrlOf, type Settings } from "./config.js";
import { MAX_PAGE_BYTES } from "./limits.js";
import { startServer } from "./server.js";
import {
  ackRounds,
  publishSource,
  requireSession,
  unread,
  whenUnread,
  type Published,
  type Unread,
} from "./service.js";

export type { Published, Unread } from "./service.js";

// Unix socket paths are limited to about 100 bytes on the systems nitpick runs on.
const MAX_SOCKET_PATH_BYTES = 100;

export interface NitpickOptions {
  // The folder for this server's files. One server at a time may use it.
  stateDir: string;
  // A port, the first free port of a range, or any free port. Default: any free port.
  port?: number | "auto" | { from: number; to: number };
  // The address to listen on. Default: 127.0.0.1.
  host?: string;
  // Host names that requests may carry, besides the loopback names and the link's own host.
  allowedHosts?: string[];
  // The address that links use, such as https://notes.example.test. Default: the loopback address.
  publicUrl?: string;
  // The largest page that publish accepts. Default: 5 MiB.
  maxPageBytes?: number;
  // Gives the current HTML of a page, by its source. It is called when the latest version is
  // loaded. Changed HTML becomes a new version; unchanged HTML adds none. A throw, or no answer
  // within 5 seconds, shows the reviewer an error page.
  render?: (source: string) => string | Promise<string>;
}

export interface Nitpick {
  readonly origin: string; // the address that links are built from, with no path
  // Publishes the page of a source. The first call makes its session; later calls add a version
  // under the same link when the HTML changed.
  publish(source: string, html: string): Promise<Published>;
  // Resolves once a round is unread, at once if one is. Rejects when the signal aborts or close runs.
  wait(id: string, options?: { signal?: AbortSignal }): Promise<{ unread: number }>;
  read(id: string): Promise<Unread>; // the unread rounds, as text; reading does not confirm them
  ack(id: string, through: number): Promise<void>; // confirms rounds up to round `through`
  close(): Promise<void>; // ends the waits, then the server
}

export async function startNitpick(options: NitpickOptions): Promise<Nitpick> {
  await mkdir(options.stateDir, { recursive: true, mode: 0o700 });
  const socketPath = join(options.stateDir, "agent.sock");
  if (Buffer.byteLength(socketPath) > MAX_SOCKET_PATH_BYTES) {
    throw new Error(`the state folder is too long for the agent socket: ${options.stateDir}`);
  }
  const server = await startServer(
    {
      stateDir: options.stateDir,
      socketPath,
      publicUrl: options.publicUrl === undefined ? undefined : publicUrlOf(options.publicUrl),
      tailscale: false,
      ...portSettings(options.port),
    },
    {
      host: options.host,
      allowedHosts: options.allowedHosts,
      maxPageBytes: options.maxPageBytes ?? MAX_PAGE_BYTES,
      render: options.render,
    },
  );
  const ctx = server.context;
  const waits = new Set<(error: Error) => void>();

  return {
    origin: server.origin,
    publish: async (source, html) => {
      if (source === "") throw new Error("the source must be a name for the page, not empty");
      return publishSource(ctx, source, html);
    },
    wait(id, { signal } = {}) {
      return new Promise((resolve, reject) => {
        requireSession(ctx, id);
        if (signal?.aborted) return reject(new Error("the wait was cancelled"));
        let stop = () => {};
        let settled = false;
        const finish = (then: () => void) => {
          if (settled) return;
          settled = true;
          waits.delete(cancel);
          signal?.removeEventListener("abort", onAbort);
          then();
        };
        const cancel = (error: Error) =>
          finish(() => {
            stop();
            reject(error);
          });
        const onAbort = () => cancel(new Error("the wait was cancelled"));
        waits.add(cancel);
        signal?.addEventListener("abort", onAbort, { once: true });
        stop = whenUnread(ctx, id, (count) => finish(() => resolve({ unread: count })));
      });
    },
    read: async (id) => unread(ctx, id),
    ack: (id, through) => ackRounds(ctx, id, through),
    async close() {
      for (const cancel of [...waits]) cancel(new Error("the nitpick server closed"));
      await server.close();
    },
  };
}

function portSettings(
  port: NitpickOptions["port"],
): Pick<Settings, "port"> & { portRange?: { from: number; to: number } } {
  if (port === undefined || port === "auto") return { port: 0 };
  if (typeof port === "number") {
    if (!validPort(port)) throw new Error(`the port ${port} is not a port number`);
    return { port };
  }
  if (!validPort(port.from) || !validPort(port.to) || port.from > port.to) {
    throw new Error(`the port range ${port.from}-${port.to} is not a range of ports`);
  }
  return { port: 0, portRange: port };
}

function validPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

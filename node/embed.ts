// A nitpick server run inside another program, with no daemon and no agent socket. A host starts one
// per page run, with its own state folder, and publishes pages to it. The HTTP routes call the same
// service functions as the command's socket, so a page and its rounds behave the same way.
import { mkdir } from "node:fs/promises";
import { publicUrlOf, type Settings } from "./config.js";
import { MAX_PAGE_BYTES } from "./limits.js";
import { hostNameOf } from "./security.js";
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

// After close() the page server keeps answering this long, so a page can still see what was
// confirmed just before the close. The page's own refresh runs about every ten seconds.
const DRAIN_MS = 1500;

export interface NitpickOptions {
  // The folder for this server's files. One server at a time may use it.
  stateDir: string;
  // A port, the first free port of a range, or any free port. Default: any free port.
  port?: number | "auto" | { from: number; to: number };
  // The address to listen on. Default: 127.0.0.1. Any other address serves pages over plain HTTP,
  // and the page token in each link is then the only protection. Use it on a network you trust.
  host?: string;
  // Host names that requests may carry, besides the loopback names and the link's own host. A port
  // given with a name is ignored.
  allowedHosts?: string[];
  // The address that links use, such as https://notes.example.test. Your own proxy must serve it.
  // Default: the address the server listens on (a wildcard host is reached on loopback).
  publicUrl?: string;
  // The largest page that publish accepts. Default: 5 MiB.
  maxPageBytes?: number;
  // Gives the current HTML of a page, by its source. It is called when the latest version is
  // loaded. Changed HTML becomes a new version; unchanged HTML adds none. A throw, or no answer
  // within 5 seconds, shows the reviewer an error page. The message is shown to the reviewer.
  render?: (source: string) => string | Promise<string>;
}

export interface NitpickServer {
  readonly origin: string; // the address that links are built from, with no path
  // Publishes the page of a source. The first call makes its session; later calls add a version
  // under the same link when the HTML changed.
  publish(source: string, html: string): Promise<Published>;
  // Resolves once a round is unread, at once if one is. Rejects when the signal aborts or close runs.
  wait(id: string, options?: { signal?: AbortSignal }): Promise<{ unread: number }>;
  // Every unread round, as text. Reading does not confirm them. `remaining` is always 0 here.
  read(id: string): Promise<Unread>;
  // Confirms the rounds up to `through`. Confirming what is already confirmed does nothing.
  ack(id: string, through: number): Promise<void>;
  close(): Promise<void>; // ends the waits, keeps answering pages briefly, then stops
}

export async function startNitpick(options: NitpickOptions): Promise<NitpickServer> {
  await mkdir(options.stateDir, { recursive: true, mode: 0o700 });
  const server = await startServer(
    {
      stateDir: options.stateDir,
      socketPath: "",
      publicUrl: options.publicUrl === undefined ? undefined : publicUrlOf(options.publicUrl),
      tailscale: false,
      ...portSettings(options.port),
    },
    {
      host: options.host,
      allowedHosts: (options.allowedHosts ?? []).map(hostNameOf),
      maxPageBytes: options.maxPageBytes ?? MAX_PAGE_BYTES,
      render: options.render,
      socket: false,
    },
  );
  const ctx = server.context;
  const waits = new Set<(error: Error) => void>();
  let closed = false;
  let closing: Promise<void> | undefined;

  const open = (): void => {
    if (closed) throw new Error("the nitpick server is closed");
  };

  return {
    origin: server.origin,
    publish: async (source, html) => {
      open();
      if (source === "") throw new Error("the source must be a name for the page, not empty");
      return publishSource(ctx, source, html);
    },
    wait(id, { signal } = {}) {
      return new Promise((resolve, reject) => {
        open();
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
    read: async (id) => {
      open();
      return unread(ctx, id, { all: true, commands: false });
    },
    ack: async (id, through) => {
      open();
      const { session } = requireSession(ctx, id);
      if (through <= session.ackedThrough) return;
      await ackRounds(ctx, id, through);
    },
    close() {
      closing ??= shutDown();
      return closing;
    },
  };

  // Starts at once: from here no call is accepted and no page can write. Only reads still answer,
  // for the drain. Then the stores already running finish, and no render can store one afterwards,
  // so the folder is released with nothing still writing to it.
  async function shutDown(): Promise<void> {
    closed = true;
    ctx.closing = true;
    for (const cancel of [...waits]) cancel(new Error("the nitpick server closed"));
    await new Promise((resolve) => setTimeout(resolve, DRAIN_MS));
    await ctx.locks.settled();
    await server.close();
  }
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

// The agent side: a private Unix socket that speaks one JSON line per request.
// Browsers cannot reach it. Each connection carries one command and gets one JSON line back.
// `wait` holds its connection open until a round is unread, or until the server stops.
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { chmod, mkdir, rm } from "node:fs/promises";
import { dirname } from "node:path";
import { pendingRounds } from "../core/session.js";
import { ServiceError } from "./errors.js";
import { MAX_SOCKET_LINE_BYTES } from "./limits.js";
import { decodeFiles } from "./publish.js";
import { VERSION } from "./version.js";
import {
  type Context,
  ackRounds,
  agentReply,
  history,
  linkTo,
  listPending,
  publish,
  publishRevision,
  requireSession,
  unread,
} from "./service.js";

export interface AgentSocket {
  close(): Promise<void>;
}

export async function startAgentSocket(path: string, ctx: Context): Promise<AgentSocket> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await chmod(dirname(path), 0o700);
  await clearStale(path);

  const open = new Set<Socket>();
  const server = createServer((socket) => {
    open.add(socket);
    socket.once("close", () => open.delete(socket));
    serveConnection(socket, ctx);
  });
  await listenOn(server, path);
  await chmod(path, 0o600);

  return {
    async close() {
      for (const socket of open) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(path, { force: true });
    },
  };
}

// A socket file left by a crash is removed. A live one means another server is running.
async function clearStale(path: string): Promise<void> {
  const probe = createConnection(path);
  const outcome = await new Promise<"live" | "stale" | "absent">((resolve) => {
    probe.once("connect", () => resolve("live"));
    probe.once("error", (err: NodeJS.ErrnoException) =>
      resolve(err.code === "ECONNREFUSED" ? "stale" : "absent"),
    );
  });
  probe.destroy();
  if (outcome === "live") throw new Error(`another nitpick server is already running`);
  if (outcome === "stale") await rm(path, { force: true });
}

function listenOn(server: Server, path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function serveConnection(socket: Socket, ctx: Context): void {
  let buffer = "";
  let started = false;
  socket.setEncoding("utf8");
  socket.on("error", () => {});
  socket.on("data", (chunk: string) => {
    if (started) return;
    buffer += chunk;
    const end = buffer.indexOf("\n");
    if (end === -1 && buffer.length > MAX_SOCKET_LINE_BYTES) {
      started = true;
      reply(socket, { ok: false, error: "the request is too large" });
      return;
    }
    if (end === -1) return;
    started = true;
    void run(socket, ctx, buffer.slice(0, end));
  });
}

async function run(socket: Socket, ctx: Context, line: string): Promise<void> {
  let request: Record<string, unknown>;
  try {
    const value: unknown = JSON.parse(line);
    if (typeof value !== "object" || value === null) throw new Error();
    request = value as Record<string, unknown>;
  } catch {
    return reply(socket, { ok: false, error: "the request must be one JSON object" });
  }
  try {
    switch (request.cmd) {
      case "open": {
        const html = text(request, "html");
        const files = decodeFiles(request.files);
        return reply(socket, { ok: true, ...(await publish(ctx, html, files)) });
      }
      case "publish": {
        const id = text(request, "id");
        const html = text(request, "html");
        const files = decodeFiles(request.files);
        return reply(socket, { ok: true, ...(await publishRevision(ctx, id, html, files)) });
      }
      case "wait":
        return wait(socket, ctx, text(request, "id"));
      case "read": {
        const result = unread(ctx, text(request, "id"));
        return reply(socket, { ok: true, ...result });
      }
      case "show":
        return reply(socket, { ok: true, ...history(ctx, text(request, "id")) });
      case "reply": {
        const id = text(request, "id");
        const result = await agentReply(ctx, id, {
          thread: text(request, "thread"),
          body: text(request, "body"),
          resolve: request.resolve === true,
          seen: optional(request, "seen"),
        });
        return reply(socket, { ok: true, id, ...result });
      }
      case "ack": {
        const id = text(request, "id");
        const through = request.through;
        if (typeof through !== "number") throw new ServiceError(400, "through must be a number");
        await ackRounds(ctx, id, through);
        return reply(socket, { ok: true, id, through });
      }
      case "pending":
        return reply(socket, { ok: true, sessions: listPending(ctx) });
      case "status":
        return reply(socket, {
          ok: true,
          version: VERSION,
          origin: ctx.origin,
          port: ctx.port,
          publicUrl: ctx.publicUrl ?? null,
          tailscale: ctx.tailscale,
        });
      case "link": {
        const url = linkTo(ctx, text(request, "id"));
        return reply(socket, { ok: true, found: url !== undefined, url: url ?? null });
      }
      case "stop":
        // Stops after the answer is written, so the answer is not cut off by the shutdown.
        socket.end(`${JSON.stringify({ ok: true, version: VERSION })}\n`, () => ctx.stop());
        return;
      default:
        throw new ServiceError(400, `unknown command ${JSON.stringify(request.cmd)}`);
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    reply(socket, { ok: false, error: message });
  }
}

// Answers at once if rounds are unread. Otherwise answers when the next round is sent.
function wait(socket: Socket, ctx: Context, id: string): void {
  const stored = requireSession(ctx, id);
  const title = stored.session.title;
  const unreadNow = () => pendingRounds(stored.session).length;

  if (unreadNow() > 0) {
    return reply(socket, { ok: true, id, title, unread: unreadNow() });
  }
  const stop = ctx.hub.listen(id, () => {
    const count = unreadNow();
    if (count === 0) return;
    stop();
    reply(socket, { ok: true, id, title, unread: count });
  });
  socket.once("close", stop);
}

function text(request: Record<string, unknown>, key: string): string {
  const value = request[key];
  if (typeof value !== "string" || value === "") {
    throw new ServiceError(400, `${key} is required`);
  }
  return value;
}

function optional(request: Record<string, unknown>, key: string): string | undefined {
  const value = request[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value === "") {
    throw new ServiceError(400, `${key} must be text`);
  }
  return value;
}

function reply(socket: Socket, body: unknown): void {
  if (!socket.destroyed) socket.end(`${JSON.stringify(body)}\n`);
}

// Browser routes: the toolbar script, published pages, and Send. Everything is JSON except pages.
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { MAX_ROUND_BODY_BYTES } from "./limits.js";
import { refuse } from "./security.js";
import {
  type Context,
  checkNote,
  pageFor,
  type SendInput,
  sendRound,
  ServiceError,
} from "./service.js";

export const SCRIPT_PATH = "/nitpick.js";
const TOKEN = "[A-Za-z0-9_-]{20,64}";
const BARE_PAGE = new RegExp(`^/s/(${TOKEN})$`);
const PAGE = new RegExp(`^/s/(${TOKEN})/$`);
const ROUNDS = new RegExp(`^/s/(${TOKEN})/rounds$`);

export function createHandler(
  ctx: Context,
  allowed: ReadonlySet<string>,
  script: string,
): RequestListener {
  return (req, res) => {
    handle(req, res, ctx, allowed, script).catch((err: unknown) => fail(res, err));
  };
}

async function handle(
  req: IncomingMessage,
  res: ServerResponse,
  ctx: Context,
  allowed: ReadonlySet<string>,
  script: string,
): Promise<void> {
  const method = req.method ?? "GET";
  const url = new URL(req.url ?? "/", "http://nitpick.invalid");
  const refusal = refuse(req, allowed, method === "POST");
  if (refusal) return json(res, refusal.status, { ok: false, error: refusal.error });

  if (url.pathname === SCRIPT_PATH && (method === "GET" || method === "HEAD")) {
    return send(res, 200, script, "text/javascript; charset=utf-8");
  }
  const bare = BARE_PAGE.exec(url.pathname);
  if (bare && method === "GET") {
    res.writeHead(308, { Location: `/s/${bare[1]}/` });
    res.end();
    return;
  }
  const page = PAGE.exec(url.pathname);
  if (page && method === "GET") {
    const html = await pageFor(ctx, page[1] ?? "", SCRIPT_PATH);
    return send(res, 200, html, "text/html; charset=utf-8", {
      "Content-Security-Policy": "frame-ancestors 'none'",
    });
  }
  const rounds = ROUNDS.exec(url.pathname);
  if (rounds && method === "POST") {
    const input = parseSend(await readBody(req, MAX_ROUND_BODY_BYTES));
    const sent = await sendRound(ctx, rounds[1] ?? "", input);
    return json(res, sent.duplicate ? 200 : 201, {
      ok: true,
      round: sent.round,
      duplicate: sent.duplicate,
    });
  }
  return json(res, 404, { ok: false, error: "not found" });
}

// A body larger than the limit is refused at once; its remaining bytes are not stored.
function readBody(req: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        reject(new ServiceError(413, "the request is too large"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function parseSend(body: string): SendInput {
  let value: unknown;
  try {
    value = JSON.parse(body);
  } catch {
    throw new ServiceError(400, "the body must be JSON");
  }
  const { id, note } = (value ?? {}) as Record<string, unknown>;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
    throw new ServiceError(400, "id must be the round id chosen by the page");
  }
  if (typeof note !== "string" || note.trim() === "") {
    throw new ServiceError(400, "note is required");
  }
  checkNote(note);
  return { id, note };
}

function fail(res: ServerResponse, err: unknown): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  if (err instanceof ServiceError) {
    res.setHeader("Connection", "close");
    return json(res, err.status, { ok: false, error: err.message });
  }
  console.error("nitpick: request failed:", err);
  return json(res, 500, { ok: false, error: "internal error" });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  send(res, status, JSON.stringify(body), "application/json; charset=utf-8");
}

function send(
  res: ServerResponse,
  status: number,
  body: string,
  type: string,
  extra: Record<string, string> = {},
): void {
  res.writeHead(status, {
    "Content-Type": type,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...extra,
  });
  res.end(body);
}

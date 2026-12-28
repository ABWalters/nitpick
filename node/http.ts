// Browser routes. Pages and their files are served from /s/<token>/. The API lives under
// /s/<token>/nitpick/, so a page file can never take one of its paths.
//
//   GET  /nitpick.js                          the toolbar and connect(), as a module
//   GET  /s/<token>/                          the latest revision of the page (rebuilt first, if the
//                                             host has a render hook)
//   GET  /s/<token>/v/<n>/                    revision n of the page
//   GET  /s/<token>/<file>                    a file published with the latest revision
//   GET  /s/<token>/v/<n>/<file>              a file published with revision n
//   GET  /s/<token>/nitpick/session           the session, and whether an agent is waiting, as JSON
//   POST /s/<token>/nitpick/send              one request of a Send: {"rounds": [...], "last": bool},
//                                             stored all or none; only a last request wakes a waiter
//   POST /s/<token>/nitpick/rounds            one round, as JSON
//   POST /s/<token>/nitpick/pictures          one drawing picture, as JSON {"png": base64}
//   GET  /s/<token>/nitpick/pictures/<file>   a saved drawing picture, as PNG
import type { IncomingMessage, RequestListener, ServerResponse } from "node:http";
import { assetPath, contentType } from "./publish.js";
import { MAX_PICTURE_BODY_BYTES, MAX_ROUND_BODY_BYTES, MAX_SEND_BODY_BYTES } from "./limits.js";
import { parsePicture, parseRound, parseSend } from "./wire.js";
import { refuse } from "./security.js";
import { rebuildFailedPage } from "./page.js";
import { rebuildLatest } from "./rebuild.js";
import {
  assetFor,
  type Context,
  pageFor,
  picture,
  requireToken,
  savePicture,
  sendRounds,
  ServiceError,
  sessionFor,
} from "./service.js";

export const SCRIPT_PATH = "/nitpick.js";
const TOKEN = "[A-Za-z0-9_-]{20,64}";
const BARE = new RegExp(`^/s/(${TOKEN})$`);
const LATEST_PAGE = new RegExp(`^/s/(${TOKEN})/$`);
const VERSION_PAGE = new RegExp(`^/s/(${TOKEN})/v/(\\d+)/$`);
const SESSION = new RegExp(`^/s/(${TOKEN})/nitpick/session$`);
const SEND = new RegExp(`^/s/(${TOKEN})/nitpick/send$`);
const ROUNDS = new RegExp(`^/s/(${TOKEN})/nitpick/rounds$`);
const PICTURES = new RegExp(`^/s/(${TOKEN})/nitpick/pictures$`);
const PICTURE = new RegExp(`^/s/(${TOKEN})/nitpick/pictures/([a-f0-9]{64}\\.png)$`);
const FILE = new RegExp(`^/s/(${TOKEN})/(?:v/(\\d+)/)?(.+)$`);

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
  if (method === "POST" && ctx.closing) {
    return json(res, 503, { ok: false, error: "the server is closing; the send was not stored" });
  }

  if (url.pathname === "/favicon.ico") {
    res.writeHead(204);
    res.end();
    return;
  }
  if (url.pathname === SCRIPT_PATH && (method === "GET" || method === "HEAD")) {
    return send(res, 200, script, "text/javascript; charset=utf-8");
  }
  const bare = BARE.exec(url.pathname);
  if (bare && method === "GET") {
    res.writeHead(308, { Location: `/s/${bare[1]}/` });
    res.end();
    return;
  }
  const latest = LATEST_PAGE.exec(url.pathname) ?? VERSION_PAGE.exec(url.pathname);
  if (latest && method === "GET") {
    // A reviewer opening the page is activity. The toolbar's background refresh reads the session
    // instead, and does not count.
    ctx.idle.touch();
    const version = latest[2] === undefined ? undefined : Number(latest[2]);
    if (version === undefined) {
      const stored = requireToken(ctx, latest[1] ?? "");
      try {
        await rebuildLatest(ctx, stored);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(`nitpick: could not rebuild the page: ${message}`);
        return send(res, 500, rebuildFailedPage(message), "text/html; charset=utf-8", {
          "Content-Security-Policy": "frame-ancestors 'none'",
        });
      }
    }
    const html = await pageFor(ctx, latest[1] ?? "", version);
    return send(res, 200, html, "text/html; charset=utf-8", {
      "Content-Security-Policy": "frame-ancestors 'none'",
    });
  }
  const session = SESSION.exec(url.pathname);
  if (session && method === "GET") {
    const found = sessionFor(ctx, session[1] ?? "");
    return json(res, 200, { ok: true, session: found, waiting: ctx.hub.listening(found.id) });
  }
  const sendMatch = SEND.exec(url.pathname);
  if (sendMatch && method === "POST") {
    ctx.idle.touch(); // a Send
    const at = new Date().toISOString();
    const body = parseSend(parseJson(await readBody(req, MAX_SEND_BODY_BYTES)), at);
    const sent = await sendRounds(ctx, sendMatch[1] ?? "", body.send, body.entries, body.last);
    const fresh = sent.rounds.some((round) => !round.duplicate);
    return json(res, fresh ? 201 : 200, {
      ok: true,
      rounds: sent.rounds,
      agentWaiting: sent.agentWaiting,
    });
  }
  const rounds = ROUNDS.exec(url.pathname);
  if (rounds && method === "POST") {
    ctx.idle.touch(); // a Send
    const at = new Date().toISOString();
    const entry = parseRound(parseJson(await readBody(req, MAX_ROUND_BODY_BYTES)), at);
    const [sent] = (await sendRounds(ctx, rounds[1] ?? "", entry.id, [entry], true)).rounds;
    return json(res, sent?.duplicate ? 200 : 201, {
      ok: true,
      round: sent?.round,
      duplicate: sent?.duplicate,
    });
  }
  const pictures = PICTURES.exec(url.pathname);
  if (pictures && method === "POST") {
    ctx.idle.touch(); // a reviewer's drawing is saved; typing alone reaches the server only on a Send
    const bytes = parsePicture(parseJson(await readBody(req, MAX_PICTURE_BODY_BYTES)));
    const file = await savePicture(ctx, pictures[1] ?? "", bytes);
    return json(res, 201, { ok: true, file });
  }
  const pictureGet = PICTURE.exec(url.pathname);
  if (pictureGet && method === "GET") {
    const bytes = await picture(ctx, pictureGet[1] ?? "", pictureGet[2] ?? "");
    if (bytes === null) return json(res, 404, { ok: false, error: "not found" });
    return send(res, 200, bytes, "image/png");
  }
  const file = FILE.exec(url.pathname);
  if (file && method === "GET") {
    return serveFile(ctx, res, file[1] ?? "", file[2], file[3] ?? "");
  }
  return json(res, 404, { ok: false, error: "not found" });
}

async function serveFile(
  ctx: Context,
  res: ServerResponse,
  token: string,
  version: string | undefined,
  encoded: string,
): Promise<void> {
  if (encoded.startsWith("nitpick/")) return json(res, 404, { ok: false, error: "not found" });
  let rel: string | null;
  try {
    rel = assetPath(decodeURIComponent(encoded));
  } catch {
    rel = null;
  }
  const data = rel === null ? null : await assetFor(ctx, token, optionalNumber(version), rel);
  if (data === null) return json(res, 404, { ok: false, error: "not found" });
  return send(res, 200, data, contentType(rel ?? ""));
}

function optionalNumber(value: string | undefined): number | undefined {
  return value === undefined ? undefined : Number(value);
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

function parseJson(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    throw new ServiceError(400, "the body must be JSON");
  }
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
  body: string | Buffer,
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

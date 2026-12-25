// What the server does, with no transport details.
// The HTTP routes and the agent socket both call these functions.
import { randomBytes } from "node:crypto";
import { toMarkdown, type PictureFile } from "../core/markdown.js";
import { ack, accept, latestRevision, pendingRounds, reply, rounds } from "../core/session.js";
import type { RoundEntry } from "../core/session.js";
import type { Round, Session } from "../core/types.js";
import { ServiceError } from "./errors.js";
import type { Hub } from "./hub.js";
import type { IdleTimer } from "./idle.js";
import { MAX_ASSET_BYTES, MAX_ASSET_FILES, MAX_PAGE_BYTES, READ_LIMIT_BYTES } from "./limits.js";
import { injectScript, titleOf } from "./page.js";
import { checkPage, type AssetFile } from "./publish.js";
import type { Store, Stored } from "./store.js";

export { ServiceError } from "./errors.js";

export interface Context {
  store: Store;
  hub: Hub;
  idle: IdleTimer; // the --timeout clock: activity restarts it
  implicit: boolean; // started by a command with no server flags, so a flagged command may replace it

  origin: string; // public origin, with no path
  stop: () => void; // asks the server to shut down, for `nitpick stop`
  port: number; // the loopback port the server listens on
  publicUrl: string | undefined; // the address in links, when one was given
  tailscale: boolean; // whether the server runs tailscale serve for itself
}

export interface Published {
  id: string;
  title: string;
  url: string;
  revision: number;
  warnings: string[];
}

// Stores the page as a new session with revision 1.
export async function publish(ctx: Context, html: string, files: AssetFile[]): Promise<Published> {
  const { warnings } = preparePage(html, files);
  const stored = await ctx.store.create(titleOf(html), html, files, new Date().toISOString());
  return {
    id: stored.session.id,
    title: stored.session.title,
    url: pageUrl(ctx, stored),
    revision: 1,
    warnings,
  };
}

// Stores the page as the next revision of an existing session. The link does not change.
export async function publishRevision(
  ctx: Context,
  id: string,
  html: string,
  files: AssetFile[],
): Promise<Published> {
  const stored = requireSession(ctx, id);
  const { warnings } = preparePage(html, files);
  const revision = await ctx.store.addRevision(stored, html, files, new Date().toISOString());
  return {
    id,
    title: stored.session.title,
    url: pageUrl(ctx, stored),
    revision,
    warnings,
  };
}

function preparePage(html: string, files: AssetFile[]): { warnings: string[] } {
  if (Buffer.byteLength(html) > MAX_PAGE_BYTES) {
    throw new ServiceError(413, "the page is larger than 5 MiB");
  }
  if (files.length > MAX_ASSET_FILES) {
    throw new ServiceError(413, `more than ${MAX_ASSET_FILES} extra files`);
  }
  if (files.reduce((sum, file) => sum + file.data.length, 0) > MAX_ASSET_BYTES) {
    throw new ServiceError(413, "the extra files are larger than 20 MiB in total");
  }
  const check = checkPage(html, files);
  if (check.errors.length > 0) throw new ServiceError(400, check.errors.join("; "));
  return { warnings: check.warnings };
}

export function pageUrl(ctx: Context, stored: Stored): string {
  return `${ctx.origin}${sessionBase(stored)}`;
}

// The link of a session as this server gives it now. Undefined when there is no such session.
export function linkTo(ctx: Context, id: string): string | undefined {
  const stored = ctx.store.byId(id);
  return stored ? pageUrl(ctx, stored) : undefined;
}

export function sessionBase(stored: Stored): string {
  return `/s/${stored.pageToken}/`;
}

// A revision of the page with the toolbar script added. Null version means the latest one.
export async function pageFor(
  ctx: Context,
  token: string,
  version: number | undefined,
): Promise<string> {
  const stored = requireToken(ctx, token);
  const n = version ?? latestRevision(stored.session);
  if (n === undefined || !stored.session.revisions.some((r) => r.n === n)) {
    throw new ServiceError(404, "no such page");
  }
  const html = await ctx.store.revisionHtml(stored, n);
  return injectScript(html, {
    session: stored.session.id,
    revision: n,
    base: sessionBase(stored),
  });
}

// A file that a revision published next to its page. Null when there is none.
export async function assetFor(
  ctx: Context,
  token: string,
  version: number | undefined,
  rel: string,
): Promise<Buffer | null> {
  const stored = requireToken(ctx, token);
  const n = version ?? latestRevision(stored.session);
  if (n === undefined || !stored.session.revisions.some((r) => r.n === n)) return null;
  return ctx.store.revisionFile(stored, n, rel);
}

export function sessionFor(ctx: Context, token: string): Session {
  return requireToken(ctx, token).session;
}

export interface Sent {
  round: number;
  duplicate: boolean;
}

// Stores a drawing's picture. Returns the file name the round must refer to.
export async function savePicture(ctx: Context, token: string, bytes: Buffer): Promise<string> {
  const stored = requireToken(ctx, token);
  return ctx.store.savePicture(stored, bytes);
}

// A saved picture of the session, or null when there is none with that name.
export async function picture(ctx: Context, token: string, file: string): Promise<Buffer | null> {
  const stored = requireToken(ctx, token);
  return ctx.store.readPicture(stored, file);
}

// Stores a Send from the page. A round id already stored changes nothing.
export async function sendRound(ctx: Context, token: string, entry: RoundEntry): Promise<Sent> {
  const stored = requireToken(ctx, token);
  // The pictures are checked first, because that waits on the disk. Nothing below awaits before the
  // commit, so no reply, ack or other round can change the session in between and be overwritten.
  for (const post of entry.posts) {
    if (post.do !== "start" || post.anchor.type !== "drawing") continue;
    const file = post.anchor.picture.file;
    if (!(await ctx.store.hasPicture(stored, file))) {
      throw new ServiceError(400, `the picture ${file} was not saved; save the drawing again`);
    }
  }
  const result = accept(stored.session, entry);
  if (!result.ok) throw new ServiceError(400, result.error);
  const { session, round, duplicate } = result.value;
  if (duplicate) return { round: round.n, duplicate: true };
  await ctx.store.commit(stored, session);
  ctx.hub.notify(session.id);
  return { round: round.n, duplicate: false };
}

export interface AgentReply {
  thread: string;
  body: string;
  resolve: boolean;
  seen?: string;
}

export interface AgentReplied {
  thread: string;
  resolved: boolean;
  refusal?: string;
}

// Stores the agent's reply in a thread. The reply itself is kept even when its resolve is refused.
export async function agentReply(
  ctx: Context,
  id: string,
  input: AgentReply,
): Promise<AgentReplied> {
  const stored = requireSession(ctx, id);
  const result = reply(stored.session, {
    id: randomId(),
    at: new Date().toISOString(),
    ...input,
  });
  if (!result.ok) throw new ServiceError(400, result.error);
  await ctx.store.commit(stored, result.value.session);
  return { thread: input.thread, resolved: result.value.resolved, refusal: result.value.refusal };
}

export interface Unread {
  id: string;
  title: string;
  rounds: Round[];
  remaining: number; // unconfirmed rounds not included because of the size limit
  lastRound: number; // number of the last round in this read, for the ack command
  text: string; // what the agent reads for these rounds
}

// The oldest unconfirmed rounds that fit in one read. Reading does not confirm them.
export function unread(ctx: Context, id: string): Unread {
  const stored = requireSession(ctx, id);
  const pending = pendingRounds(stored.session);
  const picked: Round[] = [];
  let bytes = 0;
  for (const round of pending) {
    const size = Buffer.byteLength(JSON.stringify(round));
    if (picked.length > 0 && bytes + size > READ_LIMIT_BYTES) break;
    picked.push(round);
    bytes += size;
  }
  return {
    id,
    title: stored.session.title,
    rounds: picked,
    remaining: pending.length - picked.length,
    lastRound: picked.at(-1)?.n ?? 0,
    text: toMarkdown(stored.session, picked, pictureFileOf(ctx, stored)),
  };
}

// Every round of the session, confirmed or not, as text. For an agent that has lost its context.
export function history(ctx: Context, id: string): { id: string; title: string; text: string } {
  const stored = requireSession(ctx, id);
  return {
    id,
    title: stored.session.title,
    text: toMarkdown(stored.session, rounds(stored.session), pictureFileOf(ctx, stored)),
  };
}

function pictureFileOf(ctx: Context, stored: Stored): PictureFile {
  return (file) => ctx.store.pictureFile(stored, file);
}

export function unreadCount(ctx: Context, id: string): number {
  return pendingRounds(requireSession(ctx, id).session).length;
}

export async function ackRounds(ctx: Context, id: string, through: number): Promise<void> {
  const stored = requireSession(ctx, id);
  const result = ack(stored.session, through);
  if (!result.ok) throw new ServiceError(400, result.error);
  await ctx.store.commit(stored, result.value);
}

export interface PendingSession {
  id: string;
  title: string;
  unread: number;
}

export function listPending(ctx: Context): PendingSession[] {
  return ctx.store
    .all()
    .map((stored) => ({
      id: stored.session.id,
      title: stored.session.title,
      unread: pendingRounds(stored.session).length,
    }))
    .filter((s) => s.unread > 0);
}

export function requireSession(ctx: Context, id: string): Stored {
  const stored = ctx.store.byId(id);
  if (!stored) throw new ServiceError(404, `there is no session ${id}`);
  return stored;
}

function requireToken(ctx: Context, token: string): Stored {
  const stored = ctx.store.byToken(token);
  if (!stored) throw new ServiceError(404, "no such page");
  return stored;
}

function randomId(): string {
  return randomBytes(8).toString("hex");
}

// What the server does, with no transport details.
// The HTTP routes and the agent socket both call these functions.
import { accept, ack, latestRevision, pendingRounds } from "../core/session.js";
import type { Round } from "../core/types.js";
import type { Hub } from "./hub.js";
import { injectScript, titleOf } from "./page.js";
import { MAX_NOTE_CHARS, MAX_PAGE_BYTES, READ_LIMIT_BYTES } from "./limits.js";
import type { Store, Stored } from "./store.js";

// An error with the HTTP status a route should use for it.
export class ServiceError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface Context {
  store: Store;
  hub: Hub;
  origin: string; // public origin, with no path
}

export interface Published {
  id: string;
  title: string;
  url: string;
}

export async function publish(ctx: Context, html: string): Promise<Published> {
  if (Buffer.byteLength(html) > MAX_PAGE_BYTES) {
    throw new ServiceError(413, "the page is larger than 5 MiB");
  }
  const stored = await ctx.store.create(titleOf(html), html, new Date().toISOString());
  return { id: stored.session.id, title: stored.session.title, url: pageUrl(ctx, stored) };
}

export function pageUrl(ctx: Context, stored: Stored): string {
  return `${ctx.origin}/s/${stored.pageToken}/`;
}

// The current revision of a page, with the toolbar script added.
export async function pageFor(ctx: Context, token: string, scriptSrc: string): Promise<string> {
  const stored = ctx.store.byToken(token);
  const n = stored && latestRevision(stored.session);
  if (!stored || n === undefined) throw new ServiceError(404, "no such page");
  return injectScript(await ctx.store.revisionHtml(stored, n), scriptSrc);
}

export interface SendInput {
  id: string;
  note: string;
}

export interface Sent {
  round: number;
  duplicate: boolean;
}

export async function sendRound(ctx: Context, token: string, input: SendInput): Promise<Sent> {
  const stored = ctx.store.byToken(token);
  if (!stored) throw new ServiceError(404, "no such page");
  const revision = latestRevision(stored.session);
  if (revision === undefined) throw new ServiceError(404, "the page has no revision");
  const result = accept(stored.session, {
    type: "round",
    id: input.id,
    revision,
    at: new Date().toISOString(),
    note: input.note,
    posts: [],
    answers: [],
  });
  if (!result.ok) throw new ServiceError(400, result.error);
  const { session, round, duplicate } = result.value;
  if (duplicate) return { round: round.n, duplicate: true };
  await ctx.store.commit(stored, session);
  ctx.hub.notify(session.id);
  return { round: round.n, duplicate: false };
}

export interface Unread {
  id: string;
  title: string;
  rounds: Round[];
  remaining: number; // unconfirmed rounds not included because of the size limit
}

// The oldest unconfirmed rounds that fit in one read. Reading does not confirm them.
export function unread(ctx: Context, id: string): Unread {
  const stored = requireSession(ctx, id);
  const pending = pendingRounds(stored.session);
  const picked: Round[] = [];
  let bytes = 0;
  for (const round of pending) {
    const size = Buffer.byteLength(round.note ?? "");
    if (picked.length > 0 && bytes + size > READ_LIMIT_BYTES) break;
    picked.push(round);
    bytes += size;
  }
  return {
    id,
    title: stored.session.title,
    rounds: picked,
    remaining: pending.length - picked.length,
  };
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

export function checkNote(note: string): void {
  if (note.length > MAX_NOTE_CHARS) {
    throw new ServiceError(400, `the note is longer than ${MAX_NOTE_CHARS} characters`);
  }
}

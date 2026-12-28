// What the server does, with no transport details.
// The HTTP routes and the agent socket both call these functions.
import { randomBytes } from "node:crypto";
import { toMarkdown, type PictureFile } from "../core/markdown.js";
import {
  ack,
  accept,
  latestRevision,
  pendingRounds,
  reply,
  rounds,
  type Replied,
} from "../core/session.js";
import type { RoundEntry } from "../core/session.js";
import type { Round, Session } from "../core/types.js";
import { ServiceError } from "./errors.js";
import type { Hub } from "./hub.js";
import type { IdleTimer } from "./idle.js";
import { KeyedLock } from "./keyed-lock.js";
import { MAX_PENDING_BYTES, MAX_PENDING_ROUNDS, STAGED_TTL_MS } from "../core/limits.js";
import { MAX_ASSET_BYTES, MAX_ASSET_FILES, READ_LIMIT_BYTES } from "./limits.js";
import { injectScript, titleOf } from "./page.js";
import { checkPage, mebibytes, type AssetFile, type OutsideLinks } from "./publish.js";
import { sha256, type Store, type Stored } from "./store.js";

export { ServiceError } from "./errors.js";

export interface Context {
  store: Store;
  hub: Hub;
  idle: IdleTimer; // the --timeout clock: activity restarts it
  implicit: boolean; // started by a command with no server flags, so a flagged command may replace it
  closing: boolean; // a host's close() has started: POST requests are refused, reads still answer

  origin: string; // public origin, with no path
  stop: () => void; // asks the server to shut down, for `nitpick stop`
  port: number; // the loopback port the server listens on
  publicUrl: string | undefined; // the address in links, when one was given
  tailscale: boolean; // whether the server runs tailscale serve for itself
  maxPageBytes: number; // the largest page a publish accepts
  outsideLinks: OutsideLinks; // a link out of the page's folder: refused, or only a warning
  // Told the warnings of each page version the server has checked, whenever it stores or finds one.
  onWarnings: ((id: string, warnings: string[]) => void) | undefined;
  render: RenderHook | undefined; // rebuilds a page by its source when its latest version is loaded
  locks: KeyedLock; // one job at a time per source and per session: publishes, versions, rebuilds
}

// The HTML of a page, from the host that published it. It is asked for when the latest version is
// loaded. It may throw; the reviewer then sees an error page.
// Gives the current HTML of a session, or undefined when the page keeps its stored version.
export type RenderHook = (id: string) => string | undefined | Promise<string | undefined>;

export interface Published {
  id: string;
  title: string;
  url: string;
  revision: number;
  warnings: string[];
}

// Stores the page as a new session with revision 1.
export async function publish(
  ctx: Context,
  html: string,
  files: AssetFile[],
  source?: string,
): Promise<Published> {
  const { warnings } = preparePage(ctx, html, files);
  const stored = await ctx.store.create(
    titleOf(html),
    html,
    files,
    new Date().toISOString(),
    source,
  );
  ctx.onWarnings?.(stored.session.id, warnings);
  return {
    id: stored.session.id,
    title: stored.session.title,
    url: pageUrl(ctx, stored),
    revision: 1,
    warnings,
  };
}

// Publishes the page of a source: the first time it makes a session. After that a changed page is a
// new revision under the same link, and an unchanged page is not stored again. Publishes of one
// source run one at a time, so two first calls cannot make two sessions.
export function publishSource(ctx: Context, source: string, html: string): Promise<Published> {
  return ctx.locks.run(`source:${source}`, async () => {
    const known = ctx.store.bySource(source);
    if (!known) return publish(ctx, html, [], source);
    if (sha256Of(known) === sha256(html)) {
      const { warnings } = preparePage(ctx, html, []);
      ctx.onWarnings?.(known.session.id, warnings);
      return { ...pageInfo(ctx, known), warnings };
    }
    return publishRevision(ctx, known.session.id, html, []);
  });
}

function sha256Of(stored: Stored): string | undefined {
  return stored.session.revisions.at(-1)?.sha256;
}

function pageInfo(ctx: Context, stored: Stored): Omit<Published, "warnings"> {
  return {
    id: stored.session.id,
    title: stored.session.title,
    url: pageUrl(ctx, stored),
    revision: stored.session.revisions.at(-1)?.n ?? 0,
  };
}

// Stores the page as the next revision of an existing session. The link does not change.
export function publishRevision(
  ctx: Context,
  id: string,
  html: string,
  files: AssetFile[],
): Promise<Published> {
  return ctx.locks.run(`session:${id}`, async () => {
    const stored = requireSession(ctx, id);
    const { warnings } = preparePage(ctx, html, files);
    const revision = await ctx.store.addRevision(stored, html, files, new Date().toISOString());
    ctx.onWarnings?.(id, warnings);
    return { ...pageInfo(ctx, stored), revision, warnings };
  });
}

// The revision a rebuild stores, when the HTML differs from the latest revision. Runs under the
// session's lock, so the comparison and the store cannot interleave with another version. `basis`
// is the latest revision number when the render began: if another version was added since, the
// render is out of date and is not stored over it.
export function versionIfChanged(
  ctx: Context,
  id: string,
  html: string,
  basis: number | undefined,
): Promise<{ stored: boolean }> {
  return ctx.locks.run(`session:${id}`, async () => {
    // A render that ends after close() began is dropped: the folder may already belong to another
    // server, so nothing may be written to it.
    if (ctx.closing) return { stored: false };
    const stored = requireSession(ctx, id);
    if (latestRevision(stored.session) !== basis) return { stored: false };
    const { warnings } = preparePage(ctx, html, []);
    if (sha256Of(stored) === sha256(html)) {
      ctx.onWarnings?.(id, warnings);
      return { stored: false };
    }
    // Only a stored revision may change the warnings: a failed write leaves the old ones in place.
    await ctx.store.addRevision(stored, html, [], new Date().toISOString());
    ctx.onWarnings?.(id, warnings);
    return { stored: true };
  });
}

function preparePage(ctx: Context, html: string, files: AssetFile[]): { warnings: string[] } {
  if (Buffer.byteLength(html) > ctx.maxPageBytes) {
    throw new ServiceError(413, `the page is larger than ${mebibytes(ctx.maxPageBytes)}`);
  }
  if (files.length > MAX_ASSET_FILES) {
    throw new ServiceError(413, `more than ${MAX_ASSET_FILES} extra files`);
  }
  if (files.reduce((sum, file) => sum + file.data.length, 0) > MAX_ASSET_BYTES) {
    throw new ServiceError(413, "the extra files are larger than 20 MiB in total");
  }
  const check = checkPage(html, files, ctx.maxPageBytes, ctx.outsideLinks);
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

export interface SentRounds {
  rounds: Sent[]; // one per round of the Send, in order
  agentWaiting: boolean; // an agent was blocked in `wait` on the session when the Send arrived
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

// Stores one Send from the page: its rounds, in order, all or none. A round id already stored changes
// nothing. The waiters are woken once, after the last round is stored, so no agent reads half a Send.
// Stores one request of a Send from the page. The rounds of a Send that is not complete wait in the
// session's staged list, outside the log, so no agent can read or confirm part of a Send. The last
// request moves the whole Send into the log, numbering its rounds then, and wakes a waiting agent.
// A round id already stored or staged changes nothing, so a retried request is safe.
export async function sendRounds(
  ctx: Context,
  token: string,
  send: string,
  entries: RoundEntry[],
  last: boolean,
): Promise<SentRounds> {
  const id = requireToken(ctx, token).session.id;
  return ctx.locks.run(`session:${id}`, async () => {
    const stored = requireSession(ctx, id);
    // The pictures are checked first, because that waits on the disk.
    for (const entry of entries) {
      for (const post of entry.posts) {
        if (post.do !== "start" || post.anchor.type !== "drawing") continue;
        const file = post.anchor.picture.file;
        if (!(await ctx.store.hasPicture(stored, file))) {
          throw new ServiceError(400, `the picture ${file} was not saved; save the drawing again`);
        }
      }
    }
    const agentWaiting = ctx.hub.listening(id);
    const outcome: { plan?: SendPlan } = {};
    await ctx.store.update(stored, (current) => {
      outcome.plan = planSend(current, send, entries, last, Date.now());
      return outcome.plan.next;
    });
    const plan = outcome.plan;
    if (plan === undefined) throw new ServiceError(500, "the Send was not planned");
    if (plan.refusal !== undefined) throw plan.refusal;
    // Woken even when every round was a duplicate: an earlier request may have stored its rounds
    // with its answer lost, and this retry is the one that completes the Send.
    if (last) ctx.hub.notify(id);
    return { rounds: plan.sent, agentWaiting };
  });
}

interface SendPlan {
  next: Session; // the state to store; the same object as the current one when nothing changes
  sent: Sent[]; // one per round of this request
  fresh: RoundEntry[]; // this request's rounds that are new
  refusal?: ServiceError; // set when the Send is refused; its staged rounds are then dropped
}

// Works out what one request of a Send does to the session as it is now. It is pure: the store
// writes the result.
function planSend(
  current: Session,
  send: string,
  entries: RoundEntry[],
  last: boolean,
  now: number,
): SendPlan {
  const before = current.staged ?? [];
  const others = before.filter((s) => s.send !== send && now - Date.parse(s.at) < STAGED_TTL_MS);
  const mine = before.find((s) => s.send === send);
  const earlier = mine?.rounds ?? [];
  // The staged list changes when this Send is replaced or completed, or when another one expired.
  const changed = others.length !== before.length;
  const committed: Session = { ...current, staged: undefined };
  const dropped = (refusal: ServiceError): SendPlan => ({
    next: changed ? { ...committed, staged: others.length > 0 ? others : undefined } : current,
    sent: [],
    fresh: [],
    refusal,
  });

  // Replays this Send's earlier requests, then this one, so each round is checked in order.
  let chained = committed;
  const sent: Sent[] = [];
  const fresh: RoundEntry[] = [];
  for (const [index, entry] of [...earlier, ...entries].entries()) {
    const result = accept(chained, entry);
    if (!result.ok) return dropped(new ServiceError(400, result.error));
    chained = result.value.session;
    if (index < earlier.length) continue;
    sent.push({ round: result.value.round.n, duplicate: result.value.duplicate });
    if (!result.value.duplicate) fresh.push(entry);
  }

  // Bounds are checked at admission: a Send that would exceed them is refused, never cut short.
  const held = [...pendingRounds(chained), ...others.flatMap((s) => s.rounds)];
  const bytes = held.reduce((sum, round) => sum + Buffer.byteLength(JSON.stringify(round)), 0);
  if (held.length > MAX_PENDING_ROUNDS || bytes > MAX_PENDING_BYTES) {
    return dropped(
      new ServiceError(
        413,
        "this page has too much feedback waiting for the agent; the agent must confirm some first",
      ),
    );
  }

  if (last) {
    const write = mine !== undefined || fresh.length > 0 || changed;
    const staged = others.length > 0 ? others : undefined;
    return { next: write ? { ...chained, staged } : current, sent, fresh };
  }
  if (fresh.length > 0 || changed) {
    const rounds = [...earlier, ...fresh];
    const group =
      rounds.length > 0 ? [{ send, at: mine?.at ?? new Date(now).toISOString(), rounds }] : [];
    // The numbers in this response are provisional: they are final only on the last request.
    return { next: { ...committed, staged: [...others, ...group] }, sent, fresh };
  }
  return { next: current, sent, fresh };
}

// The unconfirmed rounds an agent may read now: committed ones only, oldest first, all of them.
export interface FeedbackSnapshot {
  rounds: Round[];
  lastRound: number; // the number of the newest round in it
  text: string; // the rounds as text, without the reply commands
}

export function feedbackOf(ctx: Context, id: string): FeedbackSnapshot | undefined {
  const stored = requireSession(ctx, id);
  const pending = pendingRounds(stored.session);
  if (pending.length === 0) return undefined;
  return {
    rounds: pending,
    lastRound: pending[pending.length - 1]?.n ?? 0,
    text: toMarkdown(stored.session, pending, pictureFileOf(ctx, stored), false),
  };
}

// Confirms the rounds up to `through`. Runs under the session's lock: concurrent acks queue, and each
// resolves only once its result is stored. Confirming what is already confirmed changes nothing.
export function ackFeedback(ctx: Context, id: string, through: number): Promise<void> {
  return ctx.locks.run(`session:${id}`, async () => {
    const stored = requireSession(ctx, id);
    await ctx.store.update(stored, (current) => {
      if (through <= current.ackedThrough) return current;
      const result = ack(current, through);
      if (!result.ok) throw new ServiceError(400, result.error);
      return result.value;
    });
  });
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
  const outcome: { replied?: Replied } = {};
  await ctx.store.update(stored, (current) => {
    const result = reply(current, { id: randomId(), at: new Date().toISOString(), ...input });
    if (!result.ok) throw new ServiceError(400, result.error);
    outcome.replied = result.value;
    return result.value.session;
  });
  const replied = outcome.replied;
  if (replied === undefined) throw new ServiceError(500, "the reply was not stored");
  return { thread: input.thread, resolved: replied.resolved, refusal: replied.refusal };
}

export interface Unread {
  id: string;
  title: string;
  rounds: Round[];
  remaining: number; // unconfirmed rounds not included because of the size limit
  lastRound: number; // number of the last round in this read, for the ack command
  text: string; // what the agent reads for these rounds
}

export interface ReadOptions {
  // The embedded server returns every unread round: its caller has no `remaining` loop. The command
  // returns the oldest rounds that fit in one read.
  all?: boolean;
  // The command names its own `nitpick reply` lines. Without them, the text has no such lines.
  commands?: boolean;
}

// The oldest unconfirmed rounds (all of them with `all`). Reading does not confirm them.
export function unread(ctx: Context, id: string, options: ReadOptions = {}): Unread {
  const stored = requireSession(ctx, id);
  const pending = pendingRounds(stored.session);
  const picked: Round[] = [];
  let bytes = 0;
  for (const round of pending) {
    const size = Buffer.byteLength(JSON.stringify(round));
    if (!options.all && picked.length > 0 && bytes + size > READ_LIMIT_BYTES) break;
    picked.push(round);
    bytes += size;
  }
  return {
    id,
    title: stored.session.title,
    rounds: picked,
    remaining: pending.length - picked.length,
    lastRound: picked.at(-1)?.n ?? 0,
    text: toMarkdown(stored.session, picked, pictureFileOf(ctx, stored), options.commands ?? true),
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

export function ackRounds(ctx: Context, id: string, through: number): Promise<void> {
  return ctx.locks.run(`session:${id}`, async () => {
    const stored = requireSession(ctx, id);
    await ctx.store.update(stored, (current) => {
      const result = ack(current, through);
      if (!result.ok) throw new ServiceError(400, result.error);
      return result.value;
    });
  });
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

// Calls fn once, when the session has unread rounds: at once if it has some, else at the next
// Send. Returns a function that stops waiting. A blocked wait is what the page shows as "an agent
// is waiting", so every waiter goes through here.
export function whenUnread(
  ctx: Context,
  id: string,
  fn: (unread: number, title: string) => void,
): () => void {
  const stored = requireSession(ctx, id);
  let done = false;
  let off = () => {};
  const check = () => {
    if (done) return;
    const unread = pendingRounds(stored.session).length;
    if (unread === 0) return;
    done = true;
    off();
    fn(unread, stored.session.title);
  };
  off = ctx.hub.listen(id, check);
  check();
  return () => {
    done = true;
    off();
  };
}

export function requireToken(ctx: Context, token: string): Stored {
  const stored = ctx.store.byToken(token);
  if (!stored) throw new ServiceError(404, "no such page");
  return stored;
}

function randomId(): string {
  return randomBytes(8).toString("hex");
}

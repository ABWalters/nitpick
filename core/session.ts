// Pure rules for a session. Each function returns a new session and never changes its input.
import { drawingProblem } from "./drawing.js";
import { threadsOf } from "./threads.js";
import type { Anchor, Answer, Post, Reply, Report, Round, Session } from "./types.js";

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

export const MAX_BODY_CHARS = 10_000;
export const MAX_REPORT_BYTES = 256 * 1024; // the report as JSON, text and data together
const KINDS = ["question", "change", "note"];

// Why a report cannot be kept, or null. The browser checks with this before it sends, and the
// server checks again on every round.
export function reportProblem(report: Report): string | null {
  if (typeof report.text !== "string") return "the report text must be text";
  let size: number;
  try {
    size = utf8Length(JSON.stringify(report));
  } catch {
    return "the report data must be JSON";
  }
  if (size > MAX_REPORT_BYTES) return `the report is larger than ${MAX_REPORT_BYTES / 1024} KiB`;
  return null;
}

// The UTF-8 length of a string, counted by hand: core has no byte encoder of its own.
function utf8Length(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
  }
  return bytes;
}

// What the browser sends for one Send. The server adds the round number.
export type RoundEntry = Omit<Round, "n">;

export interface Accepted {
  session: Session;
  round: Round;
  duplicate: boolean;
}

// Adds a round. A round id already in the log returns the stored round and changes nothing,
// so a retried Send is never stored twice.
export function accept(session: Session, entry: RoundEntry): Result<Accepted> {
  const seen = session.log.find((e): e is Round => e.type === "round" && e.id === entry.id);
  if (seen) return { ok: true, value: { session, round: seen, duplicate: true } };
  if (!session.revisions.some((r) => r.n === entry.revision)) {
    return { ok: false, error: `this session has no revision ${entry.revision}` };
  }
  const problem = checkRound(session, entry);
  if (problem) return { ok: false, error: problem };
  const round: Round = { ...entry, n: rounds(session).length + 1 };
  const next = { ...session, log: [...session.log, round] };
  return { ok: true, value: { session: next, round, duplicate: false } };
}

export interface ReplyRequest {
  id: string;
  at: string;
  thread: string;
  body: string;
  resolve: boolean;
  seen?: string; // the last reviewer post the agent read; defaults to the latest one
}

export interface Replied {
  session: Session;
  reply: Reply;
  resolved: boolean;
  refusal?: string; // why a requested resolve did not happen
}

// Stores the agent's reply. A resolve is refused, but the reply is kept, when the reviewer wrote
// again after the post the agent read. The agent then sees the new post in its next read.
export function reply(session: Session, request: ReplyRequest): Result<Replied> {
  const thread = threadsOf(session).find((t) => t.id === request.thread);
  if (!thread) return { ok: false, error: `there is no thread ${request.thread} in this session` };
  const body = request.body.trim();
  const bodyProblem = bodyError(body);
  if (bodyProblem) return { ok: false, error: bodyProblem };

  // A resolve must name the post the agent read. Without it, the check against the newest post
  // could not tell a stale resolve from a fresh one.
  if (request.resolve && request.seen === undefined) {
    return {
      ok: false,
      error: "resolve needs seen: pass the --seen value that nitpick read printed",
    };
  }
  const seen = request.seen ?? thread.latestPost;
  const known = thread.messages.some((m) => m.from === "you" && m.id === seen);
  if (!known) return { ok: false, error: `${seen} is not a post in thread ${thread.id}` };

  const stale = seen !== thread.latestPost;
  const resolved = request.resolve && !stale;
  const refusal =
    request.resolve && stale
      ? "not resolved: the reviewer wrote again after the post you read. Run nitpick read to see it."
      : undefined;
  const entry: Reply = {
    type: "reply",
    id: request.id,
    at: request.at,
    thread: thread.id,
    body,
    resolve: resolved,
    seen,
  };
  const next = { ...session, log: [...session.log, entry] };
  return { ok: true, value: { session: next, reply: entry, resolved, refusal } };
}

// Confirms every round up to `through`. The confirmed number only moves forward.
export function ack(session: Session, through: number): Result<Session> {
  const last = rounds(session).length;
  if (!Number.isInteger(through) || through < 0) {
    return { ok: false, error: "through must be a round number" };
  }
  if (through < session.ackedThrough) {
    return { ok: false, error: `rounds up to ${session.ackedThrough} are already confirmed` };
  }
  if (through > last) {
    return { ok: false, error: `there is no round ${through}; the last round is ${last}` };
  }
  return { ok: true, value: { ...session, ackedThrough: through } };
}

export function rounds(session: Session): Round[] {
  return session.log.filter((e): e is Round => e.type === "round");
}

// Rounds the agent has not confirmed yet, oldest first.
export function pendingRounds(session: Session): Round[] {
  return rounds(session).filter((r) => r.n > session.ackedThrough);
}

export function latestRevision(session: Session): number | undefined {
  return session.revisions.at(-1)?.n;
}

function bodyError(body: string): string | null {
  if (body.trim() === "") return "the comment is empty";
  if (body.length > MAX_BODY_CHARS)
    return `the comment is longer than ${MAX_BODY_CHARS} characters`;
  return null;
}

// Checks the posts and answers of a round against the thread state so far.
function checkRound(session: Session, entry: RoundEntry): string | null {
  if (entry.posts.length + entry.answers.length === 0 && entry.report === undefined) {
    return "the round has no comments, answers or report";
  }
  if (entry.report !== undefined) {
    const problem = reportProblem(entry.report);
    if (problem) return problem;
  }
  const threads = new Set(threadsOf(session).map((t) => t.id));
  const postIds = new Set(rounds(session).flatMap((r) => r.posts.map((p) => p.id)));
  for (const post of entry.posts) {
    const problem = checkPost(post, threads, postIds);
    if (problem) return problem;
    postIds.add(post.id);
  }
  for (const answer of entry.answers) {
    const problem = checkAnswer(answer);
    if (problem) return problem;
  }
  return null;
}

function checkPost(post: Post, threads: Set<string>, postIds: Set<string>): string | null {
  if (postIds.has(post.id)) return `the post ${post.id} was already sent`;
  if (post.do === "start") {
    if (threads.has(post.thread)) return `the thread ${post.thread} already exists`;
    if (!KINDS.includes(post.kind)) return `unknown kind ${JSON.stringify(post.kind)}`;
    const anchorProblem = checkAnchor(post.anchor);
    if (anchorProblem) return anchorProblem;
    const body = bodyError(post.body);
    if (body) return body;
    threads.add(post.thread);
    return null;
  }
  if (!threads.has(post.thread)) return `there is no thread ${post.thread}`;
  if (post.do === "add") return bodyError(post.body);
  return null;
}

function checkAnchor(anchor: Anchor): string | null {
  switch (anchor.type) {
    case "page":
      return null;
    case "element":
      return anchor.on.locator.value === "" ? "the element has no locator" : null;
    case "text":
      if (anchor.exact === "") return "the selected text is empty";
      if (anchor.exact.length > 10_000) return "the selected text is longer than 10,000 characters";
      return null;
    case "drawing":
      return drawingProblem(anchor);
    default:
      return `this version cannot take a ${anchor.type} target`;
  }
}

function checkAnswer(answer: Answer): string | null {
  if (answer.ask.trim() === "") return "an answer has no question name";
  const offered = new Set(answer.offered.map((o) => o.value));
  for (const option of answer.chosen) {
    if (!offered.has(option.value)) {
      return `the answer to ${answer.ask} chose an option that was not offered`;
    }
  }
  if (answer.text !== undefined && answer.text.length > MAX_BODY_CHARS) {
    return `the answer to ${answer.ask} is too long`;
  }
  return null;
}

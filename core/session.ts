// Pure rules for a session. Each function returns a new session and never changes its input.
import type { Round, Session } from "./types.js";

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

// What the browser sends for one Send. The server adds the round number.
export type RoundEntry = Omit<Round, "n">;

// Entries the server accepts. Replies from the agent join this union in a later step.
export type Entry = RoundEntry;

export interface Accepted {
  session: Session;
  round: Round;
  duplicate: boolean;
}

// Adds a round. A round id already in the log returns the stored round and changes nothing,
// so a retried Send is never stored twice.
export function accept(session: Session, entry: Entry): Result<Accepted> {
  const seen = session.log.find((e): e is Round => e.type === "round" && e.id === entry.id);
  if (seen) return { ok: true, value: { session, round: seen, duplicate: true } };
  if (!session.revisions.some((r) => r.n === entry.revision)) {
    return { ok: false, error: `this session has no revision ${entry.revision}` };
  }
  const round: Round = { ...entry, n: rounds(session).length + 1 };
  const next = { ...session, log: [...session.log, round] };
  return { ok: true, value: { session: next, round, duplicate: false } };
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

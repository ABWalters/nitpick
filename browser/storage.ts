// Unsent work is kept in localStorage, one entry per session, so it survives a reload or a closed
// tab on the same device, and every tab of the page shares it. Each item keeps the revision it was
// written on. Nothing here is sent anywhere.
import type { Answer, Post, Report } from "../core/types.js";

// A round taken from the drafts. A retry sends the same id, so the server stores it once.
export interface Outbox {
  id: string;
  revision: number;
  posts: Post[];
  answers: Answer[];
  report?: Report; // what the page sent with this Send; kept until the round is confirmed
}

export interface Queued {
  revision: number;
  post: Post; // a comment, reply or resolve that has not been sent yet
}

// The current answer to a question, with the revision it was given on.
export interface Saved extends Answer {
  revision: number;
}

export interface Local {
  posts: Queued[];
  answers: Record<string, Saved>; // the current answer of each question, by name
  sent: Record<string, string>; // per question: the answer key the server last received
  outbox: Outbox[]; // rounds taken from the drafts and not yet confirmed, oldest first
  report?: Report; // the report the next Send carries; it replaces an earlier one not sent yet
  sendId?: string; // names the Send the outbox belongs to, on every request; kept until it is confirmed
}

export function storageKey(session: string): string {
  return `nitpick:${session}`;
}

export function loadLocal(key: string): Local {
  const empty: Local = { posts: [], answers: {}, sent: {}, outbox: [] };
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return empty;
    const value = JSON.parse(raw) as Partial<Local>;
    return {
      posts: Array.isArray(value.posts) ? value.posts : [],
      answers: value.answers ?? {},
      sent: value.sent ?? {},
      outbox: Array.isArray(value.outbox) ? value.outbox : [],
      ...(value.report === undefined ? {} : { report: value.report }),
      ...(typeof value.sendId === "string" ? { sendId: value.sendId } : {}),
    };
  } catch {
    return empty;
  }
}

// Storage can be full or disabled. Returns false when the save did not happen; the caller then keeps
// its own copy as the only one, and tells the reviewer.
export function saveLocal(key: string, local: Local): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(local));
    return true;
  } catch {
    return false;
  }
}

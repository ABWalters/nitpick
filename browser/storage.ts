// Unsent work is kept in localStorage, one entry per session and revision, so it survives a
// reload or a closed tab on the same device. Nothing here is sent anywhere.
import type { Answer, Post } from "../core/types.js";

export interface Outbox {
  id: string; // the round id; a retry sends the same id, so the server stores it once
  posts: Post[];
  answers: Answer[];
}

export interface Local {
  posts: Post[]; // unsent comments, replies and resolves
  answers: Record<string, { chosen: string[]; text?: string }>; // current answer of each question
  sent: Record<string, string>; // per question: the answer key that the server last received
  outbox?: Outbox; // a round being sent, until the server confirms it
}

export function storageKey(session: string, revision: number): string {
  return `nitpick:${session}:${revision}`;
}

export function loadLocal(key: string): Local {
  const empty: Local = { posts: [], answers: {}, sent: {} };
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return empty;
    const value = JSON.parse(raw) as Partial<Local>;
    return {
      posts: Array.isArray(value.posts) ? value.posts : [],
      answers: value.answers ?? {},
      sent: value.sent ?? {},
      ...(value.outbox ? { outbox: value.outbox } : {}),
    };
  } catch {
    return empty;
  }
}

// Storage can be full or disabled. The page then keeps working, but unsent work is lost on reload.
export function saveLocal(key: string, local: Local): void {
  try {
    localStorage.setItem(key, JSON.stringify(local));
  } catch {
    // ignored on purpose: see the comment above
  }
}

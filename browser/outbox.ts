// Splits unsent comments and answers into rounds the server accepts. A round is closed before it
// would grow past SPLIT_BYTES, so a long session with several drawings is sent in several rounds.
// Pure, so the rule can be tested without a browser.
import type { Answer, Post } from "../core/types.js";
import type { Outbox } from "./storage.js";

// Below the server's limit for one round (MAX_ROUND_BODY_BYTES in node/limits.ts), with room for the
// round's own fields. A single drawing is at most 256 KiB, so every item fits in a round on its own.
export const SPLIT_BYTES = 512 * 1024;

export function splitIntoRounds(
  revision: number,
  posts: Post[],
  answers: Answer[],
  newId: () => string,
): Outbox[] {
  const rounds: Outbox[] = [];
  let current: Outbox | null = null;
  let size = 0;
  const add = (item: Post | Answer, kind: "posts" | "answers") => {
    const bytes = encodedSize(item);
    if (!current || (size + bytes > SPLIT_BYTES && size > 0)) {
      current = { id: newId(), revision, posts: [], answers: [] };
      rounds.push(current);
      size = 0;
    }
    if (kind === "posts") current.posts.push(item as Post);
    else current.answers.push(item as Answer);
    size += bytes;
  };
  for (const post of posts) add(post, "posts");
  for (const answer of answers) add(answer, "answers");
  return rounds;
}

function encodedSize(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

// Checks what the browser sends with Send. Anything the schema does not describe is dropped or refused.
import * as z from "zod/mini";
import { MAX_BODY_CHARS } from "../core/session.js";
import type { RoundEntry } from "../core/session.js";
import { ServiceError } from "./errors.js";

const text = (max: number) => z.string().check(z.maxLength(max));
const id = z.string().check(z.regex(/^[A-Za-z0-9_-]{8,64}$/));

const option = z.object({ value: text(200), label: text(500) });

const ref = z.object({
  locator: z.object({ kind: z.enum(["authored", "selector"]), value: text(2048) }),
  label: text(200),
});

const anchor = z.union([
  z.object({ type: z.literal("page") }),
  z.object({ type: z.literal("element"), on: ref }),
  z.object({
    type: z.literal("text"),
    exact: text(10_000),
    prefix: text(64),
    suffix: text(64),
  }),
]);

const post = z.union([
  z.object({
    do: z.literal("start"),
    id,
    thread: id,
    kind: z.enum(["question", "change", "note"]),
    anchor,
    body: text(MAX_BODY_CHARS),
  }),
  z.object({ do: z.literal("add"), id, thread: id, body: text(MAX_BODY_CHARS) }),
  z.object({ do: z.literal("resolve"), id, thread: id }),
]);

const answer = z.object({
  ask: text(200),
  prompt: text(500),
  offered: z.array(option),
  chosen: z.array(option),
  text: z.optional(text(MAX_BODY_CHARS)),
});

const roundBody = z.object({
  id,
  revision: z.int(),
  posts: z.array(post).check(z.maxLength(200)),
  answers: z.array(answer).check(z.maxLength(100)),
});

// Turns the decoded JSON of a Send into the round the server stores. The server sets `at` and `n`.
export function parseRound(value: unknown, at: string): RoundEntry {
  const parsed = roundBody.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue && issue.path.length > 0 ? issue.path.join(".") : "body";
    throw new ServiceError(400, `${where}: ${issue?.message ?? "is not valid"}`);
  }
  const body = parsed.data;
  return {
    type: "round",
    id: body.id,
    revision: body.revision,
    at,
    posts: body.posts as RoundEntry["posts"],
    answers: body.answers as RoundEntry["answers"],
  };
}

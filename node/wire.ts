// Checks what the browser sends with Send. Anything the schema does not describe is dropped or refused.
import * as z from "zod/mini";
import { MAX_BODY_CHARS } from "../core/session.js";
import type { RoundEntry } from "../core/session.js";
import { MAX_POINTS_PER_STROKE, MAX_STROKES, MAX_TOUCHES } from "../core/drawing.js";
import { ServiceError } from "./errors.js";
import { MAX_PICTURE_BODY_BYTES, MAX_PICTURE_BYTES, MAX_SEND_ROUNDS } from "./limits.js";

const text = (max: number) => z.string().check(z.maxLength(max));
const id = z.string().check(z.regex(/^[A-Za-z0-9_-]{8,64}$/));

const option = z.object({ value: text(200), label: text(500) });

const ref = z.object({
  locator: z.object({ kind: z.enum(["authored", "selector"]), value: text(2048) }),
  label: text(200),
  context: z.optional(text(500)),
});

const point = z.tuple([z.number(), z.number()]);
const box = z.tuple([z.number(), z.number(), z.number(), z.number()]);
const size = z.tuple([z.number(), z.number()]);

const drawing = z.object({
  type: z.literal("drawing"),
  on: ref,
  size,
  viewport: size,
  strokes: z
    .array(z.array(point).check(z.maxLength(MAX_POINTS_PER_STROKE)))
    .check(z.maxLength(MAX_STROKES)),
  touches: z.array(z.object({ ref, box })).check(z.maxLength(MAX_TOUCHES)),
  picture: z.object({
    file: text(80),
    source: z.enum(["page", "sketch"]),
  }),
});

const anchor = z.union([
  z.object({ type: z.literal("page") }),
  z.object({ type: z.literal("element"), on: ref }),
  z.object({
    type: z.literal("text"),
    exact: text(10_000),
    prefix: text(64),
    suffix: text(64),
    context: z.optional(text(500)),
  }),
  drawing,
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

const report = z.object({ text: z.string(), data: z.optional(z.unknown()) });

const roundBody = z.object({
  id,
  revision: z.int(),
  posts: z.array(post).check(z.maxLength(200)),
  answers: z.array(answer).check(z.maxLength(100)),
  report: z.optional(report),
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
    ...(body.report === undefined ? {} : { report: body.report }),
  };
}

// One request of a Send: its rounds, oldest first. Each round is checked as parseRound checks it.
// `send` names the Send, the same on each of its requests. `last` is false for every request but
// the final one: those rounds are held back until the last request is in. Absent means last.
export function parseSend(
  value: unknown,
  at: string,
): { send: string; entries: RoundEntry[]; last: boolean } {
  const parsed = z
    .object({
      send: id,
      rounds: z.array(z.unknown()).check(z.maxLength(MAX_SEND_ROUNDS)),
      last: z.optional(z.boolean()),
    })
    .safeParse(value);
  if (!parsed.success || parsed.data.rounds.length === 0) {
    throw new ServiceError(
      400,
      'the body must be {"send": id, "rounds": [one or more rounds], "last": boolean}',
    );
  }
  const entries = parsed.data.rounds.map((item, index) => {
    try {
      return parseRound(item, at);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new ServiceError(400, `round ${index + 1}: ${message}`);
    }
  });
  return { send: parsed.data.send, entries, last: parsed.data.last ?? true };
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

// Decodes the picture the browser sends as {"png": "<base64>"}. Only a PNG within the size limit
// is accepted. Returns the bytes.
export function parsePicture(value: unknown): Buffer {
  const parsed = z
    .object({ png: z.string().check(z.maxLength(MAX_PICTURE_BODY_BYTES)) })
    .safeParse(value);
  if (!parsed.success) throw new ServiceError(400, 'the picture must be {"png": base64 text}');
  const bytes = Buffer.from(parsed.data.png, "base64");
  if (bytes.length === 0 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new ServiceError(400, "the picture must be a PNG image");
  }
  if (bytes.length > MAX_PICTURE_BYTES) {
    throw new ServiceError(413, "the picture is larger than 2 MiB");
  }
  return bytes;
}

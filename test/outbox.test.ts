// Splitting unsent comments into rounds the server accepts, and the drawing limits the browser shares.
import assert from "node:assert/strict";
import { test } from "node:test";
import { draftProblem, MAX_DRAWING_BYTES, MAX_POINTS_PER_STROKE } from "../core/drawing.js";
import type { DrawingDraft } from "../core/drawing.js";
import { SPLIT_BYTES, splitIntoRounds } from "../browser/outbox.js";
import type { Post } from "../core/types.js";

function bigPost(n: number, bytes: number): Post {
  return {
    do: "start",
    id: `post-${n}-aaaaaaaa`,
    thread: `thread-${n}-aaaaaaaa`,
    kind: "note",
    anchor: { type: "page" },
    body: "x".repeat(bytes),
  };
}

test("a long session is split into rounds that each stay under the send size", () => {
  let next = 0;
  const posts = Array.from({ length: 7 }, (_, i) => bigPost(i, 200 * 1024));
  const rounds = splitIntoRounds(1, posts, [], () => `round-${++next}`);

  assert.ok(rounds.length > 1, "several rounds, not one oversized one");
  for (const round of rounds) {
    assert.ok(Buffer.byteLength(JSON.stringify(round.posts)) <= SPLIT_BYTES + 200 * 1024);
    assert.equal(round.revision, 1);
  }
  const sent = rounds.flatMap((round) => round.posts.map((post) => post.id));
  assert.deepEqual(
    sent,
    posts.map((post) => post.id),
    "every post once, in order",
  );
  assert.equal(new Set(rounds.map((round) => round.id)).size, rounds.length, "round ids differ");
});

test("a drawing beyond the stroke limits is refused before it is sent", () => {
  const draft = (strokes: [number, number][][]): DrawingDraft => ({
    type: "drawing",
    on: { locator: { kind: "selector", value: ":scope > main" }, label: "Main" },
    size: [300, 200],
    viewport: [400, 800],
    strokes,
    touches: [],
  });
  const long = Array.from({ length: MAX_POINTS_PER_STROKE + 1 }, (_, i): [number, number] => [
    i,
    1,
  ]);
  assert.match(draftProblem(draft([long])) ?? "", /at most 2000 points/);

  const many = Array.from({ length: 5 }, () =>
    Array.from({ length: 2000 }, (_, i): [number, number] => [i, 2]),
  );
  assert.match(draftProblem(draft(many)) ?? "", /at most 8000 points/);

  const heavy = Array.from({ length: 1 }, () =>
    Array.from({ length: 2000 }, (_, i): [number, number] => [1000.123456 + i, 2000.654321 + i]),
  );
  const bytes = Buffer.byteLength(JSON.stringify(draft(heavy)));
  assert.ok(bytes < MAX_DRAWING_BYTES, "a drawing near the point limit still fits");
});

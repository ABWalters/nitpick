// How a page splits the rounds of one Send into requests the server accepts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { batchesOf, type SendRound } from "../browser/net.js";
import { MAX_SEND_BODY_BYTES, MAX_SEND_ROUNDS } from "../core/limits.js";

function round(n: number, text = `note ${n}`): SendRound {
  return {
    id: `round${String(n).padStart(5, "0")}`,
    revision: 1,
    posts: [],
    answers: [],
    report: { text },
  };
}

test("many small rounds go in requests of at most the round limit, in order", () => {
  const rounds = Array.from({ length: 250 }, (_, i) => round(i + 1));
  const batches = batchesOf(rounds);
  assert.deepEqual(
    batches.map((batch) => batch.length),
    [MAX_SEND_ROUNDS, MAX_SEND_ROUNDS, 50],
  );
  assert.deepEqual(
    batches.flat().map((r) => r.id),
    rounds.map((r) => r.id),
  );
});

test("rounds too big for one request are split by bytes, and each request fits", () => {
  const big = "x".repeat(1024 * 1024);
  const rounds = Array.from({ length: 9 }, (_, i) => round(i + 1, big));
  const batches = batchesOf(rounds);
  assert.ok(batches.length > 1);
  for (const batch of batches) {
    const bytes = Buffer.byteLength(JSON.stringify({ rounds: batch, last: true }));
    assert.ok(bytes <= MAX_SEND_BODY_BYTES, `a request of ${bytes} bytes is too large`);
  }
  assert.equal(batches.flat().length, 9);
});

test("an empty outbox makes no requests", () => {
  assert.deepEqual(batchesOf([]), []);
});

// Writers of one session racing each other: an agent's reply, a page's Send and an ack. Each one
// reads the session, changes it and stores the result, so none may overwrite another.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { RoundEntry } from "../core/session.js";
import { MAX_PAGE_BYTES } from "../node/limits.js";
import { startServer } from "../node/server.js";
import { agentReply, ackFeedback, publishSource, sendRounds } from "../node/service.js";

const PAGE = `<!doctype html><html><head><title>Board</title></head><body><h1>Board</h1></body></html>`;

function pad(n: number): string {
  return String(n).padStart(8, "0");
}

function reportOnly(n: number, at: string): RoundEntry {
  return {
    type: "round",
    id: `round${pad(n)}`,
    revision: 1,
    at,
    posts: [],
    answers: [],
    report: { text: `n${n}` },
  };
}

test("replies, Sends and acks that race each other all stay in the session", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nitpick-race-"));
  const running = await startServer(
    {
      stateDir: join(dir, "state"),
      socketPath: "",
      publicUrl: undefined,
      tailscale: false,
      port: 0,
    },
    { socket: false, allowedHosts: [], maxPageBytes: MAX_PAGE_BYTES },
  );
  const ctx = running.context;
  try {
    const { id } = await publishSource(ctx, "board", PAGE);
    const token = ctx.store.byId(id)?.pageToken ?? "";
    const at = new Date().toISOString();
    // The first round has a comment, which gives the replies a thread to answer.
    await sendRounds(
      ctx,
      token,
      "send-00000000",
      [
        {
          type: "round",
          id: "round00000",
          revision: 1,
          at,
          posts: [
            {
              do: "start",
              id: "post0001",
              thread: "thread01",
              kind: "note",
              anchor: { type: "page" },
              body: "first",
            },
          ],
          answers: [],
        },
      ],
      true,
    );

    const jobs: Promise<unknown>[] = [];
    for (let i = 1; i <= 40; i++) {
      jobs.push(sendRounds(ctx, token, `send-${pad(i)}`, [reportOnly(i, at)], true));
      jobs.push(agentReply(ctx, id, { thread: "thread01", body: `reply ${i}`, resolve: false }));
      jobs.push(ackFeedback(ctx, id, 1));
    }
    await Promise.all(jobs);

    const session = ctx.store.byId(id)?.session;
    assert.ok(session);
    const rounds = session.log.filter((e) => e.type === "round");
    const replies = session.log.filter((e) => e.type === "reply");
    assert.equal(rounds.length, 41, "every Send is stored");
    assert.equal(replies.length, 40, "every reply is stored");
    assert.equal(session.ackedThrough, 1);
    assert.deepEqual(
      rounds.map((r) => r.n),
      Array.from({ length: 41 }, (_, i) => i + 1),
    );
  } finally {
    await running.close();
  }
});

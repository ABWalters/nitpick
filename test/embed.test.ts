// The server run inside a host, with no daemon: publish pages by key, wait for their feedback, ack
// it, the report a Send carries, the reload that rebuilds a page, and which host names it accepts.
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { MAX_PENDING_ROUNDS } from "../core/limits.js";
import { startNitpick, type NitpickServer, type Page } from "../node/embed.js";
import { http } from "./support.js";

const PAGE = `<!doctype html><html><head><title>Board</title></head>
<body><h1>Board</h1></body></html>`;

async function start(
  options: Partial<Parameters<typeof startNitpick>[0]> = {},
): Promise<NitpickServer> {
  const dir = await mkdtemp(join(tmpdir(), "nitpick-embed-"));
  return startNitpick({ stateDir: join(dir, "state"), ...options });
}

function portOf(nitpick: NitpickServer): number {
  return Number(new URL(nitpick.origin).port);
}

function tokenOf(url: string): string {
  return new URL(url).pathname.split("/")[2] ?? "";
}

function reportRound(n: number, revision = 1) {
  return {
    id: `round${String(n).padStart(5, "0")}`,
    revision,
    posts: [],
    answers: [],
    report: { text: `note ${n}` },
  };
}

function range(from: number, to: number): number[] {
  return Array.from({ length: to - from + 1 }, (_, i) => from + i);
}

function sendRequest(port: number, token: string, send: string, rounds: unknown[], last = true) {
  return http(port, "POST", `/s/${token}/nitpick/send`, JSON.stringify({ send, rounds, last }), {
    "Content-Type": "application/json",
  });
}

function roundRequest(port: number, token: string, body: unknown) {
  return http(port, "POST", `/s/${token}/nitpick/rounds`, JSON.stringify(body), {
    "Content-Type": "application/json",
  });
}

// Resolves to true when no feedback arrives within the time.
async function quietFor(page: Page, ms = 150): Promise<boolean> {
  return page.waitForFeedback({ signal: AbortSignal.timeout(ms) }).then(
    () => false,
    () => true,
  );
}

const roundIds = (feedback: { rounds: readonly { id: string }[] }) =>
  feedback.rounds.map((r) => r.id);

test("a report is kept with its round, and the feedback text prints it", async () => {
  const nitpick = await start();
  try {
    const page = await nitpick.publish("board", PAGE);
    const sent = await roundRequest(portOf(nitpick), tokenOf(page.url), {
      id: "round00001",
      revision: 1,
      posts: [],
      answers: [],
      report: { text: "Score 4 of 5", data: { question: 2 } },
    });
    assert.equal(sent.status, 201, sent.body);

    const feedback = await page.waitForFeedback();
    assert.equal(feedback.rounds.length, 1);
    assert.deepEqual(feedback.rounds[0]?.report, { text: "Score 4 of 5", data: { question: 2 } });
    assert.match(feedback.text, /Report \(round 1\): Score 4 of 5/);
    assert.match(feedback.text, /"question": 2/);
    assert.doesNotMatch(feedback.text, /nitpick (reply|ack)/);
    await feedback.ack();
    assert.equal(await quietFor(page), true);
  } finally {
    await nitpick.close();
  }
});

test("a report over the size limit is refused, and no round is stored", async () => {
  const nitpick = await start();
  try {
    const page = await nitpick.publish("board", PAGE);
    const refused = await roundRequest(portOf(nitpick), tokenOf(page.url), {
      id: "round00002",
      revision: 1,
      posts: [],
      answers: [],
      report: { text: "x".repeat(300 * 1024) },
    });
    assert.equal(refused.status, 400);
    assert.match(refused.body, /larger than 256 KiB/);
    assert.equal(await quietFor(page), true);
  } finally {
    await nitpick.close();
  }
});

test("publishing a key again keeps the page, and adds a version only when its HTML changed", async () => {
  const nitpick = await start();
  try {
    const first = await nitpick.publish("board", PAGE);
    const again = await nitpick.publish("board", PAGE);
    assert.equal(again.id, first.id);
    assert.equal(again.revision, 1);

    const changed = await nitpick.publish("board", PAGE.replace("Board", "Board, changed"));
    assert.equal(changed.id, first.id);
    assert.equal(changed.revision, 2);
    assert.equal(changed.url, first.url);
  } finally {
    await nitpick.close();
  }
});

test("a reload rebuilds a changed page as a new version, or shows an error", async () => {
  let current = PAGE;
  let failing = false;
  const nitpick = await start();
  try {
    const page = await nitpick.publish("board", () => {
      if (failing) throw new Error("the source moved");
      return current;
    });
    const port = portOf(nitpick);
    const path = `/s/${tokenOf(page.url)}`;

    current = PAGE.replace("Board", "Board, changed");
    const rebuilt = await http(port, "GET", `${path}/`, undefined);
    assert.equal(rebuilt.status, 200);
    assert.match(rebuilt.body, /Board, changed/);
    assert.equal((await http(port, "GET", `${path}/v/2/`, undefined)).status, 200);

    // The same HTML again is not a new version.
    await http(port, "GET", `${path}/`, undefined);
    assert.equal((await http(port, "GET", `${path}/v/3/`, undefined)).status, 404);

    failing = true;
    const broken = await http(port, "GET", `${path}/`, undefined);
    assert.equal(broken.status, 500);
    assert.match(broken.body, /could not be rebuilt/);
    assert.match(broken.body, /the source moved/);
    assert.equal((await http(port, "GET", `${path}/v/3/`, undefined)).status, 404);
  } finally {
    await nitpick.close();
  }
});

test("a link out of the page's folder is a warning on publish and on reload, and serves nothing", async () => {
  const dir = await mkdtemp(join(tmpdir(), "nitpick-outside-"));
  await writeFile(join(dir, "secret.txt"), "not for the page");
  let current = PAGE.replace(
    "</body>",
    '<a href="../secret.txt">notes</a> <a href="/root.html">root</a></body>',
  );
  const nitpick = await startNitpick({ stateDir: join(dir, "state") });
  try {
    const page = await nitpick.publish("board", () => current);
    assert.equal(page.warnings.length, 2);
    assert.match(page.warnings[0] ?? "", /"\.\.\/secret\.txt".*outside the page's folder/);
    assert.match(page.warnings[1] ?? "", /"\/root\.html".*outside the page's folder/);

    const port = portOf(nitpick);
    const path = `/s/${tokenOf(page.url)}`;
    const leaked = await http(port, "GET", `${path}/v/1/../secret.txt`, undefined);
    assert.equal(leaked.status, 404);
    assert.doesNotMatch(leaked.body, /not for the page/);

    // A reload that stores a clean version replaces the warnings on the same Page.
    current = PAGE.replace("Board", "Board, changed");
    assert.equal((await http(port, "GET", `${path}/`, undefined)).status, 200);
    assert.deepEqual(page.warnings, []);
  } finally {
    await nitpick.close();
  }
});

test("only loopback and allowed host names reach the server; script text is not a link", async () => {
  const nitpick = await start({ allowedHosts: ["box.lan"], maxPageBytes: 300 });
  try {
    const port = portOf(nitpick);
    assert.equal(
      (await http(port, "GET", "/nitpick.js", undefined, { Host: "box.lan" })).status,
      200,
    );
    assert.equal(
      (await http(port, "GET", "/nitpick.js", undefined, { Host: "other.lan" })).status,
      403,
    );

    const withScript = `<!doctype html><title>Board</title>
<script>document.write('<a href="gone.html">x</a>')</script>
<style>/* <link href="old.css"> */</style><h1>Board</h1>`;
    const page = await nitpick.publish("board", withScript);
    assert.deepEqual(page.warnings, []);
    await assert.rejects(nitpick.publish("big", "x".repeat(400)), /larger than 300 bytes/);
  } finally {
    await nitpick.close();
  }
});

test("an abort ends only its own wait; a wait still open when the server closes is refused", async () => {
  const nitpick = await start();
  const page = await nitpick.publish("board", PAGE);
  const controller = new AbortController();
  const aborted = page.waitForFeedback({ signal: controller.signal });
  const other = page.waitForFeedback().then(
    () => "resolved",
    (err: Error) => err.message,
  );
  const reason = new Error("the reviewer left");
  controller.abort(reason);
  await assert.rejects(aborted, (err: unknown) => err === reason);

  await nitpick.close();
  assert.match(await other, /closed/);
});

test("concurrent first publishes of one key make one page", async () => {
  const nitpick = await start();
  try {
    const [a, b] = await Promise.all([
      nitpick.publish("board", PAGE),
      nitpick.publish("board", PAGE),
    ]);
    assert.equal(a.id, b.id);
  } finally {
    await nitpick.close();
  }
});

test("a wildcard host gives links that work on loopback", async () => {
  const nitpick = await start({ host: "0.0.0.0" });
  try {
    assert.match(nitpick.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    const page = await nitpick.publish("board", PAGE);
    const res = await http(portOf(nitpick), "GET", `/s/${tokenOf(page.url)}/`, undefined);
    assert.equal(res.status, 200);
  } finally {
    await nitpick.close();
  }
});

test("close runs once, refuses sends while it drains, and asyncDispose shares its promise", async () => {
  const nitpick = await start();
  const page = await nitpick.publish("board", PAGE);
  const port = portOf(nitpick);
  const closing = nitpick.close();
  assert.equal(nitpick.close(), closing);
  assert.equal(nitpick[Symbol.asyncDispose](), closing);
  const sent = await sendRequest(port, tokenOf(page.url), "send-00000021", [reportRound(1)]);
  assert.equal(sent.status, 503, sent.body);
  await closing;
  await assert.rejects(nitpick.publish("other", PAGE), /closed/);
});

test("a render that finishes after a newer publish does not overwrite it", async () => {
  let calls = 0;
  let started = () => {};
  const begun = new Promise<void>((resolve) => (started = resolve));
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const nitpick = await start();
  try {
    const page = await nitpick.publish("board", async () => {
      calls += 1;
      if (calls === 1) return PAGE.replace("Board", "Alpha");
      started();
      await gate;
      return PAGE.replace("Board", "Beta");
    });
    const loading = http(portOf(nitpick), "GET", `/s/${tokenOf(page.url)}/`, undefined);
    await begun;
    await nitpick.publish("board", PAGE.replace("Board", "Gamma"));
    release();
    const shown = await loading;
    assert.equal(shown.status, 200);
    assert.match(shown.body, /Gamma/);
    assert.doesNotMatch(shown.body, /Beta/);
  } finally {
    await nitpick.close();
  }
});

test("a render still running at close stores nothing once the server has closed", async () => {
  const stateDir = join(await mkdtemp(join(tmpdir(), "nitpick-close-")), "state");
  let calls = 0;
  let started = () => {};
  const begun = new Promise<void>((resolve) => (started = resolve));
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const nitpick = await startNitpick({ stateDir });
  const page = await nitpick.publish("board", async () => {
    calls += 1;
    if (calls === 1) return PAGE.replace("Board", "Alpha");
    started();
    await gate;
    return PAGE.replace("Board", "Beta");
  });
  const loading = http(portOf(nitpick), "GET", `/s/${tokenOf(page.url)}/`, undefined).catch(
    () => undefined,
  );
  await begun;
  await nitpick.close();
  release();
  await loading;
  await new Promise((resolve) => setTimeout(resolve, 100));

  // The same folder, reopened: Alpha is still the latest, so publishing it again adds nothing.
  const again = await startNitpick({ stateDir });
  try {
    assert.equal((await again.publish("board", PAGE.replace("Board", "Alpha"))).revision, 1);
  } finally {
    await again.close();
  }
});

test("feedback is copied, so changing it does not change what the server holds", async () => {
  const nitpick = await start();
  try {
    const page = await nitpick.publish("board", PAGE);
    await sendRequest(portOf(nitpick), tokenOf(page.url), "send-00000031", [reportRound(1)]);
    const first = await page.waitForFeedback();
    (first.rounds[0] as { id: string }).id = "changed";
    assert.deepEqual(roundIds(await page.waitForFeedback()), ["round00001"]);
  } finally {
    await nitpick.close();
  }
});

test("ack confirms the feedback it was given; later rounds stay unconfirmed", async () => {
  const nitpick = await start();
  try {
    const page = await nitpick.publish("board", PAGE);
    const port = portOf(nitpick);
    const token = tokenOf(page.url);
    await sendRequest(port, token, "send-00000041", [reportRound(1)]);
    const given = await page.waitForFeedback();
    await sendRequest(port, token, "send-00000042", [reportRound(2)]);

    // Two acks at once both finish, and the second changes nothing.
    await Promise.all([given.ack(), given.ack()]);
    assert.deepEqual(roundIds(await page.waitForFeedback()), ["round00002"]);
  } finally {
    await nitpick.close();
  }
});

test("a multi-round Send is stored whole, and the waiter gets all of it at once", async () => {
  const nitpick = await start();
  try {
    const page = await nitpick.publish("board", PAGE);
    const waiting = page.waitForFeedback();
    const sent = await sendRequest(portOf(nitpick), tokenOf(page.url), "send-00000051", [
      reportRound(1),
      reportRound(2),
    ]);
    assert.equal(sent.status, 201, sent.body);
    assert.deepEqual(roundIds(await waiting), ["round00001", "round00002"]);
  } finally {
    await nitpick.close();
  }
});

test("a Send split into requests wakes the agent only with the last one", async () => {
  const nitpick = await start();
  try {
    const page = await nitpick.publish("board", PAGE);
    const port = portOf(nitpick);
    const token = tokenOf(page.url);
    let woke = false;
    const waiting = page.waitForFeedback().then((feedback) => {
      woke = true;
      return feedback;
    });
    const first = await sendRequest(
      port,
      token,
      "send-00000061",
      range(1, 100).map((n) => reportRound(n)),
      false,
    );
    assert.equal(first.status, 201, first.body);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(woke, false, "the agent must not wake before the last request");

    const last = await sendRequest(port, token, "send-00000061", [reportRound(101)], true);
    assert.equal(last.status, 201, last.body);
    assert.equal((await waiting).rounds.length, 101);

    const tooMany = await sendRequest(
      port,
      token,
      "send-00000062",
      range(200, 300).map((n) => reportRound(n)),
    );
    assert.equal(tooMany.status, 400);
  } finally {
    await nitpick.close();
  }
});

test("rounds of a Send that is not complete are not shown, waited for or confirmed", async () => {
  const nitpick = await start();
  try {
    const page = await nitpick.publish("board", PAGE);
    const port = portOf(nitpick);
    const token = tokenOf(page.url);
    const first = await sendRequest(
      port,
      token,
      "send-00000071",
      range(1, 100).map((n) => reportRound(n)),
      false,
    );
    assert.equal(first.status, 201, first.body);
    assert.equal(await quietFor(page), true, "a waiter must not see half a Send");

    const last = await sendRequest(port, token, "send-00000071", [reportRound(101)], true);
    assert.equal(last.status, 201, last.body);
    assert.equal((await page.waitForFeedback()).rounds.length, 101);
  } finally {
    await nitpick.close();
  }
});

test("another Send's completion does not reveal a Send that is still incomplete", async () => {
  const nitpick = await start();
  try {
    const page = await nitpick.publish("board", PAGE);
    const port = portOf(nitpick);
    const token = tokenOf(page.url);
    await sendRequest(
      port,
      token,
      "send-00000081",
      range(1, 100).map((n) => reportRound(n)),
      false,
    );
    await sendRequest(port, token, "send-00000082", [reportRound(201)], true);
    assert.deepEqual(roundIds(await page.waitForFeedback()), ["round00201"]);
  } finally {
    await nitpick.close();
  }
});

test("a restart keeps the staged rounds, and a retried Send stores each round once", async () => {
  const stateDir = join(await mkdtemp(join(tmpdir(), "nitpick-staged-")), "state");
  const first = await startNitpick({ stateDir });
  const page = await first.publish("board", PAGE);
  const token = tokenOf(page.url);
  assert.equal(
    (
      await sendRequest(
        portOf(first),
        token,
        "send-00000091",
        range(1, 100).map((n) => reportRound(n)),
        false,
      )
    ).status,
    201,
  );
  await first.close();

  const second = await startNitpick({ stateDir });
  try {
    const again = await second.publish("board", PAGE);
    assert.equal(again.id, page.id);
    assert.equal(await quietFor(again), true);

    // The page resends the whole Send after the restart: the first request stores nothing new.
    const resend = await sendRequest(
      portOf(second),
      token,
      "send-00000091",
      range(1, 100).map((n) => reportRound(n)),
      false,
    );
    assert.equal(resend.status, 200, resend.body);
    const done = await sendRequest(
      portOf(second),
      token,
      "send-00000091",
      [reportRound(101)],
      true,
    );
    assert.equal(done.status, 201, done.body);

    const feedback = await again.waitForFeedback();
    assert.equal(feedback.rounds.length, 101);
    assert.equal(new Set(roundIds(feedback)).size, 101);
    assert.deepEqual(
      feedback.rounds.map((r) => r.n),
      range(1, 101),
    );
  } finally {
    await second.close();
  }
});

test("a refused Send drops the rounds it had staged", async () => {
  const nitpick = await start();
  try {
    const page = await nitpick.publish("board", PAGE);
    const port = portOf(nitpick);
    const token = tokenOf(page.url);
    await sendRequest(
      port,
      token,
      "send-00000101",
      range(1, 100).map((n) => reportRound(n)),
      false,
    );

    const refused = await sendRequest(port, token, "send-00000101", [reportRound(101, 99)], true);
    assert.equal(refused.status, 400);

    assert.equal((await sendRequest(port, token, "send-00000102", [reportRound(201)])).status, 201);
    assert.deepEqual(roundIds(await page.waitForFeedback()), ["round00201"]);
  } finally {
    await nitpick.close();
  }
});

test("a Send that would pass the pending limit is refused whole, and nothing is cut short", async () => {
  const nitpick = await start();
  try {
    const page = await nitpick.publish("board", PAGE);
    const port = portOf(nitpick);
    const token = tokenOf(page.url);
    for (let from = 1; from <= MAX_PENDING_ROUNDS; from += 100) {
      const count = Math.min(100, MAX_PENDING_ROUNDS - from + 1);
      const sent = await sendRequest(
        port,
        token,
        `send-${String(from).padStart(8, "0")}`,
        range(from, from + count - 1).map((n) => reportRound(n)),
      );
      assert.equal(sent.status, 201, sent.body);
    }
    const refused = await sendRequest(port, token, "send-99999999", [
      reportRound(MAX_PENDING_ROUNDS + 1),
    ]);
    assert.equal(refused.status, 413, refused.body);
    assert.equal((await page.waitForFeedback()).rounds.length, MAX_PENDING_ROUNDS);
  } finally {
    await nitpick.close();
  }
});

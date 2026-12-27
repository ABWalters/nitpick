// The server run inside a host, with no daemon: publish by source, wait, read and ack, the report a
// Send carries, the reload that rebuilds a page, and which host names and pages it accepts.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startNitpick, type NitpickServer } from "../node/embed.js";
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

function sendJson(port: number, token: string, body: unknown) {
  return http(port, "POST", `/s/${token}/nitpick/rounds`, JSON.stringify(body), {
    "Content-Type": "application/json",
  });
}

test("a Send with only a report is stored, and read prints the report", async () => {
  const nitpick = await start();
  try {
    assert.match(nitpick.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    const page = await nitpick.publish("board", PAGE);
    const sent = await sendJson(portOf(nitpick), tokenOf(page.url), {
      id: "round00001",
      revision: 1,
      posts: [],
      answers: [],
      report: { text: "Score 4 of 5", data: { question: 2 } },
    });
    assert.equal(sent.status, 201, sent.body);

    assert.equal((await nitpick.wait(page.id)).unread, 1);
    const read = await nitpick.read(page.id);
    assert.match(read.text, /Report \(round 1\): Score 4 of 5/);
    assert.match(read.text, /"question": 2/);
    await nitpick.ack(page.id, 1);
    assert.equal((await nitpick.read(page.id)).rounds.length, 0);
  } finally {
    await nitpick.close();
  }
});

test("a report over the size limit is refused, and no round is stored", async () => {
  const nitpick = await start();
  try {
    const page = await nitpick.publish("board", PAGE);
    const refused = await sendJson(portOf(nitpick), tokenOf(page.url), {
      id: "round00002",
      revision: 1,
      posts: [],
      answers: [],
      report: { text: "x".repeat(300 * 1024) },
    });
    assert.equal(refused.status, 400);
    assert.match(refused.body, /larger than 256 KiB/);
    assert.equal((await nitpick.read(page.id)).rounds.length, 0);
  } finally {
    await nitpick.close();
  }
});

test("publishing a source again adds a version only when its HTML changed", async () => {
  const nitpick = await start();
  try {
    const first = await nitpick.publish("board", PAGE);
    const same = await nitpick.publish("board", PAGE);
    assert.equal(same.url, first.url);
    assert.equal(same.revision, 1);
    const changed = await nitpick.publish("board", PAGE.replace("Board", "Board two"));
    assert.equal(changed.url, first.url);
    assert.equal(changed.revision, 2);
  } finally {
    await nitpick.close();
  }
});

test("a reload rebuilds a changed page as a new version, or shows an error", async () => {
  let current = PAGE;
  let failing = false;
  const nitpick = await start({
    render: () => {
      if (failing) throw new Error("the source moved");
      return current;
    },
  });
  try {
    const page = await nitpick.publish("board", PAGE);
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

test("a wait ends when its signal aborts, and an open wait is refused when the server closes", async () => {
  const nitpick = await start();
  const page = await nitpick.publish("board", PAGE);
  const controller = new AbortController();
  const aborted = nitpick.wait(page.id, { signal: controller.signal });
  controller.abort();
  await assert.rejects(aborted, /cancelled/);

  // Handled from the start, because close() ends this wait before the test reads its outcome.
  const open = nitpick.wait(page.id).then(
    () => "resolved",
    (err: Error) => err.message,
  );
  await nitpick.close();
  assert.match(await open, /closed/);
});

test("concurrent first publishes of one source make one session", async () => {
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

test("a multi-round Send is stored whole, and a waiter wakes once with all of it", async () => {
  const nitpick = await start();
  try {
    const page = await nitpick.publish("board", PAGE);
    const waiting = nitpick.wait(page.id);
    const body = {
      rounds: [
        { id: "round00011", revision: 1, posts: [], answers: [], report: { text: "first" } },
        { id: "round00012", revision: 1, posts: [], answers: [], report: { text: "second" } },
      ],
    };
    const sent = await http(
      portOf(nitpick),
      "POST",
      `/s/${tokenOf(page.url)}/nitpick/send`,
      JSON.stringify(body),
      {
        "Content-Type": "application/json",
      },
    );
    assert.equal(sent.status, 201, sent.body);
    assert.equal((await waiting).unread, 2);
    const read = await nitpick.read(page.id);
    assert.equal(read.rounds.length, 2);
    assert.match(read.text, /first/);
    assert.match(read.text, /second/);
    assert.doesNotMatch(read.text, /nitpick reply/);
  } finally {
    await nitpick.close();
  }
});

test("ack with nothing unread does nothing, and calls after close reject", async () => {
  const nitpick = await start();
  const page = await nitpick.publish("board", PAGE);
  await nitpick.ack(page.id, 0);
  await nitpick.close();
  await assert.rejects(nitpick.publish("other", PAGE), /closed/);
  await assert.rejects(nitpick.read(page.id), /closed/);
});

test("a server on a wildcard host gives links that work on loopback", async () => {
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

test("close runs once, and a send during the drain is refused", async () => {
  const nitpick = await start();
  const page = await nitpick.publish("board", PAGE);
  const port = portOf(nitpick);
  const closing = nitpick.close();
  assert.equal(nitpick.close(), closing);
  const sent = await http(
    port,
    "POST",
    `/s/${tokenOf(page.url)}/nitpick/send`,
    JSON.stringify({ rounds: [{ id: "round00021", revision: 1, posts: [], answers: [] }] }),
    { "Content-Type": "application/json" },
  );
  assert.equal(sent.status, 503, sent.body);
  await closing;
});

test("a render that finishes after a newer publish does not overwrite it", async () => {
  let started = () => {};
  const begun = new Promise<void>((resolve) => (started = resolve));
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const nitpick = await start({
    render: async () => {
      started();
      await gate;
      return PAGE.replace("Board", "Beta");
    },
  });
  try {
    const page = await nitpick.publish("board", PAGE.replace("Board", "Alpha"));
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

test("a Send split into requests wakes the agent only with the last one", async () => {
  const nitpick = await start();
  try {
    const page = await nitpick.publish("board", PAGE);
    const port = portOf(nitpick);
    const path = `/s/${tokenOf(page.url)}/nitpick/send`;
    const round = (n: number) => ({
      id: `round${String(n).padStart(5, "0")}`,
      revision: 1,
      posts: [],
      answers: [],
      report: { text: `note ${n}` },
    });
    const post = (rounds: unknown[], last: boolean) =>
      http(port, "POST", path, JSON.stringify({ rounds, last }), {
        "Content-Type": "application/json",
      });

    let woke = false;
    const waiting = nitpick.wait(page.id).then((result) => {
      woke = true;
      return result;
    });
    const first = await post(
      Array.from({ length: 100 }, (_, i) => round(i + 1)),
      false,
    );
    assert.equal(first.status, 201, first.body);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(woke, false, "the agent must not wake before the last request");

    const second = await post([round(101)], true);
    assert.equal(second.status, 201, second.body);
    assert.equal((await waiting).unread, 101);

    const tooMany = await post(
      Array.from({ length: 101 }, (_, i) => round(i + 200)),
      true,
    );
    assert.equal(tooMany.status, 400);
  } finally {
    await nitpick.close();
  }
});

test("a render still running at close stores nothing once the server has closed", async () => {
  const stateDir = join(await mkdtemp(join(tmpdir(), "nitpick-close-")), "state");
  let started = () => {};
  const begun = new Promise<void>((resolve) => (started = resolve));
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const nitpick = await startNitpick({
    stateDir,
    render: async () => {
      started();
      await gate;
      return PAGE.replace("Board", "Beta");
    },
  });
  const page = await nitpick.publish("board", PAGE.replace("Board", "Alpha"));
  const loading = http(portOf(nitpick), "GET", `/s/${tokenOf(page.url)}/`, undefined).catch(
    () => undefined,
  );
  await begun;
  await nitpick.close();
  release();
  await loading;
  await new Promise((resolve) => setTimeout(resolve, 100));

  // The same folder, reopened: the Alpha page is still the latest, so publishing it again adds nothing.
  const again = await startNitpick({ stateDir });
  try {
    assert.equal((await again.publish("board", PAGE.replace("Board", "Alpha"))).revision, 1);
  } finally {
    await again.close();
  }
});

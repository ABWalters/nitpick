// `--timeout`: the server stops after a stretch with no activity. A reviewer's page load or Send
// and an agent command count; a background read and a blocked wait do not. Commands share one
// server and the longest timeout wins. A blocked wait is told why and exits 3, and a timed-out
// server removes its tailscale mapping and keeps its data. The tests use short limits.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { request, ServerNotRunning } from "../node/client.js";
import { startServer } from "../node/server.js";
import { isAlive } from "../node/tailscale.js";
import {
  cli,
  delay,
  fakeTailscale,
  http,
  parseOpen,
  sandbox,
  sendRound,
  startCli,
} from "./support.js";

// A promise that resolves when the server asks to stop, and a flag that says so.
function stopSignal(): { onStop: () => void; stopped: Promise<void>; ended: () => boolean } {
  let done = false;
  let resolve!: () => void;
  const stopped = new Promise<void>((r) => (resolve = r));
  return {
    onStop: () => {
      done = true;
      resolve();
    },
    stopped,
    ended: () => done,
  };
}

test("a bad --timeout is refused, and a command that takes no server flags refuses it", async () => {
  const box = await sandbox();
  for (const value of ["0m", "3x", "24", "400d", "1.5h"]) {
    const run = await cli(["open", box.htmlFile, "--timeout", value], box.env);
    assert.equal(run.code, 1, value);
    assert.match(run.stderr, /--timeout must be a length such as 30m, 24h or 7d/, value);
  }
  const misplaced = await cli(["read", "x", "--timeout", "1h"], box.env);
  assert.equal(misplaced.code, 2);
  assert.match(misplaced.stderr, /the server flags are for open, publish, wait and serve/);
});

test("the longest timeout wins, a shorter one does not shorten it, and no flag changes nothing", async () => {
  const box = await sandbox();
  const server = await startServer(box.config);
  try {
    const limit = async () => (await request(box.config.socketPath, { cmd: "status" })).timeoutMs;
    assert.equal(await limit(), null, "no timeout until a command asks for one");

    const first = await cli(["open", box.htmlFile, "--timeout", "2h"], box.env);
    assert.equal(first.code, 0, first.stderr);
    assert.equal(await limit(), 7_200_000);

    // A shorter timeout is not refused, and it does not shorten the server.
    const shorter = await cli(["open", box.htmlFile, "--timeout", "1h"], box.env);
    assert.equal(shorter.code, 0, shorter.stderr);
    assert.equal(await limit(), 7_200_000);

    const longer = await cli(["open", box.htmlFile, "--timeout", "3d"], box.env);
    assert.equal(longer.code, 0, longer.stderr);
    assert.equal(await limit(), 259_200_000);

    const bare = await cli(["open", box.htmlFile], box.env);
    assert.equal(bare.code, 0, bare.stderr);
    assert.equal(await limit(), 259_200_000);
  } finally {
    await server.close();
  }
});

test("a server stops after no activity, and a blocked wait says so and exits 3", async () => {
  const box = await sandbox();
  const signal = stopSignal();
  const server = await startServer(box.config, { timeoutMs: 2000, onStop: signal.onStop });
  // Closing twice would remove the socket and lock of the server that the restart below starts in
  // the same state folder, so the test closes once.
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await server.close();
  };
  try {
    const { id } = parseOpen((await cli(["open", box.htmlFile], box.env)).stdout);
    const waiter = startCli(["wait", id], box.env);
    await signal.stopped;
    const port = server.port;
    await close();

    const run = await waiter.done;
    assert.equal(run.code, 3, run.stderr);
    assert.match(
      run.stderr,
      /the nitpick server timed out: it shut down after 2s with no activity/,
    );
    assert.match(run.stderr, new RegExp(`Run the command again with --port ${port} `));

    // The data is kept: the next command starts a new server, which finds the session.
    const again = await cli(["publish", id, box.htmlFile], box.env);
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stderr, /started the server in the background/);
    assert.match(again.stdout, new RegExp(`Published version 2 of session ${id}`));
  } finally {
    await close();
  }
});

test("a page load or a Send keeps the server running, and a background session read does not", async () => {
  const box = await sandbox();
  const signal = stopSignal();
  const server = await startServer(box.config, { timeoutMs: 1000, onStop: signal.onStop });
  try {
    const { id, token } = parseOpen((await cli(["open", box.htmlFile], box.env)).stdout);
    // Page loads every 300 ms for 1.8 s: longer than the limit, so only the loads keep it up.
    for (let i = 0; i < 6; i++) {
      await http(server.port, "GET", `/s/${token}/`, undefined);
      await delay(300);
    }
    assert.equal(signal.ended(), false, "page loads keep the server running");

    // A Send is activity too.
    assert.equal((await sendRound(server.port, token, id, "a note")).status, 201);
    await delay(600);
    assert.equal(signal.ended(), false, "a Send keeps the server running");

    // The toolbar's background refresh reads the session. That alone must not keep it up.
    let reading = true;
    const reads = (async () => {
      while (reading && !signal.ended()) {
        await http(server.port, "GET", `/s/${token}/nitpick/session`, undefined).catch(
          () => undefined,
        );
        await delay(200);
      }
    })();
    try {
      await Promise.race([signal.stopped, delay(4000)]);
      assert.equal(signal.ended(), true, "background reads do not keep the server running");
    } finally {
      reading = false;
      await reads;
    }
  } finally {
    await server.close().catch(() => undefined);
  }
});

test("a command's --timeout stops the background server, which logs why and keeps its data", async () => {
  const box = await sandbox();
  const opened = await cli(["open", box.htmlFile, "--timeout", "2s"], box.env);
  assert.equal(opened.code, 0, opened.stderr);
  const { id } = parseOpen(opened.stdout);

  const deadline = Date.now() + 8000;
  while (existsSync(box.config.socketPath) && Date.now() < deadline) await delay(100);
  assert.equal(existsSync(box.config.socketPath), false, "the server stopped on its own");
  await assert.rejects(request(box.config.socketPath, { cmd: "status" }), ServerNotRunning);

  const log = await readFile(join(box.config.stateDir, "server.log"), "utf8");
  assert.match(log, /no activity for 2s, so the server stops/);

  const again = await cli(["publish", id, box.htmlFile], box.env);
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stdout, new RegExp(`Published version 2 of session ${id}`));
});

test("serve --timeout runs in the foreground, and exits 0 when the limit passes", async () => {
  const box = await sandbox();
  const serving = startCli(["serve", "--timeout", "1s"], box.env);
  const run = await serving.done;
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stdout, /stops after 1s with no activity/);
  assert.match(run.stderr, /no activity for 1s, so the server stops/);
  assert.equal(existsSync(box.config.socketPath), false);
});

test("a timed-out server removes its tailscale mapping", async () => {
  const box = await sandbox();
  const fake = await fakeTailscale(
    join(dirname(box.env.XDG_STATE_HOME ?? ""), "fake-tailscale"),
    {},
  );
  const env = { ...box.env, ...fake.env };
  const serving = startCli(["serve", "--tailscale", "--timeout", "1s"], env);
  const run = await serving.done;
  assert.equal(run.code, 0, run.stderr);

  const calls = (await readFile(fake.log, "utf8")).split("\n");
  assert.ok(
    calls.some((line) => line.startsWith("serve --https=")),
    "tailscale serve was run",
  );
  const pid = Number(readFileSync(fake.pidFile, "utf8"));
  assert.equal(isAlive(pid), false, "the serve process ends with the timed-out server");
});

test("once the limit passes, a server refuses commands, and a command waits for it to close", async () => {
  const box = await sandbox();
  const server = await startServer(box.config, { timeoutMs: 300 });
  let closed = false;
  try {
    await delay(700);
    // Expired but not yet closed: every command is refused, and the refusal says why.
    const refused = await request(box.config.socketPath, { cmd: "status" });
    assert.equal(refused.timedOut, true);
    const refusedRead = await request(box.config.socketPath, { cmd: "pending" });
    assert.equal(refusedRead.timedOut, true);

    // A command does not fail on it: it waits until the socket is gone, then starts a new server.
    const starting = startCli(["open", box.htmlFile], box.env);
    await delay(400);
    await server.close();
    closed = true;
    const run = await starting.done;
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stderr, /started the server in the background/);
    assert.match(run.stdout, /Published "Board" as session/);
  } finally {
    if (!closed) await server.close();
  }
});

test("a picture saved from a drawing is activity, so it keeps the server running", async () => {
  const box = await sandbox();
  const signal = stopSignal();
  const server = await startServer(box.config, { timeoutMs: 1000, onStop: signal.onStop });
  try {
    const { token } = parseOpen((await cli(["open", box.htmlFile], box.env)).stdout);
    const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const png = Buffer.concat([signature, Buffer.from("drawing")]).toString("base64");
    for (let i = 0; i < 6; i++) {
      const saved = await http(
        server.port,
        "POST",
        `/s/${token}/nitpick/pictures`,
        JSON.stringify({ png }),
        {
          "Content-Type": "application/json",
        },
      );
      assert.equal(saved.status, 201, saved.body);
      await delay(300);
    }
    assert.equal(signal.ended(), false, "saving pictures keeps the server running");
  } finally {
    await server.close();
  }
});

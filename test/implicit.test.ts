// A command with no server flags (read, reply, ack, show, pending, wait <id>) starts a server when
// none runs. It takes the default port, or the first free port above it when that is busy. A
// flagged command later replaces that server, and the replacement keeps the limit it had.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:net";
import { test } from "node:test";
import { request } from "../node/client.js";
import { cli, sandbox } from "./support.js";

const DEFAULT_PORT = 8787;

// Holds the default port when nothing else does, so the test can see a busy default. Undefined when
// it was already busy, which is also a busy default.
async function holdDefault(): Promise<Server | undefined> {
  const server = createServer();
  return new Promise((resolve) => {
    server.once("error", () => resolve(undefined));
    server.listen(DEFAULT_PORT, "127.0.0.1", () => resolve(server));
  });
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

test("a command with no server flags starts on the default port, or the next free one", async () => {
  const box = await sandbox();
  const held = await holdDefault();
  try {
    const run = await cli(["pending"], box.env);
    assert.equal(run.code, 0, run.stderr);
    assert.match(run.stderr, /started the server in the background/);
    assert.match(run.stdout, /No sessions have unconfirmed rounds/);

    // The default is busy here, either held by this test or by another process, so the server takes
    // the next free port above it.
    const status = await request(box.config.socketPath, { cmd: "status" });
    assert.equal(status.implicit, true);
    assert.ok((status.port as number) > DEFAULT_PORT, "the busy default is skipped");
  } finally {
    await cli(["stop"], box.env);
    held?.close();
  }
});

test("a flagged command replaces the server that a flag-less command started, keeping its limit", async () => {
  const box = await sandbox();
  const held = await holdDefault();
  try {
    assert.equal((await cli(["pending"], box.env)).code, 0);
    assert.equal(
      (await request(box.config.socketPath, { cmd: "timeout", ms: 7_200_000 })).ok,
      true,
    );

    const port = await freePort();
    const opened = await cli(["open", box.htmlFile, "--port", String(port)], box.env);
    assert.equal(opened.code, 0, opened.stderr);
    assert.match(opened.stderr, /replacing the server that a command without server flags started/);
    assert.match(opened.stdout, new RegExp(`Served with: --port ${port}\\b`));

    const status = await request(box.config.socketPath, { cmd: "status" });
    assert.equal(status.port, port);
    assert.equal(status.implicit, false);
    assert.equal(status.timeoutMs, 7_200_000, "the replacement keeps the longer limit");
  } finally {
    await cli(["stop"], box.env);
    held?.close();
  }
});

test("a flagged server is not replaced by a flag-less command, which uses it", async () => {
  const box = await sandbox();
  const port = await freePort();
  try {
    assert.equal((await cli(["open", box.htmlFile, "--port", String(port)], box.env)).code, 0);
    const run = await cli(["pending"], box.env);
    assert.equal(run.code, 0, run.stderr);
    assert.doesNotMatch(run.stderr, /replacing/);
    assert.equal((await request(box.config.socketPath, { cmd: "status" })).port, port);
  } finally {
    await cli(["stop"], box.env);
  }
});

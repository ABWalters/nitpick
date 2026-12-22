// Behaviour at the HTTP and CLI boundary, against a real server on a temporary state folder.
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_ROUND_BODY_BYTES } from "../node/limits.js";
import { startServer } from "../node/server.js";
import { cli, delay, http, parseOpen, sandbox, sendRound, startCli } from "./support.js";

test("a second Send before ack is kept, and ack confirms only what it names", async () => {
  const box = await sandbox();
  const server = await startServer(box.config);
  try {
    const opened = parseOpen((await cli(["open", box.htmlFile], box.env)).stdout);
    const first = await sendRound(server.port, opened.token, "round-a-0001", "first note");
    const second = await sendRound(server.port, opened.token, "round-b-0002", "second note");
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);

    const before = await cli(["read", opened.id], box.env);
    assert.match(before.stdout, /first note/);
    assert.match(before.stdout, /second note/);
    assert.match(before.stdout, new RegExp(`nitpick ack ${opened.id} through 2`));

    assert.equal((await cli(["ack", opened.id, "through", "1"], box.env)).code, 0);
    const after = await cli(["read", opened.id], box.env);
    assert.doesNotMatch(after.stdout, /first note/);
    assert.match(after.stdout, /second note/);
    assert.match((await cli(["pending"], box.env)).stdout, new RegExp(`${opened.id}  1 unread`));
  } finally {
    await server.close();
  }
});

test("a retried round id is stored once", async () => {
  const box = await sandbox();
  const server = await startServer(box.config);
  try {
    const { id, token } = parseOpen((await cli(["open", box.htmlFile], box.env)).stdout);
    const first = await sendRound(server.port, token, "round-retry-01", "only note");
    const retry = await sendRound(server.port, token, "round-retry-01", "only note");
    assert.equal(first.status, 201);
    assert.equal(retry.status, 200);
    assert.match(retry.body, /"duplicate":true/);

    const read = await cli(["read", id], box.env);
    assert.equal(read.stdout.split("only note").length - 1, 1);
    assert.doesNotMatch(read.stdout, /Round 2/);
  } finally {
    await server.close();
  }
});

test("wait stays silent until a Send, and returns at once when rounds are unread", async () => {
  const box = await sandbox();
  const server = await startServer(box.config);
  try {
    const { id, token } = parseOpen((await cli(["open", box.htmlFile], box.env)).stdout);
    const waiter = startCli(["wait", id], box.env);
    await delay(300);
    assert.equal(waiter.child.exitCode, null);

    await sendRound(server.port, token, "round-wait-01", "a note");
    const woke = await waiter.done;
    assert.equal(woke.code, 0, woke.stderr);
    assert.match(woke.stdout, /1 unread round/);

    const started = Date.now();
    const again = await cli(["wait", id], box.env);
    assert.equal(again.code, 0, again.stderr);
    assert.ok(Date.now() - started < 2000, "wait with unread rounds should not block");
  } finally {
    await server.close();
  }
});

test("a restart keeps unread rounds and the page link", async () => {
  const box = await sandbox();
  let server = await startServer(box.config);
  const { id, token } = parseOpen((await cli(["open", box.htmlFile], box.env)).stdout);
  await sendRound(server.port, token, "round-keep-01", "kept note");
  await server.close();

  server = await startServer(box.config);
  try {
    assert.match((await cli(["pending"], box.env)).stdout, new RegExp(`${id}  1 unread`));
    const read = await cli(["read", id], box.env);
    assert.match(read.stdout, /kept note/);
    const page = await http(server.port, "GET", `/s/${token}/`, undefined);
    assert.equal(page.status, 200);
    assert.match(page.body, /<script type="module" src="\/nitpick\.js" data-nitpick-session="/);
  } finally {
    await server.close();
  }
});

test("a waiting command fails clearly when the server stops", async () => {
  const box = await sandbox();
  const server = await startServer(box.config);
  const { id } = parseOpen((await cli(["open", box.htmlFile], box.env)).stdout);
  const waiter = startCli(["wait", id], box.env);
  await delay(300);
  await server.close();
  const stopped = await waiter.done;
  assert.equal(stopped.code, 1);
  assert.match(stopped.stderr, /run the command again/);
});

test("refuses foreign hosts and origins, non-JSON writes and oversized bodies", async () => {
  const box = await sandbox();
  const server = await startServer(box.config);
  try {
    const { token } = parseOpen((await cli(["open", box.htmlFile], box.env)).stdout);
    const json = { "Content-Type": "application/json" };
    const body = JSON.stringify({ id: "round-hdr-01", revision: 1, posts: [], answers: [] });

    const badHost = await http(server.port, "GET", `/s/${token}/`, undefined, {
      Host: "evil.example",
    });
    assert.equal(badHost.status, 403);

    const badOrigin = await http(server.port, "POST", `/s/${token}/nitpick/rounds`, body, {
      ...json,
      Origin: "https://evil.example",
    });
    assert.equal(badOrigin.status, 403);

    const plain = await http(server.port, "POST", `/s/${token}/nitpick/rounds`, body, {
      "Content-Type": "text/plain",
    });
    assert.equal(plain.status, 415);

    const huge = await http(
      server.port,
      "POST",
      `/s/${token}/nitpick/rounds`,
      "x".repeat(MAX_ROUND_BODY_BYTES + 1),
      json,
    );
    assert.equal(huge.status, 413);
  } finally {
    await server.close();
  }
});

test("commands say how to start the server when it is not running", async () => {
  const box = await sandbox();
  const run = await cli(["pending"], box.env);
  assert.equal(run.code, 1);
  assert.match(run.stderr, /nitpick serve/);
});

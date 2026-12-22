// The background server: a command starts it when none runs, concurrent commands share one, `stop`
// ends it, an older server is replaced, and a taken port is reported with the log.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:net";
import { test } from "node:test";
import { VERSION } from "../node/version.js";
import { cli, parseOpen, sandbox } from "./support.js";

test("a command starts the server when none runs, and later commands reuse it", async () => {
  const box = await sandbox();
  const first = await cli(["open", box.htmlFile], box.env);
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stderr, /started the server in the background/);
  const { id } = parseOpen(first.stdout);

  const second = await cli(["read", id], box.env);
  assert.equal(second.code, 0, second.stderr);
  assert.doesNotMatch(second.stderr, /started/);
  assert.match(second.stdout, /No unconfirmed rounds/);
});

test("commands that start together share one server", async () => {
  const box = await sandbox();
  const runs = await Promise.all([1, 2, 3].map(() => cli(["pending"], box.env)));
  for (const run of runs) assert.equal(run.code, 0, run.stderr);
  const starts = runs.filter((run) => /started the server/.test(run.stderr));
  assert.equal(starts.length, 1);
});

test("stop ends the server, and the next command starts a new one", async () => {
  const box = await sandbox();
  assert.equal((await cli(["pending"], box.env)).code, 0);

  const stopped = await cli(["stop"], box.env);
  assert.equal(stopped.code, 0, stopped.stderr);
  assert.match(stopped.stdout, /Stopped the nitpick server/);
  assert.match((await cli(["stop"], box.env)).stdout, /No nitpick server is running/);

  const again = await cli(["pending"], box.env);
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stderr, /started the server/);
});

test("a server from an older version is stopped and replaced", async () => {
  const box = await sandbox();
  const old = await fakeOldServer(box.config.socketPath, "0.2.0");
  try {
    const run = await cli(["pending"], box.env);
    assert.equal(run.code, 0, run.stderr);
    assert.match(
      run.stderr,
      new RegExp(`the server was version 0.2.0; restarting it as ${VERSION}`),
    );
    assert.match(run.stdout, /No sessions have unconfirmed rounds/);
  } finally {
    // Closing the stand-in removes its socket file. The file of the new server must stay.
    old.close();
  }
});

test("a port that another program holds is reported, with the server log", async () => {
  const box = await sandbox();
  const holder = createServer();
  await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
  const port = (holder.address() as { port: number }).port;
  try {
    const run = await cli(["pending"], { ...box.env, NITPICK_PORT: String(port) });
    assert.equal(run.code, 1);
    assert.match(run.stderr, /the nitpick server did not start/);
    assert.match(run.stderr, new RegExp(`port ${port} is already in use`));
    assert.match(run.stderr, /server\.log/);
  } finally {
    holder.close();
  }
});

// A stand-in for a server from an older version. It answers `status` with that version and stops
// when asked, so the test can check that the command replaces it.
function fakeOldServer(socketPath: string, version: string): Promise<Server> {
  const server = createServer((socket) => {
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("error", () => {});
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (!buffer.includes("\n")) return;
      const { cmd } = JSON.parse(buffer) as { cmd: string };
      if (cmd === "status") socket.end(`${JSON.stringify({ ok: true, version })}\n`);
      else if (cmd === "stop")
        socket.end(`${JSON.stringify({ ok: true })}\n`, () => server.close());
    });
  });
  return new Promise((resolve) => server.listen(socketPath, () => resolve(server)));
}

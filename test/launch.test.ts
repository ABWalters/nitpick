// The background server: a command starts it when none runs, concurrent commands share one, `stop`
// ends it, an older server is replaced with its port and host kept, a dropped request is retried,
// a stale start lock is cleared, and one state folder never has two servers.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { startServer } from "../node/server.js";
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
  const runs = await Promise.all([1, 2, 3].map(() => cli(["open", box.htmlFile], box.env)));
  for (const run of runs) assert.equal(run.code, 0, run.stderr);
  const starts = runs.filter((run) => /started the server/.test(run.stderr));
  assert.equal(starts.length, 1);
});

test("stop ends the server, and the next command starts a new one", async () => {
  const box = await sandbox();
  assert.equal((await cli(["open", box.htmlFile], box.env)).code, 0);

  const stopped = await cli(["stop"], box.env);
  assert.equal(stopped.code, 0, stopped.stderr);
  assert.match(stopped.stdout, /Stopped the nitpick server/);
  assert.match((await cli(["stop"], box.env)).stdout, /No nitpick server is running/);

  const again = await cli(["open", box.htmlFile], box.env);
  assert.equal(again.code, 0, again.stderr);
  assert.match(again.stderr, /started the server/);
});

test("a server from an older version is replaced, keeping its port and host", async () => {
  const box = await sandbox();
  const port = await freePort();
  const old = await fakeServer(box.config.socketPath, {
    version: "0.2.0",
    port,
    host: "kept.example.test",
  });
  try {
    const run = await cli(["open", box.htmlFile], box.env);
    assert.equal(run.code, 0, run.stderr);
    assert.match(
      run.stderr,
      new RegExp(`the server was version 0.2.0; restarting it as ${VERSION}`),
    );
    // The replacement listens on the old port and keeps the old host name, so the links match.
    assert.match(
      run.stdout,
      new RegExp(`Open in your browser: http://kept\\.example\\.test:${port}/s/`),
    );
    assert.match(
      run.stdout,
      new RegExp(`Served with: --port ${port} --host kept\\.example\\.test`),
    );
  } finally {
    old.close();
  }
});

test("a request that the old server drops is retried, not taken as a failure", async () => {
  const box = await sandbox();
  const old = await fakeServer(box.config.socketPath, { version: VERSION, dropFirst: true });
  try {
    const run = await cli(["pending"], box.env);
    assert.equal(run.code, 0, run.stderr);
    assert.doesNotMatch(run.stderr, /restarting|started the server/);
    assert.match(run.stdout, /No sessions have unconfirmed rounds/);
  } finally {
    old.close();
  }
});

test("a start lock left by a dead process does not block the next command", async () => {
  const box = await sandbox();
  const dead = await deadPid();
  await mkdir(box.config.stateDir, { recursive: true });
  await writeFile(join(box.config.stateDir, "start.lock"), `${dead}\n`);

  const started = Date.now();
  const run = await cli(["open", box.htmlFile], box.env);
  assert.equal(run.code, 0, run.stderr);
  assert.match(run.stderr, /started the server/);
  assert.ok(Date.now() - started < 8000, "the command waited for the stale lock");
});

test("a second server cannot use a state folder that a running server holds", async () => {
  const box = await sandbox();
  const running = await startServer(box.config);
  try {
    const run = await cli(["serve"], box.env);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /another nitpick server is using the state folder/);
  } finally {
    await running.close();
  }
});

test("a port that another program holds is reported, with the server log", async () => {
  const box = await sandbox();
  const holder = createServer();
  await new Promise<void>((resolve) => holder.listen(0, "127.0.0.1", resolve));
  const port = (holder.address() as { port: number }).port;
  try {
    const run = await cli(["open", box.htmlFile, "--port", String(port)], box.env);
    assert.equal(run.code, 1);
    assert.match(run.stderr, /the nitpick server did not start/);
    assert.match(run.stderr, new RegExp(`port ${port} is already in use`));
    assert.match(run.stderr, /server\.log/);
  } finally {
    holder.close();
  }
});

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

// The pid of a process that has already exited.
async function deadPid(): Promise<number> {
  const { spawnSync } = await import("node:child_process");
  return spawnSync(process.execPath, ["-e", ""]).pid ?? 0;
}

interface FakeOptions {
  version: string;
  port?: number;
  host?: string;
  dropFirst?: boolean; // closes the first request without an answer
}

// A stand-in for a server. It answers `status` with the given version and settings, answers any
// other command with an empty list, and stops when asked. It is not the real server.
function fakeServer(socketPath: string, options: FakeOptions): Promise<Server> {
  let dropped = !options.dropFirst;
  const port = options.port ?? 8787;
  const server = createServer((socket) => {
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("error", () => {});
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      if (!buffer.includes("\n")) return;
      const { cmd } = JSON.parse(buffer) as { cmd: string };
      if (cmd === "status" && !dropped) {
        dropped = true;
        socket.destroy();
      } else if (cmd === "status") {
        const origin = options.host ? `http://${options.host}:${port}` : `http://127.0.0.1:${port}`;
        socket.end(
          `${JSON.stringify({
            ok: true,
            version: options.version,
            origin,
            port,
            host: options.host ?? null,
            tailscale: false,
          })}\n`,
        );
      } else if (cmd === "stop") {
        socket.end(`${JSON.stringify({ ok: true })}\n`, () => server.close());
      } else {
        socket.end(`${JSON.stringify({ ok: true, sessions: [] })}\n`);
      }
    });
  });
  mkdirSync(dirname(socketPath), { recursive: true });
  return new Promise((resolve) => server.listen(socketPath, () => resolve(server)));
}

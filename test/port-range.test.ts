// `--port <from>-<to>`: the server takes the first free port in the range, both ends included. It
// refuses a range with no free port and a bad range, and skips the ports that tailscale serves.
// A running server meets a range when its port is inside it. A busy single port names ranges too.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { createServer, type Server } from "node:net";
import { startServer } from "../node/server.js";
import { cli, delay, fakeTailscale, sandbox } from "./support.js";

// A port that nothing listens on right now, and the two after it should be free too.
async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

// Holds a loopback port, so a command finds it busy until the server is closed.
async function occupy(port: number): Promise<Server> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  return server;
}

const release = (server: Server) => new Promise<void>((resolve) => server.close(() => resolve()));

function servedPort(stdout: string): number {
  return Number(/Served with: --port (\d+)/.exec(stdout)?.[1]);
}

test("a range takes its first free port, so a busy first port is skipped", async () => {
  const box = await sandbox();
  const base = await freePort();
  const busy = await occupy(base);
  try {
    const opened = await cli(["open", box.htmlFile, "--port", `${base}-${base + 2}`], box.env);
    assert.equal(opened.code, 0, opened.stderr);
    assert.equal(servedPort(opened.stdout), base + 1);
    assert.match(
      opened.stdout,
      new RegExp(`Open in your browser: http://127\\.0\\.0\\.1:${base + 1}/`),
    );
  } finally {
    await cli(["stop"], box.env);
    await release(busy);
  }
});

test("a range with no free port is refused, and the message names the range and auto", async () => {
  const box = await sandbox();
  const base = await freePort();
  const busy: Server[] = [];
  try {
    busy.push(await occupy(base));
    busy.push(await occupy(base + 1));
    const refused = await cli(["open", box.htmlFile, "--port", `${base}-${base + 1}`], box.env);
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, new RegExp(`no free port from ${base} to ${base + 1}`));
    assert.match(refused.stderr, /--port auto/);
    assert.equal((await cli(["stop"], box.env)).code, 0);
  } finally {
    for (const server of busy) await release(server);
  }
});

test("a single port that is busy names auto and a range as the ways out", async () => {
  const box = await sandbox();
  const port = await freePort();
  const busy = await occupy(port);
  try {
    const refused = await cli(["open", box.htmlFile, "--port", String(port)], box.env);
    assert.equal(refused.code, 1);
    assert.match(refused.stderr, new RegExp(`port ${port} is already in use`));
    assert.match(refused.stderr, /a range such as --port 8787-8800/);
    assert.match(refused.stderr, /--port auto/);
  } finally {
    await release(busy);
  }
});

test("a bad range is refused with the port message", async () => {
  const box = await sandbox();
  for (const value of ["8800-8790", "0-5", "8000-70000", "1-2-3", "a-b", "8787-"]) {
    const run = await cli(["open", box.htmlFile, "--port", value], box.env);
    assert.equal(run.code, 1, value);
    assert.match(
      run.stderr,
      /--port must be a port number from 1 to 65535, a range such as 8787-8800, or auto/,
      value,
    );
  }
});

test("a running server meets a range that holds its port, and is refused for one that does not", async () => {
  const box = await sandbox();
  try {
    const first = await cli(["open", box.htmlFile, "--port", "auto"], box.env);
    assert.equal(first.code, 0, first.stderr);
    const port = servedPort(first.stdout);

    const inside = await cli(["open", box.htmlFile, "--port", `${port - 1}-${port + 1}`], box.env);
    assert.equal(inside.code, 0, inside.stderr);
    assert.equal(servedPort(inside.stdout), port, "the running server keeps its port");

    const outside = await cli(["open", box.htmlFile, "--port", `${port + 1}-${port + 3}`], box.env);
    assert.equal(outside.code, 1);
    assert.match(outside.stderr, new RegExp(`already running with --port ${port}`));
    assert.match(outside.stderr, new RegExp(`--port ${port + 1}-${port + 3}`));
  } finally {
    await cli(["stop"], box.env);
  }
});

test("with --tailscale, a range skips the ports that tailscale already serves", async () => {
  const box = await sandbox();
  const base = await freePort();
  const mapped = {
    Web: { [`box.example.test:${base}`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:9" } } } },
  };
  const fake = await fakeTailscale(
    join(dirname(box.env.XDG_STATE_HOME ?? ""), "fake-tailscale"),
    mapped,
  );
  const env = { ...box.env, ...fake.env };
  try {
    const opened = await cli(
      ["open", box.htmlFile, "--tailscale", "--port", `${base}-${base + 1}`],
      env,
    );
    assert.equal(opened.code, 0, opened.stderr);
    assert.equal(servedPort(opened.stdout), base + 1);
    const calls = readFileSync(fake.log, "utf8");
    assert.match(calls, new RegExp(`serve --https=${base + 1} `));
    assert.doesNotMatch(calls, new RegExp(`serve --https=${base} `));
  } finally {
    await cli(["stop"], env);
  }
});

test("a range whose first ports are busy adds no listener that stays, so no leak warning", async () => {
  const box = await sandbox();
  const base = await freePort();
  const busy: Server[] = [];
  const warnings: string[] = [];
  const onWarning = (warning: Error) => warnings.push(warning.name);
  process.on("warning", onWarning);
  try {
    for (let i = 0; i < 11; i++) busy.push(await occupy(base + i));
    const server = await startServer({
      ...box.config,
      port: 0,
      portRange: { from: base, to: base + 11 },
    });
    try {
      assert.equal(server.port, base + 11);
    } finally {
      await server.close();
    }
    await delay(50); // warnings are emitted on the next tick
    assert.deepEqual(warnings, []);
  } finally {
    process.off("warning", onWarning);
    for (const server of busy) await release(server);
  }
});

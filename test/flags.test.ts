// Server flags: what they accept, how a running server keeps its settings, and how --tailscale
// runs `tailscale serve` in the foreground for the server and removes it when the server stops.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { compareVersions } from "../node/version.js";
import { cli, fakeTailscale, http, sandbox, type FakeTailscale } from "./support.js";

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

// A fake tailscale in a folder next to the test's state folder.
async function fakeFor(
  box: { env: Record<string, string> },
  serveStatus: object = {},
  options: { failServe?: boolean; dnsName?: string } = {},
): Promise<FakeTailscale> {
  const dir = join(dirname(box.env.XDG_STATE_HOME ?? ""), "fake-tailscale");
  return fakeTailscale(dir, serveStatus, options);
}

async function waitGone(pid: number): Promise<boolean> {
  for (let i = 0; i < 50; i++) {
    try {
      process.kill(pid, 0);
    } catch {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

test("a bad port or host is refused, and a flag on a command without one is a usage error", async () => {
  const box = await sandbox();
  const port = await cli(["open", box.htmlFile, "--port", "70000"], box.env);
  assert.equal(port.code, 1);
  assert.match(port.stderr, /--port must be a port number from 1 to 65535, or auto/);

  const host = await cli(["open", box.htmlFile, "--host", "box/path"], box.env);
  assert.equal(host.code, 1);
  assert.match(host.stderr, /--host must be a host name/);

  const misuse = await cli(["read", "abc123", "--port", "8787"], box.env);
  assert.equal(misuse.code, 2);
  assert.match(misuse.stderr, /the server flags are for open, publish, wait and serve/);
});

test("the setup command is gone: nothing is saved between runs", async () => {
  const box = await sandbox();
  const run = await cli(["setup"], box.env);
  assert.equal(run.code, 2);
});

test("a host flag names the links and is accepted by the Host check", async () => {
  const box = await sandbox();
  const opened = await cli(["open", box.htmlFile, "--host", "box.local"], box.env);
  try {
    assert.equal(opened.code, 0, opened.stderr);
    const url = /Open in your browser: (\S+)/.exec(opened.stdout)?.[1] ?? "";
    const port = Number(/--port (\d+) --host box\.local/.exec(opened.stdout)?.[1]);
    assert.match(url, new RegExp(`^http://box\\.local:${port}/s/`));

    const path = new URL(url).pathname;
    const answer = await http(port, "GET", path, undefined, { Host: "box.local" });
    assert.equal(answer.status, 200);
    const foreign = await http(port, "GET", path, undefined, { Host: "evil.example" });
    assert.equal(foreign.status, 403);
  } finally {
    await cli(["stop"], box.env);
  }
});

test("a running server keeps its settings: omitted flags accept it, other flags are refused", async () => {
  const box = await sandbox();
  const port = await freePort();
  const first = await cli(["open", box.htmlFile, "--port", String(port)], box.env);
  try {
    assert.equal(first.code, 0, first.stderr);
    assert.match(first.stdout, new RegExp(`Served with: --port ${port}\\n`));

    assert.equal((await cli(["pending"], box.env)).code, 0);
    assert.equal((await cli(["open", box.htmlFile, "--port", "auto"], box.env)).code, 0);

    const other = await cli(["open", box.htmlFile, "--host", "box.local"], box.env);
    assert.equal(other.code, 1);
    assert.match(other.stderr, new RegExp(`already running with --port ${port}`));
    assert.match(other.stderr, /Run nitpick stop, then run the command again/);
  } finally {
    await cli(["stop"], box.env);
  }
});

test("--tailscale runs tailscale serve in the foreground, and stop removes that mapping", async () => {
  const box = await sandbox();
  const fake = await fakeFor(box);
  const env = { ...box.env, ...fake.env };
  const opened = await cli(["open", box.htmlFile, "--tailscale"], env);
  assert.equal(opened.code, 0, opened.stderr);
  assert.match(opened.stdout, /Open in your browser: https:\/\/box\.example\.test\/s\//);
  const port = Number(/Served with: --port (\d+)/.exec(opened.stdout)?.[1]);
  assert.ok(port > 0);
  assert.match(opened.stdout, /Served with: --port \d+ --host box\.example\.test --tailscale/);

  const calls = (await readFile(fake.log, "utf8")).split("\n");
  const serve = calls.find((line) => line.startsWith("serve --https"));
  assert.equal(serve, `serve --https=443 http://127.0.0.1:${port}`, "foreground, no --bg");
  assert.ok(!calls.some((line) => line.includes("--bg")), "no background serve");

  const pid = Number(readFileSync(fake.pidFile, "utf8"));
  assert.equal(await waitGone(pid), false, "the serve process runs while the server does");
  assert.match((await cli(["stop"], env)).stdout, /Stopped the nitpick server/);
  assert.equal(await waitGone(pid), true, "the serve process ends with the server");
});

test("--tailscale never replaces an existing mapping, and changes nothing", async () => {
  const box = await sandbox();
  const existing = {
    Web: { "box.example.test:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } } } },
  };
  const fake = await fakeFor(box, existing);
  const run = await cli(["open", box.htmlFile, "--tailscale"], { ...box.env, ...fake.env });
  assert.equal(run.code, 1);
  assert.match(
    run.stderr,
    /Tailscale already serves https:\/\/box\.example\.test for http:\/\/127\.0\.0\.1:9999/,
  );
  assert.match(run.stderr, /Not replacing it/);
  assert.doesNotMatch(await readFile(fake.log, "utf8"), /^serve --https/m);
  assert.equal(existsSync(join(box.config.stateDir, "agent.sock")), false, "no server was left");
});

test("--host with --tailscale must be the tailnet name", async () => {
  const box = await sandbox();
  const fake = await fakeFor(box);
  const run = await cli(["open", box.htmlFile, "--tailscale", "--host", "other.example.test"], {
    ...box.env,
    ...fake.env,
  });
  assert.equal(run.code, 1);
  assert.match(
    run.stderr,
    /--host other\.example\.test is not this computer's tailnet name, box\.example\.test/,
  );
});

test("a tailscale serve that fails stops the start and says why", async () => {
  const box = await sandbox();
  const fake = await fakeFor(box, {}, { failServe: true });
  const run = await cli(["open", box.htmlFile, "--tailscale"], { ...box.env, ...fake.env });
  assert.equal(run.code, 1);
  assert.match(run.stderr, /tailscale serve exited with code 1/);
  assert.match(run.stderr, /the feature is not enabled/);
  assert.equal(existsSync(join(box.config.stateDir, "agent.sock")), false);
});

test("--tailscale is refused while a server without it is running", async () => {
  const box = await sandbox();
  const fake = await fakeFor(box);
  const local = await cli(["open", box.htmlFile, "--port", "auto"], box.env);
  try {
    assert.equal(local.code, 0, local.stderr);
    const port = /--port (\d+)/.exec(local.stdout)?.[1];
    const run = await cli(["open", box.htmlFile, "--tailscale"], { ...box.env, ...fake.env });
    assert.equal(run.code, 1);
    assert.match(run.stderr, new RegExp(`already running with --port ${port},`));
    assert.match(run.stderr, /asked for --tailscale/);
  } finally {
    await cli(["stop"], box.env);
  }
});

test("compareVersions orders x.y.z versions", () => {
  assert.ok(compareVersions("0.2.0", "0.3.0") < 0);
  assert.equal(compareVersions("0.3.0", "0.3.0"), 0);
  assert.ok(compareVersions("1.0.0", "0.9.9") > 0);
  assert.ok(compareVersions("0.10.0", "0.9.0") > 0);
});

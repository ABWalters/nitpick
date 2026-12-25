// Server flags: what they accept, how a running server keeps its settings, how --public-url sets the
// address that links use, and how --tailscale serves the server's own port over HTTPS in the
// foreground.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { isAlive } from "../node/tailscale.js";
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
  options: { failServe?: boolean; dnsName?: string; serveOutput?: string } = {},
): Promise<FakeTailscale> {
  const dir = join(dirname(box.env.XDG_STATE_HOME ?? ""), "fake-tailscale");
  return fakeTailscale(dir, serveStatus, options);
}

async function waitGone(pid: number): Promise<boolean> {
  for (let i = 0; i < 50; i++) {
    if (!isAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return false;
}

test("a bad port or public address is refused, and a flag on a command without one is a usage error", async () => {
  const box = await sandbox();
  const port = await cli(["open", box.htmlFile, "--port", "70000"], box.env);
  assert.equal(port.code, 1);
  assert.match(
    port.stderr,
    /--port must be a port number from 1 to 65535, a range such as 8787-8800, or auto/,
  );

  const bare = await cli(["open", box.htmlFile, "--public-url", "box.local"], box.env);
  assert.equal(bare.code, 1);
  assert.match(
    bare.stderr,
    /--public-url must be a full address such as https:\/\/box\.example\.test/,
  );

  const scheme = await cli(["open", box.htmlFile, "--public-url", "ftp://box.local"], box.env);
  assert.equal(scheme.code, 1);
  assert.match(scheme.stderr, /--public-url must start with https:\/\/ or http:\/\//);

  const path = await cli(
    ["open", box.htmlFile, "--public-url", "https://box.example.test/x"],
    box.env,
  );
  assert.equal(path.code, 1);
  assert.match(path.stderr, /must be the origin only/);

  const old = await cli(["open", box.htmlFile, "--host", "box.local"], box.env);
  assert.equal(old.code, 2, "the old --host name is gone, with no alias");

  const misuse = await cli(["read", "abc123", "--port", "8787"], box.env);
  assert.equal(misuse.code, 2);
  assert.match(misuse.stderr, /the server flags are for open, publish, wait and serve/);
});

test("the setup command is gone: nothing is saved between runs", async () => {
  const box = await sandbox();
  const run = await cli(["setup"], box.env);
  assert.equal(run.code, 2);
});

test("a public URL of a host name is used as the links' origin and accepted by the Host check", async () => {
  const box = await sandbox();
  const opened = await cli(
    ["open", box.htmlFile, "--public-url", "http://box.local", "--port", "auto"],
    box.env,
  );
  try {
    assert.equal(opened.code, 0, opened.stderr);
    const url = /Open in your browser: (\S+)/.exec(opened.stdout)?.[1] ?? "";
    assert.match(url, /^http:\/\/box\.local\/s\//);
    const port = Number(/--port (\d+)/.exec(opened.stdout)?.[1]);
    const path = new URL(url).pathname;
    assert.equal((await http(port, "GET", path, undefined, { Host: "box.local" })).status, 200);
    assert.equal((await http(port, "GET", path, undefined, { Host: "evil.example" })).status, 403);
  } finally {
    await cli(["stop"], box.env);
  }
});

test("a public URL with a port is used verbatim, for a proxy that serves it over HTTPS", async () => {
  const box = await sandbox();
  const opened = await cli(
    ["open", box.htmlFile, "--public-url", "https://box.example.test:8443", "--port", "auto"],
    box.env,
  );
  try {
    assert.equal(opened.code, 0, opened.stderr);
    assert.match(opened.stdout, /Open in your browser: https:\/\/box\.example\.test:8443\/s\//);
    assert.match(
      opened.stdout,
      /Served with: --port \d+ --public-url https:\/\/box\.example\.test:8443/,
    );
    const port = Number(/--port (\d+)/.exec(opened.stdout)?.[1]);
    const path = new URL(/Open in your browser: (\S+)/.exec(opened.stdout)?.[1] ?? "").pathname;
    assert.equal(
      (await http(port, "GET", path, undefined, { Host: "box.example.test" })).status,
      200,
    );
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

    const other = await cli(["open", box.htmlFile, "--public-url", "http://box.local"], box.env);
    assert.equal(other.code, 1);
    assert.match(other.stderr, new RegExp(`already running with --port ${port},`));
    assert.match(other.stderr, /Run nitpick stop, then run the command again/);
  } finally {
    await cli(["stop"], box.env);
  }
});

test("--tailscale serves the server's port over HTTPS, in the foreground, and stop removes it", async () => {
  const box = await sandbox();
  const fake = await fakeFor(box);
  const env = { ...box.env, ...fake.env };
  const port = await freePort();
  const opened = await cli(["open", box.htmlFile, "--port", String(port), "--tailscale"], env);
  assert.equal(opened.code, 0, opened.stderr);
  assert.match(
    opened.stdout,
    new RegExp(`Open in your browser: https://box\\.example\\.test:${port}/s/`),
  );
  assert.match(opened.stdout, new RegExp(`Served with: --port ${port} --tailscale`));

  const calls = (await readFile(fake.log, "utf8")).split("\n");
  assert.ok(
    calls.includes(`serve --https=${port} http://127.0.0.1:${port}`),
    "foreground, same port",
  );
  assert.ok(!calls.some((line) => line.includes("--bg")), "no background serve");

  const pid = Number(readFileSync(fake.pidFile, "utf8"));
  assert.equal(await waitGone(pid), false, "the serve process runs while the server does");
  assert.match((await cli(["stop"], env)).stdout, /Stopped the nitpick server/);
  assert.equal(await waitGone(pid), true, "the serve process ends with the server");
});

test("--port auto with --tailscale picks a port and serves it on the same HTTPS port", async () => {
  const box = await sandbox();
  const fake = await fakeFor(box);
  const env = { ...box.env, ...fake.env };
  const opened = await cli(["open", box.htmlFile, "--tailscale", "--port", "auto"], env);
  try {
    assert.equal(opened.code, 0, opened.stderr);
    const port = Number(/Served with: --port (\d+)/.exec(opened.stdout)?.[1]);
    assert.ok(port > 0);
    assert.match(opened.stdout, new RegExp(`https://box\\.example\\.test:${port}/s/`));
    assert.ok((await readFile(fake.log, "utf8")).includes(`serve --https=${port} `));
  } finally {
    await cli(["stop"], env);
  }
});

test("--tailscale with --public-url is a usage error, since tailscale sets the address", async () => {
  const box = await sandbox();
  const fake = await fakeFor(box);
  const run = await cli(
    ["open", box.htmlFile, "--tailscale", "--public-url", "https://box.example.test"],
    { ...box.env, ...fake.env },
  );
  assert.equal(run.code, 2);
  assert.match(run.stderr, /--public-url cannot be used with --tailscale, which sets the address/);
  assert.equal(existsSync(join(box.config.stateDir, "agent.sock")), false, "no server was started");
});

test("--tailscale never replaces an existing mapping on its port, and changes nothing", async () => {
  const box = await sandbox();
  const port = await freePort();
  const existing = {
    Web: {
      [`box.example.test:${port}`]: { Handlers: { "/": { Proxy: "http://127.0.0.1:9999" } } },
    },
  };
  const fake = await fakeFor(box, existing);
  const run = await cli(["open", box.htmlFile, "--port", String(port), "--tailscale"], {
    ...box.env,
    ...fake.env,
  });
  assert.equal(run.code, 1);
  assert.match(
    run.stderr,
    new RegExp(
      `Tailscale already serves port ${port} on https://box\\.example\\.test:${port} for http://127\\.0\\.0\\.1:9999`,
    ),
  );
  assert.match(run.stderr, /Not replacing it/);
  assert.doesNotMatch(await readFile(fake.log, "utf8"), /^serve --https/m);
  assert.equal(existsSync(join(box.config.stateDir, "agent.sock")), false, "no server was left");
});

test("--tailscale refuses a port that a TCP service already uses on the tailnet", async () => {
  const box = await sandbox();
  const port = await freePort();
  const fake = await fakeFor(box, { TCP: { [String(port)]: { HTTPS: true } } });
  const run = await cli(["open", box.htmlFile, "--port", String(port), "--tailscale"], {
    ...box.env,
    ...fake.env,
  });
  assert.equal(run.code, 1);
  assert.match(run.stderr, /for a TCP service/);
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

test("a serve that does not name this server's address fails the start, and is killed", async () => {
  const box = await sandbox();
  const login =
    "Serve is not enabled on your tailnet. To enable it, visit: https://login.tailscale.com/f/serve?node=abc";
  const fake = await fakeFor(box, {}, { serveOutput: login });
  const env = { ...box.env, ...fake.env };
  const run = await cli(["open", box.htmlFile, "--port", "auto", "--tailscale"], env);
  assert.equal(run.code, 1);
  assert.match(run.stderr, /did not print https:\/\/box\.example\.test within 10s/);
  assert.match(run.stderr, /login\.tailscale\.com\/f\/serve/, "the output is shown to the user");
  assert.equal(existsSync(join(box.config.stateDir, "agent.sock")), false, "no server was left");
  assert.equal(existsSync(join(box.config.stateDir, "tailscale-serve.json")), false);
  const servePid = Number(readFileSync(fake.pidFile, "utf8"));
  assert.equal(await waitGone(servePid), true, "the serve process was killed");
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

test("a serve left by a killed server is ended by the next stop, and nothing else is touched", async () => {
  const box = await sandbox();
  const fake = await fakeFor(box);
  const env = { ...box.env, ...fake.env };
  const port = await freePort();
  const opened = await cli(["open", box.htmlFile, "--port", String(port), "--tailscale"], env);
  assert.equal(opened.code, 0, opened.stderr);

  // The server's pid is in its lock file. SIGKILL gives it no chance to stop its serve.
  const serverPid = Number(readFileSync(join(box.config.stateDir, "server.lock"), "utf8"));
  const servePid = Number(readFileSync(fake.pidFile, "utf8"));
  process.kill(serverPid, "SIGKILL");
  assert.equal(await waitGone(serverPid), true);
  assert.equal(isAlive(servePid), true, "the serve outlives the killed server");

  const stopped = await cli(["stop"], env);
  assert.match(stopped.stdout, new RegExp(`Ended the tailscale serve on port ${port}`));
  assert.equal(await waitGone(servePid), true, "the orphaned serve was ended");
  assert.equal(existsSync(join(box.config.stateDir, "tailscale-serve.json")), false);
});

test("every server start ends an orphaned serve, even without --tailscale", async () => {
  const box = await sandbox();
  const fake = await fakeFor(box);
  const env = { ...box.env, ...fake.env };
  const port = await freePort();
  const opened = await cli(["open", box.htmlFile, "--port", String(port), "--tailscale"], env);
  assert.equal(opened.code, 0, opened.stderr);
  const serverPid = Number(readFileSync(join(box.config.stateDir, "server.lock"), "utf8"));
  const servePid = Number(readFileSync(fake.pidFile, "utf8"));
  process.kill(serverPid, "SIGKILL");
  assert.equal(await waitGone(serverPid), true);
  assert.equal(isAlive(servePid), true, "the serve outlives the killed server");

  // A plain start, with no tailscale flag, runs in the background server, so its message is in
  // the server log.
  const plain = await cli(["open", box.htmlFile, "--port", "auto"], box.env);
  try {
    assert.equal(plain.code, 0, plain.stderr);
    assert.equal(await waitGone(servePid), true, "the orphaned serve was ended by the plain start");
    const log = await readFile(join(box.config.stateDir, "server.log"), "utf8");
    assert.match(
      log,
      new RegExp(`ended a tailscale serve on port ${port} left by a killed server`),
    );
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

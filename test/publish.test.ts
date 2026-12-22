// Pages, their files, versions, replies and the browser API, at the HTTP and command boundary.
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { startServer } from "../node/server.js";
import { cli, http, parseOpen, sandbox, sendRound } from "./support.js";

// A Send with posts of your own choosing.
function sendPosts(port: number, token: string, id: string, posts: unknown[]) {
  return http(
    port,
    "POST",
    `/s/${token}/nitpick/rounds`,
    JSON.stringify({ id, revision: 1, posts, answers: [] }),
    {
      "Content-Type": "application/json",
    },
  );
}

async function siteFolder(): Promise<{
  dir: string;
  env: Record<string, string>;
  config: import("../node/config.js").Config;
}> {
  const box = await sandbox();
  const dir = dirname(box.htmlFile);
  await mkdir(join(dir, "site", "img"), { recursive: true });
  return { dir, env: box.env, config: box.config };
}

test("a page loads its own files, reports missing ones, and serves its script", async () => {
  const { dir, env, config } = await siteFolder();
  const page = join(dir, "site", "page.html");
  await writeFile(
    page,
    `<!doctype html><html><head><title>Site</title>
     <link rel="stylesheet" href="tokens.css"><link rel="stylesheet" href="img/missing.css">
     </head><body><h1>Site</h1></body></html>`,
  );
  await writeFile(join(dir, "site", "tokens.css"), "h1{color:red}");
  const server = await startServer(config);
  try {
    const opened = await cli(["open", page, "--asset", join(dir, "site", "tokens.css")], env);
    assert.equal(opened.code, 0, opened.stderr);
    assert.match(opened.stderr, /img\/missing\.css, which is not published/);
    const { token } = parseOpen(opened.stdout);

    const css = await http(server.port, "GET", `/s/${token}/tokens.css`, undefined);
    assert.equal(css.status, 200);
    assert.equal(css.body, "h1{color:red}");
    assert.equal(
      (await http(server.port, "GET", `/s/${token}/img/missing.css`, undefined)).status,
      404,
    );

    const served = await http(server.port, "GET", `/s/${token}/`, undefined);
    assert.match(
      served.body,
      /<meta name="viewport" content="width=device-width, initial-scale=1">/,
    );

    const script = await http(server.port, "GET", "/nitpick.js", undefined);
    assert.equal(script.status, 200);
    assert.match(script.body, /nitpick-ui/);
    assert.doesNotMatch(script.body, /^import /m, "the served script must not import at run time");
  } finally {
    await server.close();
  }
});

test("files outside the page's folder are refused, from the command and from links", async () => {
  const { dir, env, config } = await siteFolder();
  await writeFile(join(dir, "secret.css"), "x");
  const page = join(dir, "site", "page.html");
  await writeFile(
    page,
    `<!doctype html><html><head><link rel="stylesheet" href="../secret.css"></head><body></body></html>`,
  );
  const server = await startServer(config);
  try {
    const flag = await cli(["open", page, "--asset", join(dir, "secret.css")], env);
    assert.equal(flag.code, 1);
    assert.match(flag.stderr, /outside the page's folder/);

    const link = await cli(["open", page], env);
    assert.equal(link.code, 1);
    assert.match(link.stderr, /"\.\.\/secret\.css", outside the page's folder/);
  } finally {
    await server.close();
  }
});

test("a new version keeps the link, and earlier versions stay reachable", async () => {
  const { dir, env, config } = await siteFolder();
  const first = join(dir, "site", "one.html");
  const second = join(dir, "site", "two.html");
  await writeFile(first, "<!doctype html><title>Board</title><h1>First</h1>");
  await writeFile(second, "<!doctype html><title>Board</title><h1>Second</h1>");
  const server = await startServer(config);
  try {
    const opened = parseOpen((await cli(["open", first], env)).stdout);
    const published = await cli(["publish", opened.id, second], env);
    assert.equal(published.code, 0, published.stderr);
    assert.match(published.stdout, /version 2 of session/);

    const latest = await http(server.port, "GET", `/s/${opened.token}/`, undefined);
    assert.match(latest.body, /Second/);
    const old = await http(server.port, "GET", `/s/${opened.token}/v/1/`, undefined);
    assert.match(old.body, /First/);
    assert.equal(
      (await http(server.port, "GET", `/s/${opened.token}/v/3/`, undefined)).status,
      404,
    );
  } finally {
    await server.close();
  }
});

test("a reply can resolve a thread, and a stale resolve is kept but refused", async () => {
  const box = await sandbox();
  const server = await startServer(box.config);
  try {
    const { id, token } = parseOpen((await cli(["open", box.htmlFile], box.env)).stdout);
    await sendRound(server.port, token, "round-a-0001", "tidy the header");
    const thread = "thread-round-a-0001";
    await sendPosts(server.port, token, "round-b-0002", [
      { do: "add", id: "post-round-b-0002", thread, body: "and the footer too" },
    ]);

    // The agent read only the first post, so its resolve must not close the thread.
    const stale = await cli(
      ["reply", id, thread, "--seen", "post-round-a-0001", "--resolve", "header tidied"],
      box.env,
    );
    assert.equal(stale.code, 0, stale.stderr);
    assert.match(stale.stdout, /did NOT resolve/);
    assert.match(
      (await cli(["show", id], box.env)).stdout,
      /## Thread thread-round-a-0001 \(note, open/,
    );

    const fresh = await cli(
      ["reply", id, thread, "--seen", "post-round-b-0002", "--resolve", "footer too"],
      box.env,
    );
    assert.match(fresh.stdout, /resolved it/);
    assert.match(
      (await cli(["show", id], box.env)).stdout,
      /## Thread thread-round-a-0001 \(note, resolved/,
    );

    const session = JSON.parse(
      (await http(server.port, "GET", `/s/${token}/nitpick/session`, undefined)).body,
    );
    assert.equal(session.session.id, id);
    assert.equal(session.session.log.length, 4);
  } finally {
    await server.close();
  }
});

test("a round the version cannot take is refused, and read names the reply command", async () => {
  const box = await sandbox();
  const server = await startServer(box.config);
  try {
    const { id, token } = parseOpen((await cli(["open", box.htmlFile], box.env)).stdout);
    const lines = {
      do: "start",
      id: "post-lines-0001",
      thread: "thread-lines-0001",
      kind: "change",
      anchor: { type: "lines", path: "a.md", from: 1, to: 2, quote: "x" },
      body: "why",
    };
    const refused = await sendPosts(server.port, token, "round-lines-01", [lines]);
    assert.equal(refused.status, 400);

    await sendRound(server.port, token, "round-read-01", "a note");
    const read = await cli(["read", id], box.env);
    assert.match(
      read.stdout,
      new RegExp(
        `nitpick reply ${id} thread-round-read-01 --seen post-round-read-01 "<your reply>"`,
      ),
    );
  } finally {
    await server.close();
  }
});

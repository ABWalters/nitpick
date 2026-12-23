// `wait <file>`: the link is printed before the command blocks, a Send ends the wait with the next
// command, and a changed page keeps its link while an unchanged one is not published again.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { cli, parseOpen, sandbox, sendRound, startCli } from "./support.js";

// Resolves with the first match of pattern in what the child has printed, and everything printed
// up to it. Reads as it arrives, so a line printed before the command blocks is seen while the
// command is still running.
function untilOutput(
  child: ChildProcess,
  pattern: RegExp,
): Promise<{ match: RegExpExecArray; text: string }> {
  return new Promise((resolve, reject) => {
    let text = "";
    const onData = (chunk: Buffer) => {
      text += chunk.toString();
      const match = pattern.exec(text);
      if (match) {
        child.stdout?.off("data", onData);
        resolve({ match, text });
      }
    };
    child.stdout?.on("data", onData);
    child.once("exit", () => reject(new Error(`exited before printing ${pattern}: ${text}`)));
  });
}

test("wait <file> prints the link before it blocks, then names the next command after a Send", async () => {
  const box = await sandbox();
  const waiting = startCli(["wait", box.htmlFile], box.env);
  const { match, text } = await untilOutput(waiting.child, /Open in your browser: (\S+)/);
  assert.equal(waiting.child.exitCode, null, "the command is still waiting when the link shows");

  const id = /as session (\S+),/.exec(text)?.[1] ?? "";
  assert.ok(id, `the publish line names the session: ${text}`);
  const url = new URL(match[1] ?? "");
  const sent = await sendRound(
    Number(url.port),
    url.pathname.split("/")[2] ?? "",
    "round12345",
    "Shorten",
  );
  assert.equal(sent.status, 201, sent.body);

  const done = await waiting.done;
  assert.equal(done.code, 0, done.stderr);
  assert.match(
    done.stdout,
    new RegExp(`session ${id} has 1 unread round\\(s\\)\\. Run: nitpick read ${id}`),
  );
  assert.equal((await cli(["stop"], box.env)).code, 0);
});

test("wait <file> keeps the link of a changed page, and does not publish an unchanged one", async () => {
  const box = await sandbox();
  const opened = parseOpen((await cli(["open", box.htmlFile], box.env)).stdout);
  const link = `/s/${opened.token}/`;

  // Unchanged: the same link, and no new version.
  const same = startCli(["wait", box.htmlFile], box.env);
  const sameOut = await untilOutput(same.child, /Open in your browser: (\S+)/);
  assert.match(sameOut.text, /has not changed since its last version/);
  const sameUrl = new URL(sameOut.match[1] ?? "");
  assert.equal(sameUrl.pathname, link);
  await sendRound(Number(sameUrl.port), opened.token, "round00001", "one");
  assert.equal((await same.done).code, 0);

  // Changed: a new version under the same link.
  await writeFile(box.htmlFile, "<!doctype html><title>Board</title><h1>Board, changed</h1>");
  const changed = startCli(["wait", box.htmlFile], box.env);
  const changedOut = await untilOutput(changed.child, /Open in your browser: (\S+)/);
  assert.match(changedOut.text, /Published version 2 of session \S+\. Same link\./);
  const url = new URL(changedOut.match[1] ?? "");
  assert.equal(url.pathname, link);
  await sendRound(Number(url.port), opened.token, "round00002", "two");
  const done = await changed.done;
  assert.equal(done.code, 0, done.stderr);
  assert.equal((await cli(["stop"], box.env)).code, 0);
});

test("commands that finish together each record their page", async () => {
  const box = await sandbox();
  const files = [1, 2, 3].map((n) => join(dirname(box.htmlFile), `page${n}.html`));
  for (const file of files)
    await writeFile(file, `<!doctype html><title>P</title><h1>${file}</h1>`);
  const runs = await Promise.all(files.map((file) => cli(["open", file], box.env)));
  for (const run of runs) assert.equal(run.code, 0, run.stderr);

  const index = JSON.parse(
    await readFile(join(box.config.stateDir, "sources.json"), "utf8"),
  ) as Record<string, { id: string }>;
  assert.deepEqual(Object.keys(index).sort(), files.map((file) => resolve(file)).sort());
  assert.equal((await cli(["stop"], box.env)).code, 0);
});

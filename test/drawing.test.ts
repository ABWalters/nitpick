// Drawings and place names: the rules for drawing anchors, the text an agent reads, and the picture
// route at the HTTP boundary.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { MAX_STROKES } from "../core/drawing.js";
import { toMarkdown } from "../core/markdown.js";
import { accept, rounds, type RoundEntry } from "../core/session.js";
import type { Session } from "../core/types.js";
import { startServer } from "../node/server.js";
import { cli, http, parseOpen, sandbox } from "./support.js";

// A 1x1 transparent PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

const ON = {
  locator: { kind: "selector" as const, value: ":scope > main > section:nth-of-type(2)" },
  label: "Review",
  context: "Direction A › Numbered steps",
};

function drawingAnchor(
  file: string,
  strokes: [number, number][][] = [
    [
      [1, 2],
      [3, 4],
    ],
  ],
) {
  return {
    type: "drawing" as const,
    on: ON,
    size: [320, 180] as [number, number],
    viewport: [400, 800] as [number, number],
    strokes,
    touches: [
      {
        ref: { locator: { kind: "selector" as const, value: ":scope > p" }, label: "Review" },
        box: [4, 4, 80, 20] as [number, number, number, number],
      },
    ],
    picture: { file, source: "sketch" as const },
  };
}

function session(): Session {
  return {
    format: 1,
    id: "abc123",
    title: "Board",
    revisions: [{ n: 1, sha256: "x", at: "2026-01-01T00:00:00Z" }],
    log: [],
    ackedThrough: 0,
  };
}

function roundWith(anchor: unknown): RoundEntry {
  return {
    type: "round",
    id: "round-draw-0001",
    revision: 1,
    at: "2026-01-01T00:01:00Z",
    posts: [
      {
        do: "start",
        id: "post-draw-0001",
        thread: "thread-draw-0001",
        kind: "change",
        anchor: anchor as never,
        body: "make this shorter",
      },
    ],
    answers: [],
  };
}

const FILE = "a".repeat(64) + ".png";

test("a drawing anchor is accepted within the limits and refused beyond them", () => {
  const ok = accept(session(), roundWith(drawingAnchor(FILE)));
  assert.ok(ok.ok, ok.ok ? "" : ok.error);

  const tooMany = Array.from({ length: MAX_STROKES + 1 }, () => [[1, 1]] as [number, number][]);
  const many = accept(session(), roundWith(drawingAnchor(FILE, tooMany)));
  assert.equal(many.ok, false);

  const badName = accept(session(), roundWith(drawingAnchor("../secret.png")));
  assert.equal(badName.ok, false);

  const empty = accept(session(), roundWith(drawingAnchor(FILE, [[]])));
  assert.equal(empty.ok, false);

  const noStrokes = accept(session(), roundWith(drawingAnchor(FILE, [])));
  assert.equal(noStrokes.ok, false);
});

test("the text for an agent gives the place of an element and the path of its picture", () => {
  const ok = accept(session(), roundWith(drawingAnchor(FILE)));
  assert.ok(ok.ok);
  const text = toMarkdown(ok.value.session, rounds(ok.value.session), (file) => `/state/${file}`);
  assert.match(
    text,
    /drawing \(1 stroke\) on element "Review" under "Direction A › Numbered steps"/,
  );
  assert.match(text, new RegExp(`Picture \\(open it to see what was drawn\\): /state/${FILE}`));
});

test("an element target says which heading it is under", () => {
  const entry = roundWith({
    type: "element",
    on: { ...ON, locator: { kind: "selector", value: ":scope > p" } },
  });
  const ok = accept(session(), entry);
  assert.ok(ok.ok);
  const text = toMarkdown(ok.value.session, rounds(ok.value.session));
  assert.match(text, /element "Review" under "Direction A › Numbered steps"/);
});

test("a picture is stored by content, served back as PNG, and must exist before a round uses it", async () => {
  const box = await sandbox();
  const server = await startServer(box.config);
  try {
    const { id, token } = parseOpen((await cli(["open", box.htmlFile], box.env)).stdout);
    const body = (bytes: Buffer) => JSON.stringify({ png: bytes.toString("base64") });
    const json = { "Content-Type": "application/json" };

    const notPng = await http(
      server.port,
      "POST",
      `/s/${token}/nitpick/pictures`,
      body(Buffer.from("hello")),
      json,
    );
    assert.equal(notPng.status, 400);
    assert.match(notPng.body, /PNG/);

    const huge = Buffer.concat([PNG, Buffer.alloc(2 * 1024 * 1024 + 1)]);
    const tooLarge = await http(
      server.port,
      "POST",
      `/s/${token}/nitpick/pictures`,
      body(huge),
      json,
    );
    assert.equal(tooLarge.status, 413);

    const saved = await http(server.port, "POST", `/s/${token}/nitpick/pictures`, body(PNG), json);
    assert.equal(saved.status, 201);
    const file = JSON.parse(saved.body).file as string;
    assert.equal(file, `${createHash("sha256").update(PNG).digest("hex")}.png`);
    const again = await http(server.port, "POST", `/s/${token}/nitpick/pictures`, body(PNG), json);
    assert.equal(JSON.parse(again.body).file, file);

    const served = await http(
      server.port,
      "GET",
      `/s/${token}/nitpick/pictures/${file}`,
      undefined,
    );
    assert.equal(served.status, 200);
    const missing = await http(
      server.port,
      "GET",
      `/s/${token}/nitpick/pictures/${"c".repeat(64)}.png`,
      undefined,
    );
    assert.equal(missing.status, 404);

    const unsaved = roundWith(drawingAnchor("b".repeat(64) + ".png"));
    const refused = await http(
      server.port,
      "POST",
      `/s/${token}/nitpick/rounds`,
      JSON.stringify({ id: unsaved.id, revision: 1, posts: unsaved.posts, answers: [] }),
      json,
    );
    assert.equal(refused.status, 400);
    assert.match(refused.body, /was not saved/);

    const used = roundWith(drawingAnchor(file));
    const sent = await http(
      server.port,
      "POST",
      `/s/${token}/nitpick/rounds`,
      JSON.stringify({ id: used.id, revision: 1, posts: used.posts, answers: [] }),
      json,
    );
    assert.equal(sent.status, 201);

    const read = await cli(["read", id], box.env);
    assert.equal(read.code, 0);
    const path = /Picture \(open it to see what was drawn\): (\S+)/.exec(read.stdout)?.[1];
    assert.ok(path?.startsWith("/"), `the read output names an absolute path:\n${read.stdout}`);
    assert.match(path ?? "", new RegExp(`${file}$`));
  } finally {
    await server.close();
  }
});

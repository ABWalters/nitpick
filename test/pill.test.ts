// The pill's rule: which buttons each state shows.
import assert from "node:assert/strict";
import { test } from "node:test";
import { pillShape, type PillInput } from "../browser/toolbar/pill.js";

const idle: PillInput = {
  sending: false,
  drawing: null,
  commenting: false,
  failed: false,
  justSent: false,
  comments: 0,
  unsent: 0,
  replies: 0,
  questions: 0,
  newVersion: null,
  rounds: { sent: 0, read: 0 },
  ack: "",
};

const main = (input: Partial<PillInput>) => pillShape({ ...idle, ...input }).main.label;
const beside = (input: Partial<PillInput>) =>
  pillShape({ ...idle, ...input }).middle.map((b) => b.label);

test("with something unsent, a question or reply comes before Send, then a new version", () => {
  const all = { unsent: 2, comments: 2, newVersion: 2 };
  assert.equal(main({ ...all, replies: 1, questions: 1 }), "Next reply");
  assert.deepEqual(beside({ ...all, questions: 1 }), ["", "Send"]);
  assert.equal(pillShape({ ...idle, ...all, questions: 1 }).lead?.dot, true);
  assert.equal(main(all), "Send");
});

test("with nothing unsent, a new version comes first", () => {
  assert.equal(main({ newVersion: 2, replies: 1 }), "Open version 2");
  assert.equal(main({ replies: 1 }), "Next reply");
  assert.equal(main({}), "Comment");
});

test("states that take over the pill", () => {
  assert.equal(main({ sending: true, unsent: 1 }), "Sending…");
  assert.equal(main({ failed: true, unsent: 1 }), "Try again");
  assert.equal(main({ commenting: true }), "Done");
  assert.equal(main({ commenting: true, unsent: 1 }), "Send");
  assert.equal(pillShape({ ...idle, drawing: { strokes: 0, saving: false } }).main.off, true);
});

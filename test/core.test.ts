// The data rules, without any server: rounds, replies, threads and the text an agent reads.
import assert from "node:assert/strict";
import { test } from "node:test";
import { toMarkdown } from "../core/markdown.js";
import { accept, reply, rounds, type RoundEntry } from "../core/session.js";
import { threadsOf } from "../core/threads.js";
import type { Post, Session } from "../core/types.js";

const element = {
  type: "element" as const,
  on: { locator: { kind: "authored" as const, value: "nav-save" }, label: "Save" },
};

function empty(): Session {
  return {
    format: 1,
    id: "abc123",
    title: "Board",
    revisions: [{ n: 1, sha256: "x", at: "2026-01-01T00:00:00Z" }],
    log: [],
    ackedThrough: 0,
  };
}

function round(id: string, posts: Post[], answers: RoundEntry["answers"] = []): RoundEntry {
  return { type: "round", id, revision: 1, at: "2026-01-01T00:01:00Z", posts, answers };
}

function mustAccept(session: Session, entry: RoundEntry): Session {
  const result = accept(session, entry);
  assert.ok(result.ok, result.ok ? "" : result.error);
  return result.value.session;
}

test("a reply that resolves a thread after the reviewer wrote again is kept but not resolved", () => {
  let session = mustAccept(
    empty(),
    round("round-1-aaaa", [
      {
        do: "start",
        id: "post-1-aaaa",
        thread: "thread-1",
        kind: "change",
        anchor: element,
        body: "Make it blue",
      },
    ]),
  );
  const first = reply(session, {
    id: "reply-1",
    at: "t",
    thread: "thread-1",
    body: "Done",
    resolve: false,
  });
  assert.ok(first.ok);
  session = first.value.session;

  session = mustAccept(
    session,
    round("round-2-bbbb", [
      { do: "add", id: "post-2-bbbb", thread: "thread-1", body: "Not that blue" },
    ]),
  );
  // The agent read post-1 only, so its resolve must not close the newer comment.
  const stale = reply(session, {
    id: "reply-2",
    at: "t",
    thread: "thread-1",
    body: "Changed it",
    resolve: true,
    seen: "post-1-aaaa",
  });
  assert.ok(stale.ok);
  assert.equal(stale.value.resolved, false);
  assert.match(stale.value.refusal ?? "", /wrote again/);
  session = stale.value.session;
  const [afterStale] = threadsOf(session);
  assert.equal(afterStale?.state, "open");
  assert.equal(afterStale?.awaiting, "you");
  assert.equal(session.log.at(-1)?.type, "reply");

  // With the newest post as `seen`, the resolve goes through.
  const fresh = reply(session, {
    id: "reply-3",
    at: "t",
    thread: "thread-1",
    body: "Fixed",
    resolve: true,
    seen: "post-2-bbbb",
  });
  assert.ok(fresh.ok);
  assert.equal(fresh.value.resolved, true);
  assert.equal(threadsOf(fresh.value.session)[0]?.state, "resolved");

  // A new comment on a resolved thread reopens it.
  const reopened = mustAccept(
    fresh.value.session,
    round("round-3-cccc", [
      { do: "add", id: "post-3-cccc", thread: "thread-1", body: "Still wrong" },
    ]),
  );
  assert.equal(threadsOf(reopened)[0]?.state, "open");
});

test("a round is refused when it names an unknown thread, repeats a post, or has no content", () => {
  const session = mustAccept(
    empty(),
    round("round-1-aaaa", [
      {
        do: "start",
        id: "post-1-aaaa",
        thread: "thread-1",
        kind: "note",
        anchor: { type: "page" },
        body: "Hi",
      },
    ]),
  );
  const unknown = accept(
    session,
    round("round-2-bbbb", [{ do: "resolve", id: "post-2-bbbb", thread: "nope" }]),
  );
  assert.equal(unknown.ok, false);
  assert.match(unknown.ok ? "" : unknown.error, /no thread nope/);

  const repeated = accept(
    session,
    round("round-3-cccc", [{ do: "add", id: "post-1-aaaa", thread: "thread-1", body: "again" }]),
  );
  assert.equal(repeated.ok, false);

  const noContent = accept(session, round("round-4-dddd", []));
  assert.equal(noContent.ok, false);
});

test("an answer keeps its labels and cannot choose an option that was not offered", () => {
  const offered = [
    { value: "a", label: "Tabs" },
    { value: "b", label: "Sidebar" },
  ];
  const prompt = "Which navigation?";
  const ok = accept(
    empty(),
    round("round-1-aaaa", [], [{ ask: "nav", prompt, offered, chosen: [offered[0]!] }]),
  );
  assert.ok(ok.ok);
  assert.equal(ok.ok && ok.value.round.answers[0]?.chosen[0]?.label, "Tabs");

  const bad = accept(
    empty(),
    round(
      "round-2-bbbb",
      [],
      [{ ask: "nav", prompt, offered, chosen: [{ value: "z", label: "Grid" }] }],
    ),
  );
  assert.equal(bad.ok, false);
});

test("the text for an agent gives the target, the earlier talk and a ready reply command", () => {
  let session = mustAccept(
    empty(),
    round("round-1-aaaa", [
      {
        do: "start",
        id: "post-1-aaaa",
        thread: "thread-1",
        kind: "change",
        anchor: element,
        body: "Make it blue",
      },
    ]),
  );
  const replied = reply(session, {
    id: "reply-1",
    at: "t",
    thread: "thread-1",
    body: "Done",
    resolve: false,
  });
  assert.ok(replied.ok);
  session = replied.value.session;
  session = mustAccept(
    session,
    round(
      "round-2-bbbb",
      [{ do: "add", id: "post-2-bbbb", thread: "thread-1", body: "Darker, please" }],
      [
        {
          ask: "nav",
          prompt: "Which navigation?",
          offered: [{ value: "a", label: "Tabs" }],
          chosen: [{ value: "a", label: "Tabs" }],
        },
      ],
    ),
  );
  const text = toMarkdown(session, rounds(session).slice(-1));

  assert.match(text, /Target: element "Save" \(id "nav-save"\)/);
  assert.match(text, /Earlier conversation:\n- reviewer \(round 1\): Make it blue\n- agent: Done/);
  assert.match(text, /New:\n- reviewer \(round 2\): Darker, please/);
  assert.match(text, /nitpick reply abc123 thread-1 --seen post-2-bbbb "<your reply>"/);
  assert.match(text, /--seen post-2-bbbb --resolve "<your reply>"/);
  assert.match(text, /"Which navigation\?" \(nav\): Tabs/);
});

test("a reply written after the newest comment still appears in the history", () => {
  let session = mustAccept(
    empty(),
    round("round-1-aaaa", [
      {
        do: "start",
        id: "post-1-aaaa",
        thread: "thread-1",
        kind: "note",
        anchor: { type: "page" },
        body: "First",
      },
    ]),
  );
  const replied = reply(session, {
    id: "reply-1",
    at: "t",
    thread: "thread-1",
    body: "Thanks",
    resolve: false,
  });
  assert.ok(replied.ok);
  session = mustAccept(
    replied.value.session,
    round("round-2-bbbb", [{ do: "add", id: "post-2-bbbb", thread: "thread-1", body: "One more" }]),
  );
  const agentLater = reply(session, {
    id: "reply-2",
    at: "t",
    thread: "thread-1",
    body: "Noted",
    resolve: false,
  });
  assert.ok(agentLater.ok);
  const text = toMarkdown(agentLater.value.session, rounds(agentLater.value.session));
  assert.match(text, /- reviewer \(round 2\): One more\n- agent: Noted/);
});

test("a resolve without --seen is refused, so a stale resolve cannot pass as a fresh one", () => {
  const session = mustAccept(
    empty(),
    round("round-1-aaaa", [
      {
        do: "start",
        id: "post-1-aaaa",
        thread: "thread-1",
        kind: "change",
        anchor: element,
        body: "Fix",
      },
    ]),
  );
  const result = reply(session, {
    id: "reply-1",
    at: "t",
    thread: "thread-1",
    body: "Done",
    resolve: true,
  });
  assert.equal(result.ok, false);
  assert.match(result.ok ? "" : result.error, /resolve needs seen/);
});

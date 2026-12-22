// The public browser API. The default toolbar and any custom page use exactly these functions.
//
//   const fb = connect();
//   const anchor = await fb.pick();              // or fb.fromSelection()
//   fb.comment({ kind: "change", anchor, body });
//   await fb.send();                             // { ok: true, round } or { ok: false, error }
//   fb.subscribe(() => render(fb.getSnapshot()));
import { describeAnchor, toMarkdown } from "../core/markdown.js";
import { threadsOf, type Thread } from "../core/threads.js";
import { rounds } from "../core/session.js";
import type { Anchor, Answer, Kind, Post, Session } from "../core/types.js";
import { answerKey, askElement, askElements, applyAnswer, chosenOf, readAnswer } from "./asks.js";
import { captureText } from "./anchors/text.js";
import { flashRect } from "./host.js";
import { resolveAnchor } from "./locate.js";
import { pickElement, type Pick } from "./pick.js";
import { endpoints, fetchSession, postRound, type Endpoints } from "./net.js";
import { loadLocal, saveLocal, storageKey, type Local } from "./storage.js";

export type AnchorState = "here" | "elsewhere" | "missing" | "ambiguous" | "unsupported";

export interface ThreadView extends Thread {
  anchorState: AnchorState; // "elsewhere": the thread was started on another revision
}

export interface DraftView {
  id: string;
  action: "comment" | "reply" | "resolve";
  thread: string;
  sending: boolean; // part of a round that is being sent, or was not confirmed yet
  kind?: Kind;
  anchor?: Anchor;
  body?: string;
}

export interface AskView {
  ask: string;
  prompt: string;
  chosen: string[]; // option labels
  answered: boolean;
  unsent: boolean;
}

export interface Snapshot {
  page: {
    id: string;
    title: string;
    revision: number; // the revision this page shows
    latest: number; // the newest revision on the server
    newer: boolean;
    online: boolean; // the server answered the last check
  };
  threads: ThreadView[];
  drafts: DraftView[];
  asks: AskView[];
  unsent: number; // drafts plus changed answers
  send: { state: "idle" | "sending" | "failed"; error?: string };
  rounds: { sent: number; read: number }; // rounds the server has, and how many the agent confirmed
  picking: boolean;
  selection: Anchor | null; // the text selected now, if it can be quoted
}

export type SendResult = { ok: true; round: number } | { ok: false; error: string };
export type CopyResult = { ok: true; text: string } | { ok: false; text: string; error: string };

export interface Nitpick {
  pick(): Promise<Anchor>; // the next tapped or clicked element; rejects if cancelled
  cancelPick(): void;
  fromSelection(): Anchor; // the selected text; the last valid selection if nothing is selected now
  comment(input: { kind: Kind; anchor: Anchor; body: string }): string; // returns the thread id
  reply(thread: string, body: string): void;
  resolve(thread: string): void;
  drop(post: string): void; // removes an unsent comment, reply or resolve
  answer(ask: string, chosen: string[], text?: string): void; // chosen holds option values
  reveal(thread: string): void; // scrolls to the target and flashes it
  send(): Promise<SendResult>;
  unsend(): void; // keeps a round that failed as unsent comments, and stops retrying it
  copy(): Promise<CopyResult>;
  subscribe(listener: () => void): () => void;
  getSnapshot(): Snapshot;
}

const KINDS: Kind[] = ["question", "change", "note"];
const NO_SELECTION = "Select some text on the page first.";

let current: Nitpick | null = null;

// The one instance for this page. Throws when the page was not published by nitpick.
export function connect(): Nitpick {
  if (current) return current;
  const ends = endpoints();
  if (!ends)
    throw new Error("This page was not published by nitpick, so it has no feedback session.");
  current = create(ends);
  return current;
}

function create(ends: Endpoints): Nitpick {
  const key = storageKey(ends.session, ends.revision);
  const local: Local = loadLocal(key);
  let server: Session | null = null;
  let online = false;
  let picker: Pick | null = null;
  let selection: Anchor | null = null;
  let lastSelection: Anchor | null = null;
  let inFlight: Promise<SendResult> | null = null;
  let sendState: Snapshot["send"] = local.outbox
    ? { state: "failed", error: "This round was not confirmed. Press Send to retry." }
    : { state: "idle" };
  const listeners = new Set<() => void>();

  restoreAnswers();
  let snapshot: Snapshot = build();

  function save(): void {
    saveLocal(key, local);
  }

  function emit(): void {
    snapshot = build();
    for (const listener of [...listeners]) listener();
  }

  function build(): Snapshot {
    const latest = server?.revisions.at(-1)?.n ?? ends.revision;
    const views = server
      ? threadsOf(server).map((t) => ({ ...t, anchorState: anchorStateOf(t) }))
      : [];
    const asks = readAsks().map((answer) => ({
      ask: answer.ask,
      prompt: answer.prompt,
      chosen: answer.chosen.map((o) => o.label),
      answered: answer.chosen.length > 0 || Boolean(answer.text),
      unsent: isChanged(answer),
    }));
    const drafts = draftViews();
    return {
      page: {
        id: ends.session,
        title: server?.title ?? document.title,
        revision: ends.revision,
        latest,
        newer: latest > ends.revision,
        online,
      },
      threads: views,
      drafts,
      asks,
      unsent: drafts.length + changedAnswers().length,
      send: sendState,
      rounds: { sent: server ? rounds(server).length : 0, read: server?.ackedThrough ?? 0 },
      picking: picker !== null,
      selection,
    };
  }

  function anchorStateOf(thread: Thread): AnchorState {
    if (thread.revision !== ends.revision) return "elsewhere";
    const found = resolveAnchor(thread.anchor, document.body);
    if (found.status === "unsupported") return "unsupported";
    return found.status === "available" ? "here" : found.status;
  }

  function draftViews(): DraftView[] {
    const toView = (post: Post, sending: boolean): DraftView => {
      if (post.do === "start") {
        return {
          id: post.id,
          action: "comment",
          thread: post.thread,
          sending,
          kind: post.kind,
          anchor: post.anchor,
          body: post.body,
        };
      }
      if (post.do === "add") {
        return { id: post.id, action: "reply", thread: post.thread, sending, body: post.body };
      }
      return { id: post.id, action: "resolve", thread: post.thread, sending };
    };
    return [
      ...(local.outbox?.posts ?? []).map((post) => toView(post, true)),
      ...local.posts.map((post) => toView(post, false)),
    ];
  }

  // Questions are read from the form. Restoring a saved answer fills only a form that is still blank.
  function restoreAnswers(): void {
    for (const element of askElements()) {
      const name = element.getAttribute("data-nitpick-ask") ?? "";
      const saved = local.answers[name];
      const now = readAnswer(element);
      if (saved && now.chosen.length === 0 && !now.text) applyAnswer(element, saved);
    }
  }

  function persistAnswers(): void {
    for (const answer of readAsks()) local.answers[answer.ask] = chosenOf(answer);
    save();
  }

  function readAsks(): Answer[] {
    return askElements().map((element) => readAnswer(element));
  }

  function isChanged(answer: Answer): boolean {
    const sent = local.sent[answer.ask] ?? answerKey({ chosen: [] });
    return answerKey(chosenOf(answer)) !== sent;
  }

  function changedAnswers(): Answer[] {
    return readAsks().filter(isChanged);
  }

  function readSelection(): Anchor | string {
    const selected = document.getSelection();
    if (!selected || selected.rangeCount === 0 || selected.isCollapsed) return NO_SELECTION;
    const quote = captureText(selected.getRangeAt(0), document.body);
    return typeof quote === "string" ? quote : { type: "text", ...quote };
  }

  function onSelectionChange(): void {
    const next = readSelection();
    const anchor = typeof next === "string" ? null : next;
    if (anchor) lastSelection = anchor;
    if (JSON.stringify(anchor) !== JSON.stringify(selection)) {
      selection = anchor;
      emit();
    }
  }

  function onAskEvent(event: Event): void {
    const target = event.target;
    if (target instanceof Element && target.closest("[data-nitpick-ask]")) {
      persistAnswers();
      emit();
    }
  }

  // Checks the server. Listeners hear about it only when the session or reachability changed,
  // so a steady poll does not rebuild the toolbar under the reviewer's typing.
  async function refresh(): Promise<void> {
    let next: Session | null = null;
    try {
      next = await fetchSession(ends);
    } catch {
      next = null;
    }
    const changed = next !== null && JSON.stringify(next) !== JSON.stringify(server);
    if (next) server = next;
    const reachable = next !== null;
    if (reachable === online && !changed) return;
    online = reachable;
    emit();
  }

  function queue(post: Post): void {
    local.posts.push(post);
    save();
    emit();
  }

  async function doSend(): Promise<SendResult> {
    if (!local.outbox) {
      const answers = changedAnswers();
      if (local.posts.length === 0 && answers.length === 0) {
        return { ok: false, error: "There is nothing to send yet." };
      }
      local.outbox = { id: newId(), posts: local.posts, answers };
      local.posts = [];
    }
    const outbox = local.outbox;
    save();
    sendState = { state: "sending" };
    emit();
    const outcome = await postRound(ends, {
      id: outbox.id,
      revision: ends.revision,
      posts: outbox.posts,
      answers: outbox.answers,
    });
    if (!outcome.ok) {
      sendState = { state: "failed", error: outcome.error };
      save();
      emit();
      return { ok: false, error: outcome.error };
    }
    for (const answer of outbox.answers) local.sent[answer.ask] = answerKey(chosenOf(answer));
    delete local.outbox;
    save();
    sendState = { state: "idle" };
    await refresh();
    return { ok: true, round: outcome.round };
  }

  function copyText(): string {
    const drafts = [...(local.outbox?.posts ?? []), ...local.posts];
    const answers = changedAnswers();
    if (drafts.length > 0 || answers.length > 0) {
      const lines = [`Feedback on version ${ends.revision}, not sent yet:`];
      for (const post of drafts) lines.push(`- ${postLine(post)}`);
      for (const answer of answers) {
        const chosen = answer.chosen.map((o) => o.label).join(", ") || "no option";
        const text = answer.text ? `; text: ${JSON.stringify(answer.text)}` : "";
        lines.push(`- Answer to ${JSON.stringify(answer.prompt)}: ${chosen}${text}`);
      }
      return lines.join("\n");
    }
    const last = server ? rounds(server).at(-1) : undefined;
    return server && last ? toMarkdown(server, [last]) : "Nothing has been sent yet.";
  }

  function postLine(post: Post): string {
    if (post.do === "start") {
      return `${post.kind} on ${describeAnchor(post.anchor)}: ${post.body}`;
    }
    if (post.do === "add") return `reply in thread ${post.thread}: ${post.body}`;
    return `mark thread ${post.thread} resolved`;
  }

  function locate(threadId: string): Element | Range | null {
    const thread = server ? threadsOf(server).find((t) => t.id === threadId) : undefined;
    if (!thread || thread.revision !== ends.revision) return null;
    const found = resolveAnchor(thread.anchor, document.body);
    return found.status === "available" ? found.target : null;
  }

  const api: Nitpick = {
    pick() {
      picker?.cancel();
      const active = pickElement();
      picker = active;
      emit();
      const finish = () => {
        if (picker === active) picker = null;
        emit();
      };
      return active.done.then(
        (ref): Anchor => {
          finish();
          return { type: "element", on: ref };
        },
        (err: unknown) => {
          finish();
          throw err;
        },
      );
    },

    cancelPick() {
      picker?.cancel();
    },

    fromSelection() {
      const read = readSelection();
      if (typeof read !== "string") {
        lastSelection = read;
        return read;
      }
      if (lastSelection && read === NO_SELECTION) return lastSelection;
      throw new Error(read);
    },

    comment({ kind, anchor, body }) {
      const text = body.trim();
      if (text === "") throw new Error("Write a comment first.");
      if (!KINDS.includes(kind)) throw new Error(`Unknown kind ${String(kind)}.`);
      const thread = newId();
      queue({ do: "start", id: newId(), thread, kind, anchor, body: text });
      return thread;
    },

    reply(thread, body) {
      const text = body.trim();
      if (text === "") throw new Error("Write a reply first.");
      queue({ do: "add", id: newId(), thread, body: text });
    },

    resolve(thread) {
      queue({ do: "resolve", id: newId(), thread });
    },

    drop(post) {
      local.posts = local.posts.filter((p) => p.id !== post);
      save();
      emit();
    },

    answer(ask, chosen, text) {
      const element = askElement(ask);
      if (!element) throw new Error(`There is no question named ${ask} on this page.`);
      applyAnswer(element, text === undefined ? { chosen } : { chosen, text });
      persistAnswers();
      emit();
    },

    reveal(thread) {
      const target = locate(thread);
      if (!target) return;
      const element = target instanceof Range ? target.startContainer.parentElement : target;
      element?.scrollIntoView({ block: "center" });
      flashRect(target.getBoundingClientRect());
    },

    send() {
      if (inFlight) return inFlight;
      inFlight = doSend().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },

    unsend() {
      if (!local.outbox) return;
      local.posts = [...local.outbox.posts, ...local.posts];
      delete local.outbox;
      sendState = { state: "idle" };
      save();
      emit();
    },

    async copy() {
      const text = copyText();
      try {
        await navigator.clipboard.writeText(text);
        return { ok: true, text };
      } catch {
        return {
          ok: false,
          text,
          error: "The browser did not allow copying here. Copy the text by hand.",
        };
      }
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    getSnapshot() {
      return snapshot;
    },
  };

  document.addEventListener("selectionchange", onSelectionChange);
  document.addEventListener("change", onAskEvent, true);
  document.addEventListener("input", onAskEvent, true);
  window.addEventListener("focus", () => void refresh());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void refresh();
  });
  setInterval(() => {
    if (document.visibilityState === "visible") void refresh();
  }, 10_000);
  void refresh();
  return api;
}

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

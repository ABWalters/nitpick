// The public browser API. The default toolbar and any custom page use exactly these functions.
//
//   const fb = connect();
//   const anchor = await fb.pick();              // or fb.fromSelection()
//   fb.comment({ kind: "change", anchor, body });
//   await fb.send();                             // { ok: true, round } or { ok: false, error }
//   fb.subscribe(() => render(fb.getSnapshot()));
import { describeAnchor } from "../core/format.js";
import { toMarkdown } from "../core/markdown.js";
import { threadsOf, type Thread } from "../core/threads.js";
import { rounds } from "../core/session.js";
import type { Anchor, Answer, Kind, Post, Session } from "../core/types.js";
import { answerKey, askElement, askElements, applyAnswer, chosenOf, readAnswer } from "./asks.js";
import { captureTarget } from "../anchors/elements.js";
import { reveal } from "../anchors/reveal.js";
import { captureText } from "../anchors/text.js";
import { flashRect } from "./host.js";
import { resolveAnchor, type Located } from "./locate.js";
import { pickElement, type Pick } from "./pick.js";
import { showInk } from "./draw/live.js";
import { startDrawing, type Drawing, type DrawingView, type DrawOptions } from "./draw/session.js";
import { splitIntoRounds } from "./outbox.js";
import { endpoints, fetchSession, postPicture, postRound, type Endpoints } from "./net.js";
import {
  loadLocal,
  saveLocal,
  storageKey,
  type Local,
  type Outbox,
  type Saved,
} from "./storage.js";

export type AnchorState = "here" | "elsewhere" | "missing" | "ambiguous" | "unsupported";

export interface ThreadView extends Thread {
  anchorState: AnchorState; // "elsewhere": the thread was started on another revision
  picture?: string; // a drawing: the address of its saved picture, for the toolbar to show
}

export interface DraftView {
  id: string;
  action: "comment" | "reply" | "resolve";
  thread: string;
  revision: number; // the page version the draft was written on
  sending: boolean; // part of a round that is being sent, or was not confirmed yet
  kind?: Kind;
  anchor?: Anchor;
  body?: string;
}

export interface AskView {
  ask: string;
  prompt: string;
  revision: number; // the page version the answer was given on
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
  unsent: number; // drafts plus answers not sent yet
  // rejected: the server refused the failed round, so it certainly does not have it.
  send: { state: "idle" | "sending" | "failed"; error?: string; rejected?: boolean };
  saved: boolean; // false when the browser refused to keep the drafts; they live only in this tab
  rounds: { sent: number; read: number }; // rounds the server has, and how many the agent confirmed
  picking: boolean;
  drawing: DrawingView | null; // a drawing that is open now
  selection: Anchor | null; // the text selected now, if it can be quoted
}

export type SendResult = { ok: true; round: number } | { ok: false; error: string };
export type CopyResult = { ok: true; text: string } | { ok: false; text: string; error: string };

export interface Nitpick {
  pick(): Promise<Anchor>; // the next tapped or clicked element; rejects if cancelled
  cancelPick(): void;
  draw(options?: DrawOptions): Drawing; // ink on the page; its `done` settles with a drawing anchor
  cancelDraw(): void;
  fromSelection(): Anchor; // the selected text; the last valid selection if nothing is selected now
  comment(input: { kind: Kind; anchor: Anchor; body: string }): string; // returns the thread id
  fromElement(element: Element): Anchor; // a known part of the page; throws when it is excluded
  // Where an anchor is on the page shown now. It does not check which version it was made on.
  locate(anchor: Anchor): Located;
  // Changes an unsent comment, keeping its thread id and place. Throws when it is being sent.
  edit(post: string, input: { kind: Kind; body: string }): void;
  reply(thread: string, body: string): void;
  resolve(thread: string): void;
  drop(post: string): void; // removes an unsent comment, reply or resolve
  answer(ask: string, chosen: string[], text?: string): void; // chosen holds option values
  reveal(thread: string): void; // scrolls to the target and flashes it
  send(): Promise<SendResult>;
  // Keeps a rejected round as unsent comments, and stops retrying it. Throws when the server may
  // already have the round (see send.rejected): only Send, which retries it, is safe then.
  unsend(): void;
  copy(): Promise<CopyResult>;
  subscribe(listener: () => void): () => void;
  getSnapshot(): Snapshot;
}

const KINDS: Kind[] = ["question", "change", "note"];
// The picture an agent reads: a copy of the element, or the sketch when a copy cannot be made.
const DEFAULT_PICTURE: NonNullable<DrawOptions["picture"]> = "page";
const NO_SELECTION = "Select some text on the page first.";
const NOT_CONFIRMED = "This round was not confirmed. Press Send to retry.";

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
  const key = storageKey(ends.session);
  let local: Local = loadLocal(key);
  let server: Session | null = null;
  let online = false;
  let picker: Pick | null = null;
  let drawing: Drawing | null = null;
  // True after a failed save. The page's copy is then the only one, so it is never replaced by a
  // stale copy from storage until a save works again.
  let unsaved = false;
  let selection: Anchor | null = null;
  let lastSelection: Anchor | null = null;
  let inFlight: Promise<SendResult> | null = null;
  let sending = false;
  let sendError: string | null = null;
  let sendRejected = false;
  const listeners = new Set<() => void>();

  restoreAnswers();
  let snapshot: Snapshot = build();

  // Every change reads the stored state first, so a change made in another tab is kept.
  function fresh(): Local {
    if (!unsaved) local = loadLocal(key);
    return local;
  }

  function mutate(change: (l: Local) => void): void {
    const next = fresh();
    change(next);
    local = next;
    unsaved = !saveLocal(key, next);
    emit();
  }

  function emit(): void {
    snapshot = build();
    showInk(inkItems(snapshot));
    for (const listener of [...listeners]) listener();
  }

  // The drawings to show on this page: the ones made on this version whose element is here.
  function inkItems(view: Snapshot): Parameters<typeof showInk>[0] {
    const items: Parameters<typeof showInk>[0] = [];
    for (const thread of view.threads) {
      if (thread.anchor.type !== "drawing" || thread.anchorState !== "here") continue;
      items.push({ anchor: thread.anchor, open: thread.state === "open" });
    }
    for (const draft of view.drafts) {
      if (draft.anchor?.type !== "drawing" || draft.revision !== ends.revision) continue;
      items.push({ anchor: draft.anchor, open: true });
    }
    return items;
  }

  function build(): Snapshot {
    const latest = server?.revisions.at(-1)?.n ?? ends.revision;
    const views = server
      ? threadsOf(server).map((t) => ({
          ...t,
          anchorState: anchorStateOf(t),
          picture: pictureOf(t),
        }))
      : [];
    const unsent = unsentSet(local);
    const drafts = draftViews(local);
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
      asks: askViews(local, unsent),
      unsent: drafts.length + unsent.size,
      send: sendStatus(),
      saved: !unsaved,
      rounds: { sent: server ? rounds(server).length : 0, read: server?.ackedThrough ?? 0 },
      picking: picker !== null,
      drawing: drawing?.view() ?? null,
      selection,
    };
  }

  // The saved picture of a drawing thread, at the address the server serves it from.
  function pictureOf(thread: Thread): string | undefined {
    if (thread.anchor.type !== "drawing") return undefined;
    return `${ends.api.pathname}pictures/${thread.anchor.picture.file}`;
  }

  function sendStatus(): Snapshot["send"] {
    if (sending) return { state: "sending" };
    if (local.outbox.length > 0) {
      return { state: "failed", error: sendError ?? NOT_CONFIRMED, rejected: sendRejected };
    }
    return { state: "idle" };
  }

  function anchorStateOf(thread: Thread): AnchorState {
    if (thread.revision !== ends.revision) return "elsewhere";
    const found = resolveAnchor(thread.anchor, document.body);
    if (found.status === "unsupported") return "unsupported";
    return found.status === "available" ? "here" : found.status;
  }

  // Drafts from every revision: rounds not confirmed first, then comments not sent yet.
  function draftViews(l: Local): DraftView[] {
    const toView = (post: Post, revision: number, sending: boolean): DraftView => {
      if (post.do === "start") {
        return {
          id: post.id,
          action: "comment",
          thread: post.thread,
          revision,
          sending,
          kind: post.kind,
          anchor: post.anchor,
          body: post.body,
        };
      }
      if (post.do === "add") {
        return {
          id: post.id,
          action: "reply",
          thread: post.thread,
          revision,
          sending,
          body: post.body,
        };
      }
      return { id: post.id, action: "resolve", thread: post.thread, revision, sending };
    };
    return [
      ...l.outbox.flatMap((o) => o.posts.map((post) => toView(post, o.revision, true))),
      ...l.posts.map((q) => toView(q.post, q.revision, false)),
    ];
  }

  // Each question on this page shows the answer given on this page, or blank when none was given
  // here. A question answered on another version is listed too, so nothing unsent is hidden.
  function askViews(l: Local, unsent: Set<string>): AskView[] {
    const view = (answer: Answer, revision: number): AskView => ({
      ask: answer.ask,
      prompt: answer.prompt,
      revision,
      chosen: answer.chosen.map((o) => o.label),
      answered: answer.chosen.length > 0 || Boolean(answer.text),
      unsent: unsent.has(`${revision}:${answer.ask}`),
    });
    const onPage = askElements().map((element) => {
      const now = readAnswer(element);
      const saved = l.answers[now.ask];
      const given = saved && saved.revision === ends.revision ? saved : undefined;
      return view(given ?? { ...now, chosen: [], text: undefined }, ends.revision);
    });
    const elsewhere = Object.values(l.answers)
      .filter((saved) => saved.revision !== ends.revision)
      .map((saved) => view(saved, saved.revision));
    return [...onPage, ...elsewhere];
  }

  // Questions are read from the form. A saved answer from this version is put back on every load,
  // over whatever the form shows by default.
  function restoreAnswers(): void {
    for (const element of askElements()) {
      const name = element.getAttribute("data-nitpick-ask") ?? "";
      const saved = local.answers[name];
      if (saved && saved.revision === ends.revision) applyAnswer(element, chosenOf(saved));
    }
  }

  // Records the answer the reviewer gave. Only a click, a change or typing counts, so a default
  // choice that nobody touched is never sent.
  function recordAnswer(element: Element): void {
    const answer = readAnswer(element);
    mutate((l) => {
      l.answers[answer.ask] = { ...answer, revision: ends.revision };
    });
  }

  // Answers that are not sent yet: changed since the last confirmed round, or in a round not
  // confirmed yet. The key is the revision plus the answer, so a change on any version counts.
  function unsentList(l: Local): Array<{ revision: number; answer: Answer }> {
    return [
      ...l.outbox.flatMap((o) => o.answers.map((answer) => ({ revision: o.revision, answer }))),
      ...changedAnswers(l).map(({ revision, ...answer }) => ({ revision, answer })),
    ];
  }

  function unsentSet(l: Local): Set<string> {
    return new Set(unsentList(l).map((u) => `${u.revision}:${u.answer.ask}`));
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
    const element = target instanceof Element ? target.closest("[data-nitpick-ask]") : null;
    if (element) recordAnswer(element);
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
    mutate((l) => {
      l.posts.push({ revision: ends.revision, post });
    });
  }

  // Takes every unsent comment and changed answer, one round per revision, oldest revision first.
  // A retry sends the same round id, so the server stores a round once.
  function planRounds(l: Local): void {
    const postsBy = new Map<number, Post[]>();
    const answersBy = new Map<number, Answer[]>();
    const add = <T>(map: Map<number, T[]>, revision: number, item: T) => {
      map.set(revision, [...(map.get(revision) ?? []), item]);
    };
    for (const queued of l.posts) add(postsBy, queued.revision, queued.post);
    for (const saved of changedAnswers(l)) {
      const { revision, ...answer } = saved;
      add(answersBy, revision, answer);
      // Marked as sent now, so the same answer is not taken into a second round while this one waits.
      l.sent[saved.ask] = sentKeyOf(saved);
    }
    l.posts = [];
    const revisions = [...new Set([...postsBy.keys(), ...answersBy.keys()])].sort((a, b) => a - b);
    for (const revision of revisions) {
      const rounds = splitIntoRounds(
        revision,
        postsBy.get(revision) ?? [],
        answersBy.get(revision) ?? [],
        newId,
      );
      l.outbox.push(...rounds);
    }
  }

  async function doSend(): Promise<SendResult> {
    mutate(planRounds);
    if (fresh().outbox.length === 0) return { ok: false, error: "There is nothing to send yet." };
    sending = true;
    sendError = null;
    sendRejected = false;
    emit();
    let round = 0;
    try {
      // Rounds not confirmed yet go first, then the rest. Stops at the first failure.
      for (let next = fresh().outbox[0]; next; next = fresh().outbox[0]) {
        const outcome = await postRound(ends, {
          id: next.id,
          revision: next.revision,
          posts: next.posts,
          answers: next.answers,
        });
        if (!outcome.ok) {
          sendError = outcome.error;
          // Only these answers mean the round was not stored. Anything else may have lost the reply.
          sendRejected = outcome.status === 400 || outcome.status === 413;
          return { ok: false, error: outcome.error };
        }
        round = outcome.round;
        const sentId = next.id;
        mutate((l) => {
          l.outbox = l.outbox.filter((o) => o.id !== sentId);
        });
      }
    } finally {
      sending = false;
      emit();
    }
    await refresh();
    return { ok: true, round };
  }

  function copyText(): string {
    const l = fresh();
    const posts = [
      ...l.outbox.flatMap((o) => o.posts.map((post) => ({ revision: o.revision, post }))),
      ...l.posts,
    ];
    const answers = unsentList(l);
    if (posts.length > 0 || answers.length > 0) {
      const lines = [`Feedback, not sent yet:`];
      for (const { revision, post } of posts)
        lines.push(`- on version ${revision}: ${postLine(post)}`);
      for (const { revision, answer } of answers) {
        const chosen = answer.chosen.map((o) => o.label).join(", ") || "no option";
        const text = answer.text ? `; text: ${JSON.stringify(answer.text)}` : "";
        lines.push(
          `- Answer to ${JSON.stringify(answer.prompt)} on version ${revision}: ${chosen}${text}`,
        );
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

    draw(options) {
      drawing?.cancel();
      const active = startDrawing({
        root: document.body,
        source: options?.picture ?? DEFAULT_PICTURE,
        async upload(png) {
          const saved = await postPicture(ends, png);
          if (!saved.ok) throw new Error(saved.error);
          return saved.file;
        },
        changed: emit,
      });
      drawing = active;
      const forget = () => {
        if (drawing === active) drawing = null;
        emit();
      };
      active.done.then(forget, forget);
      emit();
      return active;
    },

    cancelDraw() {
      drawing?.cancel();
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
      const text = checked(kind, body);
      const thread = newId();
      queue({ do: "start", id: newId(), thread, kind, anchor, body: text });
      return thread;
    },

    fromElement(element) {
      return { type: "element", on: captureTarget(element, document.body).ref };
    },

    locate(anchor) {
      return resolveAnchor(anchor, document.body);
    },

    edit(post, { kind, body }) {
      const text = checked(kind, body);
      if (!fresh().posts.some((q) => q.post.id === post && q.post.do === "start")) {
        throw new Error("This comment is being sent or was sent, so it cannot be changed.");
      }
      mutate((l) => {
        for (const queued of l.posts) {
          if (queued.post.id !== post || queued.post.do !== "start") continue;
          queued.post = { ...queued.post, kind, body: text };
        }
      });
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
      mutate((l) => {
        l.posts = l.posts.filter((q) => q.post.id !== post);
      });
    },

    answer(ask, chosen, text) {
      const element = askElement(ask);
      if (!element) throw new Error(`There is no question named ${ask} on this page.`);
      applyAnswer(element, text === undefined ? { chosen } : { chosen, text });
      recordAnswer(element);
    },

    reveal(thread) {
      const target = locate(thread);
      if (!target) return;
      const element = target instanceof Range ? target.startContainer.parentElement : target;
      reveal(target);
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
      if (fresh().outbox.length === 0) return;
      if (!sendRejected) {
        throw new Error("The server may already have this round. Press Send to retry it.");
      }
      sendError = null;
      sendRejected = false;
      mutate((l) => {
        // Rounds not confirmed go back to the drafts, ahead of anything written since.
        const posts = l.outbox.flatMap((o) =>
          o.posts.map((post) => ({ revision: o.revision, post })),
        );
        for (const o of l.outbox) for (const a of o.answers) delete l.sent[a.ask];
        l.posts = [...posts, ...l.posts];
        l.outbox = [];
      });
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

  // The same page open in another tab changes the stored state. Take it over and redraw.
  window.addEventListener("storage", (event) => {
    if (event.key !== key || unsaved) return;
    local = loadLocal(key);
    emit();
  });
  document.addEventListener("selectionchange", onSelectionChange);
  document.addEventListener("change", onAskEvent, true);
  document.addEventListener("input", onAskEvent, true);
  document.addEventListener("click", onAskEvent, true);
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

// A comment's text, trimmed. Throws when the comment cannot be stored.
function checked(kind: Kind, body: string): string {
  const text = body.trim();
  if (text === "") throw new Error("Write a comment first.");
  if (!KINDS.includes(kind)) throw new Error(`Unknown kind ${String(kind)}.`);
  return text;
}

// The answer key the server last received. A blank answer has the empty key.
function sentKeyOf(saved: Saved): string {
  return isBlank(saved) ? "" : answerKey(saved.revision, chosenOf(saved));
}

function isBlank(answer: Answer): boolean {
  return answer.chosen.length === 0 && !answer.text;
}

// Answers whose current value differs from what was last sent.
function changedAnswers(l: Local): Saved[] {
  return Object.values(l.answers).filter((saved) => sentKeyOf(saved) !== (l.sent[saved.ask] ?? ""));
}

function newId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

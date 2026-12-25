// The toolbar's state and what each press does. It uses only the public API passed in as `fb`.
import { batch, createMemo, createSignal, onCleanup } from "solid-js";
import { reveal } from "../../anchors/reveal.js";
import type { Anchor, Kind } from "../../core/types.js";
import type { AskView, Nitpick, Snapshot } from "../connect.js";
import type { Drawing } from "../draw/session.js";
import { calm, scrollToTarget } from "./geometry.js";
import { itemsOf, pinNumbers, type Item } from "./items.js";
import { pillShape, type Action } from "./pill.js";

// The comment box that is open. The text and the type are signals of their own, so typing does not
// rebuild the box.
export interface Composing {
  anchor: Anchor;
  revision: number; // the page version the anchor belongs to
  post?: string; // editing this unsent comment
  id?: string; // and its thread
  was?: { kind: Kind; body: string }; // what it said when opened
  locked?: boolean; // in a round the server may have: read only until a retry
}

// The screens that get the docked, touch-sized layout.
export const PHONE = "(max-width: 640px), (pointer: coarse)";

const NEXT_KIND: Record<Kind, Kind> = { change: "question", question: "note", note: "change" };

function stored(key: string): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

export type Controller = ReturnType<typeof createController>;

export function createController(fb: Nitpick) {
  const [snap, setSnap] = createSignal<Snapshot>(fb.getSnapshot());
  const [commenting, setCommenting] = createSignal(false);
  const [composing, setComposing] = createSignal<Composing | null>(null);
  const [body, setBody] = createSignal("");
  const [kind, setKind] = createSignal<Kind>("change");
  const [openId, setOpenId] = createSignal<string | null>(null);
  const [listOpen, setListOpen] = createSignal(false);
  const [tapped, setTapped] = createSignal<Anchor | null>(null);
  const [hovered, setHovered] = createSignal<Anchor | null>(null);
  const [ring, setRing] = createSignal<{ anchor: Anchor } | null>(null);
  const [ack, setAck] = createSignal("");
  const [justSent, setJustSent] = createSignal(false);
  const [note, setNote] = createSignal(""); // a passing message: an error, or "Copied"
  const [copyText, setCopyText] = createSignal<string | null>(null);
  // Reply text that is not queued yet is kept, so it survives going to another version.
  const repliesKey = `nitpick-replies:${fb.getSnapshot().page.id}`;
  const [replies, setReplies] = createSignal<Record<string, string>>(stored(repliesKey));
  const [fresh, setFresh] = createSignal<string | null>(null); // the pin that pops in
  const [hint, setHint] = createSignal(true);
  let kindSet = false;
  let generation = 0;
  let cursor = "";
  let drawing: Drawing | null = null;
  const timers = new Map<string, number>();

  // Runs `run` after `ms`, dropping an earlier run with the same name.
  function later(name: string, ms: number, run: () => void): void {
    clearTimeout(timers.get(name));
    timers.set(name, window.setTimeout(run, ms));
  }

  function acknowledge(text: string): void {
    setAck(text);
    later("ack", 2200, () => setAck(""));
  }

  function tell(text: string): void {
    setNote(text);
    later("note", 4000, () => setNote(""));
  }

  const unsentAsks = (s: Snapshot) =>
    s.asks.filter((a) => a.unsent).map((a) => `${a.revision}:${a.ask}`);
  let knownAsks = new Set(unsentAsks(snap()));
  onCleanup(
    fb.subscribe(() => {
      const next = fb.getSnapshot();
      const asks = unsentAsks(next);
      if (asks.some((a) => !knownAsks.has(a))) acknowledge("+1 answer");
      knownAsks = new Set(asks);
      setSnap(next);
    }),
  );

  const number = pinNumbers(snap().page.id);
  const items = createMemo(() => itemsOf(snap()));
  const numbers = createMemo(() => number(items().map((i) => i.id)));
  const byId = createMemo(() => new Map(items().map((i) => [i.id, i])));
  const openItem = () => byId().get(openId() ?? "");
  const here = (revision: number) => revision === snap().page.revision;
  const owed = createMemo(() =>
    items().filter((i) => i.state === "replied" && i.thread?.awaiting === "you"),
  );
  const openAsks = createMemo(() => snap().asks.filter((a) => here(a.revision) && !a.answered));

  const shape = createMemo(() => {
    const s = snap();
    return pillShape({
      sending: s.send.state === "sending",
      drawing: s.drawing,
      commenting: commenting(),
      failed: s.send.state === "failed",
      justSent: justSent(),
      comments: items().length,
      unsent: s.unsent,
      replies: owed().length,
      questions: openAsks().length,
      newVersion: s.page.newer ? s.page.latest : null,
      rounds: s.rounds,
      ack: ack(),
    });
  });

  // What a Send would take, and what is still open.
  const summary = createMemo(() => {
    const s = snap();
    if (s.unsent === 0) return null;
    const comments = s.drafts.filter((d) => d.action !== "resolve").length;
    const resolves = s.drafts.length - comments;
    const answers = s.unsent - s.drafts.length;
    const count = (n: number, one: string, more = `${one}s`) =>
      n > 0 ? `${n} ${n === 1 ? one : more}` : "";
    return {
      sends: [
        count(comments, "comment"),
        count(resolves, "resolve"),
        count(answers, "answer"),
      ].filter(Boolean),
      open: [
        owed().length > 0 ? `${count(owed().length, "reply", "replies")} to read` : "",
        openAsks().length > 0 ? `${count(openAsks().length, "question")} open` : "",
      ].filter(Boolean),
    };
  });

  // ---- commenting ----
  // While commenting is on, a pick is always waiting, so the next click or tap picks a part.
  function arm(): void {
    const mine = ++generation;
    fb.pick().then(
      (anchor) => {
        if (mine !== generation) return;
        const selected = selectionAnchor();
        arm();
        compose(selected ?? anchor);
      },
      (error: unknown) => {
        if (mine !== generation) return;
        const message = error instanceof Error ? error.message : String(error);
        if (message === "Picking was cancelled.") return setCommenting(false);
        tell(message);
        arm();
      },
    );
  }

  function disarm(): void {
    generation++;
    fb.cancelPick();
  }

  function selectionAnchor(): Anchor | null {
    const selected = document.getSelection();
    if (!selected || selected.isCollapsed) return null;
    try {
      return fb.fromSelection();
    } catch {
      return null;
    }
  }

  function close(): void {
    batch(() => {
      setOpenId(null);
      setListOpen(false);
      setTapped(null);
      setHovered(null);
      setCopyText(null);
    });
  }

  function startCommenting(): void {
    close();
    setHint(true);
    setCommenting(true);
    arm();
  }

  function stopCommenting(): void {
    keep();
    setCommenting(false);
    disarm();
  }

  // ---- the comment box ----
  function compose(anchor: Anchor, edit?: Item, locked = false): void {
    keep();
    close();
    document.getSelection()?.removeAllRanges();
    kindSet = edit !== undefined;
    const revision = edit?.revision ?? snap().page.revision;
    batch(() => {
      setHint(false);
      setBody(edit?.body ?? "");
      setKind(edit?.kind ?? "change");
      setComposing({
        anchor,
        revision,
        locked,
        ...(edit?.draft
          ? { post: edit.draft.id, id: edit.id, was: { kind: edit.kind, body: edit.body } }
          : {}),
      });
    });
    // On a phone the box covers the bottom of the screen, so bring the target above it.
    if (phoneRoom() && here(revision)) queueMicrotask(() => show(anchor, phoneRoom()));
  }

  function type(text: string): void {
    setBody(text);
    if (!kindSet) setKind(/\?\s*$/.test(text) ? "question" : "change");
  }

  function cycleKind(): void {
    kindSet = true;
    setKind(NEXT_KIND[kind()]);
  }

  // Keeps what was written as an unsent comment and closes the box. True when something was kept.
  function keep(): boolean {
    const open = composing();
    if (!open) return false;
    const text = body().trim();
    setComposing(null);
    if (open.locked || !text) return false;
    if (open.was && open.was.body === text && open.was.kind === kind()) return false;
    try {
      if (open.post) {
        try {
          fb.edit(open.post, { kind: kind(), body: text });
          return true;
        } catch {
          // Another tab sent it meanwhile. The changed text must not be lost.
          tell("That comment was already sent. Your change is a new comment.");
        }
      }
      const id = fb.comment({ kind: kind(), anchor: open.anchor, body: text });
      setFresh(id);
      acknowledge("+1 comment");
      return true;
    } catch (error) {
      tell(error instanceof Error ? error.message : String(error));
      setComposing(open);
      return false;
    }
  }

  // Before leaving the page: false when an open text could not be kept.
  function leave(): boolean {
    keep();
    return composing() === null;
  }

  function discard(): void {
    setComposing(null);
  }

  function remove(): void {
    const post = composing()?.post;
    setComposing(null);
    if (post) fb.drop(post);
  }

  // ---- threads and questions ----
  function ringAt(anchor: Anchor): void {
    setRing({ anchor });
    later("ring", 1600, () => setRing(null));
  }

  function show(anchor: Anchor, room: number, then?: () => void): void {
    const found = fb.locate(anchor);
    const hidden = found.status === "available" && found.hidden;
    if (found.status === "available" && anchor.type !== "page") reveal(found.target);
    const scroll = () => {
      scrollToTarget(anchor, hidden ? fb.locate(anchor) : found, room);
      then?.();
    };
    // A page may show a slide or a tab a frame later than it hears of it.
    if (hidden) requestAnimationFrame(() => requestAnimationFrame(scroll));
    else scroll();
  }

  const phoneRoom = () => (matchMedia(PHONE).matches ? 220 : 0);

  function openItemById(id: string): void {
    // First, so that what is in the box is saved before the item is read.
    stopCommenting();
    close();
    let item = byId().get(id);
    if (!item) return;
    if (item.state === "draft") {
      const { state, rejected } = snap().send;
      if (state === "sending") return;
      // A rejected round goes back to unsent comments. Otherwise the server may have it.
      if (item.draft?.sending && rejected) {
        fb.unsend();
        item = byId().get(id) ?? item;
      }
      compose(item.anchor, item, item.draft?.sending === true);
    } else setOpenId(id);
    if (here(item.revision)) {
      const { anchor } = item;
      show(anchor, phoneRoom(), () => ringAt(anchor));
    }
  }

  function showAsk(ask: AskView): void {
    stopCommenting();
    close();
    const element = document.querySelector(`[data-nitpick-ask="${CSS.escape(ask.ask)}"]`);
    if (!element) return;
    reveal(element);
    element.scrollIntoView({ block: "center", behavior: calm() ? "instant" : "smooth" });
    ringAt(fb.fromElement(element));
  }

  // The next reply in page order, or else the first open question.
  function next(): void {
    const top = (item: Item) => {
      const found = here(item.revision) ? fb.locate(item.anchor) : undefined;
      if (found?.status !== "available") return Number.MAX_SAFE_INTEGER;
      return found.target.getBoundingClientRect().top;
    };
    const order = [...owed()].sort((a, b) => top(a) - top(b));
    const after = order.findIndex((i) => i.id === cursor) + 1;
    const reply = order[after % order.length];
    if (reply) {
      cursor = reply.id;
      return openItemById(reply.id);
    }
    const [ask] = openAsks();
    if (ask) showAsk(ask);
  }

  function setReply(id: string, text: string): void {
    setReplies({ ...replies(), [id]: text });
    try {
      localStorage.setItem(repliesKey, JSON.stringify(replies()));
    } catch {
      // Then it holds for this load only.
    }
  }

  function reply(id: string): boolean {
    const text = (replies()[id] ?? "").trim();
    if (!text) return false;
    fb.reply(id, text);
    setReply(id, "");
    setOpenId(null);
    acknowledge("+1 reply");
    return true;
  }

  function resolve(id: string): void {
    fb.resolve(id);
    setOpenId(null);
    acknowledge("+1 resolved");
  }

  // ---- drawing ----
  function draw(): void {
    keep();
    disarm();
    close();
    const handle = fb.draw();
    drawing = handle;
    const rearm = () => {
      drawing = null;
      if (commenting()) arm();
    };
    handle.done.then(
      (anchor) => {
        rearm();
        compose(anchor);
      },
      (error: unknown) => {
        rearm();
        const message = error instanceof Error ? error.message : String(error);
        if (message !== "Drawing was cancelled.") tell(message);
      },
    );
  }

  // ---- leaving the page ----
  async function send(): Promise<void> {
    keep();
    disarm();
    close();
    batch(() => {
      setCommenting(false);
      setAck("");
      setNote("");
    });
    const result = await fb.send();
    if (result.ok) {
      setJustSent(true);
      later("sent", 2000, () => setJustSent(false));
    } else if (snap().send.state !== "failed") tell(result.error);
  }

  async function copy(): Promise<void> {
    const result = await fb.copy();
    if (result.ok) return tell("Copied");
    batch(() => {
      setOpenId(null);
      setListOpen(true);
      setCopyText(result.text);
    });
  }

  // The base address of the page, without a "v/<n>/" part. Versions are linked from it.
  const base = () => location.pathname.replace(/v\/\d+\/$/, "");
  const versionUrl = (n: number) => `${base()}v/${n}/`;

  function press(action: Action): void {
    if (action === "list") {
      const open = !listOpen();
      keep();
      close();
      setListOpen(open);
    } else if (action === "comment") startCommenting();
    else if (action === "stop") stopCommenting();
    else if (action === "draw") draw();
    else if (action === "undraw") drawing?.cancel();
    else if (action === "undo") drawing?.undo();
    else if (action === "drawn") drawing?.finish();
    else if (action === "send") void send();
    else if (action === "copy") void copy();
    else if (action === "next") next();
    else if (leave()) location.href = base();
  }

  // One step back. True when there was something to leave.
  function escape(): boolean {
    if (drawing) drawing.cancel();
    else if (composing()) {
      // The waiting pick hears the same Escape, so start a new one after it.
      disarm();
      discard();
      if (commenting()) setTimeout(() => commenting() && arm(), 0);
    } else if (commenting()) stopCommenting();
    else if (openId() || listOpen() || tapped()) close();
    else return false;
    return true;
  }

  return {
    fb,
    snap,
    commenting,
    composing,
    body,
    kind,
    openId,
    openItem,
    listOpen,
    tapped,
    hovered,
    ring,
    ack,
    note,
    copyText,
    replies,
    fresh,
    hint,
    items,
    numbers,
    byId,
    owed,
    openAsks,
    shape,
    summary,
    here,
    press,
    escape,
    close,
    compose,
    type,
    cycleKind,
    keep,
    discard,
    leave,
    remove,
    openItemById,
    showAsk,
    setReply,
    reply,
    resolve,
    show,
    setTapped,
    setHovered,
    selectionAnchor,
    versionUrl,
    copy,
  };
}

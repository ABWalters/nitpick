// The public types of the browser API: what `connect()` returns and what a page can pass to it.
// Types only. A host imports them with `import type` from @abwalters/nitpick/browser, so it can
// type its page code without loading the toolbar.
import type { Anchor, Kind, Report } from "../core/types.js";
import type { Thread } from "../core/threads.js";

export type { Report } from "../core/types.js";
export type { Anchor, Kind } from "../core/types.js";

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
  // sent: rounds the server has. read: rounds the agent confirmed with `nitpick ack`, so a round
  // up to `read` was received by the agent. A round above `sent` is not on the server yet.
  rounds: { sent: number; read: number };
  agentWaiting: boolean; // an agent is blocked in `wait` on this session now
  report: Report | null; // the report the next Send carries; null when there is none
  picking: boolean;
  drawing: DrawingView | null; // a drawing that is open now
  selection: Anchor | null; // the text selected now, if it can be quoted
}

export interface SendOptions {
  report?: Report; // text and data the page wants the agent to have; nitpick keeps and prints them
}

// agentWaiting: an agent was blocked in `wait` on the session when the Send arrived, so it has
// the round now. The toolbar's Send carries no report; only send({report}) does.
export type SendResult =
  | { ok: true; round: number; agentWaiting: boolean }
  | { ok: false; error: string };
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
  // Sends the unsent comments, answers and the report. A report alone is a valid Send.
  send(options?: SendOptions): Promise<SendResult>;
  // Keeps a rejected round as unsent comments, and stops retrying it. Throws when the server may
  // already have the round (see send.rejected): only Send, which retries it, is safe then.
  unsend(): void;
  copy(): Promise<CopyResult>;
  subscribe(listener: () => void): () => void;
  getSnapshot(): Snapshot;
}

export interface DrawOptions {
  picture?: PictureSource; // "page" (default): a copy of the element; "sketch": the labelled boxes
}

export interface DrawingView {
  strokes: number;
  saving: boolean; // the picture is being made and saved
  error: string; // empty when there is no problem to show
}

// A drawing that is open. `done` settles with the anchor when the reviewer finishes, or rejects
// when the drawing is cancelled.
export interface Drawing {
  done: Promise<Anchor>;
  undo(): void; // removes the last stroke
  clear(): void; // removes every stroke
  finish(): void; // makes the picture, saves it and settles `done`
  cancel(): void; // also works while the picture is being saved
  view(): DrawingView;
}

export type PictureSource = "page" | "sketch";

export type Located =
  | { status: "available"; target: Element | Range; match?: "exact" | "moved"; hidden?: true }
  | { status: "missing" | "ambiguous" | "unsupported" };

// The shape of the toolbar module served at /nitpick.js, for a page that loads it with a dynamic
// import: `const { connect } = (await import("/nitpick.js")) as NitpickModule;`.
export interface NitpickModule {
  connect(): Nitpick;
}

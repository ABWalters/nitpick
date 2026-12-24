// One entry per comment thread, sent or not, worked out from the public snapshot.
import type { Anchor, Kind } from "../../core/types.js";
import type { DraftView, Snapshot, ThreadView } from "../connect.js";

export type PinState = "draft" | "sent" | "replied" | "resolved";

export interface Item {
  id: string; // the thread id
  kind: Kind;
  anchor: Anchor;
  revision: number;
  body: string;
  state: PinState;
  thread?: ThreadView; // the server has it
  draft?: DraftView; // the comment itself is not sent yet
  queued: DraftView[]; // replies and resolves that are not sent yet
}

export function itemsOf(snap: Snapshot): Item[] {
  const queuedFor = (id: string) =>
    snap.drafts.filter((d) => d.thread === id && d.action !== "comment");
  const sent = snap.threads.map((thread): Item => {
    const queued = queuedFor(thread.id);
    const resolved =
      queued.some((d) => d.action === "resolve") ||
      (queued.length === 0 && thread.state === "resolved");
    return {
      id: thread.id,
      kind: thread.kind,
      anchor: thread.anchor,
      revision: thread.revision,
      body: thread.messages[0]?.body ?? "",
      state: resolved
        ? "resolved"
        : queued.length === 0 && thread.awaiting === "you"
          ? "replied"
          : "sent",
      thread,
      queued,
    };
  });
  const known = new Set(sent.map((i) => i.id));
  const unsent = snap.drafts
    .filter((d) => d.action === "comment" && !known.has(d.thread))
    .map((draft): Item => ({
      id: draft.thread,
      kind: draft.kind ?? "change",
      anchor: draft.anchor ?? { type: "page" },
      revision: draft.revision,
      body: draft.body ?? "",
      state: "draft",
      draft,
      queued: queuedFor(draft.thread),
    }));
  return [...sent, ...unsent];
}

// A short name for a target, and where on the page it is.
export function nameOf(anchor: Anchor): string {
  if (anchor.type === "page") return "Whole page";
  if (anchor.type === "element") return anchor.on.label;
  if (anchor.type === "text") return `“${anchor.exact}”`;
  if (anchor.type === "drawing") return `Drawing on ${anchor.on.label}`;
  return "Unsupported target";
}

export function contextOf(anchor: Anchor): string {
  if (anchor.type === "element" || anchor.type === "drawing") return anchor.on.context ?? "";
  if (anchor.type === "text") return anchor.context ?? "";
  return "";
}

export const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

// Pin numbers follow the order comments were made in and never move, also across a Send.
export function pinNumbers(session: string): (ids: string[]) => Map<string, number> {
  const key = `nitpick-pins:${session}`;
  let stored: Record<string, number> = {};
  try {
    stored = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, number>;
  } catch {
    stored = {};
  }
  return (ids) => {
    let added = false;
    for (const id of ids) {
      if (id in stored) continue;
      stored[id] = Math.max(0, ...Object.values(stored)) + 1;
      added = true;
    }
    if (added) {
      try {
        localStorage.setItem(key, JSON.stringify(stored));
      } catch {
        // The numbers then hold for this load only.
      }
    }
    return new Map(Object.entries(stored));
  };
}

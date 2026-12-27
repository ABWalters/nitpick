// The pill's rule: from the state to the buttons shown. Pure, so tests need no browser.

export interface PillInput {
  sending: boolean;
  drawing: { strokes: number; saving: boolean } | null;
  commenting: boolean;
  failed: boolean;
  justSent: boolean; // for a moment after a Send that worked
  comments: number; // all comments, sent or not
  unsent: number;
  replies: number; // threads waiting for the reviewer
  questions: number; // unanswered questions on this page version
  newVersion: number | null;
  rounds: { sent: number; read: number };
  ack: string; // "+1 comment" and the like, or ""
}

export type Action =
  | "list"
  | "comment"
  | "stop"
  | "draw"
  | "undraw"
  | "undo"
  | "drawn"
  | "send"
  | "copy"
  | "next"
  | "version";

export type IconName =
  | "say"
  | "pen"
  | "list"
  | "x"
  | "ok"
  | "ok2"
  | "undo"
  | "plus"
  | "copy"
  | "bin"
  | "send"
  | "next"
  | "version"
  | "busy"
  | "retry";

export interface PillItem {
  action?: Action; // none: a status, not a button
  icon?: IconName;
  label: string; // "" for an icon-only button
  short: string; // the label on a phone
  name?: string; // accessible name of an icon-only button
  count?: number;
  dot?: boolean; // a further step is waiting
  off?: boolean;
  look?: "go" | "solid" | "busy" | "done" | "ack" | "status";
}

export interface PillShape {
  lead?: PillItem;
  middle: PillItem[];
  main: PillItem;
}

const item = (
  action: Action | undefined,
  icon: IconName | undefined,
  label: string,
  rest: Partial<PillItem> = {},
): PillItem => ({ action, icon, label, short: label, ...rest });

export function pillShape(i: PillInput): PillShape {
  if (i.sending) {
    return { middle: [], main: item(undefined, "busy", "Sending…", { look: "busy" }) };
  }
  if (i.drawing) {
    const { strokes, saving } = i.drawing;
    const off = strokes === 0 || saving;
    return {
      middle: [item("undraw", "x", "Cancel"), item("undo", "undo", "", { name: "Undo", off })],
      main: item("drawn", "ok", saving ? "Saving…" : "Done", { look: "solid", off }),
    };
  }
  const send = item("send", "send", "Send", { count: i.unsent, look: "go" });
  if (i.commenting) {
    const draw = item("draw", "pen", "Draw");
    const stop = item("stop", undefined, "Done");
    return i.unsent > 0
      ? { middle: [draw, stop], main: send }
      : { middle: [draw], main: { ...stop, look: "solid" } };
  }
  const lead = item("list", "list", "", { name: "All feedback", count: i.comments || undefined });
  const comment = item("comment", "say", "Comment");
  const commentIcon = item("comment", "say", "", { name: "Comment" });
  if (i.failed) {
    return {
      lead,
      middle: [item("copy", "copy", "Copy")],
      main: item("send", "retry", "Try again", { look: "go" }),
    };
  }
  if (i.justSent) {
    return { lead, middle: [commentIcon], main: item(undefined, "ok", "Sent", { look: "done" }) };
  }
  const next =
    i.replies > 0
      ? item("next", "next", "Next reply", { short: "Reply", count: i.replies, look: "go" })
      : i.questions > 0
        ? item("next", "next", "Next question", {
            short: "Question",
            count: i.questions,
            look: "go",
          })
        : undefined;
  const version =
    i.newVersion === null
      ? undefined
      : item("version", "version", `Open version ${i.newVersion}`, {
          short: `Version ${i.newVersion}`,
          look: "go",
        });
  const steps = (i.unsent > 0 ? [next, send, version] : [version, next]).filter(
    (step) => step !== undefined,
  );
  const ack = i.ack
    ? item(undefined, "say", i.ack, { short: i.ack.split(" ")[0] ?? i.ack, look: "ack" })
    : undefined;
  const [first, second] = steps;
  if (!first) {
    const read = i.rounds.read >= i.rounds.sent;
    const status =
      i.rounds.sent > 0
        ? item(
            undefined,
            read ? "ok2" : "ok",
            read ? "Agent confirmed it" : "Sent, not confirmed yet",
            {
              short: read ? "Confirmed" : "Not confirmed",
              look: "status",
            },
          )
        : undefined;
    const middle = ack ?? status;
    return { lead, middle: middle ? [middle] : [], main: { ...comment, look: "solid" } };
  }
  const beside = ack ?? (second && { ...second, look: undefined });
  return {
    lead: { ...lead, dot: steps.length > 2 },
    middle: beside ? [commentIcon, beside] : [i.comments > 0 ? commentIcon : comment],
    main: first,
  };
}

export function shapeKey(shape: PillShape): string {
  return [shape.lead, ...shape.middle, shape.main]
    .map((b) => (b ? `${b.action ?? b.look}:${b.label}:${b.count === undefined ? "" : "n"}` : ""))
    .join("|");
}

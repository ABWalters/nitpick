// Drawing on the page. While a drawing is open, a transparent layer takes every mouse, pen and touch
// stroke, so the page does not scroll under the ink. When no drawing is open there is no layer, so
// scrolling is never blocked. The ink is kept in document coordinates, so it stays put when the page
// scrolls during a drawing.
import type { Anchor } from "../../core/types.js";
import {
  draftProblem,
  MAX_POINTS,
  MAX_POINTS_PER_STROKE,
  MAX_STROKES,
} from "../../core/drawing.js";
import { resolveElement } from "../../anchors/elements.js";
import { uiRoot } from "../host.js";
import { captureDrawing, type Point } from "./capture.js";
import { paintInk } from "./ink.js";
import { makePicture, type PictureSource } from "./picture.js";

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

export interface DrawingDeps {
  root: Element; // the page
  source: PictureSource;
  upload(png: Uint8Array): Promise<string>; // saves the picture, returns its file name
  changed(): void; // the view changed; redraw the controls
}

const MIN_STEP = 1.5; // CSS pixels between two kept points; smaller moves add nothing
const LIMIT_NOTICE = "This drawing has reached its size limit. Finish it, or undo part of it.";

export function startDrawing(deps: DrawingDeps): Drawing {
  const layer = document.createElement("canvas");
  layer.className = "ink";
  uiRoot().append(layer);
  const ctx = layer.getContext("2d");
  if (!ctx) {
    layer.remove();
    throw new Error("This browser cannot draw on the page.");
  }

  let strokes: Point[][] = [];
  let points = 0;
  let current: Point[] | null = null;
  let pointer: number | null = null;
  let saving = false;
  let closed = false; // set when the drawing ends, so a save that finishes late does nothing
  let error = "";
  let frame = 0;
  let settle: { resolve(anchor: Anchor): void; reject(error: Error): void } | null = null;
  const done = new Promise<Anchor>((resolve, reject) => {
    settle = { resolve, reject };
  });
  void done.catch(() => {}); // a cancelled drawing is reported by the caller, not as an error

  const pointAt = (event: PointerEvent): Point => [
    event.clientX + window.scrollX,
    event.clientY + window.scrollY,
  ];

  function fit(): void {
    const dpr = window.devicePixelRatio || 1;
    const width = window.innerWidth;
    const height = window.innerHeight;
    layer.width = Math.round(width * dpr);
    layer.height = Math.round(height * dpr);
    layer.style.width = `${width}px`;
    layer.style.height = `${height}px`;
    ctx?.setTransform(dpr, 0, 0, dpr, 0, 0);
    repaint();
  }

  function repaint(): void {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      draw();
    });
  }

  function draw(): void {
    if (!ctx) return;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    // Document coordinates back to the screen: the page may have scrolled since the ink was made.
    paintInk(ctx, strokes, { scale: 1, dx: -window.scrollX, dy: -window.scrollY });
  }

  function notify(): void {
    deps.changed();
    repaint();
  }

  // Adds a point to a stroke unless that would pass a limit. The limits are the ones the server
  // checks, so a drawing that is saved is always one the server accepts.
  function addPoint(stroke: Point[], point: Point): boolean {
    if (stroke.length >= MAX_POINTS_PER_STROKE || points >= MAX_POINTS) {
      error = LIMIT_NOTICE;
      return false;
    }
    stroke.push(point);
    points += 1;
    return true;
  }

  function onDown(event: PointerEvent): void {
    event.stopPropagation();
    if (saving || pointer !== null) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    event.preventDefault();
    if (strokes.length >= MAX_STROKES) {
      error = `A drawing has at most ${MAX_STROKES} strokes. Undo one, or finish.`;
      return notify();
    }
    const stroke: Point[] = [];
    if (!addPoint(stroke, pointAt(event))) return notify();
    pointer = event.pointerId;
    layer.setPointerCapture(event.pointerId);
    current = stroke;
    strokes.push(stroke);
    error = "";
    notify();
  }

  function onMove(event: PointerEvent): void {
    event.stopPropagation();
    if (event.pointerId !== pointer || !current) return;
    // Coalesced events keep a fast stroke smooth. Browsers without them give the event itself.
    const samples = event.getCoalescedEvents?.() ?? [event];
    for (const sample of samples.length > 0 ? samples : [event]) {
      const stroke = current;
      if (!stroke) break;
      const [x, y] = pointAt(sample);
      const last = stroke.at(-1);
      if (last && Math.hypot(x - last[0], y - last[1]) < MIN_STEP) continue;
      if (!addPoint(stroke, [x, y])) break;
    }
    repaint();
  }

  function onUp(event: PointerEvent): void {
    event.stopPropagation();
    if (event.pointerId !== pointer) return;
    const stroke = current;
    const last = stroke?.at(-1);
    if (stroke && last) {
      const [x, y] = pointAt(event);
      if (x !== last[0] || y !== last[1]) addPoint(stroke, [x, y]);
    }
    current = null;
    pointer = null;
    notify();
  }

  // Taps and clicks on the layer must not reach the page's own handlers.
  const stopEvent = (event: Event) => event.stopPropagation();
  const noMenu = (event: Event) => event.preventDefault();
  const onScroll = () => repaint();
  const onResize = () => fit();

  layer.addEventListener("pointerdown", onDown);
  layer.addEventListener("pointermove", onMove);
  layer.addEventListener("pointerup", onUp);
  layer.addEventListener("pointercancel", onUp);
  layer.addEventListener("click", stopEvent);
  layer.addEventListener("contextmenu", noMenu);
  window.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onResize);

  function cleanup(): void {
    closed = true;
    layer.remove();
    window.removeEventListener("scroll", onScroll);
    window.removeEventListener("resize", onResize);
    if (frame) cancelAnimationFrame(frame);
  }

  // The layer hides itself while the page is asked which element is under each point.
  const hitAt = (x: number, y: number): Element | null => {
    layer.style.pointerEvents = "none";
    try {
      return document.elementFromPoint(x, y);
    } finally {
      layer.style.pointerEvents = "";
    }
  };

  async function finishNow(): Promise<void> {
    if (saving) return;
    if (strokes.length === 0) {
      error = "Draw something on the page first.";
      return notify();
    }
    saving = true;
    error = "";
    notify();
    try {
      const drawn = captureDrawing(strokes, deps.root, hitAt);
      if (typeof drawn === "string") throw new Error(drawn);
      // Checked before any picture is made or sent, so a drawing the server would refuse never
      // reaches a round.
      const problem = draftProblem(drawn);
      if (problem) {
        saving = false;
        error = `${problem}. Undo part of the drawing, then press Done again.`;
        return notify();
      }
      const on = resolveElement(drawn.on, deps.root);
      if (on.status !== "available") {
        throw new Error("This part of the page cannot take a drawing.");
      }
      const picture = await makePicture(drawn, on.element, deps.source);
      const file = await deps.upload(picture.png);
      if (closed) return; // cancelled while the picture was saved
      const anchor = { ...drawn, picture: { file, source: picture.source } } as Anchor;
      saving = false;
      cleanup();
      settle?.resolve(anchor);
    } catch (err) {
      if (closed) return;
      saving = false;
      error =
        err instanceof Error
          ? `Could not save the drawing: ${err.message} Keep drawing and try again.`
          : "Could not save the drawing. Keep drawing and try again.";
      notify();
    }
  }

  function cancelNow(): void {
    if (closed) return;
    cleanup();
    settle?.reject(new Error("Drawing was cancelled."));
    deps.changed();
  }

  fit();
  deps.changed();
  return {
    done,
    undo() {
      if (saving) return;
      const removed = strokes.pop();
      if (removed) points -= removed.length;
      error = "";
      notify();
    },
    clear() {
      if (saving) return;
      strokes = [];
      points = 0;
      error = "";
      notify();
    },
    finish() {
      void finishNow();
    },
    cancel: cancelNow,
    view: () => ({ strokes: strokes.length, saving, error }),
  };
}

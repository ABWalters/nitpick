// Drawing on the page. While a drawing is open, a transparent layer takes every mouse, pen and touch
// stroke, so the page does not scroll under the ink. When no drawing is open there is no layer, so
// scrolling is never blocked. The ink is kept in document coordinates, so it stays put when the page
// scrolls during a drawing.
import type { Anchor } from "../../core/types.js";
import { MAX_POINTS, MAX_POINTS_PER_STROKE, MAX_STROKES } from "../../core/drawing.js";
import { resolveElement } from "../anchors/elements.js";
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
  cancel(): void;
  view(): DrawingView;
}

export interface DrawingDeps {
  root: Element; // the page
  source: PictureSource;
  upload(png: Uint8Array): Promise<string>; // saves the picture, returns its file name
  changed(): void; // the view changed; redraw the controls
}

const MIN_STEP = 1.5; // CSS pixels between two kept points; smaller moves add nothing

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

  function limitReached(stroke: Point[] | null): boolean {
    if (!stroke) return false;
    if (stroke.length >= MAX_POINTS_PER_STROKE || points >= MAX_POINTS) {
      error = "This drawing has reached its size limit. Finish it, or undo part of it.";
      return true;
    }
    return false;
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
    pointer = event.pointerId;
    layer.setPointerCapture(event.pointerId);
    current = [pointAt(event)];
    strokes.push(current);
    points += 1;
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
      if (!stroke || limitReached(stroke)) break;
      const [x, y] = pointAt(sample);
      const last = stroke.at(-1);
      if (last && Math.hypot(x - last[0], y - last[1]) < MIN_STEP) continue;
      if (points >= MAX_POINTS) break;
      stroke.push([x, y]);
      points += 1;
    }
    repaint();
  }

  function onUp(event: PointerEvent): void {
    event.stopPropagation();
    if (event.pointerId !== pointer) return;
    if (current && current.length > 0) {
      const last = current.at(-1);
      if (last) {
        const [x, y] = pointAt(event);
        if (x !== last[0] || y !== last[1]) current.push([x, y]);
      }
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
      const on = resolveElement(drawn.on, deps.root);
      if (on.status !== "available")
        throw new Error("This part of the page cannot take a drawing.");
      const picture = await makePicture(drawn, on.element, deps.source);
      const file = await deps.upload(picture.png);
      const anchor = { ...drawn, picture: { file, source: picture.source } } as Anchor;
      saving = false;
      cleanup();
      settle?.resolve(anchor);
    } catch (err) {
      saving = false;
      error =
        err instanceof Error
          ? `Could not save the drawing: ${err.message} Keep drawing and try again.`
          : "Could not save the drawing. Keep drawing and try again.";
      notify();
    }
  }

  function cancelNow(): void {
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

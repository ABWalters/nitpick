// Saved drawings on the live page, as a best effort. A drawing shows only when the element it was
// drawn on is still there with the same size, and every element it touched is still where it was.
// Otherwise nothing is drawn. The picture an agent reads is the real record either way.
import type { Anchor } from "../../core/types.js";
import { resolveElement } from "../../anchors/elements.js";
import { clipToScrollers, type Box } from "../clip.js";
import { inkColours, uiRoot } from "../host.js";
import { paintInk } from "./ink.js";

type DrawingAnchor = Extract<Anchor, { type: "drawing" }>;

export interface InkItem {
  anchor: DrawingAnchor;
  open: boolean; // a resolved thread is drawn faintly
}

const TOLERANCE = 4; // CSS pixels a box may move and still count as the same place

let layer: HTMLCanvasElement | null = null;
let items: InkItem[] = [];
let frame = 0;
let listening = false;

// Replaces the drawings on the page with these, and redraws them where they belong now.
export function showInk(next: InkItem[]): void {
  items = next;
  if (!listening) {
    listening = true;
    // Capture, so a scroll inside a strip moves the ink too; scroll events do not bubble.
    window.addEventListener("scroll", schedule, { capture: true, passive: true });
    window.addEventListener("resize", schedule);
  }
  schedule();
}

function schedule(): void {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    paint();
  });
}

function paint(): void {
  if (items.length === 0) {
    layer?.remove();
    layer = null;
    return;
  }
  const canvas = layer ?? createLayer();
  layer = canvas;
  const dpr = window.devicePixelRatio || 1;
  const width = window.innerWidth;
  const height = window.innerHeight;
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
  }
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const colours = inkColours();
  for (const item of items) {
    const place = placeOf(item.anchor);
    if (!place) continue;
    ctx.save();
    // The ink stays inside the scrolling areas that cut its element off.
    ctx.beginPath();
    ctx.rect(place.shown.x, place.shown.y, place.shown.w, place.shown.h);
    ctx.clip();
    ctx.globalAlpha = item.open ? 1 : 0.4;
    const origin = { scale: 1, dx: place.left, dy: place.top };
    paintInk(ctx, item.anchor.strokes, origin, colours);
    ctx.restore();
  }
}

// Where the drawing's element is on screen now, and the part of it that is not cut off. Null when
// the drawing no longer matches the page, or when nothing of it shows.
function placeOf(anchor: DrawingAnchor): { left: number; top: number; shown: Box } | null {
  const on = resolveElement(anchor.on, document.body);
  if (on.status !== "available") return null;
  const rect = on.element.getBoundingClientRect();
  if (Math.abs(rect.width - anchor.size[0]) > TOLERANCE) return null;
  if (Math.abs(rect.height - anchor.size[1]) > TOLERANCE) return null;
  for (const { ref, box } of anchor.touches) {
    const touched = resolveElement(ref, document.body);
    if (touched.status !== "available") return null;
    const r = touched.element.getBoundingClientRect();
    const now = [r.left - rect.left, r.top - rect.top, r.width, r.height];
    if (now.some((value, index) => Math.abs(value - (box[index] ?? 0)) > TOLERANCE)) return null;
  }
  // The ink may run past its element's own box (a drawing below short content), so what is cut is
  // the view, by the areas around the element.
  const view = { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
  const shown = clipToScrollers(view, on.element);
  if (!shown) return null;
  return { left: rect.left, top: rect.top, shown };
}

function createLayer(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.className = "live";
  uiRoot().append(canvas);
  return canvas;
}

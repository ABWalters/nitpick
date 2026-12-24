// Saved drawings on the live page, as a best effort. A drawing shows only when the element it was
// drawn on is still there with the same size, and every element it touched is still where it was.
// Otherwise nothing is drawn. The picture an agent reads is the real record either way.
import type { Anchor } from "../../core/types.js";
import { resolveElement } from "../../anchors/elements.js";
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
    window.addEventListener("scroll", schedule, { passive: true });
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
  for (const item of items) {
    const origin = placeOf(item.anchor);
    if (!origin) continue;
    ctx.globalAlpha = item.open ? 1 : 0.4;
    const place = { scale: 1, dx: origin.left, dy: origin.top };
    paintInk(ctx, item.anchor.strokes, place, inkColours());
  }
  ctx.globalAlpha = 1;
}

// Where the drawing's element is on screen now, or null when the drawing no longer matches the page.
function placeOf(anchor: DrawingAnchor): { left: number; top: number } | null {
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
  return { left: rect.left, top: rect.top };
}

function createLayer(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.className = "live";
  uiRoot().append(canvas);
  return canvas;
}

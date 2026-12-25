// Where things are, in the coordinates of the toolbar layer (the visible part of the page).
import type { Anchor } from "../../core/types.js";
import { clipToScrollers } from "../clip.js";
import type { Located } from "../locate.js";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const CONTROLS = "a,button,input,label,select,textarea,summary,[role=button]";

export const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const offset = () => ({
  x: window.visualViewport?.offsetLeft ?? 0,
  y: window.visualViewport?.offsetTop ?? 0,
});

export function viewSize(): { w: number; h: number } {
  const view = window.visualViewport;
  return { w: view?.width ?? window.innerWidth, h: view?.height ?? window.innerHeight };
}

const elementOf = (target: Element | Range): Element | null =>
  target instanceof Range ? target.startContainer.parentElement : target;

// The boxes of a located anchor: the lines of a text, or the element. A drawing is its ink.
export function rectsOf(anchor: Anchor, found: Located): Rect[] {
  if (anchor.type === "page" || found.status !== "available") return [];
  const off = offset();
  const boxes =
    found.target instanceof Range
      ? [...found.target.getClientRects()]
      : [found.target.getBoundingClientRect()];
  const rects = boxes
    .filter((r) => r.width > 0 || r.height > 0)
    .map((r) => ({ x: r.left - off.x, y: r.top - off.y, w: r.width, h: r.height }));
  const [first] = rects;
  if (anchor.type !== "drawing" || !first) return rects;
  const points = anchor.strokes.flat();
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return [{ x: first.x + x, y: first.y + y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }];
}

export function boundsOf(rects: Rect[]): Rect | null {
  if (rects.length === 0) return null;
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.w));
  const bottom = Math.max(...rects.map((r) => r.y + r.h));
  return { x, y, w: right - x, h: bottom - y };
}

// The part of a box of the target that shows: cut by the scrolling areas around the target and by
// the view. Null when none of it shows, for example when a strip has scrolled the target away.
export function shownPart(found: Located, box: Rect): Rect | null {
  const element = found.status === "available" ? elementOf(found.target) : null;
  if (!element) return null;
  const off = offset();
  const size = viewSize();
  const cut = clipToScrollers({ x: box.x + off.x, y: box.y + off.y, w: box.w, h: box.h }, element);
  if (!cut) return null;
  const left = Math.max(cut.x - off.x, 0);
  const top = Math.max(cut.y - off.y, 0);
  const right = Math.min(cut.x + cut.w - off.x, size.w);
  const bottom = Math.min(cut.y + cut.h - off.y, size.h);
  if (right < left || bottom < top) return null;
  return { x: left, y: top, w: right - left, h: bottom - top };
}

// Whether a point of the target is cut off by a scrolling area around it.
export function clipped(found: Located, x: number, y: number): boolean {
  if (found.status !== "available") return true;
  const off = offset();
  for (let el = elementOf(found.target)?.parentElement; el && el !== document.body;) {
    const style = getComputedStyle(el);
    if (style.overflowX !== "visible" || style.overflowY !== "visible") {
      const r = el.getBoundingClientRect();
      const px = x + off.x;
      const py = y + off.y;
      if (px < r.left - 16 || px > r.right + 16 || py < r.top - 4 || py > r.bottom + 4) return true;
    }
    el = el.parentElement;
  }
  return false;
}

// Scrolls a target into the visible part, leaving `room` pixels free at the bottom for a card.
export function scrollToTarget(anchor: Anchor, found: Located, room: number): void {
  if (anchor.type === "page" || found.status !== "available") return;
  const behavior: ScrollBehavior = calm() ? "instant" : "smooth";
  const element = elementOf(found.target);
  let box = boundsOf(rectsOf(anchor, found));
  if (!box || !element) return;
  const height = viewSize().h - room;
  if (box.y >= 40 && box.y + box.h <= height - 10) return;
  // Areas that scroll by themselves first, then the page.
  element.scrollIntoView({ block: "nearest", behavior: "instant" });
  box = boundsOf(rectsOf(anchor, found)) ?? box;
  window.scrollBy({ top: box.y - Math.max(44, (height - box.h) / 2), behavior });
}

// The part of the page a pointer is on: the nearest block around what it hit.
export function blockAt(hit: EventTarget | null): Element | null {
  let element = hit instanceof Element ? hit : null;
  while (element && element !== document.body && element !== document.documentElement) {
    if (element.matches(CONTROLS)) return element;
    const display = getComputedStyle(element).display;
    if (display !== "contents" && display !== "inline") return element;
    element = element.parentElement;
  }
  return null;
}

// Light or dark, from what is really painted behind the page.
export function isDarkPage(): boolean {
  for (const element of [document.body, document.documentElement]) {
    const colour = getComputedStyle(element).backgroundColor;
    const [r, g, b, a = 1] = colour.match(/[\d.]+/g)?.map(Number) ?? [];
    if (r === undefined || g === undefined || b === undefined || a < 0.5) continue;
    const scale = colour.startsWith("rgb") ? 255 : 1;
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / scale < 0.4;
  }
  return getComputedStyle(document.documentElement).colorScheme === "dark";
}

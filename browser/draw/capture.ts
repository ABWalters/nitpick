// Turns the ink of a drawing into an anchor: which element it is on, which elements it touches, and
// the strokes in that element's own CSS pixels. Nothing here draws; the picture is made elsewhere.
import type { Box, Ref } from "../../core/types.js";
import { MAX_TOUCHES } from "../../core/drawing.js";
import {
  captureElement,
  isExcluded,
  isRendered,
  resolveElement,
  targetElementOf,
} from "../anchors/elements.js";

// A point in document coordinates: CSS pixels from the top-left of the page. Scrolling does not move it.
export type Point = [x: number, y: number];

export interface DrawingDraft {
  type: "drawing";
  on: Ref;
  size: [number, number];
  viewport: [number, number];
  strokes: [number, number][][];
  touches: { ref: Ref; box: Box }[];
}

// Looks at every third point of a stroke, plus its last point. Enough to find what the ink touched.
const SAMPLE_EVERY = 3;

// The element under a viewport point. The caller hides nitpick's drawing layer while it asks.
export type HitTest = (clientX: number, clientY: number) => Element | null;

// The drawing as an anchor, or an error message the reviewer can read.
export function captureDrawing(
  strokes: Point[][],
  root: Element,
  hitAt: HitTest,
): DrawingDraft | string {
  const scroll = scrollOffset();
  const touched = touchedElements(strokes, root, hitAt, scroll);
  const on = commonAncestor([...touched], root);
  let onRef: Ref;
  try {
    onRef = captureElement(on, root);
  } catch (err) {
    return err instanceof Error ? err.message : "This part of the page cannot take a drawing.";
  }
  const found = resolveElement(onRef, root);
  if (found.status !== "available") return "This part of the page cannot take a drawing.";
  const onElement = found.element;
  const origin = originOf(onElement, scroll);

  const touches: DrawingDraft["touches"] = [];
  for (const element of [...touched].slice(0, MAX_TOUCHES)) {
    if (!isRendered(element)) continue;
    try {
      const ref = captureElement(element, root);
      touches.push({ ref, box: boxOf(element, origin, scroll) });
    } catch {
      // An element that cannot be named is left out. The strokes still show where the ink went.
    }
  }

  const rect = onElement.getBoundingClientRect();
  return {
    type: "drawing",
    on: onRef,
    size: [round(rect.width), round(rect.height)],
    viewport: [window.innerWidth, window.innerHeight],
    strokes: strokes.map((stroke) =>
      stroke.map(([x, y]): [number, number] => [round(x - origin[0]), round(y - origin[1])]),
    ),
    touches,
  };
}

// The page elements under the ink, each as the nearest authored or interactive part of it.
function touchedElements(
  strokes: Point[][],
  root: Element,
  hitAt: HitTest,
  scroll: [number, number],
): Set<Element> {
  const found = new Set<Element>();
  for (const stroke of strokes) {
    stroke.forEach(([x, y], index) => {
      if (index % SAMPLE_EVERY !== 0 && index !== stroke.length - 1) return;
      const hit = hitAt(x - scroll[0], y - scroll[1]);
      if (!hit || !root.contains(hit) || isExcluded(hit)) return;
      found.add(targetElementOf(hit, root));
    });
  }
  return found;
}

// The nearest element that contains every touched element. The page itself when nothing is touched.
function commonAncestor(elements: Element[], root: Element): Element {
  const first = elements[0];
  if (!first) return root;
  for (let current: Element | null = first; current; current = current.parentElement) {
    if (elements.every((element) => current.contains(element))) return current;
    if (current === root) break;
  }
  return root;
}

// The element's top-left corner, in document coordinates.
function originOf(element: Element, scroll: [number, number]): [number, number] {
  const rect = element.getBoundingClientRect();
  return [rect.left + scroll[0], rect.top + scroll[1]];
}

function boxOf(element: Element, origin: [number, number], scroll: [number, number]): Box {
  const rect = element.getBoundingClientRect();
  return [
    round(rect.left + scroll[0] - origin[0]),
    round(rect.top + scroll[1] - origin[1]),
    round(rect.width),
    round(rect.height),
  ];
}

function scrollOffset(): [number, number] {
  return [window.scrollX, window.scrollY];
}

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

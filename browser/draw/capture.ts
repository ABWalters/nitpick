// Turns the ink of a drawing into an anchor: which element it is on, which elements it touches, and
// the strokes in that element's own CSS pixels. Nothing here draws; the picture is made elsewhere.
import type { Box } from "../../core/types.js";
import { MAX_TOUCHES, type DrawingDraft } from "../../core/drawing.js";
import {
  captureTarget,
  isExcluded,
  isRendered,
  targetElementOf,
  type Target,
} from "../../anchors/elements.js";

// A point in document coordinates: CSS pixels from the top-left of the page. Scrolling does not move it.
export type Point = [x: number, y: number];

// Looks at every third point of a stroke, plus its last point. Enough to find what the ink touched.
const SAMPLE_EVERY = 3;

// The element under a viewport point. The caller hides nitpick's drawing layer while it asks.
export type HitTest = (clientX: number, clientY: number) => Element | null;

// The drawing, with the element it sits on (so the caller need not look it up again), or an error
// message the reviewer can read.
export type Captured = { draft: DrawingDraft; element: Element };

export function captureDrawing(
  strokes: Point[][],
  root: Element,
  hitAt: HitTest,
): Captured | string {
  const scroll = scrollOffset();
  const touched = innermost(touchedElements(strokes, root, hitAt, scroll));
  let on: Target;
  try {
    on = captureTarget(commonAncestor(touched, root), root);
  } catch (err) {
    return err instanceof Error ? err.message : "This part of the page cannot take a drawing.";
  }
  const onElement = on.element;
  const origin = originOf(onElement, scroll);

  const touches: DrawingDraft["touches"] = [];
  for (const element of touched.slice(0, MAX_TOUCHES)) {
    if (!isRendered(element)) continue;
    try {
      const ref = captureTarget(element, root).ref;
      touches.push({ ref, box: boxOf(element, origin, scroll) });
    } catch {
      // An element that cannot be named is left out. The strokes still show where the ink went.
    }
  }

  const rect = onElement.getBoundingClientRect();
  const draft: DrawingDraft = {
    type: "drawing",
    on: on.ref,
    size: [round(rect.width), round(rect.height)],
    viewport: [window.innerWidth, window.innerHeight],
    strokes: strokes.map((stroke) =>
      stroke.map(([x, y]): [number, number] => [round(x - origin[0]), round(y - origin[1])]),
    ),
    touches,
  };
  return { draft, element: onElement };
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

// The touched elements that do not hold another touched one. Ink passing over the empty space round a
// mock also touches the strip it sits in; the strip is not what the ink is on, and it moves as the
// strip scrolls, so it must not decide the place.
function innermost(elements: Set<Element>): Element[] {
  const all = [...elements];
  return all.filter(
    (element) => !all.some((other) => other !== element && element.contains(other)),
  );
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

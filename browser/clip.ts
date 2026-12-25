// What a scrolling area around an element lets show. Boxes are in viewport (client) pixels.

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function boxOf(element: Element): Box {
  const r = element.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

// The part of `box` (a box of `element`) that the elements around it let show, or null when none
// of it does. Scroll and clip areas between the element and the page cut it down.
export function clipToScrollers(box: Box, element: Element): Box | null {
  let left = box.x;
  let top = box.y;
  let right = box.x + box.w;
  let bottom = box.y + box.h;
  for (let el = element.parentElement; el && el !== document.body; el = el.parentElement) {
    const style = getComputedStyle(el);
    if (style.overflowX === "visible" && style.overflowY === "visible") continue;
    const r = el.getBoundingClientRect();
    left = Math.max(left, r.left);
    top = Math.max(top, r.top);
    right = Math.min(right, r.right);
    bottom = Math.min(bottom, r.bottom);
  }
  if (right < left || bottom < top) return null;
  return { x: left, y: top, w: right - left, h: bottom - top };
}

// The parts of a page a pick can name, in document order: what keyboard picking steps through.
// A part is listed only when a pick on it would name it, so the list agrees with captureTarget.
import { captureTarget, isExcluded, isRendered, targetElementOf } from "./elements.js";
import type { AnchorOptions } from "./options.js";

// Every visible, pickable element under `root`, the root included, each once. Each element is
// the one a pick on some visible part of the page would name: with target "interactive" a
// control's text lists the control, and with "exact" the element itself is listed.

// Rendered and not hidden by content-visibility, as a pointer sees it. A closed <details> keeps
// boxes for its content, so the layout check alone would list text the reader cannot reach.
function isPickable(element: Element): boolean {
  return isRendered(element) && (element.checkVisibility?.() ?? true);
}
export function listTargets(root: Element, options: AnchorOptions = {}): Element[] {
  const seen = new Set<Element>();
  const listed: Element[] = [];
  for (const hit of [root, ...root.querySelectorAll("*")]) {
    if (!isPickable(hit) || isExcluded(hit, options)) continue;
    const target = targetElementOf(hit, root, options);
    if (seen.has(target)) continue;
    seen.add(target);
    if (!isPickable(target)) continue;
    try {
      if (captureTarget(hit, root, options).element !== target) continue;
    } catch {
      continue; // a part that cannot be named cannot be picked either
    }
    listed.push(target);
  }
  // An ancestor that is a control can be reached after one of its descendants, so put them in order.
  return listed.sort((a, b) =>
    a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
  );
}

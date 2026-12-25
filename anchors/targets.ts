// The parts of a page a pick can name, in document order: what keyboard picking steps through.
// A part is listed only when a pick on it would name it, so the list agrees with captureTarget.
// This is enumeration only: it builds no labels, headings or refs, so it stays cheap on long pages.
import { isExcluded, isRendered, locatorOf, nameIndex, targetElementOf } from "./elements.js";
import { withDefaults, type AnchorOptions } from "./options.js";

export interface ListOptions extends AnchorOptions {
  // Only elements matching this selector are picked from, e.g. "h2, button". The list then holds the
  // part each one names, which can be an ancestor (a heading inside a button lists the button).
  candidates?: string;
}

// Every visible, pickable element under `root`, each once, in document order. Each one is what a
// pick on some visible part of the page would name: with target "interactive" a control's text
// lists the control, and with "exact" the element itself is listed.
export function listTargets(root: Element, options: ListOptions = {}): Element[] {
  const o = withDefaults(options);
  const selector = options.candidates ?? "*";
  const index = nameIndex(root, o);
  const hits = [...root.querySelectorAll(selector)];
  if (root.matches(selector)) hits.unshift(root);

  const seen = new Set<Element>();
  const listed: Element[] = [];
  for (const hit of hits) {
    if (!isPickable(hit) || isExcluded(hit, o)) continue;
    const target = targetElementOf(hit, root, o);
    if (seen.has(target)) continue;
    seen.add(target);
    if (!isPickable(target)) continue;
    try {
      locatorOf(target, root, o, index); // the same check captureTarget makes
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

// Rendered and not hidden by content-visibility, as a pointer sees it. A closed <details> keeps
// boxes for its content, so the layout check alone would list text the reader cannot reach.
function isPickable(element: Element): boolean {
  return isRendered(element) && (element.checkVisibility?.() ?? true);
}

// Element anchors: capture a target, resolve it again, and label it. The host may change the
// authored-name attribute and the excluded selector through AnchorOptions; the defaults are nitpick's.
import type { Ref } from "../core/types.js";
import { contextOf } from "./context.js";
import { withDefaults, type AnchorOptions, type ResolvedOptions } from "./options.js";

const LABEL_LIMIT = 120;
// Boxes closer than this (in CSS pixels) touch; a larger gap between them is a visible separation.
const TOUCH_GAP = 0.5;
const LOCATOR_LIMIT = 2048;

// Roles of controls a reader acts on. Structural roles such as main, region or list are not here,
// so a pick inside a page's <main role="main"> names the part the reader pointed at. A focusable
// element with no such role (a scroll region with tabindex="0", say) is a container, not a control,
// so it does not take the picks of the headings and paragraphs inside it.
const INTERACTIVE_ROLES = [
  "button",
  "checkbox",
  "combobox",
  "gridcell",
  "link",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
  "treeitem",
];
const interactive = [
  "a[href], area[href], button, input, select, textarea, summary",
  ...INTERACTIVE_ROLES.map((role) => `[role~="${role}"]`),
].join(", ");
// A drawing is one thing to a reader: a pick on any shape inside it names the whole graphic.
const GRAPHIC = "svg, img, [role~='img']";

export type Resolution =
  | { status: "available"; element: Element }
  | { status: "missing" | "ambiguous" };

// What a pick named: the element the host can act on, and the reference nitpick stores for it.
export interface Target {
  element: Element;
  ref: Ref;
}

// Whether the element is the host's own UI or a part the page excludes from comments.
export function isExcluded(element: Element, options: AnchorOptions = {}): boolean {
  return element.closest(withDefaults(options).excluded) !== null;
}

// The element a pick on `element` is about. With target "interactive": its nearest authored
// ancestor, else its nearest control, else its outermost graphic, else itself. With target "exact":
// itself.
export function targetElementOf(
  element: Element,
  root: Element,
  options: AnchorOptions = {},
): Element {
  const o = withDefaults(options);
  if (o.target === "exact") return element;
  return (
    nearestAuthored(element, root, o) ??
    nearestInteractive(element, root) ??
    outermostGraphic(element, root) ??
    element
  );
}

// Names the element a pick landed on. Returns the element that was actually named, which can be an
// ancestor of `hit`, so the host knows what the reference points at without resolving it again.
export function captureTarget(hit: Element, root: Element, options: AnchorOptions = {}): Target {
  const o = withDefaults(options);
  if (!root.contains(hit)) throw new Error("Pick an element inside the page.");
  if (isExcluded(hit, o)) throw new Error("This part of the page cannot be commented on.");
  const element = targetElementOf(hit, root, o);
  const locator = locatorOf(element, root, o, nameIndex(root, o));
  const label = labelFor(element, o);
  const context = contextOf(element, root, o);
  const place = context === undefined ? {} : { context };
  return { element, ref: { locator, label, ...place } };
}

// How a named element is found again. Throws when the locator would be too long to store, so a
// pick that could not be resolved is refused at capture. Listing uses the same check, with one
// NameIndex for the whole list, so the two agree.
export function locatorOf(
  element: Element,
  root: Element,
  o: ResolvedOptions,
  index: NameIndex,
): Ref["locator"] {
  const id = authoredId(element, o);
  if (id && index.authored.get(id) === 1) {
    if (id.length > LOCATOR_LIMIT)
      throw new Error("That element's name is too long. Pick another.");
    return { kind: "authored", value: id };
  }
  const value = structuralSelector(element, root, index);
  if (value.length > LOCATOR_LIMIT)
    throw new Error("That element is too deep in the page. Pick another.");
  return { kind: "selector", value };
}

// What locating needs from a root, read once for many elements: how many elements carry each
// authored name (the root included), and where each element sits among its same-tag siblings.
export interface NameIndex {
  authored: Map<string, number>;
  siblings: Map<Element, { index: number; count: number }>;
}

export function nameIndex(root: Element, o: ResolvedOptions): NameIndex {
  const authored = new Map<string, number>();
  for (const element of [root, ...root.querySelectorAll(`[${o.authoredAttribute}]`)]) {
    const id = authoredId(element, o);
    if (id) authored.set(id, (authored.get(id) ?? 0) + 1);
  }
  return { authored, siblings: new Map() };
}

export function captureElement(element: Element, root: Element, options: AnchorOptions = {}): Ref {
  return captureTarget(element, root, options).ref;
}

// Finds the element again. Matches are never chosen among; more than one is "ambiguous".
export function resolveElement(ref: Ref, root: Element, options: AnchorOptions = {}): Resolution {
  const o = withDefaults(options);
  let matches: Element[];
  if (ref.locator.kind === "authored") {
    matches = authoredMatches(root, ref.locator.value, o);
  } else if (ref.locator.value === ":scope") {
    matches = [root]; // the page itself, as captureElement names it
  } else {
    try {
      matches = [...root.querySelectorAll(ref.locator.value)];
    } catch {
      return { status: "missing" };
    }
  }
  matches = matches.filter((element) => !isExcluded(element, o));
  if (matches.length === 0) return { status: "missing" };
  if (matches.length > 1) return { status: "ambiguous" };
  const [element] = matches;
  return element ? { status: "available", element } : { status: "missing" };
}

// Visible elements the toolbar may point at. Used to decide whether a click is on page content.
export function isRendered(element: Element): boolean {
  const view = element.ownerDocument.defaultView;
  if (view) {
    const style = view.getComputedStyle(element);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      style.visibility === "collapse"
    ) {
      return false;
    }
  }
  return [...element.getClientRects()].some((rect) => rect.width > 0 && rect.height > 0);
}

function authoredId(element: Element, o: ResolvedOptions): string | null {
  return element.getAttribute(o.authoredAttribute)?.trim() || null;
}

function authoredMatches(root: Element, value: string, o: ResolvedOptions): Element[] {
  return [root, ...root.querySelectorAll(`[${o.authoredAttribute}]`)].filter(
    (element) => authoredId(element, o) === value,
  );
}

// An element with display: contents has no box, so a reader cannot point at it. It does not take
// the picks of the content inside it, whether it is authored or a control.
function hasBox(element: Element): boolean {
  const view = element.ownerDocument.defaultView;
  return view ? view.getComputedStyle(element).display !== "contents" : true;
}

function nearestAuthored(element: Element, root: Element, o: ResolvedOptions): Element | null {
  let current: Element | null = element;
  while (current) {
    if (authoredId(current, o) && hasBox(current)) return current;
    if (current === root) break;
    current = current.parentElement;
  }
  return null;
}

function nearestInteractive(element: Element, root: Element): Element | null {
  let current: Element | null = element;
  while (current) {
    if (current.matches(interactive) && hasBox(current)) return current;
    if (current === root) break;
    current = current.parentElement;
  }
  return null;
}

// The highest svg, img or role="img" from the element up to the root: the whole graphic.
function outermostGraphic(element: Element, root: Element): Element | null {
  let found: Element | null = null;
  for (let current: Element | null = element; current; current = current.parentElement) {
    if (current.matches(GRAPHIC)) found = current;
    if (current === root) break;
  }
  return found;
}

function normalize(value: string, limit = LABEL_LIMIT): string {
  return value.replace(/\s+/g, " ").trim().slice(0, limit);
}

function labelFor(element: Element, o: ResolvedOptions): string {
  const aria = normalize(element.getAttribute("aria-label") ?? "");
  if (aria) return aria;

  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map((id) => {
        const label = element.ownerDocument.getElementById(id);
        return label ? visibleText(label, o, true) : "";
      })
      .join(" ");
    const label = normalize(text);
    if (label) return label;
  }

  const labels = (element as HTMLInputElement).labels;
  if (labels?.length) {
    const label = normalize([...labels].map((item) => visibleText(item, o, true)).join(" "));
    if (label) return label;
  }

  const title =
    normalize(element.getAttribute("title") ?? "") || normalize(element.getAttribute("alt") ?? "");
  if (title) return title;
  if (element.matches("input, textarea, select")) return element.localName;

  const text = normalize(visibleText(element, o));
  return text || element.localName;
}

// The text a reader sees inside an element. Hidden, script and form-control text is skipped.
// Text joins as it is laid out: "E" and "mail" in <span>E</span>mail stay "Email", while text on
// either side of a block element or a <br> gets a space.
function visibleText(element: Element, o: ResolvedOptions, includeHidden = false): string {
  const doc = element.ownerDocument;
  const walker = doc.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  const view = doc.defaultView;
  let text = "";
  let previous: Element | null = null; // the parent of the last text taken
  let last: DOMRect | null = null; // the box of the last text taken that has one
  let lineBreak = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      if ((node as Element).localName === "br") lineBreak = true;
      continue;
    }
    const parent = node.parentElement;
    if (
      parent &&
      !parent.closest(`script, style, ${o.excluded}`) &&
      (includeHidden || !isHiddenText(parent)) &&
      !parent.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
    ) {
      const boxes = boxesOf(node, doc);
      const first = boxes[0];
      const apart = first !== undefined && last !== null && isApart(last, first);
      if (previous && (lineBreak || apart || breaksBetween(previous, parent, view))) text += " ";
      text += node.textContent ?? "";
      previous = parent;
      lineBreak = false;
      if (boxes.length > 0) last = boxes[boxes.length - 1] ?? last;
    }
  }
  return text;
}

// The boxes a text node is drawn in, one per line it occupies. Empty boxes (collapsed spaces) are
// left out. Hidden text has none.
function boxesOf(node: Node, doc: Document): DOMRect[] {
  const range = doc.createRange();
  range.selectNodeContents(node);
  return [...range.getClientRects()].filter((box) => box.width > 0 && box.height > 0);
}

// Whether `next` is drawn on another line than `last`, or with a visible gap before it. Touching
// boxes (a span with no margin, "E" and "mail") are not apart. Margin, padding, a flex gap, an
// inline-block spacer or a visibility: hidden separator all make a gap.
function isApart(last: DOMRect, next: DOMRect): boolean {
  const sameLine = next.top < last.bottom && next.bottom > last.top;
  if (!sameLine) return true;
  const gap = Math.max(next.left - last.right, last.left - next.right);
  return gap > TOUCH_GAP;
}

// Whether a block-level box or a line break lies between two text parents inside `top`.
function breaksBetween(from: Element, to: Element, view: Window | null): boolean {
  const ancestors = new Set<Element>();
  for (let current: Element | null = from; current; current = current.parentElement) {
    ancestors.add(current);
  }
  // The elements on each side, up to the nearest ancestor the two share.
  const between: Element[] = [];
  let shared: Element | null = null;
  for (let current: Element | null = to; current; current = current.parentElement) {
    if (ancestors.has(current)) {
      shared = current;
      break;
    }
    between.push(current);
  }
  for (
    let current: Element | null = from;
    current && current !== shared;
    current = current.parentElement
  ) {
    between.push(current);
  }
  return between.some((element) => breaksLine(element, view));
}

// Inline boxes run on into the next text; anything else starts a new line.
function breaksLine(element: Element, view: Window | null): boolean {
  if (!view) return false;
  const display = view.getComputedStyle(element).display;
  return !(display === "inline" || display === "inline-block" || display === "contents");
}

function isHiddenText(element: Element): boolean {
  const view = element.ownerDocument.defaultView;
  let current: Element | null = element;
  while (current) {
    if (
      current.localName === "details" &&
      !current.hasAttribute("open") &&
      !current.querySelector(":scope > summary")?.contains(element)
    ) {
      return true;
    }
    if (
      current.hasAttribute("hidden") ||
      current.getAttribute("aria-hidden")?.toLowerCase() === "true"
    ) {
      return true;
    }
    if (view) {
      const style = view.getComputedStyle(current);
      if (
        style.display === "none" ||
        style.visibility === "hidden" ||
        style.visibility === "collapse"
      ) {
        return true;
      }
    }
    current = current.parentElement;
  }
  return false;
}

function escapeIdentifier(value: string): string {
  let escaped = "";
  const chars = [...value];
  for (const [index, char] of chars.entries()) {
    const code = char.codePointAt(0) ?? 0;
    if (code === 0) escaped += "\uFFFD";
    else if (
      (code >= 1 && code <= 31) ||
      code === 127 ||
      (index === 0 && code >= 48 && code <= 57)
    ) {
      escaped += `\\${code.toString(16)} `;
    } else if (code >= 128 || char === "-" || char === "_" || /[a-zA-Z0-9]/.test(char)) {
      escaped += char;
    } else {
      escaped += `\\${char}`;
    }
  }
  return escaped;
}

// Where an element sits among the children of its parent that share its tag. All of a parent's
// children are read at once, the first time one of them is asked about, so a long list is read once.
function positionOf(element: Element, index: NameIndex): { index: number; count: number } {
  const known = index.siblings.get(element);
  if (known) return known;
  const children = element.parentElement ? [...element.parentElement.children] : [element];
  const totals = new Map<string, number>();
  for (const child of children) {
    totals.set(child.localName, (totals.get(child.localName) ?? 0) + 1);
  }
  const seen = new Map<string, number>();
  for (const child of children) {
    const n = (seen.get(child.localName) ?? 0) + 1;
    seen.set(child.localName, n);
    index.siblings.set(child, { index: n, count: totals.get(child.localName) ?? 1 });
  }
  return index.siblings.get(element) ?? { index: 1, count: 1 };
}

// A path of tags and positions from the root, e.g. ":scope > main > p:nth-of-type(2)".
function structuralSelector(element: Element, root: Element, index: NameIndex): string {
  if (element === root) return ":scope";
  const parts: string[] = [];
  let current: Element | null = element;
  while (current && current !== root) {
    const name = escapeIdentifier(current.localName);
    const position = positionOf(current, index);
    parts.unshift(position.count > 1 ? `${name}:nth-of-type(${position.index})` : name);
    current = current.parentElement;
  }
  if (current !== root || parts.length === 0) {
    throw new Error("The target must be inside the page.");
  }
  return `:scope > ${parts.join(" > ")}`;
}

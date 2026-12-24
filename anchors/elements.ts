// Element anchors: capture a target, resolve it again, and label it. The host may change the
// authored-name attribute and the excluded selector through AnchorOptions; the defaults are nitpick's.
import type { Ref } from "../core/types.js";
import { contextOf } from "./context.js";
import { withDefaults, type AnchorOptions, type ResolvedOptions } from "./options.js";

const LABEL_LIMIT = 120;
const LOCATOR_LIMIT = 2048;

// `tabindex="-1"` only removes an element from the tab order; it does not make it interactive.
const focusableTabindex = "[tabindex]:not([tabindex^='-'])";
// Roles of controls a reader acts on. Structural roles such as main, region or list are not here,
// so a pick inside a page's <main role="main"> names the part the reader pointed at.
const INTERACTIVE_ROLES = [
  "button",
  "checkbox",
  "combobox",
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
  focusableTabindex,
].join(", ");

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

// The element a pick on `element` is about. With target "interactive": its nearest authored or
// interactive ancestor, or itself. With target "exact": itself.
export function targetElementOf(
  element: Element,
  root: Element,
  options: AnchorOptions = {},
): Element {
  const o = withDefaults(options);
  if (o.target === "exact") return element;
  return nearestAuthored(element, root, o) ?? nearestInteractive(element, root) ?? element;
}

// Names the element a pick landed on. Returns the element that was actually named, which can be an
// ancestor of `hit`, so the host knows what the reference points at without resolving it again.
export function captureTarget(hit: Element, root: Element, options: AnchorOptions = {}): Target {
  const o = withDefaults(options);
  if (!root.contains(hit)) throw new Error("Pick an element inside the page.");
  if (isExcluded(hit, o)) throw new Error("This part of the page cannot be commented on.");
  const element = targetElementOf(hit, root, o);
  const id = authoredId(element, o);
  const label = labelFor(element, o);
  const context = contextOf(element, root, o);
  const place = context === undefined ? {} : { context };
  if (id && authoredMatches(root, id, o).length === 1) {
    return { element, ref: { locator: { kind: "authored", value: id }, label, ...place } };
  }
  const locator = structuralSelector(element, root);
  if (locator.length > LOCATOR_LIMIT)
    throw new Error("That element is too deep in the page. Pick another.");
  return { element, ref: { locator: { kind: "selector", value: locator }, label, ...place } };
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

function nearestAuthored(element: Element, root: Element, o: ResolvedOptions): Element | null {
  let current: Element | null = element;
  while (current) {
    if (authoredId(current, o)) return current;
    if (current === root) break;
    current = current.parentElement;
  }
  return null;
}

function nearestInteractive(element: Element, root: Element): Element | null {
  let current: Element | null = element;
  while (current) {
    if (current.matches(interactive)) return current;
    if (current === root) break;
    current = current.parentElement;
  }
  return null;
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
        return label ? visibleText(label, " ", o, true) : "";
      })
      .join(" ");
    const label = normalize(text);
    if (label) return label;
  }

  const labels = (element as HTMLInputElement).labels;
  if (labels?.length) {
    const label = normalize([...labels].map((item) => visibleText(item, " ", o, true)).join(" "));
    if (label) return label;
  }

  const title =
    normalize(element.getAttribute("title") ?? "") || normalize(element.getAttribute("alt") ?? "");
  if (title) return title;
  if (element.matches("input, textarea, select")) return element.localName;

  const text = normalize(visibleText(element, " ", o));
  return text || element.localName;
}

// The text a reader sees inside an element. Hidden, script and form-control text is skipped.
function visibleText(
  element: Element,
  separator: string,
  o: ResolvedOptions,
  includeHidden = false,
): string {
  const doc = element.ownerDocument;
  const walker = doc.createTreeWalker(element, 4); // NodeFilter.SHOW_TEXT
  const chunks: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (
      parent &&
      !parent.closest(`script, style, ${o.excluded}`) &&
      (includeHidden || !isHiddenText(parent)) &&
      !parent.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')
    ) {
      chunks.push(node.textContent ?? "");
    }
  }
  return chunks.join(separator);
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

// A path of tags and positions from the root, e.g. ":scope > main > p:nth-of-type(2)".
function structuralSelector(element: Element, root: Element): string {
  if (element === root) return ":scope";
  const parts: string[] = [];
  let current: Element | null = element;
  while (current && current !== root) {
    const tag = current.localName;
    const siblings = current.parentElement
      ? [...current.parentElement.children].filter((child) => child.localName === tag)
      : [];
    const index = siblings.indexOf(current) + 1;
    const name = escapeIdentifier(tag);
    parts.unshift(index > 1 || siblings.length > 1 ? `${name}:nth-of-type(${index})` : name);
    current = current.parentElement;
  }
  if (current !== root || parts.length === 0) {
    throw new Error("The target must be inside the page.");
  }
  return `:scope > ${parts.join(" > ")}`;
}

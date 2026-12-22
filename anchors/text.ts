// Text anchors: a quote with a little context on each side. A quote must match exactly and only once.
import type { Anchor } from "../core/types.js";
import { contextOf } from "./context.js";
import { withDefaults, type AnchorOptions } from "./options.js";

type TextAnchor = Extract<Anchor, { type: "text" }>;
export type Quote = Pick<TextAnchor, "exact" | "prefix" | "suffix" | "context">;

export type TextResolution =
  | { status: "available"; range: Range }
  | { status: "missing" | "ambiguous" };

const MAX_QUOTE = 10_000;
const CONTEXT = 64;
// Form fields, scripts and hidden text. The host's excluded selector is added to these.
const CONTROLS =
  'input, textarea, select, script, style, [contenteditable]:not([contenteditable="false"]), [hidden], [inert], [aria-hidden="true"]';

// Text the reader can see and that may be quoted: not form fields, scripts, hidden or excluded.
function readable(node: Text, excluded: string): boolean {
  let element = node.parentElement;
  const view = node.ownerDocument.defaultView;
  const skip = `${CONTROLS}, ${excluded}`;
  while (element) {
    if (
      element.localName === "details" &&
      !element.hasAttribute("open") &&
      !element.querySelector(":scope > summary")?.contains(node)
    ) {
      return false;
    }
    if (element.matches(skip) || element.getAttribute("aria-hidden")?.toLowerCase() === "true") {
      return false;
    }
    const style = view?.getComputedStyle(element);
    if (
      style?.display === "none" ||
      style?.visibility === "hidden" ||
      style?.visibility === "collapse"
    ) {
      return false;
    }
    element = element.parentElement;
  }
  return true;
}

function textNodes(root: Element): Text[] {
  const walker = root.ownerDocument.createTreeWalker(root, 4); // NodeFilter.SHOW_TEXT
  const nodes: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
  return nodes;
}

// The part of one text node that the range covers, as offsets into that node.
function selectedOffsets(range: Range, node: Text): [number, number] {
  const start =
    range.startContainer === node
      ? range.startOffset
      : range.comparePoint(node, 0) === 0
        ? 0
        : node.length;
  const end =
    range.endContainer === node
      ? range.endOffset
      : range.comparePoint(node, node.length) === 0
        ? node.length
        : 0;
  return [start, end];
}

// Reads the quote for a selection. Returns an error message when the selection cannot be quoted.
export function captureText(
  range: Range,
  root: Element,
  options: AnchorOptions = {},
): Quote | string {
  const o = withDefaults(options);
  if (
    !root.contains(range.startContainer) ||
    !root.contains(range.endContainer) ||
    range.collapsed
  ) {
    return "Select some text on the page first.";
  }
  let text = "";
  let start: number | undefined;
  let end = 0;
  for (const node of textNodes(root)) {
    const [from, to] = selectedOffsets(range, node);
    if (!readable(node, o.excluded)) {
      if (to > from) return "Select only text that you can read, not form fields or hidden text.";
      continue;
    }
    if (to > from) {
      start ??= text.length + from;
      end = text.length + to;
    }
    text += node.data;
  }
  if (start === undefined || !text.slice(start, end).trim())
    return "Select some text on the page first.";
  if (end - start > MAX_QUOTE) return "Select less text: at most 10,000 characters.";
  const context = contextOf(range.startContainer, root, o);
  return {
    exact: text.slice(start, end),
    prefix: text.slice(Math.max(0, start - CONTEXT), start),
    suffix: text.slice(end, end + CONTEXT),
    ...(context === undefined ? {} : { context }),
  };
}

// Finds the quote again. The exact text, the prefix and the suffix must all match, once.
export function resolveText(
  quote: Quote,
  root: Element,
  options: AnchorOptions = {},
): TextResolution {
  if (!quote.exact || quote.exact.length > MAX_QUOTE) return { status: "missing" };
  const { excluded } = withDefaults(options);
  const nodes = textNodes(root).filter((node) => readable(node, excluded));
  const text = nodes.map((node) => node.data).join("");
  const matches: number[] = [];
  for (
    let offset = text.indexOf(quote.exact);
    offset !== -1;
    offset = text.indexOf(quote.exact, offset + 1)
  ) {
    const end = offset + quote.exact.length;
    if (text.slice(0, offset).endsWith(quote.prefix) && text.slice(end).startsWith(quote.suffix)) {
      matches.push(offset);
    }
  }
  if (matches.length === 0) return { status: "missing" };
  if (matches.length > 1) return { status: "ambiguous" };
  const start = matches[0] ?? 0;
  return rangeAt(nodes, root, start, quote.exact);
}

function rangeAt(nodes: Text[], root: Element, start: number, exact: string): TextResolution {
  const end = start + exact.length;
  const range = root.ownerDocument.createRange();
  let position = 0;
  let started = false;
  for (const node of nodes) {
    const next = position + node.length;
    if (!started && start < next) {
      range.setStart(node, start - position);
      started = true;
    }
    if (started && end <= next) {
      range.setEnd(node, end - position);
      return { status: "available", range };
    }
    position = next;
  }
  return { status: "missing" };
}

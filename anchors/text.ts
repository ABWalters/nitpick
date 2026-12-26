// Text anchors: a quote with a little context on each side. The quote must match exactly; the context
// and the heading above decide which occurrence it is, in shown and in hidden text.
import type { Anchor } from "../core/types.js";
import { contextOf, headingIndex } from "./context.js";
import { judge, type Candidate, type Verdict } from "./match.js";
import { withDefaults, type AnchorOptions } from "./options.js";

type TextAnchor = Extract<Anchor, { type: "text" }>;
export type Quote = Pick<TextAnchor, "exact" | "prefix" | "suffix" | "context">;

export type TextResolution =
  // "moved": some of the context or the heading changed, and only one place still fits.
  // hidden: the text is there but not shown; reveal(range) asks the page to show it.
  | { status: "available"; range: Range; match: "exact" | "moved"; hidden?: true }
  | { status: "missing" | "ambiguous" };

const MAX_QUOTE = 10_000;
const CONTEXT = 64;
// Never quoted and never searched. The host's excluded selector is added to these.
const NEVER =
  'input, textarea, select, script, style, noscript, [contenteditable]:not([contenteditable="false"])';

// For each element, the outermost element that keeps the reader from seeing its content, or null.
// Each element's style is read once.
function hiderFinder(): (node: Text) => Element | null {
  const seen = new Map<Element, Element | null>();
  const closed = (element: Element) =>
    element.localName === "details" && !element.hasAttribute("open");
  function of(element: Element): Element | null {
    const known = seen.get(element);
    if (known !== undefined) return known;
    const parent = element.parentElement;
    let hider = parent ? of(parent) : null;
    // The first summary of a closed <details> still shows.
    if (!hider && parent && closed(parent)) {
      if (element !== parent.querySelector(":scope > summary")) hider = parent;
    }
    if (!hider) {
      const style = element.ownerDocument.defaultView?.getComputedStyle(element);
      const hides =
        // Not [inert]: it blocks input, and a locked form or page is still read.
        element.matches("[hidden]") ||
        element.getAttribute("aria-hidden")?.toLowerCase() === "true" ||
        style?.display === "none" ||
        style?.visibility === "hidden" ||
        style?.visibility === "collapse";
      if (hides) hider = element;
    }
    seen.set(element, hider);
    return hider;
  }
  return (node) => {
    const parent = node.parentElement;
    return parent ? (of(parent) ?? (closed(parent) ? parent : null)) : null;
  };
}

function quotableFilter(excluded: string): (node: Text) => boolean {
  const seen = new Map<Element | null, boolean>();
  return (node) => {
    const parent = node.parentElement;
    let quotable = seen.get(parent);
    if (quotable === undefined) {
      quotable = !parent?.closest(`${NEVER}, ${excluded}`);
      seen.set(parent, quotable);
    }
    return quotable;
  };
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

const UNREADABLE = "Select only text that you can read, not form fields or hidden text.";

// Reads the quote for a selection. Hidden and excluded text inside it is left out, as resolveText
// leaves it out. Returns an error message when nothing is left, or when the selection both starts
// and ends in such text.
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
  let first: Text | undefined; // the first text quoted: the heading path is read from it
  let startsSkipped: boolean | undefined; // of the first and last selected text that is not blank
  let endsSkipped = false;
  const quotable = quotableFilter(o.excluded);
  const hiderOf = hiderFinder();
  for (const node of textNodes(root)) {
    const [from, to] = selectedOffsets(range, node);
    const skipped = !quotable(node) || hiderOf(node) !== null;
    if (to > from && node.data.slice(from, to).trim()) {
      startsSkipped ??= skipped;
      endsSkipped = skipped;
    }
    if (skipped) continue;
    if (to > from) {
      first ??= node;
      start ??= text.length + from;
      end = text.length + to;
    }
    text += node.data;
  }
  if (startsSkipped && endsSkipped) return UNREADABLE;
  if (first === undefined || start === undefined || !text.slice(start, end).trim())
    return startsSkipped === undefined ? "Select some text on the page first." : UNREADABLE;
  if (end - start > MAX_QUOTE) return "Select less text: at most 10,000 characters.";
  const context = contextOf(first, root, o);
  return {
    exact: text.slice(start, end),
    prefix: text.slice(Math.max(0, start - CONTEXT), start),
    suffix: text.slice(end, end + CONTEXT),
    ...(context === undefined ? {} : { context }),
  };
}

// Finds the quote again, or says that it cannot tell. The rules are in match.ts.
export function resolveText(
  quote: Quote,
  root: Element,
  options: AnchorOptions = {},
): TextResolution {
  if (!quote.exact || quote.exact.length > MAX_QUOTE) return { status: "missing" };
  const o = withDefaults(options);
  const nodes = textNodes(root).filter(quotableFilter(o.excluded));
  const hiderOf = hiderFinder();
  const found = candidates(quote, nodes, hiderOf);
  const headings = headingIndex(root, o);
  let verdict = judge(quote, found, headings);
  if (verdict.status === "missing") {
    verdict = judge(quote, verbatim(quote, nodes, hiderOf), headings);
  }
  return resolution(verdict, root);
}

// Places where the stored context and quote stand character for character in all the text, hidden
// parts included: what was read when a part now hidden was shown, or by a reader that does not skip
// hidden text. The quote needs some shown text, so that a hidden copy does not count.
function verbatim(
  quote: Quote,
  nodes: Text[],
  hiderOf: (node: Text) => Element | null,
): Candidate[] {
  const { prefix, exact, suffix } = quote;
  const text = nodes.map((node) => node.data).join("");
  const whole = prefix + exact + suffix;
  const found: Candidate[] = [];
  let first = 0;
  let offset = 0; // where nodes[first] starts in `text`
  for (let match = text.indexOf(whole); match !== -1; match = text.indexOf(whole, match + 1)) {
    const at = match + prefix.length;
    const end = at + exact.length;
    while (offset + nodes[first]!.length <= at) offset += nodes[first++]!.length;
    let last = first;
    let lastOffset = offset;
    let shown = false;
    for (;;) {
      const node = nodes[last]!;
      const part = node.data.slice(Math.max(0, at - lastOffset), end - lastOffset);
      shown ||= part.trim() !== "" && !hiderOf(node);
      if (lastOffset + node.length >= end) break;
      lastOffset += node.length;
      last++;
    }
    if (!shown) continue;
    found.push({
      start: nodes[first]!,
      from: at - offset,
      end: nodes[last]!,
      to: end - lastOffset,
      before: prefix,
      after: suffix,
    });
  }
  return found;
}

// Every place the quote occurs, in the shown text or in one hidden part, with the text around it.
// A hidden place is read with its own hidden part shown and every other one still hidden.
function candidates(
  quote: Quote,
  nodes: Text[],
  hiderOf: (node: Text) => Element | null,
): Candidate[] {
  const hiders = nodes.map(hiderOf);
  // The nearest shown node at or before, and at or after, each node, so hidden runs are skipped.
  const shownBefore: number[] = [];
  const shownAfter: number[] = [];
  for (let i = 0, last = -1; i < nodes.length; i++) {
    if (!hiders[i]) last = i;
    shownBefore[i] = last;
  }
  for (let i = nodes.length - 1, next = nodes.length; i >= 0; i--) {
    if (!hiders[i]) next = i;
    shownAfter[i] = next;
  }
  // Text beside a position: from the shown nodes and `part`, or from `part` alone.
  function beside(i: number, step: 1 | -1, part: Element | null, size: number, alone: boolean) {
    let text = "";
    for (let j = i + step; j >= 0 && j < nodes.length && text.length < size;) {
      const mine = part !== null && hiders[j] === part;
      if (mine || (!alone && !hiders[j])) {
        text = step === 1 ? text + nodes[j]!.data : nodes[j]!.data + text;
        j += step;
      } else if (alone) break;
      else j = (step === 1 ? shownAfter : shownBefore)[j]!;
    }
    return text;
  }

  const all = nodes.map((node) => node.data).join("");
  const starts: number[] = [];
  let position = 0;
  for (const node of nodes) {
    starts.push(position);
    position += node.length;
  }
  const found: Candidate[] = [];
  const seen = new Set<string>();
  // Shown text first, read without the hidden parts, then everything for the hidden places.
  const shown = nodes.map((_, i) => i).filter((i) => !hiders[i]);
  for (const indexes of [shown, nodes.map((_, i) => i)]) {
    const text = indexes === shown ? shown.map((i) => nodes[i]!.data).join("") : all;
    let first = 0;
    let offset = 0; // where indexes[first] starts in `text`
    for (let at = text.indexOf(quote.exact); at !== -1; at = text.indexOf(quote.exact, at + 1)) {
      const end = at + quote.exact.length;
      while (offset + nodes[indexes[first]!]!.length <= at)
        offset += nodes[indexes[first++]!]!.length;
      let last = first;
      let lastOffset = offset;
      while (lastOffset + nodes[indexes[last]!]!.length < end) {
        lastOffset += nodes[indexes[last++]!]!.length;
      }
      const [a, b] = [indexes[first]!, indexes[last]!];
      const from = at - offset;
      const to = end - lastOffset;
      let part: Element | null = null;
      if (indexes !== shown) {
        const touched = new Set(hiders.slice(a, b + 1).filter((hider) => hider !== null));
        if (touched.size !== 1) continue; // shown text, or a quote across two hidden parts
        [part = null] = touched;
      }
      const key = `${starts[a]! + from}:${starts[b]! + to}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const head = nodes[a]!.data.slice(0, from);
      const tail = nodes[b]!.data.slice(to);
      const before = (alone: boolean) => beside(a, -1, part, 2 * quote.prefix.length, alone) + head;
      const after = (alone: boolean) => tail + beside(b, 1, part, 2 * quote.suffix.length, alone);
      found.push({
        start: nodes[a]!,
        from,
        end: nodes[b]!,
        to,
        before: before(false),
        after: after(false),
        ...(part ? { own: { before: before(true), after: after(true) } } : {}),
      });
    }
  }
  return found;
}

function resolution(found: Verdict, root: Element): TextResolution {
  if (found.status !== "available") return { status: found.status };
  const { start, from, end, to, own } = found.candidate;
  const range = root.ownerDocument.createRange();
  range.setStart(start, from);
  range.setEnd(end, to);
  return {
    status: "available",
    range,
    match: found.match,
    ...(own ? { hidden: true as const } : {}),
  };
}

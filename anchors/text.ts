// Text anchors: a quote with a little context on each side. The quote must match exactly; the context
// decides which occurrence it is. Visible text is searched first, then hidden text.
import type { Anchor } from "../core/types.js";
import { contextOf } from "./context.js";
import { exactMatch, scoredMatch, type Candidate, type Verdict } from "./match.js";
import { withDefaults, type AnchorOptions } from "./options.js";

type TextAnchor = Extract<Anchor, { type: "text" }>;
export type Quote = Pick<TextAnchor, "exact" | "prefix" | "suffix" | "context">;

export type TextResolution =
  // "moved": the context around the quote changed, and one place still fits it clearly best.
  // hidden: the text is there but not shown; reveal(range) asks the page to show it.
  | { status: "available"; range: Range; match: "exact" | "moved"; hidden?: true }
  | { status: "missing" | "ambiguous" };

const MAX_QUOTE = 10_000;
const CONTEXT = 64;
// Never quoted and never searched. The host's excluded selector is added to these.
const NEVER =
  'input, textarea, select, script, style, noscript, [contenteditable]:not([contenteditable="false"])';

// The outermost element that keeps the reader from seeing this text, or null when it shows.
function hiderOf(node: Text): Element | null {
  let hider: Element | null = null;
  let element = node.parentElement;
  const view = node.ownerDocument.defaultView;
  while (element) {
    const style = view?.getComputedStyle(element);
    if (
      (element.localName === "details" &&
        !element.hasAttribute("open") &&
        !element.querySelector(":scope > summary")?.contains(node)) ||
      element.matches("[hidden], [inert]") ||
      element.getAttribute("aria-hidden")?.toLowerCase() === "true" ||
      style?.display === "none" ||
      style?.visibility === "hidden" ||
      style?.visibility === "collapse"
    ) {
      hider = element;
    }
    element = element.parentElement;
  }
  return hider;
}

function quotable(node: Text, excluded: string): boolean {
  return !node.parentElement?.closest(`${NEVER}, ${excluded}`);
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
    if (!quotable(node, o.excluded) || hiderOf(node)) {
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

// Finds the quote again. In order: the stored context, on visible and then hidden text; else the
// place whose context is clearly closest, visible first. A tie is never decided.
export function resolveText(
  quote: Quote,
  root: Element,
  options: AnchorOptions = {},
): TextResolution {
  if (!quote.exact || quote.exact.length > MAX_QUOTE) return { status: "missing" };
  const o = withDefaults(options);
  const nodes = textNodes(root).filter((node) => quotable(node, o.excluded));
  const hiders = new Map(nodes.map((node) => [node, hiderOf(node)]));
  const heading = (node: Text) => contextOf(node, root, o);
  const shown = candidates(
    quote.exact,
    nodes.filter((node) => !hiders.get(node)),
  );
  const found = exactMatch(quote, shown, heading);
  if (found) return resolution(found, root, "exact");
  const hidden = hiddenCandidates(quote.exact, nodes, hiders);
  const concealed = exactMatch(quote, hidden, heading);
  if (concealed) return resolution(concealed, root, "exact", true);
  const near = scoredMatch(quote, shown, heading);
  if (near.status !== "missing") return resolution(near, root, "moved");
  return resolution(scoredMatch(quote, hidden, heading), root, "moved", true);
}

// Every place the quote occurs in these text nodes, read as one text.
function candidates(exact: string, nodes: Text[]): Candidate[] {
  const text = nodes.map((node) => node.data).join("");
  const starts: number[] = [];
  let position = 0;
  for (const node of nodes) {
    starts.push(position);
    position += node.length;
  }
  const found: Candidate[] = [];
  let first = 0;
  for (let at = text.indexOf(exact); at !== -1; at = text.indexOf(exact, at + 1)) {
    const end = at + exact.length;
    while ((starts[first + 1] ?? Infinity) <= at) first++;
    let last = first;
    while ((starts[last + 1] ?? Infinity) < end) last++;
    found.push({
      start: nodes[first]!,
      from: at - starts[first]!,
      end: nodes[last]!,
      to: end - starts[last]!,
      around: [{ text, at }],
    });
  }
  return found;
}

// Places that are at least partly hidden. Which hidden parts showed when the quote was taken is not
// stored, so each place is read three ways: with everything shown, with its own hidden part shown,
// and with that part shown instead of its peers (a slide or a tab panel).
function hiddenCandidates(
  exact: string,
  nodes: Text[],
  hiders: Map<Text, Element | null>,
): Candidate[] {
  const hiderIn = ({ start, end }: Candidate) => {
    const last = nodes.indexOf(end);
    for (let i = nodes.indexOf(start); i <= last; i++) {
      const hider = hiders.get(nodes[i]!);
      if (hider) return hider;
    }
    return null;
  };
  const views = new Map<Element, Candidate[]>();
  return candidates(exact, nodes).flatMap((candidate) => {
    const hider = hiderIn(candidate);
    if (!hider) return [];
    let others = views.get(hider);
    if (!others) {
      const beside = nodes.filter((node) => !hiders.get(node) || hider.contains(node));
      // Siblings of the same tag are taken to be the other slides or panels.
      const peers = [...(hider.parentElement?.children ?? [])].filter(
        (child) => child !== hider && child.localName === hider.localName,
      );
      const instead = beside.filter((node) => !peers.some((peer) => peer.contains(node)));
      others = [...candidates(exact, beside), ...candidates(exact, instead)];
      views.set(hider, others);
    }
    const same = others.filter(
      (other) => other.start === candidate.start && other.from === candidate.from,
    );
    return [{ ...candidate, around: [candidate, ...same].flatMap((c) => c.around) }];
  });
}

function resolution(
  found: Verdict,
  root: Element,
  match: "exact" | "moved",
  hidden = false,
): TextResolution {
  if (found.status !== "available") return { status: found.status };
  const { start, from, end, to } = found.candidate;
  const range = root.ownerDocument.createRange();
  range.setStart(start, from);
  range.setEnd(end, to);
  return { status: "available", range, match, ...(hidden ? { hidden: true as const } : {}) };
}

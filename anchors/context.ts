// The heading path of an element or a piece of text: the headings before it, outermost first, e.g.
// "Direction A › Numbered steps". Three "Review" buttons under three headings differ only here.
import { withDefaults, type AnchorOptions } from "./options.js";

const HEADINGS = "h1, h2, h3, h4, h5, h6";
const SEPARATOR = " › ";
const HEADING_LIMIT = 80;

// Headings that come before `node` in the page and do not contain it, joined into one path.
// Undefined when no heading comes before it.
export function contextOf(
  node: Node,
  root: Element,
  options: AnchorOptions = {},
): string | undefined {
  const { excluded } = withDefaults(options);
  // Not `instanceof Element`: an element from a same-origin iframe is another realm's Element.
  const anchor = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  if (!anchor) return undefined;
  const path: { level: number; text: string }[] = [];
  for (const heading of root.querySelectorAll(HEADINGS)) {
    if (heading.contains(anchor) || heading.closest(excluded)) continue;
    // Only headings that start before the node count.
    if (!(heading.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    const text = headingText(heading);
    if (text === "") continue;
    const level = Number(heading.localName.slice(1));
    while (path.length > 0 && (path.at(-1)?.level ?? 0) >= level) path.pop();
    path.push({ level, text });
  }
  return path.length > 0 ? path.map((item) => item.text).join(SEPARATOR) : undefined;
}

// The same heading paths for many nodes of one page, reading each heading once.
export function headingIndex(root: Element, options: AnchorOptions = {}) {
  const { excluded } = withDefaults(options);
  const headings: Element[] = [];
  const paths: string[] = [];
  const open: { level: number; text: string }[] = [];
  for (const heading of root.querySelectorAll(HEADINGS)) {
    if (heading.closest(excluded)) continue;
    const text = headingText(heading);
    if (text === "") continue;
    const level = Number(heading.localName.slice(1));
    while (open.length > 0 && (open.at(-1)?.level ?? 0) >= level) open.pop();
    open.push({ level, text });
    headings.push(heading);
    paths.push(open.map((item) => item.text).join(SEPARATOR));
  }
  const known = new Set(paths);
  return {
    has: (path: string) => known.has(path),
    // What contextOf says for a text node.
    of(node: Text): string | undefined {
      const anchor = node.parentElement;
      if (!anchor) return undefined;
      let low = 0;
      let high = headings.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        const starts = headings[middle]!.compareDocumentPosition(anchor);
        if (starts & Node.DOCUMENT_POSITION_FOLLOWING) low = middle + 1;
        else high = middle;
      }
      while (low > 0 && headings[low - 1]!.contains(anchor)) low--;
      return paths[low - 1];
    },
  };
}

// What a reader sees in the heading. innerText keeps a badge or icon apart from the words before it.
function headingText(heading: Element): string {
  const shown = (heading as HTMLElement).innerText ?? heading.textContent ?? "";
  return shown.replace(/\s+/g, " ").trim().slice(0, HEADING_LIMIT);
}

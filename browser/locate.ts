// Finds where an anchor is on the current page. Nothing is guessed: no clear match, or a tie, is reported.
import type { Anchor } from "../core/types.js";
import { resolveElement } from "../anchors/elements.js";
import { resolveText } from "../anchors/text.js";

export type Located =
  | { status: "available"; target: Element | Range; match?: "exact" | "moved"; hidden?: true }
  | { status: "missing" | "ambiguous" | "unsupported" };

// Searching the text is the slow part and the toolbar asks on every redraw, so a text result is kept
// until the page may have changed: a mutation, or an event after which styles can show other parts.
const EVENTS = ["click", "input", "change", "toggle", "hashchange", "resize", "load"];
const LATE_EVENTS = ["transitionend", "animationend"];

let found = new WeakMap<Anchor, Located>();
let observer: MutationObserver | undefined;

function watch(): MutationObserver {
  const forget = () => {
    found = new WeakMap();
  };
  for (const type of [...EVENTS, ...LATE_EVENTS]) window.addEventListener(type, forget, true);
  const watching = new MutationObserver(forget);
  watching.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  return watching;
}

export function resolveAnchor(anchor: Anchor, root: Element): Located {
  if (anchor.type !== "text") return resolve(anchor, root);
  observer ??= watch();
  // A change made just now has not reached the observer's callback yet.
  if (observer.takeRecords().length > 0) found = new WeakMap();
  let result = found.get(anchor);
  if (!result) found.set(anchor, (result = resolve(anchor, root)));
  return result;
}

function resolve(anchor: Anchor, root: Element): Located {
  switch (anchor.type) {
    case "page":
      return { status: "available", target: root };
    case "element":
    case "drawing": {
      const found = resolveElement(anchor.on, root);
      return found.status === "available"
        ? { status: "available", target: found.element }
        : { status: found.status };
    }
    case "text": {
      const found = resolveText(anchor, root);
      if (found.status !== "available") return { status: found.status };
      const { range, ...rest } = found;
      return { ...rest, target: range };
    }
    default:
      return { status: "unsupported" };
  }
}

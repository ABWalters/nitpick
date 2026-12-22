// Finds where an anchor is on the current page. Nothing is guessed: no match, or several, is reported.
import type { Anchor } from "../core/types.js";
import { resolveElement } from "../anchors/elements.js";
import { resolveText } from "../anchors/text.js";

export type Located =
  | { status: "available"; target: Element | Range }
  | { status: "missing" | "ambiguous" | "unsupported" };

export function resolveAnchor(anchor: Anchor, root: Element): Located {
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
      return found.status === "available"
        ? { status: "available", target: found.range }
        : { status: found.status };
    }
    default:
      return { status: "unsupported" };
  }
}

// Finds where an anchor is on the current page. Nothing is guessed: no clear match, or a tie, is reported.
import type { Anchor } from "../core/types.js";
import { resolveElement } from "../anchors/elements.js";
import { resolveText } from "../anchors/text.js";

export type Located =
  | { status: "available"; target: Element | Range; match?: "exact" | "moved"; hidden?: true }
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
      if (found.status !== "available") return { status: found.status };
      const { range, ...rest } = found;
      return { ...rest, target: range };
    }
    default:
      return { status: "unsupported" };
  }
}

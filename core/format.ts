// Comments as plain text for an agent: one numbered item per comment, with its kind, its target
// and its body. Pure: no page and no session. toMarkdown uses the same target wording and indent.
import type { Anchor, Kind, Ref } from "./types.js";

export interface Comment {
  kind: Kind;
  anchor: Anchor;
  body: string;
}

// Where a target is, in words: the element's heading path, then its name.
function placeOf(ref: Ref): string {
  return ref.context ? ` under ${JSON.stringify(ref.context)}` : "";
}

export function describeAnchor(anchor: Anchor): string {
  switch (anchor.type) {
    case "page":
      return "the whole page";
    case "element":
      return `element ${JSON.stringify(anchor.on.label)}${placeOf(anchor.on)} (${locatorOf(anchor.on)})`;
    case "text":
      return `selected text ${JSON.stringify(anchor.exact)}${
        anchor.context ? ` under ${JSON.stringify(anchor.context)}` : ""
      }`;
    case "drawing": {
      const count = anchor.strokes.length;
      const strokes = count === 1 ? "1 stroke" : `${count} strokes`;
      return `drawing (${strokes}) on element ${JSON.stringify(anchor.on.label)}${placeOf(anchor.on)}`;
    }
    default:
      return `unsupported target ${JSON.stringify(anchor.type)}`;
  }
}

function locatorOf(ref: Ref): string {
  return ref.locator.kind === "authored"
    ? `id ${JSON.stringify(ref.locator.value)}`
    : `selector ${ref.locator.value}`;
}

// Continuation lines of a multi-line body are indented, so each comment stays one block.
export function indent(text: string): string {
  return text.split("\n").join("\n    ");
}

// One item per comment, in the order given. Nothing is left out or merged.
export function formatComments(comments: readonly Comment[]): string {
  if (comments.length === 0) return "No comments.";
  return comments
    .map((comment, index) => {
      const head = `${index + 1}. [${comment.kind}] ${describeAnchor(comment.anchor)}`;
      return comment.body === "" ? head : `${head}\n    ${indent(comment.body)}`;
    })
    .join("\n\n");
}

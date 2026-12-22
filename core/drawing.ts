// Limits and checks for drawing anchors. Pure: the browser checks before it sends, and the server
// checks again, so both sides agree on what a drawing may hold.
import type { Anchor } from "./types.js";

type DrawingAnchor = Extract<Anchor, { type: "drawing" }>;
// A drawing as the browser makes it, before its picture is saved.
export type DrawingDraft = Omit<DrawingAnchor, "picture">;

export const MAX_STROKES = 200;
export const MAX_POINTS_PER_STROKE = 2_000;
export const MAX_POINTS = 8_000;
export const MAX_TOUCHES = 200;
export const MAX_SIZE = 100_000; // CSS pixels, for the element and the viewport
export const MAX_DRAWING_BYTES = 256 * 1024; // one drawing as JSON, without its picture
export const MAX_PICTURE_BYTES = 2 * 1024 * 1024; // one saved picture (PNG)

// The saved picture is named by the SHA-256 of its bytes, so the same picture is stored once.
export const PICTURE_FILE = /^[a-f0-9]{64}\.png$/;

// A problem with the drawing's strokes, element and touches, or null when within the limits.
export function draftProblem(draft: DrawingDraft): string | null {
  if (draft.on.locator.value === "") return "the drawing has no element";
  if (!validSize(draft.size)) return "the drawing has an invalid element size";
  if (!validSize(draft.viewport)) return "the drawing has an invalid viewport size";
  if (draft.strokes.length === 0) return "the drawing has no strokes";
  if (draft.strokes.length > MAX_STROKES) return `a drawing has at most ${MAX_STROKES} strokes`;
  let points = 0;
  for (const stroke of draft.strokes) {
    if (stroke.length === 0) return "a drawing has an empty stroke";
    if (stroke.length > MAX_POINTS_PER_STROKE) {
      return `a stroke has at most ${MAX_POINTS_PER_STROKE} points`;
    }
    if (stroke.some(([x, y]) => !Number.isFinite(x) || !Number.isFinite(y))) {
      return "a drawing has a point that is not a number";
    }
    points += stroke.length;
  }
  if (points > MAX_POINTS) return `a drawing has at most ${MAX_POINTS} points`;
  if (draft.touches.length > MAX_TOUCHES) {
    return `a drawing touches at most ${MAX_TOUCHES} elements`;
  }
  if (JSON.stringify(draft).length > MAX_DRAWING_BYTES) {
    return "the drawing is too large; make it shorter, or split it into two comments";
  }
  return null;
}

// A problem with a saved drawing anchor, or null.
export function drawingProblem(anchor: DrawingAnchor): string | null {
  const { picture: _picture, ...draft } = anchor;
  const problem = draftProblem(draft);
  if (problem) return problem;
  if (!PICTURE_FILE.test(anchor.picture.file)) return "the drawing's picture has an invalid name";
  return null;
}

function validSize([w, h]: [number, number]): boolean {
  return (
    Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && w <= MAX_SIZE && h <= MAX_SIZE
  );
}

// The DOM anchors for a host page: capture what a reader picked, find it again, and name the
// headings above it. They need a browser document. Nothing here imports the server, zod or Solid.
export type { AnchorOptions } from "./options.js";
export {
  captureElement,
  captureTarget,
  isExcluded,
  resolveElement,
  targetElementOf,
  type Resolution,
  type Target,
} from "./elements.js";
export { listTargets, type ListOptions } from "./targets.js";
export { captureText, resolveText, type Quote, type TextResolution } from "./text.js";
export { reveal } from "./reveal.js";
export { contextOf } from "./context.js";

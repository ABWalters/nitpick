// The pure part of nitpick: the types, the body limit and the plain-text formatter. It has no page,
// no Node and no zod, so a bundler-based host can import it without pulling in the server.
export type { Anchor, Box, Kind, Ref } from "./types.js";
export { MAX_BODY_CHARS } from "./session.js";
export { describeAnchor, formatComments, type Comment } from "./format.js";

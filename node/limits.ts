// Size limits, in one place. Requests above a limit are refused before they are stored.

export const MAX_PAGE_BYTES = 5 * 1024 * 1024; // one HTML page
export const MAX_ASSET_BYTES = 20 * 1024 * 1024; // all extra files of one revision together
export const MAX_ASSET_FILES = 500;
export const MAX_SOCKET_LINE_BYTES = 32 * 1024 * 1024; // one agent command, JSON encoded
export { MAX_SEND_BODY_BYTES, MAX_SEND_ROUNDS } from "../core/limits.js";
export const MAX_ROUND_BODY_BYTES = 1024 * 1024; // one browser round; the browser splits rounds below this
export { MAX_PICTURE_BYTES } from "../core/drawing.js"; // one saved drawing picture (PNG)
export const MAX_PICTURE_BODY_BYTES = 3 * 1024 * 1024; // the same picture, base64 in JSON
export const READ_LIMIT_BYTES = 64 * 1024; // rounds printed by one `nitpick read`

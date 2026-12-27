// Size limits, in one place. Requests above a limit are refused before they are stored.

export const MAX_PAGE_BYTES = 5 * 1024 * 1024; // one HTML page
export const MAX_ASSET_BYTES = 20 * 1024 * 1024; // all extra files of one revision together
export const MAX_ASSET_FILES = 500;
export const MAX_SOCKET_LINE_BYTES = 32 * 1024 * 1024; // one agent command, JSON encoded
export const MAX_SEND_BODY_BYTES = 8 * 1024 * 1024; // one Send: all its rounds in one request
export const MAX_SEND_ROUNDS = 100; // the rounds of one Send
export const MAX_ROUND_BODY_BYTES = 1024 * 1024; // one browser round; the browser splits rounds below this
export { MAX_PICTURE_BYTES } from "../core/drawing.js"; // one saved drawing picture (PNG)
export const MAX_PICTURE_BODY_BYTES = 3 * 1024 * 1024; // the same picture, base64 in JSON
export const READ_LIMIT_BYTES = 64 * 1024; // rounds printed by one `nitpick read`

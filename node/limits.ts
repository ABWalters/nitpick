// Size limits, in one place. Requests above a limit are refused before they are stored.

export const MAX_PAGE_BYTES = 5 * 1024 * 1024; // one HTML page
export const MAX_ASSET_BYTES = 20 * 1024 * 1024; // all extra files of one revision together
export const MAX_ASSET_FILES = 500;
export const MAX_SOCKET_LINE_BYTES = 32 * 1024 * 1024; // one agent command, JSON encoded
export const MAX_ROUND_BODY_BYTES = 256 * 1024; // one browser Send
export const READ_LIMIT_BYTES = 64 * 1024; // rounds printed by one `nitpick read`

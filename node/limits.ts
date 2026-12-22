// Size limits, in one place. Requests above a limit are refused before they are stored.

export const MAX_PAGE_BYTES = 5 * 1024 * 1024; // a published HTML file
export const MAX_SOCKET_LINE_BYTES = 16 * 1024 * 1024; // one agent command, JSON encoded
export const MAX_ROUND_BODY_BYTES = 64 * 1024; // one browser Send
export const MAX_NOTE_CHARS = 10_000;
export const READ_LIMIT_BYTES = 64 * 1024; // note text printed by one `nitpick read`

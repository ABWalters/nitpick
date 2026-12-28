// The Send limits that both the browser and the server enforce, so a page splits its outbox to fit.
export const MAX_SEND_BODY_BYTES = 8 * 1024 * 1024; // one request of a Send: its rounds, as JSON
export const MAX_SEND_ROUNDS = 100; // the rounds of one request
export const MAX_PENDING_ROUNDS = 1000; // unconfirmed rounds of one page: stored or still in a Send
export const MAX_PENDING_BYTES = 16 * 1024 * 1024; // the same rounds, as JSON
export const STAGED_TTL_MS = 60 * 60 * 1000; // a Send whose last request has not come within this is dropped

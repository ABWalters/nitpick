// The Send limits that both the browser and the server enforce, so a page splits its outbox to fit.
export const MAX_SEND_BODY_BYTES = 8 * 1024 * 1024; // one request of a Send: its rounds, as JSON
export const MAX_SEND_ROUNDS = 100; // the rounds of one request

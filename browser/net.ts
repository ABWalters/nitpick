// Calls to the page's own server. The page tells the toolbar where its session lives.
import type { Report, Round, Session } from "../core/types.js";

export interface Endpoints {
  session: string; // the session id
  revision: number; // the revision this page shows
  api: URL; // the session's address, plus "nitpick/"
}

// The injected script tag carries the session, the revision and the session address.
export function endpoints(): Endpoints | null {
  const tag = document.querySelector<HTMLScriptElement>("script[data-nitpick-session]");
  if (!tag) return null;
  const session = tag.dataset.nitpickSession ?? "";
  const revision = Number(tag.dataset.nitpickRevision);
  const base = tag.dataset.nitpickBase ?? "";
  if (!session || !Number.isInteger(revision) || !base.endsWith("/")) return null;
  return { session, revision, api: new URL(`${base}nitpick/`, location.href) };
}

// The session, and whether an agent is blocked in `wait` on it now.
export async function fetchSession(
  ends: Endpoints,
): Promise<{ session: Session; waiting: boolean }> {
  const res = await fetch(new URL("session", ends.api), { cache: "no-store" });
  const body = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    session?: Session;
    waiting?: boolean;
    error?: string;
  };
  if (!res.ok || !body.ok || !body.session) throw new Error(body.error ?? `HTTP ${res.status}`);
  return { session: body.session, waiting: body.waiting === true };
}

// One round of a Send, as the server takes it.
export interface SendRound {
  id: string;
  revision: number;
  posts: Round["posts"];
  answers: Round["answers"];
  report?: Report;
}

export type SendOutcome =
  | { ok: true; round: number; agentWaiting: boolean }
  | { ok: false; error: string; status: number };

// Posts every round of one Send in a single request: the server stores all of them or none.
export async function postSend(ends: Endpoints, rounds: SendRound[]): Promise<SendOutcome> {
  try {
    const res = await fetch(new URL("send", ends.api), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rounds }),
      cache: "no-store",
    });
    const reply = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      rounds?: { round: number }[];
      agentWaiting?: boolean;
      error?: string;
    };
    const last = reply.rounds?.at(-1)?.round;
    if (!res.ok || !reply.ok || typeof last !== "number") {
      return { ok: false, error: reply.error ?? `HTTP ${res.status}`, status: res.status };
    }
    return { ok: true, round: last, agentWaiting: reply.agentWaiting === true };
  } catch {
    return { ok: false, error: "the network is unavailable", status: 0 };
  }
}

export type PictureOutcome = { ok: true; file: string } | { ok: false; error: string };

const UPLOAD_TIMEOUT_MS = 20_000;

// Saves a drawing's picture on the server. The same bytes give the same file name every time.
export async function postPicture(ends: Endpoints, png: Uint8Array): Promise<PictureOutcome> {
  let res: Response;
  try {
    res = await fetch(new URL("pictures", ends.api), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ png: base64Of(png) }),
      cache: "no-store",
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      return { ok: false, error: "the server did not answer in time" };
    }
    return { ok: false, error: "the network is unavailable" };
  }
  const reply = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    file?: string;
    error?: string;
  };
  if (!res.ok || !reply.ok || typeof reply.file !== "string") {
    return { ok: false, error: reply.error ?? `HTTP ${res.status}` };
  }
  return { ok: true, file: reply.file };
}

function base64Of(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

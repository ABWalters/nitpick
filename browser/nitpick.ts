// The toolbar the server adds to each published page: a note box and a Send button.
// It sends to the page's own address plus "rounds", so it works behind a reverse proxy.
// The compiled file is served as /nitpick.js. It has no run-time imports.
// A page can opt out with <html data-nitpick-ui="none">.

interface Draft {
  id: string;
  note: string;
}

interface SendResponse {
  ok?: boolean;
  round?: number;
  error?: string;
}

const STYLE = `
  :host { all: initial; font: 14px/1.4 system-ui, sans-serif; }
  .panel {
    position: fixed; right: 12px; bottom: 12px; z-index: 2147483647;
    box-sizing: border-box; width: min(320px, 90vw); padding: 8px; display: grid; gap: 6px;
    background: #fff; color: #111; border: 1px solid #888; border-radius: 8px;
    box-shadow: 0 2px 12px rgba(0, 0, 0, 0.2);
  }
  textarea { box-sizing: border-box; width: 100%; min-height: 64px; padding: 6px; font: inherit; }
  button { justify-self: end; padding: 6px 14px; font: inherit; }
  .status { min-height: 1em; font-size: 12px; color: #444; }
`;

// A random id from getRandomValues, which also works on plain HTTP (randomUUID needs HTTPS).
function newRoundId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function postRound(draft: Draft): Promise<number> {
  const res = await fetch(new URL("rounds", location.href), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(draft),
    cache: "no-store",
  });
  const body = (await res.json().catch(() => ({}))) as SendResponse;
  if (!res.ok || !body.ok || typeof body.round !== "number") {
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return body.round;
}

function mount(): void {
  if (document.documentElement.getAttribute("data-nitpick-ui") === "none") return;

  const host = document.createElement("div");
  host.setAttribute("data-nitpick-ui", "toolbar");
  const root = host.attachShadow({ mode: "open" });

  const style = document.createElement("style");
  style.textContent = STYLE;
  const panel = document.createElement("div");
  panel.className = "panel";
  const text = document.createElement("textarea");
  text.setAttribute("aria-label", "Feedback for the agent");
  text.placeholder = "Write feedback for the agent";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "Send";
  const status = document.createElement("div");
  status.className = "status";
  status.setAttribute("role", "status");
  panel.append(text, button, status);
  root.append(style, panel);
  document.body.append(host);

  // A failed Send keeps the same text and id, so pressing Send again cannot store it twice.
  let draft: Draft | null = null;
  let busy = false;

  async function send(): Promise<void> {
    if (busy) return;
    if (draft === null) {
      const note = text.value.trim();
      if (note === "") {
        status.textContent = "Write something first.";
        return;
      }
      draft = { id: newRoundId(), note };
      text.readOnly = true;
    }
    const current = draft;
    busy = true;
    button.disabled = true;
    status.textContent = "Sending…";
    try {
      const round = await postRound(current);
      draft = null;
      text.value = "";
      text.readOnly = false;
      status.textContent = `Saved as round ${round}. Not read yet.`;
    } catch (err) {
      const reason = err instanceof Error ? err.message : "network error";
      status.textContent = `Not sent (${reason}). Press Send to try again; your text is kept.`;
    } finally {
      busy = false;
      button.disabled = false;
    }
  }

  button.addEventListener("click", () => void send());
}

mount();

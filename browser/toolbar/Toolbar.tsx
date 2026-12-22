// The default toolbar. It uses only the public API passed in as `fb`: no internal module is imported.
import { createSignal, For, onCleanup, Show } from "solid-js";
import type { Anchor, Kind } from "../../core/types.js";
import type { DraftView, Nitpick, Snapshot, ThreadView } from "../connect.js";
import type { Drawing, DrawingView } from "../draw/session.js";
import { TOOLBAR_CSS } from "./style.js";

interface Props {
  fb: Nitpick;
}

export function Toolbar(props: Props) {
  const fb = props.fb;
  const [snap, setSnap] = createSignal<Snapshot>(fb.getSnapshot());
  onCleanup(fb.subscribe(() => setSnap(fb.getSnapshot())));

  const [open, setOpen] = createSignal(false);
  const [kind, setKind] = createSignal<Kind>("change");
  const [body, setBody] = createSignal("");
  const [anchor, setAnchor] = createSignal<Anchor>({ type: "page" });
  const [notice, setNotice] = createSignal("");
  const [replies, setReplies] = createSignal<Record<string, string>>({});
  const [copied, setCopied] = createSignal<string | null>(null);
  const [drawing, setDrawing] = createSignal<Drawing | null>(null);

  const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
  const attentionCount = () =>
    snap().threads.filter((t) => t.awaiting === "you").length + snap().unsent;

  async function pick(): Promise<void> {
    setNotice("Tap or click the part of the page to comment on. Press Escape to cancel.");
    try {
      setAnchor(await fb.pick());
      setNotice("Comment attached to the element.");
    } catch (err) {
      if (message(err) !== "Picking was cancelled.") setNotice(message(err));
      else setNotice("");
    }
  }

  // Opens the drawing layer. The comment is attached when the reviewer finishes the drawing.
  function draw(): void {
    const handle = fb.draw();
    setDrawing(handle);
    setNotice("Draw on the page with a mouse, pen or finger. Press Done when you are finished.");
    handle.done.then(
      (drawn) => {
        setDrawing(null);
        setAnchor(drawn);
        setNotice("Drawing attached. Choose a kind and write a comment.");
      },
      (err: unknown) => {
        setDrawing(null);
        if (message(err) !== "Drawing was cancelled.") setNotice(message(err));
        else setNotice("");
      },
    );
  }

  function useSelection(): void {
    try {
      setAnchor(fb.fromSelection());
      setNotice("Comment attached to the selected text.");
    } catch (err) {
      setNotice(message(err));
    }
  }

  function addComment(): void {
    try {
      fb.comment({ kind: kind(), anchor: anchor(), body: body() });
      setBody("");
      setAnchor({ type: "page" });
      setNotice("Added. Press Send when you are done.");
    } catch (err) {
      setNotice(message(err));
    }
  }

  function reply(thread: string): void {
    try {
      fb.reply(thread, replies()[thread] ?? "");
      setReplies({ ...replies(), [thread]: "" });
      setNotice("Reply added. Press Send when you are done.");
    } catch (err) {
      setNotice(message(err));
    }
  }

  async function send(): Promise<void> {
    setNotice("Sending…");
    const result = await fb.send();
    setNotice(
      result.ok
        ? `Saved as round ${result.round}. The agent has not read it yet.`
        : `Not sent: ${result.error}. Your comments are kept. Press Send to try again.`,
    );
  }

  async function copy(): Promise<void> {
    const result = await fb.copy();
    if (result.ok) {
      setCopied(null);
      setNotice("Copied to the clipboard.");
    } else {
      setCopied(result.text);
      setNotice(result.error);
    }
  }

  function setReply(thread: string, value: string): void {
    setReplies({ ...replies(), [thread]: value });
  }

  // The base address of the page, without a "v/<n>/" part. Versions are linked from it.
  const base = () => location.pathname.replace(/v\/\d+\/$/, "");
  const versionUrl = (n: number) => `${base()}v/${n}/`;

  function Main() {
    return (
      <>
        <Show when={!snap().picking} fallback={<PickBar onCancel={() => fb.cancelPick()} />}>
          <Show
            when={open()}
            fallback={
              <button class="pill" type="button" onClick={() => setOpen(true)}>
                Feedback{" "}
                <Show when={attentionCount() > 0}>
                  <span class="badge">{attentionCount()}</span>
                </Show>
              </button>
            }
          >
            <div class="panel" role="region" aria-label="Feedback for the agent">
              <div class="bar">
                <h2>Feedback</h2>
                <span class="muted">{snap().page.online ? "Connected" : "Server unreachable"}</span>
                <button type="button" onClick={() => setOpen(false)} aria-label="Collapse">
                  Hide
                </button>
              </div>

              <Show when={!snap().saved}>
                <div class="problem" role="alert">
                  This browser would not keep your unsent comments, so they live only in this tab.
                  Keep this tab open, and press Send soon.
                </div>
              </Show>

              <Show when={snap().page.newer}>
                <div class="notice">
                  Version {snap().page.latest} is ready.{" "}
                  <a href={base()}>Open version {snap().page.latest}</a>. Your unsent comments stay
                  here.
                </div>
              </Show>

              <section>
                <h3>Comment</h3>
                <div class="row">
                  <button type="button" onClick={() => void pick()}>
                    Pick an element
                  </button>
                  <button type="button" onClick={draw}>
                    Draw
                  </button>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={useSelection}
                  >
                    Use selected text
                  </button>
                  <button type="button" onClick={() => setAnchor({ type: "page" })}>
                    Whole page
                  </button>
                </div>
                <div class="muted">Target: {describe(anchor())}</div>
                <select
                  aria-label="Kind of comment"
                  value={kind()}
                  onChange={(e) => setKind(e.currentTarget.value as Kind)}
                >
                  <option value="change">Change this</option>
                  <option value="question">Question</option>
                  <option value="note">Note</option>
                </select>
                <textarea
                  aria-label="Comment"
                  placeholder="Write a comment for the agent"
                  value={body()}
                  onInput={(e) => setBody(e.currentTarget.value)}
                />
                <div class="row">
                  <button class="primary" type="button" onClick={addComment}>
                    Add comment
                  </button>
                </div>
              </section>

              <Show when={snap().drafts.length > 0}>
                <section>
                  <h3>Not sent yet</h3>
                  <For each={snap().drafts}>{(draft) => <DraftLine draft={draft} fb={fb} />}</For>
                </section>
              </Show>

              <section>
                <h3>Threads</h3>
                <Show
                  when={snap().threads.length > 0}
                  fallback={<div class="muted">No comments yet.</div>}
                >
                  <For each={snap().threads}>
                    {(thread) => (
                      <ThreadCard
                        thread={thread}
                        fb={fb}
                        reply={replies()[thread.id] ?? ""}
                        onReply={(value) => setReply(thread.id, value)}
                        onSend={() => reply(thread.id)}
                        versionUrl={versionUrl}
                      />
                    )}
                  </For>
                </Show>
              </section>

              <Show when={snap().asks.length > 0}>
                <section>
                  <h3>Questions on this page</h3>
                  <For each={snap().asks}>
                    {(ask) => (
                      <div class="muted">
                        {ask.prompt}:{" "}
                        {ask.answered ? ask.chosen.join(", ") || "answered" : "not answered"}
                        {ask.unsent ? " (not sent yet)" : ""}
                      </div>
                    )}
                  </For>
                </section>
              </Show>

              <section>
                <div class="row">
                  <button
                    class="primary"
                    type="button"
                    disabled={snap().send.state === "sending"}
                    onClick={() => void send()}
                  >
                    Send{snap().unsent > 0 ? ` (${snap().unsent})` : ""}
                  </button>
                  <button type="button" onClick={() => void copy()}>
                    Copy
                  </button>
                  <Show when={snap().send.state === "failed"}>
                    <button type="button" onClick={() => fb.unsend()}>
                      Keep as unsent
                    </button>
                  </Show>
                </div>
                <Show when={snap().send.state === "failed"}>
                  <div class="problem">{snap().send.error}</div>
                </Show>
                <Show when={snap().rounds.sent > 0}>
                  <div class="muted">
                    Round {snap().rounds.sent}:{" "}
                    {snap().rounds.read >= snap().rounds.sent
                      ? "read by the agent"
                      : "not read yet"}
                  </div>
                </Show>
                <Show when={notice()}>
                  <div class="notice" role="status">
                    {notice()}
                  </div>
                </Show>
                <Show when={copied() !== null}>
                  <textarea
                    class="copy"
                    readOnly
                    aria-label="Text to copy"
                    value={copied() ?? ""}
                  />
                </Show>
              </section>
            </div>
          </Show>
        </Show>
      </>
    );
  }

  return (
    <>
      <style>{TOOLBAR_CSS}</style>
      <Show when={drawing()} keyed fallback={<Main />}>
        {(handle) => <DrawBar handle={handle} view={snap().drawing} />}
      </Show>
    </>
  );
}

function PickBar(props: { onCancel: () => void }) {
  return (
    <div class="panel" role="status">
      <div class="bar">
        <span>Tap or click something on the page.</span>
        <button type="button" onClick={props.onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

function ThreadCard(props: {
  thread: ThreadView;
  fb: Nitpick;
  reply: string;
  onReply: (value: string) => void;
  onSend: () => void;
  versionUrl: (n: number) => string;
}) {
  const t = () => props.thread;
  return (
    <div class="thread" classList={{ resolved: t().state === "resolved" }}>
      <div class="row">
        <span class="tag">{t().kind}</span>
        <button class="link" type="button" onClick={() => props.fb.reveal(t().id)}>
          {describe(t().anchor)}
        </button>
      </div>
      <Show when={t().picture}>
        {(src) => (
          <a href={src()} target="_blank" rel="noopener">
            <img class="picture" src={src()} alt="Picture of the drawing" loading="lazy" />
          </a>
        )}
      </Show>
      <Show when={t().anchorState !== "here"}>
        <div class="muted">
          <Show when={t().anchorState === "elsewhere"} fallback={anchorNote(t().anchorState)}>
            <a href={props.versionUrl(t().revision)}>View in version {t().revision}</a>
          </Show>
        </div>
      </Show>
      <For each={t().messages}>
        {(m) => (
          <div class={`msg ${m.from}`}>
            <strong>{m.from === "you" ? "You" : "Agent"}:</strong>{" "}
            {m.body === "" && m.resolved ? "marked this resolved." : m.body}
            {m.resolved && m.body !== "" ? " (resolved)" : ""}
          </div>
        )}
      </For>
      <Show when={t().state === "open" || t().messages.length > 0}>
        <textarea
          aria-label="Reply"
          placeholder="Reply"
          value={props.reply}
          onInput={(e) => props.onReply(e.currentTarget.value)}
        />
        <div class="row">
          <button type="button" onClick={props.onSend}>
            Reply
          </button>
          <Show when={t().state === "open"}>
            <button type="button" onClick={() => props.fb.resolve(t().id)}>
              Resolve
            </button>
          </Show>
        </div>
      </Show>
    </div>
  );
}

function DraftLine(props: { draft: DraftView; fb: Nitpick }) {
  const d = () => props.draft;
  const text = () => {
    if (d().action === "comment") return `${d().kind}: ${d().body}`;
    if (d().action === "reply") return `reply: ${d().body}`;
    return "resolve";
  };
  return (
    <div class="draft">
      <span>
        {text()}
        {d().sending ? " (sending)" : ""}
      </span>
      <Show when={!d().sending}>
        <button type="button" onClick={() => props.fb.drop(d().id)}>
          Remove
        </button>
      </Show>
    </div>
  );
}

function anchorNote(state: ThreadView["anchorState"]): string {
  if (state === "missing") return "Not found on this page now.";
  if (state === "ambiguous") return "Matches more than one place on this page.";
  if (state === "unsupported") return "This kind of target is not supported.";
  return "";
}

// A short name for a target. The heading path comes after it, so equal labels can be told apart.
function describe(anchor: Anchor): string {
  if (anchor.type === "page") return "Whole page";
  if (anchor.type === "element") return `Element: ${placed(anchor.on)}`;
  if (anchor.type === "text") {
    const where = anchor.context ? ` (under ${anchor.context})` : "";
    return `Text: “${anchor.exact.slice(0, 80)}”${where}`;
  }
  if (anchor.type === "drawing") return `Drawing on ${placed(anchor.on)}`;
  return "Unsupported target";
}

function placed(ref: { label: string; context?: string }): string {
  return ref.context ? `${ref.label} (under ${ref.context})` : ref.label;
}

// The bar shown while a drawing is open: the controls, the stroke count and any problem.
function DrawBar(props: { handle: Drawing; view: DrawingView | null }) {
  const view = () => props.view;
  return (
    <div class="panel" role="region" aria-label="Drawing on the page">
      <div class="bar">
        <span>
          Draw on the page. <span class="muted">Strokes: {view()?.strokes ?? 0}</span>
        </span>
      </div>
      <div class="row">
        <button type="button" disabled={view()?.saving} onClick={() => props.handle.undo()}>
          Undo
        </button>
        <button type="button" disabled={view()?.saving} onClick={() => props.handle.clear()}>
          Clear
        </button>
        <button
          class="primary"
          type="button"
          disabled={view()?.saving}
          onClick={() => props.handle.finish()}
        >
          {view()?.saving ? "Saving the picture…" : "Done"}
        </button>
        <button type="button" onClick={() => props.handle.cancel()}>
          Cancel
        </button>
      </div>
      <Show when={view()?.error}>
        <div class="problem" role="status">
          {view()?.error}
        </div>
      </Show>
    </div>
  );
}

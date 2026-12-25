// The comment box and the thread card.
import { For, onMount, Show } from "solid-js";
import type { Kind } from "../../core/types.js";
import type { Composing, Controller } from "./controller.js";
import { Icon } from "./icons.js";
import { contextOf, nameOf, type Item } from "./items.js";

const KIND: Record<Kind, string> = { change: "Change", question: "Question", note: "Note" };

export function Composer(props: { ui: Controller; composing: Composing; phone: boolean }) {
  const ui = props.ui;
  let field!: HTMLTextAreaElement;
  const add = () => (ui.body().trim() ? void ui.keep() : field.focus({ preventScroll: true }));
  // In the same turn as the tap that opened it, or iOS does not show the keyboard.
  const focus = () => {
    field.focus({ preventScroll: true });
    field.selectionStart = field.value.length;
  };
  onMount(() => (field.isConnected ? focus() : queueMicrotask(focus)));
  const keys = (event: KeyboardEvent) => {
    event.stopPropagation();
    if (event.key !== "Enter" || event.isComposing) return;
    if (!(event.metaKey || event.ctrlKey) && (props.phone || event.shiftKey)) return;
    event.preventDefault();
    add();
  };
  return (
    <>
      <div class="hd">
        <span class="t" title={contextOf(props.composing.anchor)}>
          {nameOf(props.composing.anchor)}
        </span>
        <Show when={!ui.here(props.composing.revision)}>
          <span class="meta">Version {props.composing.revision}</span>
        </Show>
      </div>
      <div class="bd">
        <textarea
          ref={field}
          aria-label="Comment"
          placeholder="What should the agent know?"
          value={ui.body()}
          readOnly={props.composing.locked}
          onInput={(e) => ui.type(e.currentTarget.value)}
          onKeyDown={keys}
        />
        <Show when={props.composing.locked}>
          <div class="meta">
            Not confirmed yet, so the server may have it. Send again before changing it.
          </div>
        </Show>
      </div>
      <Show
        when={!props.composing.locked}
        fallback={
          <div class="ft">
            <span class="sp" />
            <button type="button" class="btn solid" onClick={() => ui.discard()}>
              Close
            </button>
          </div>
        }
      >
        <div class="ft">
          <button
            type="button"
            class="btn"
            data-a="kind"
            title="Press to change the type"
            onClick={() => ui.cycleKind()}
          >
            {KIND[ui.kind()]}
          </button>
          <Show when={props.composing.post}>
            <button
              type="button"
              class="btn ico"
              aria-label="Delete comment"
              onClick={() => ui.remove()}
            >
              <Icon name="bin" />
            </button>
          </Show>
          <span class="sp" />
          <button type="button" class="btn" onClick={() => ui.discard()}>
            Cancel
          </button>
          <button type="button" class="btn solid" data-a="add" onClick={add}>
            {props.composing.post ? "Save" : "Comment"}
          </button>
        </div>
      </Show>
    </>
  );
}

export function ThreadCard(props: { ui: Controller; item: Item; phone: boolean }) {
  const ui = props.ui;
  const item = () => props.item;
  const thread = () => item().thread!;
  const id = props.item.id;
  let field!: HTMLTextAreaElement;
  const reply = () => ui.reply(id) || field.focus({ preventScroll: true });
  const gone = () => {
    const state = thread().anchorState;
    if (state === "missing") return "Not found on this page now.";
    if (state === "ambiguous") return "Matches more than one place on this page.";
    if (state === "here") {
      const found = ui.fb.locate(item().anchor);
      return found.status === "available" && found.match === "moved"
        ? "Moved: the text around it has changed."
        : "";
    }
    return state === "unsupported" ? "This kind of target is not supported." : "";
  };
  const status = () => {
    if (item().state === "resolved") return "Resolved";
    if (item().state !== "sent" || item().queued.length > 0) return "";
    const last = Math.max(...thread().messages.map((m) => m.round ?? 0));
    return ui.snap().rounds.read >= last ? "Read by the agent" : "Sent, not read yet";
  };
  return (
    <>
      <div class="hd">
        <span class={`num ${item().state}`}>{ui.numbers().get(id)}</span>
        <span class="t" title={contextOf(item().anchor)}>
          {nameOf(item().anchor)}
        </span>
        <button type="button" class="x" aria-label="Close" onClick={() => ui.close()}>
          <Icon name="x" />
        </button>
      </div>
      <div class="bd">
        <Show when={thread().picture}>
          {(src) => (
            <a href={src()} target="_blank" rel="noopener">
              <img class="picture" src={src()} alt="Picture of the drawing" />
            </a>
          )}
        </Show>
        <Show when={thread().anchorState === "elsewhere"}>
          <a
            class="meta"
            href={ui.versionUrl(item().revision)}
            onClick={(e) => ui.leave() || e.preventDefault()}
          >
            View in version {item().revision}
          </a>
        </Show>
        <Show when={gone()}>
          <div class="meta">{gone()}</div>
        </Show>
        <div class="msgs">
          <For each={thread().messages}>
            {(m) => (
              <div class="msg" classList={{ ag: m.from === "agent" }}>
                <b>{m.from === "you" ? "You" : "Agent"}</b>
                {m.body || "Marked this resolved."}
                {m.resolved && m.body ? " (resolved)" : ""}
              </div>
            )}
          </For>
          <For each={item().queued}>
            {(draft) => (
              <div class="msg">
                <b>You, not sent</b>
                {draft.action === "resolve" ? "Mark as resolved." : draft.body}
                <Show when={!draft.sending}>
                  <button type="button" class="undo" onClick={() => ui.fb.drop(draft.id)}>
                    Remove
                  </button>
                </Show>
              </div>
            )}
          </For>
        </div>
        <Show when={status()}>
          <div class="meta">{status()}</div>
        </Show>
        <textarea
          ref={field}
          class="rep"
          aria-label="Reply"
          placeholder="Reply"
          value={ui.replies()[id] ?? ""}
          onInput={(e) => ui.setReply(id, e.currentTarget.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key !== "Enter" || event.isComposing) return;
            if (!(event.metaKey || event.ctrlKey) && (props.phone || event.shiftKey)) return;
            event.preventDefault();
            reply();
          }}
        />
      </div>
      <div class="ft">
        <Show when={item().state !== "resolved"}>
          <button type="button" class="btn" data-a="resolve" onClick={() => ui.resolve(id)}>
            <Icon name="ok" />
            Resolve
          </button>
        </Show>
        <span class="sp" />
        <button type="button" class="btn solid" data-a="reply" onClick={reply}>
          Reply
        </button>
      </div>
    </>
  );
}

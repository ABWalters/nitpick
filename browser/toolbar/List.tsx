// Every comment and question, with its state.
import { For, Show } from "solid-js";
import type { Controller } from "./controller.js";
import { Icon } from "./icons.js";
import { nameOf, type Item, type PinState } from "./items.js";

const GROUPS: [string, (item: Item) => boolean][] = [
  ["Needs you", (i) => i.state === "replied"],
  ["Not sent", (i) => i.state === "draft" || i.queued.length > 0],
  ["With the agent", (i) => i.state === "sent" && i.queued.length === 0],
  ["Resolved", (i) => i.state === "resolved" && i.queued.length === 0],
];

export function List(props: { ui: Controller; phone: boolean }) {
  const ui = props.ui;
  const snap = ui.snap;
  // Why a comment has no pin here.
  const where = (item: Item) => {
    if (item.anchor.type === "page") return "";
    if (!ui.here(item.revision)) return `On version ${item.revision}`;
    const found = ui.fb.locate(item.anchor);
    if (found.status === "available") return found.match === "moved" ? "Moved" : "";
    if (found.status === "missing") return "Not found on this page now";
    return found.status === "ambiguous" ? "Matches more than one place" : "";
  };
  const row = (item: Item) => (
    <div class="line">
      <button type="button" class="it" onClick={() => ui.openItemById(item.id)}>
        <span class={`num ${item.state satisfies PinState}`}>
          <Show when={item.state === "resolved"} fallback={ui.numbers().get(item.id)}>
            <Icon name="ok" />
          </Show>
        </span>
        <span>
          {item.queued.at(-1)?.body || item.thread?.messages.at(-1)?.body || item.body}
          <small>{[nameOf(item.anchor), where(item)].filter(Boolean).join(" · ")}</small>
        </span>
        <Show when={item.state === "replied"}>
          <em>Reply</em>
        </Show>
      </button>
      <Show when={!ui.here(item.revision)}>
        <a href={ui.versionUrl(item.revision)} onClick={(e) => ui.leave() || e.preventDefault()}>
          Version {item.revision}
        </a>
      </Show>
    </div>
  );
  return (
    <>
      <div class="hd">
        <span class="t">Your feedback</span>
        <span class="meta">
          {snap().page.online ? `Version ${snap().page.revision}` : "Server unreachable"}
        </span>
        <button type="button" class="x" aria-label="Close" onClick={() => ui.close()}>
          <Icon name="x" />
        </button>
      </div>
      <Show when={snap().page.newer}>
        <div class="verrow">
          <span>Version {snap().page.latest} is ready</span>
          <button type="button" class="btn" onClick={() => ui.press("version")}>
            Open
          </button>
        </div>
      </Show>
      <div class="rows">
        <For each={GROUPS}>
          {([title, has]) => (
            <Show when={ui.items().some(has)}>
              <h6>{title}</h6>
              <For each={ui.items().filter(has)}>{row}</For>
            </Show>
          )}
        </For>
        <Show when={snap().asks.length > 0}>
          <h6>Questions on this page</h6>
          <For each={snap().asks}>
            {(ask) => (
              <button type="button" class="it" onClick={() => ui.showAsk(ask)}>
                <span class="num q" classList={{ a: ask.answered }}>
                  <Show when={ask.answered}>
                    <Icon name="ok" />
                  </Show>
                </span>
                <span>
                  {ask.prompt}
                  <Show when={ask.answered}>
                    <small>
                      {ask.chosen.join(", ") || "Answered"}
                      {ask.unsent ? ", not sent" : ""}
                    </small>
                  </Show>
                </span>
                <Show when={!ask.answered && ui.here(ask.revision)}>
                  <em>Answer</em>
                </Show>
              </button>
            )}
          </For>
        </Show>
        <Show when={ui.items().length === 0 && snap().asks.length === 0}>
          <p class="meta none">No comments yet.</p>
        </Show>
        <Show when={ui.copyText() !== null}>
          <p class="meta none">The browser did not allow copying. Copy this text by hand.</p>
          <textarea
            class="copy"
            readOnly
            aria-label="Text to copy"
            value={ui.copyText() ?? ""}
            ref={(field) => queueMicrotask(() => field.select())}
          />
        </Show>
      </div>
      <Show when={props.phone && ui.summary()}>
        {(sum) => (
          <div class="sumline">
            Send includes {sum().sends.join(" · ")}
            <Show when={sum().open.length > 0}>
              {" · "}
              <span class="owed">{sum().open.join(" · ")}</span>
            </Show>
          </div>
        )}
      </Show>
      <div class="ft">
        <button type="button" class="btn" data-a="copy" onClick={() => void ui.copy()}>
          <Icon name="copy" />
          Copy
        </button>
        <span class="sp" />
        <button
          type="button"
          class="btn"
          data-a="page"
          onClick={() => ui.compose({ type: "page" })}
        >
          <Icon name="say" />
          Comment on page
        </button>
      </div>
    </>
  );
}

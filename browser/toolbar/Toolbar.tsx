// The default toolbar: numbered pins on the page and one pill that names the next step.
// It uses only the public API passed in as `fb`.
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from "solid-js";
import type { Anchor } from "../../core/types.js";
import type { Nitpick } from "../connect.js";
import { Composer, ThreadCard } from "./Cards.js";
import { createController, PHONE } from "./controller.js";
import { boundsOf, clipped, rectsOf, shownPart, viewSize, type Rect } from "./geometry.js";
import { Icon } from "./icons.js";
import { nameOf, type Item } from "./items.js";
import { listen } from "./listen.js";
import { List } from "./List.js";
import { Pill } from "./Pill.js";
import { TOOLBAR_CSS } from "./style.js";

interface Pin {
  id: string;
  x: number;
  y: number;
}

interface Mark extends Rect {
  look: "box" | "wash" | "ring" | "hl";
}

export function Toolbar(props: { fb: Nitpick }) {
  const ui = createController(props.fb);
  const query = matchMedia(PHONE);
  const [phone, setPhone] = createSignal(query.matches);
  const media = () => setPhone(query.matches);
  query.addEventListener("change", media);
  onCleanup(() => query.removeEventListener("change", media));
  // Counts up, at most once a frame, whenever something on the page may have moved.
  const [tick, setTick] = createSignal(0);
  onCleanup(listen(ui, phone, () => setTick((n) => n + 1)));

  const placed = (anchor: Anchor) => {
    const found = props.fb.locate(anchor);
    return { found, rects: rectsOf(anchor, found) };
  };

  const pins = createMemo(() => {
    tick();
    const size = viewSize();
    const used: Pin[] = [];
    for (const item of ui.items()) {
      if (!ui.here(item.revision) || item.anchor.type === "page") continue;
      const { found, rects } = placed(item.anchor);
      const text = item.anchor.type === "text";
      const box = text ? rects[0] : boundsOf(rects);
      if (!box || box.y + box.h < 0 || box.y > size.h) continue;
      // Scrolled fully out of its strip or the view, the target has no pin; a pin never sticks to
      // the edge of the view for a target that is not there.
      const shown = shownPart(found, box);
      if (!shown) continue;
      const wide = !phone() && item.state === "replied" ? 58 : 18;
      const right = shown.x + shown.w + (item.anchor.type === "element" ? 4 : 0);
      if (right < 18) continue; // only a sliver shows, at the very edge
      let x = Math.max(18, Math.min(right, size.w - wide));
      const top = box.y - (text ? 8 : 0);
      const y = top + window.scrollY < 18 ? 18 - window.scrollY : top;
      if (clipped(found, x, y)) continue;
      while (used.some((p) => Math.abs(p.x - x) < 30 && Math.abs(p.y - y) < 26) && x > 18) x -= 32;
      used.push({ id: item.id, x, y });
    }
    return used;
  });

  const marks = createMemo(() => {
    tick();
    const out: Mark[] = [];
    // A mark is drawn only where its target shows: a strip cuts off what it scrolled away.
    const add = (anchor: Anchor | null | undefined, look: Mark["look"]) => {
      if (!anchor || anchor.type === "page") return;
      const { found, rects } = placed(anchor);
      if (anchor.type === "text" && look !== "ring") {
        for (const r of rects) {
          const shown = shownPart(found, r);
          if (shown) out.push({ ...shown, look: "hl" as const });
        }
        return;
      }
      if (anchor.type === "drawing" && look !== "ring") return; // the ink is the mark
      const b = boundsOf(rects);
      if (!b) return;
      const shown = shownPart(found, { x: b.x - 5, y: b.y - 4, w: b.w + 10, h: b.h + 8 });
      if (shown) out.push({ ...shown, look });
    };
    for (const item of ui.items()) {
      if (item.anchor.type === "text" && ui.here(item.revision)) add(item.anchor, "hl");
    }
    const open = ui.openItem();
    if (open && open.anchor.type !== "text" && ui.here(open.revision)) add(open.anchor, "box");
    const writing = ui.composing();
    if (writing && ui.here(writing.revision)) add(writing.anchor, "box");
    add(ui.tapped(), "wash");
    add(ui.ring()?.anchor, "ring");
    return out;
  });

  // Ink of a drawing that is being written about and is not a comment yet.
  const ink = createMemo(() => {
    tick();
    const writing = ui.composing();
    const anchor = writing?.anchor;
    if (anchor?.type !== "drawing" || writing?.post) return [];
    const found = props.fb.locate(anchor);
    if (found.status !== "available") return [];
    const r = found.target.getBoundingClientRect();
    const view = window.visualViewport;
    const dx = r.left - (view?.offsetLeft ?? 0);
    const dy = r.top - (view?.offsetTop ?? 0);
    return anchor.strokes.map((s) => s.map(([x, y]) => `${x + dx},${y + dy}`).join(" "));
  });

  // Where a button for a part can go: inside the view and above the pill, also for a part that is
  // taller than the screen.
  const reachable = (y: number, height: number) =>
    Math.max(8, Math.min(y, viewSize().h - 66 - height));
  const offScreen = (b: Rect) => b.y + b.h < 0 || b.y > viewSize().h;

  const plus = createMemo(() => {
    tick();
    const anchor = ui.hovered();
    if (!anchor || phone() || ui.commenting() || ui.composing() || ui.openId() || ui.listOpen())
      return null;
    const b = boundsOf(placed(anchor).rects);
    if (!b || offScreen(b)) return null;
    return { x: Math.max(4, b.x - 36), y: reachable(b.y + Math.min(b.h / 2, 16) - 14, 28), anchor };
  });

  let pressed = false;

  // The Comment bubble: on selected text, or on a tapped part.
  const bubble = createMemo(() => {
    tick();
    if (ui.composing() || ui.snap().drawing) return null;
    const size = viewSize();
    const clampX = (x: number) => Math.max(62, Math.min(x, size.w - 62));
    const selected = ui.snap().selection;
    const range = document.getSelection();
    if (selected && range && range.rangeCount > 0 && !range.isCollapsed) {
      const lines = [...range.getRangeAt(0).getClientRects()];
      const line = phone() ? lines.at(-1) : lines[0];
      if (!line) return null;
      const left = window.visualViewport?.offsetLeft ?? 0;
      const top = window.visualViewport?.offsetTop ?? 0;
      return {
        x: clampX(line.left - left + line.width / 2),
        y: reachable(phone() ? line.bottom - top + 12 : line.top - top - 44, phone() ? 44 : 36),
        anchor: null,
      };
    }
    const anchor = ui.tapped();
    const b = anchor && boundsOf(placed(anchor).rects);
    if (!anchor || !b || offScreen(b)) return null;
    const y = reachable(b.y > 64 ? b.y - 54 : b.y + b.h + 10, 44);
    return { x: clampX(b.x + b.w / 2), y, anchor };
  });

  // Where a card sits: under its target on a wide screen, else docked or above the pill.
  const [cardHeight, setCardHeight] = createSignal(200);
  const cardAt = (anchor: Anchor, revision: number) => {
    tick();
    if (phone()) return { class: "card dockd" };
    const b = ui.here(revision) ? boundsOf(placed(anchor).rects) : null;
    if (!b) return { class: "card corner" };
    const size = viewSize();
    const h = cardHeight();
    let y = b.y + b.h + 12;
    if (y + h > size.h - 8) y = b.y - h - 12 >= 8 ? b.y - h - 12 : size.h - h - 8;
    const x = Math.max(10, Math.min(b.x - 5, size.w - 340));
    return { class: "card at", style: { left: `${x}px`, top: `${Math.max(8, y)}px` } };
  };
  const measure = (card: HTMLDivElement) => {
    const observer = new ResizeObserver(() => setCardHeight(card.offsetHeight));
    observer.observe(card);
    onCleanup(() => observer.disconnect());
  };

  // A closing card gives focus back to its pin, or to the pill.
  let shell!: HTMLDivElement;
  const openCard = () => ui.composing()?.id ?? ui.openId() ?? (ui.composing() ? "new" : null);
  createEffect(
    on(openCard, (id, was) => {
      if (id !== null || !was) return;
      const root = shell.getRootNode() as ShadowRoot;
      if (root.activeElement) return;
      const pin = shell.querySelector<HTMLElement>(`.pin[data-id="${was}"]`);
      queueMicrotask(() =>
        (pin ?? shell.querySelector<HTMLElement>(".pill button:last-of-type"))?.focus({
          preventScroll: true,
        }),
      );
    }),
  );

  const tip = () => {
    const s = ui.snap();
    if (s.send.state === "failed") {
      const why = s.send.error;
      const offline = !why || why === "the network is unavailable" || !s.page.online;
      return {
        role: "alert",
        lead: "Not sent.",
        text: `${offline ? "The server did not answer" : why}. Everything is still here.`,
      };
    }
    if (s.drawing?.error) return { role: "alert", text: s.drawing.error };
    if (!s.saved) {
      return {
        role: "alert",
        text: "This browser would not keep your unsent comments. Keep this tab open and Send soon.",
      };
    }
    if (ui.note()) return { role: "status", text: ui.note() };
    if (s.drawing && s.drawing.strokes === 0) return { role: "status", text: "Draw on the page" };
    if (ui.commenting() && !s.drawing && !ui.composing() && ui.hint()) {
      return {
        role: "status",
        text: phone() ? "Tap a part, or select text" : "Click a part or select text. Esc stops.",
      };
    }
    return null;
  };

  const docked = () => phone() && (ui.composing() || ui.openItem());
  const width = () => (tick(), viewSize().w);
  const unsentNote = (item: Item) =>
    ({ draft: "not sent", sent: "sent", replied: "agent replied", resolved: "resolved" })[
      item.state
    ];

  return (
    <>
      <style>{TOOLBAR_CSS}</style>
      <div class="ui" classList={{ phone: phone() }} ref={shell}>
        <For each={marks().map((_, i) => i)}>
          {(i) => (
            <div
              class={marks()[i]?.look}
              style={{
                left: `${marks()[i]?.x}px`,
                top: `${marks()[i]?.y}px`,
                width: `${marks()[i]?.w}px`,
                height: `${marks()[i]?.h}px`,
              }}
            />
          )}
        </For>
        <Show when={ink().length > 0}>
          <svg class="strokes">
            <For each={ink()}>{(points) => <polyline class="case" points={points} />}</For>
            <For each={ink()}>{(points) => <polyline points={points} />}</For>
          </svg>
        </Show>
        <For each={pins().map((p) => p.id)}>
          {(id) => {
            const at = () => pins().find((p) => p.id === id);
            const item = () => ui.byId().get(id);
            return (
              <Show when={item()}>
                {(i) => (
                  <button
                    type="button"
                    class={`pin ${i().state}`}
                    classList={{ pop: ui.fresh() === id }}
                    style={{ left: `${at()?.x}px`, top: `${at()?.y}px` }}
                    data-id={id}
                    aria-label={[
                      `Comment ${ui.numbers().get(id)}`,
                      unsentNote(i()),
                      `on ${nameOf(i().anchor)}`,
                    ].join(", ")}
                    onClick={() => ui.openItemById(id)}
                  >
                    <Show when={i().state === "resolved"} fallback={ui.numbers().get(id)}>
                      <Icon name="ok" />
                    </Show>
                    <Show when={i().state === "replied" && !phone()}>
                      <span>Reply</span>
                    </Show>
                  </button>
                )}
              </Show>
            );
          }}
        </For>
        <Show when={plus()}>
          {(at) => (
            <button
              type="button"
              class="plus"
              aria-label="Comment on this part"
              style={{ left: `${at().x}px`, top: `${at().y}px` }}
              onClick={() => ui.compose(at().anchor)}
            >
              <Icon name="plus" />
            </button>
          )}
        </Show>
        <Show when={bubble()}>
          {(at) => (
            <button
              type="button"
              class="bubble"
              style={{ left: `${at().x}px`, top: `${at().y}px` }}
              onPointerDown={(e) => {
                e.preventDefault();
                pressed = true;
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                // The tap that brought the bubble up can land on it as a click. Only a press that
                // began on the bubble, or the keyboard, counts.
                if (!pressed && e.detail !== 0) return;
                pressed = false;
                const anchor = at().anchor ?? ui.selectionAnchor();
                if (anchor) ui.compose(anchor);
              }}
            >
              <Icon name="say" />
              Comment
            </button>
          )}
        </Show>
        <Show when={ui.composing()} keyed>
          {(composing) => (
            <div
              ref={measure}
              {...cardAt(composing.anchor, composing.revision)}
              role="dialog"
              aria-label={`Comment on ${nameOf(composing.anchor)}`}
            >
              <Composer ui={ui} composing={composing} phone={phone()} />
            </div>
          )}
        </Show>
        <Show when={ui.openItem()?.thread && ui.openId()} keyed>
          {(id) => (
            <Show when={ui.byId().get(id)}>
              {(item) => (
                <div
                  ref={measure}
                  {...cardAt(item().anchor, item().revision)}
                  role="dialog"
                  aria-label={`Thread ${ui.numbers().get(id)}`}
                >
                  <ThreadCard ui={ui} item={item()} phone={phone()} />
                </div>
              )}
            </Show>
          )}
        </Show>
        <Show when={ui.listOpen()}>
          <div class="card listc" role="dialog" aria-label="All feedback">
            <List ui={ui} phone={phone()} />
          </div>
        </Show>
        <Show when={!docked()}>
          <div class="dockbar">
            <Show
              when={tip()}
              fallback={
                <Show when={!phone() && !ui.listOpen() && !ui.commenting() && ui.summary()}>
                  {(sum) => (
                    <div class="tip rc">
                      Send includes {sum().sends.join(" · ")}
                      <Show when={sum().open.length > 0}>
                        {" · "}
                        <span class="owed">{sum().open.join(" · ")}</span>
                      </Show>
                    </div>
                  )}
                </Show>
              }
            >
              {(t) => (
                <Show when={!ui.listOpen()}>
                  <div
                    class="tip"
                    classList={{ bad: t().role === "alert" }}
                    role={t().role as "alert" | "status"}
                  >
                    <Show when={t().lead}>
                      <b>{t().lead} </b>
                    </Show>
                    {t().text}
                  </div>
                </Show>
              )}
            </Show>
            <Pill shape={ui.shape()} phone={phone()} width={width()} press={ui.press} />
          </div>
        </Show>
      </div>
    </>
  );
}

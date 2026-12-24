// The pill at the bottom right. It draws the shape it is given, fits it on a narrow screen and
// moves smoothly between shapes.
import { createComputed, createEffect, createSignal, For, on, Show } from "solid-js";
import { calm, viewSize } from "./geometry.js";
import { Icon } from "./icons.js";
import { shapeKey, type Action, type PillItem, type PillShape } from "./pill.js";

interface Props {
  shape: PillShape;
  phone: boolean;
  width: number; // of the visible page
  press(action: Action): void;
}

const SECOND = new Set<Action | undefined>(["next", "send", "version", "copy"]);

export function Pill(props: Props) {
  let pill!: HTMLDivElement;
  let row!: HTMLDivElement;
  // 0: as designed. 1: icons only beside the main button. 2: the main button and "+1" lose theirs.
  // 3: less padding, for the fullest pill on the narrowest screens.
  const [step, setStep] = createSignal(0);
  const key = () => shapeKey(props.shape);
  let before: { width: number; row: HTMLDivElement } | null = null;

  createComputed(
    on(key, () => {
      if (!row) return;
      const hadFocus = pill.matches(":focus-within");
      before = { width: pill.getBoundingClientRect().width, row: row.cloneNode(true) as never };
      if (!hadFocus) return;
      queueMicrotask(() => {
        // Not when the press moved focus elsewhere, such as into a comment box.
        const active = (pill.getRootNode() as ShadowRoot).activeElement;
        if (active && !pill.contains(active)) return;
        const buttons = row.querySelectorAll<HTMLButtonElement>("button:not(:disabled)");
        buttons[buttons.length - 1]?.focus({ preventScroll: true });
      });
    }),
  );

  createEffect(
    on([key, () => props.width, () => props.phone], () => {
      queueMicrotask(() => {
        pill.getAnimations().forEach((animation) => animation.cancel());
        setStep(0);
        const room = viewSize().w - 16;
        for (let n = 1; n <= 3 && props.phone && pill.offsetWidth > room; n++) setStep(n);
        const was = before;
        before = null;
        if (was) morph(was);
      });
    }),
  );

  // The right edge stays still: the width travels, the old words fade out and the new ones in.
  function morph(was: { width: number; row: HTMLDivElement }): void {
    if (calm()) return void row.animate([{ opacity: 0 }, { opacity: 1 }], 120);
    pill.querySelectorAll(".old").forEach((old) => old.remove());
    const width = pill.getBoundingClientRect().width;
    const old = was.row;
    old.classList.add("old");
    old.inert = true;
    old.setAttribute("aria-hidden", "true");
    pill.append(old);
    pill.classList.add("moving");
    old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, fill: "forwards" });
    row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: 40, fill: "backwards" });
    pill
      .animate([{ width: `${was.width}px` }, { width: `${width}px` }], {
        duration: 260,
        easing: "cubic-bezier(.2,.8,.2,1)",
      })
      .finished.then(
        () => {
          old.remove();
          pill.classList.remove("moving");
        },
        () => {},
      );
  }

  const one = (item: PillItem, main: boolean) => {
    const second = () => props.phone && !main && SECOND.has(item.action);
    const word = () => {
      if (!props.phone) return item.label;
      if (!main && step() > 0 && (item.action === "comment" || second())) return "";
      return item.short;
    };
    const icon = () => {
      if (!item.icon) return false;
      if (second() && word()) return false;
      return !(step() > 1 && word() && ((main && item.action) || item.look === "ack"));
    };
    const spoken = () => {
      const name = item.name ?? (word() ? undefined : item.label);
      if (item.count === undefined) return name;
      return `${name ?? item.label}, ${item.count}`;
    };
    const content = () => (
      <>
        <Show when={icon()}>
          <Icon name={item.icon!} />
        </Show>
        <Show when={word()}>
          <span>{word()}</span>
        </Show>
        <Show when={item.count !== undefined}>
          <span class="n">{item.count}</span>
        </Show>
        <Show when={item.dot}>
          <span class="dot" />
        </Show>
      </>
    );
    return (
      <Show
        when={item.action}
        fallback={
          <span class={`pb ${item.look ?? ""}`} role="status">
            {content()}
          </span>
        }
      >
        <button
          type="button"
          class={item.look ?? ""}
          classList={{ ico: !word() }}
          data-a={item.action}
          disabled={item.off}
          aria-label={spoken()}
          onClick={() => props.press(item.action!)}
        >
          {content()}
        </button>
      </Show>
    );
  };

  return (
    <div class="pill" classList={{ tight: step() > 2 }} ref={pill}>
      <div class="pi" role="group" aria-label="Feedback" ref={row}>
        <Show when={props.shape.lead}>
          {(lead) => (
            <>
              <Show when={lead()} keyed>
                {(item) => one(item, false)}
              </Show>
              <span class="hair" />
            </>
          )}
        </Show>
        <For each={props.shape.middle}>{(item) => one(item, false)}</For>
        <Show when={props.shape.main} keyed>
          {(item) => one(item, true)}
        </Show>
      </div>
    </div>
  );
}

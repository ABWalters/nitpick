// Element picking: the reviewer hovers (mouse) or taps (touch) a part of the page and the click
// is taken by nitpick, not by the page. Escape cancels. Works the same on phones.
import type { Ref } from "../core/types.js";
import { captureElement, targetElementOf } from "./anchors/elements.js";
import { fromUi, uiRoot } from "./host.js";

export interface Pick {
  done: Promise<Ref>;
  cancel(): void;
}

export function pickElement(): Pick {
  const box = document.createElement("div");
  box.className = "box";
  box.hidden = true;
  uiRoot().append(box);
  const body = document.body;

  let finish: (outcome: { ref: Ref } | { error: Error }) => void = () => {};
  const done = new Promise<Ref>((resolve, reject) => {
    finish = (outcome) => {
      if ("ref" in outcome) resolve(outcome.ref);
      else reject(outcome.error);
    };
  });

  const showOver = (element: Element | null) => {
    if (!element) {
      box.hidden = true;
      return;
    }
    const rect = targetElementOf(element, body).getBoundingClientRect();
    box.hidden = false;
    box.style.left = `${rect.left}px`;
    box.style.top = `${rect.top}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
  };

  const onMove = (event: PointerEvent) => {
    if (fromUi(event)) return showOver(null);
    showOver(document.elementFromPoint(event.clientX, event.clientY));
  };

  const onClick = (event: MouseEvent) => {
    if (fromUi(event)) return; // the toolbar's own buttons
    event.preventDefault();
    event.stopPropagation();
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    try {
      finish({ ref: captureElement(target, body) });
    } catch (error) {
      finish({ error: error instanceof Error ? error : new Error(String(error)) });
    }
  };

  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape") cancel();
  };

  const cleanup = () => {
    document.removeEventListener("pointermove", onMove, true);
    document.removeEventListener("click", onClick, true);
    document.removeEventListener("keydown", onKey, true);
    box.remove();
  };

  document.addEventListener("pointermove", onMove, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("keydown", onKey, true);

  const cancel = () => {
    finish({ error: new Error("Picking was cancelled.") });
  };

  void done.catch(() => {}).finally(cleanup);
  return { done, cancel };
}

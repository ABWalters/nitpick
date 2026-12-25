// Element picking: the reviewer hovers (mouse) or taps (touch) a part of the page and the click
// is taken by nitpick, not by the page. Escape cancels. Works the same on phones.
import type { Ref } from "../core/types.js";
import { captureTarget, targetElementOf } from "../anchors/elements.js";
import { boxOf, clipToScrollers } from "./clip.js";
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

  // The page's own controls (data-nitpick-exclude) keep their clicks while picking.
  const isOwnControl = (element: Element | null) =>
    element?.closest("[data-nitpick-exclude]") != null;

  // The name of the part under the pointer, worked out once per part.
  let named: Element | null = null;
  const name = (target: Element) => {
    if (target === named) return;
    named = target;
    try {
      box.dataset.label = captureTarget(target, body).ref.label.slice(0, 40);
    } catch {
      delete box.dataset.label;
    }
  };

  // Shows the box round the visible part of the element's target, or hides it.
  const showOver = (element: Element | null) => {
    const ours = element?.closest("[data-nitpick-ui]") != null; // the toolbar sits over the page
    const target =
      element && !ours && !isOwnControl(element) ? targetElementOf(element, body) : null;
    const shown = target ? clipToScrollers(boxOf(target), target) : null;
    if (!target || !shown) {
      box.hidden = true;
      return;
    }
    name(target);
    box.classList.toggle("top", shown.y < 24);
    box.hidden = false;
    box.style.left = `${shown.x}px`;
    box.style.top = `${shown.y}px`;
    box.style.width = `${shown.w}px`;
    box.style.height = `${shown.h}px`;
  };

  // The last place of a mouse or pen. A touch has no hover: a finger that moves is scrolling, so
  // it shows nothing. Nothing is shown for a finger that taps either, the tap picks.
  let hover: { x: number; y: number } | null = null;
  const onMove = (event: PointerEvent) => {
    if (fromUi(event) || event.pointerType === "touch") {
      hover = null;
      return showOver(null);
    }
    hover = { x: event.clientX, y: event.clientY };
    showOver(document.elementFromPoint(event.clientX, event.clientY));
  };

  // Scrolling, of the page or of a strip inside it, moves what is under the pointer. The box
  // follows that part, or hides when no mouse is over the page.
  let frame = 0;
  const onScroll = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      showOver(hover ? document.elementFromPoint(hover.x, hover.y) : null);
    });
  };

  const onClick = (event: MouseEvent) => {
    if (fromUi(event)) return; // the toolbar's own buttons
    const clicked = event.target instanceof Element ? event.target : null;
    if (isOwnControl(clicked)) return; // the page's own buttons and fields work as usual
    event.preventDefault();
    event.stopPropagation();
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    try {
      finish({ ref: captureTarget(target, body).ref });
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
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", onScroll);
    cancelAnimationFrame(frame);
    box.remove();
  };

  document.addEventListener("pointermove", onMove, true);
  document.addEventListener("click", onClick, true);
  document.addEventListener("keydown", onKey, true);
  // Capture, so a scroll inside a strip is heard too; scroll events do not bubble to the window.
  window.addEventListener("scroll", onScroll, { capture: true, passive: true });
  window.addEventListener("resize", onScroll);

  const cancel = () => {
    finish({ error: new Error("Picking was cancelled.") });
  };

  void done.catch(() => {}).finally(cleanup);
  return { done, cancel };
}

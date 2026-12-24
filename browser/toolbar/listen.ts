// What the toolbar hears from the page: keys, clicks, taps, hovering and anything that moves.
// Returns a function that removes it all.
import { createEffect } from "solid-js";
import { fromUi } from "../host.js";
import type { Controller } from "./controller.js";
import { blockAt, CONTROLS, isDarkPage } from "./geometry.js";

export function listen(ui: Controller, phone: () => boolean, moved: () => void): () => void {
  const stop = new AbortController();
  const options = { capture: true, signal: stop.signal };
  let frame = 0;
  let dark = false;
  const host = () => document.querySelector("nitpick-ui");
  const schedule = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      const next = isDarkPage();
      if (next !== dark) {
        dark = next;
        if (dark) host()?.setAttribute("data-theme", "dark");
        else host()?.removeAttribute("data-theme");
      }
      moved();
    });
  };

  const busy = () => ui.commenting() || ui.snap().drawing !== null;
  const isControl = (target: EventTarget | null) =>
    target instanceof Element && target.closest(`${CONTROLS},[data-nitpick-exclude]`) !== null;
  const anchorAt = (target: EventTarget | null) => {
    const block = blockAt(target);
    if (!block || block.closest("[data-nitpick-exclude]")) return null;
    try {
      return { block, anchor: ui.fb.fromElement(block) };
    } catch {
      return null;
    }
  };

  // Added before any pick starts, so this hears Escape first.
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape" && ui.escape()) event.stopPropagation();
    },
    options,
  );

  // Clicking elsewhere keeps the text. While commenting is on, the waiting pick does that itself.
  document.addEventListener(
    "click",
    (event) => {
      if (fromUi(event) || busy()) return;
      if (ui.composing()) {
        if (ui.keep() && !isControl(event.target)) {
          event.preventDefault();
          event.stopPropagation();
        }
      } else if (ui.openId() || ui.listOpen()) ui.close();
    },
    options,
  );

  // A tap on a part offers Comment; a second tap takes the offer away.
  let down: { x: number; y: number; at: number } | null = null;
  let tappedBlock: Element | null = null;
  document.addEventListener(
    "pointerdown",
    (event) => {
      down = { x: event.clientX, y: event.clientY, at: event.timeStamp };
    },
    options,
  );
  document.addEventListener(
    "pointerup",
    (event) => {
      const from = down;
      down = null;
      if (!from || !phone() || fromUi(event) || busy() || ui.composing()) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      const travelled = Math.hypot(event.clientX - from.x, event.clientY - from.y);
      if (travelled >= 10 || event.timeStamp - from.at >= 500) return;
      if (ui.openId() || ui.listOpen() || ui.snap().send.state === "sending") return;
      if (isControl(event.target) || document.getSelection()?.isCollapsed === false) {
        return ui.setTapped(null);
      }
      const hit = anchorAt(event.target);
      const again = hit !== null && ui.tapped() !== null && hit.block === tappedBlock;
      tappedBlock = again ? null : (hit?.block ?? null);
      ui.setTapped(again ? null : (hit?.anchor ?? null));
    },
    options,
  );

  // Hovering a block shows a plus. It stays a moment after the pointer leaves, to be reached.
  let hoverBlock: Element | null = null;
  let leaving = 0;
  const leave = () => {
    clearTimeout(leaving);
    leaving = window.setTimeout(() => {
      hoverBlock = null;
      ui.setHovered(null);
    }, 500);
  };
  document.addEventListener(
    "pointermove",
    (event) => {
      if (event.pointerType === "touch" || phone() || busy()) return;
      if (fromUi(event)) return clearTimeout(leaving);
      const block = blockAt(event.target);
      if (!block) return leave();
      clearTimeout(leaving);
      // The offer may have been closed since: then the same block gets it again.
      const offered = ui.hovered() !== null && hoverBlock?.isConnected;
      if (offered && (block === hoverBlock || block.contains(hoverBlock))) return;
      hoverBlock = block;
      ui.setHovered(anchorAt(event.target)?.anchor ?? null);
    },
    options,
  );
  document.documentElement.addEventListener("pointerleave", leave, { signal: stop.signal });

  // Anything that can move a target: scrolling, resizing, fonts, images and changes to the page.
  const passive = { capture: true, passive: true, signal: stop.signal };
  for (const type of ["scroll", "resize", "load", "transitionend", "animationend", "toggle"]) {
    window.addEventListener(type, schedule, passive);
  }
  document.addEventListener("selectionchange", schedule, passive);
  window.visualViewport?.addEventListener("resize", schedule, passive);
  // The keyboard opening takes more of the screen: keep what is written about in sight.
  window.visualViewport?.addEventListener(
    "resize",
    () => {
      const open = ui.composing();
      if (phone() && open && ui.here(open.revision)) ui.show(open.anchor, 220);
    },
    passive,
  );
  window.visualViewport?.addEventListener("scroll", schedule, passive);
  const resized = new ResizeObserver(schedule);
  resized.observe(document.body);
  const changed = new MutationObserver(schedule);
  changed.observe(document.body, { subtree: true, childList: true, attributes: true });
  void document.fonts.ready.then(schedule);
  createEffect(() => {
    ui.items();
    ui.composing();
    schedule();
  });

  // A crosshair while commenting. A cursor also makes iOS send clicks for plain elements.
  const cursor = document.createElement("style");
  cursor.textContent = "body, body * { cursor: crosshair !important }";
  createEffect(() => {
    if (ui.commenting()) document.head.append(cursor);
    else cursor.remove();
  });

  schedule();
  return () => {
    stop.abort();
    resized.disconnect();
    changed.disconnect();
    cursor.remove();
    cancelAnimationFrame(frame);
  };
}

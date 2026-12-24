// One shadow-rooted element holds everything nitpick draws: the toolbar, the pick box and flashes.
// A custom element name keeps it out of the page's own styles and out of its :nth-of-type paths.

import { TOKENS_CSS } from "./tokens.js";

const HOST = "nitpick-ui";

const BASE_CSS = `
  ${TOKENS_CSS}
  :host { all: initial; font: 14px/1.4 system-ui, sans-serif; }
  .box {
    position: fixed; pointer-events: none; z-index: 2147483646; box-sizing: border-box;
    border: 2px solid var(--np-mark); background: var(--np-tint); border-radius: 5px;
    box-shadow: 0 0 0 1.5px var(--np-halo);
  }
  .box[data-label]::before {
    content: attr(data-label); position: absolute; left: -2px; bottom: 100%; max-width: 260px;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; padding: 3px 7px;
    border-radius: 5px 5px 0 0; background: var(--np-accent); color: var(--np-on-accent);
    font: 600 12px/1.3 system-ui, sans-serif;
  }
  .box.top::before { bottom: auto; top: 0; border-radius: 0 0 5px 0; }
  .layer { position: fixed; inset: 0; z-index: 2147483647; pointer-events: none; }
  .live { position: fixed; left: 0; top: 0; pointer-events: none; z-index: 2147483644; }
  .ink {
    position: fixed; left: 0; top: 0; z-index: 2147483645; touch-action: none;
    cursor: crosshair; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none;
  }
  .flash { animation: fade 1.6s ease-out forwards; }
  @keyframes fade { 0%, 40% { opacity: 1; } 100% { opacity: 0; } }
`;

let root: ShadowRoot | null = null;

// The shadow root for nitpick's own elements. Created once; safe to call from any feature.
export function uiRoot(): ShadowRoot {
  if (root) return root;
  const host = document.createElement(HOST);
  host.setAttribute("data-nitpick-ui", "host");
  root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = BASE_CSS;
  root.append(style);
  document.body.append(host);
  return root;
}

// The mark tokens as plain values, for canvas drawing, which cannot use var().
export function inkColours(): { mark: string; halo: string } {
  const style = getComputedStyle(uiRoot().host);
  const value = (name: string) => style.getPropertyValue(name).trim();
  return { mark: value("--np-mark"), halo: value("--np-halo") };
}

// A layer that covers the part of the page the reviewer can see right now. Fixed elements are
// placed against the layout viewport, which a wide page can make much wider than the phone screen.
// The toolbar sits in this layer, so it stays on screen when the page is scrolled sideways.
export function toolbarLayer(): HTMLElement {
  const layer = document.createElement("div");
  layer.className = "layer";
  uiRoot().append(layer);
  const view = window.visualViewport;
  const place = () => {
    layer.style.left = `${view?.offsetLeft ?? 0}px`;
    layer.style.top = `${view?.offsetTop ?? 0}px`;
    layer.style.width = `${view?.width ?? window.innerWidth}px`;
    layer.style.height = `${view?.height ?? window.innerHeight}px`;
  };
  place();
  view?.addEventListener("scroll", place);
  view?.addEventListener("resize", place);
  window.addEventListener("resize", place);
  return layer;
}

// Whether an event started inside nitpick's own UI, so page handlers must leave it alone.
export function fromUi(event: Event): boolean {
  return root !== null && event.composedPath().some((node) => node === root?.host);
}

// Draws a box over a rectangle for a moment, to show where a comment points.
export function flashRect(rect: DOMRect, ms = 1600): void {
  const box = document.createElement("div");
  box.className = "box flash";
  box.style.left = `${rect.left}px`;
  box.style.top = `${rect.top}px`;
  box.style.width = `${rect.width}px`;
  box.style.height = `${rect.height}px`;
  uiRoot().append(box);
  setTimeout(() => box.remove(), ms);
}

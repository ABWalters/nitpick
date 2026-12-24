// A small host page that uses nitpick's public entries only: "core" for the reference type and the
// note limit, "anchors" for picking, naming and finding elements. Picks are made on hover and click.
// Notes keep their reference, so they can be found again after the page re-renders.
import { MAX_BODY_CHARS, type Ref } from "@abwalters/nitpick/core";
import {
  captureTarget,
  isExcluded,
  resolveElement,
  targetElementOf,
  type AnchorOptions,
} from "@abwalters/nitpick/anchors";

interface Note {
  body: string;
  ref: Ref;
}

// The demo's own toolbar and highlight are not part of the page, so they cannot be picked.
const CHROME = "[data-notes-chrome]";

const page = required<HTMLElement>("page");
const content = required<HTMLTemplateElement>("page-content");
const highlight = required<HTMLElement>("highlight");
const exact = required<HTMLInputElement>("exact");
const bodyInput = required<HTMLInputElement>("body");
const status = required<HTMLElement>("status");
const list = required<HTMLOListElement>("notes");

const notes: Note[] = [];

function options(): AnchorOptions {
  return { excludeAlso: CHROME, target: exact.checked ? "exact" : "interactive" };
}

function targetOf(event: Event): Element | null {
  return event.target instanceof Element ? event.target : null;
}

document.addEventListener(
  "pointermove",
  (event) => {
    const hit = targetOf(event);
    if (!hit || isExcluded(hit, options()) || !page.contains(hit)) {
      highlight.hidden = true;
      return;
    }
    const rect = targetElementOf(hit, page, options()).getBoundingClientRect();
    Object.assign(highlight.style, {
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
    highlight.hidden = false;
  },
  true,
);

document.addEventListener(
  "click",
  (event) => {
    const hit = targetOf(event);
    if (!hit || isExcluded(hit, options())) return; // the toolbar works as usual
    event.preventDefault();
    event.stopPropagation();
    addNote(hit);
  },
  true,
);

required<HTMLButtonElement>("rerender").addEventListener("click", () => {
  page.replaceChildren(content.content.cloneNode(true));
  status.textContent = "Page re-rendered. Notes are still there.";
});

// Any change to the page, from the host or from this demo, can move or remove a noted element.
new MutationObserver(() => renderNotes()).observe(page, { childList: true, subtree: true });

function addNote(hit: Element): void {
  const body = bodyInput.value.trim();
  if (body.length > MAX_BODY_CHARS) {
    status.textContent = `A note can be at most ${MAX_BODY_CHARS} characters.`;
    return;
  }
  try {
    const { element, ref } = captureTarget(hit, page, options());
    notes.push({ body, ref });
    bodyInput.value = "";
    status.textContent = `Noted "${ref.label}" (${element.localName}).`;
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : String(error);
  }
  renderNotes();
}

function renderNotes(): void {
  list.replaceChildren(
    ...notes.map((note) => {
      const item = document.createElement("li");
      item.textContent = `${note.body || "(no text)"}: "${note.ref.label}". ${stateOf(note.ref)}`;
      return item;
    }),
  );
}

function stateOf(ref: Ref): string {
  switch (resolveElement(ref, page, options()).status) {
    case "available":
      return "On the page.";
    case "ambiguous":
      return "Matches more than one place.";
    case "missing":
      return "Not on the page any more.";
  }
}

function required<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`The demo page has no #${id}.`);
  return element as T;
}

// The first render: the page content comes from the template, so a re-render can build it again.
page.replaceChildren(content.content.cloneNode(true));

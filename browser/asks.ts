// Questions on the page. A question is a native form group with data-nitpick-ask="<name>".
// Its options are the radio buttons or checkboxes inside it; an optional text field adds free text.
import type { Answer, Option } from "../core/types.js";

const ASK = "[data-nitpick-ask]";
// The longest prompt or option label the server accepts. Longer text is cut, so Send is not refused.
const MAX_TEXT = 500;

export interface Chosen {
  chosen: string[]; // option values
  text?: string;
}

export function askElements(): Element[] {
  return [...document.querySelectorAll(ASK)];
}

export function askElement(name: string): Element | null {
  return askElements().find((el) => el.getAttribute("data-nitpick-ask") === name) ?? null;
}

// What the question and its options say now, with the answer given.
export function readAnswer(element: Element): Answer {
  const ask = element.getAttribute("data-nitpick-ask") ?? "";
  const inputs = [
    ...element.querySelectorAll<HTMLInputElement>('input[type="radio"], input[type="checkbox"]'),
  ];
  const offered: Option[] = inputs.map((input) => ({
    value: input.value,
    label: optionLabel(input),
  }));
  const chosen = offered.filter((_, index) => inputs[index]?.checked);
  const field = textField(element);
  const text = field?.value.trim();
  return {
    ask,
    prompt: promptOf(element, ask),
    offered,
    chosen,
    ...(text ? { text } : {}),
  };
}

// Puts a saved answer back into the form. Used after a reload, when the form is still blank.
export function applyAnswer(element: Element, value: Chosen): void {
  const inputs = [
    ...element.querySelectorAll<HTMLInputElement>('input[type="radio"], input[type="checkbox"]'),
  ];
  for (const input of inputs) input.checked = value.chosen.includes(input.value);
  const field = textField(element);
  if (field) field.value = value.text ?? "";
}

// The part of an answer that matters to the server: the revision, which options and what text.
export function answerKey(revision: number, answer: Chosen): string {
  return JSON.stringify([revision, [...answer.chosen].sort(), answer.text ?? ""]);
}

export function chosenOf(answer: Answer): Chosen {
  return {
    chosen: answer.chosen.map((o) => o.value),
    ...(answer.text ? { text: answer.text } : {}),
  };
}

function textField(element: Element): HTMLTextAreaElement | HTMLInputElement | null {
  return element.querySelector<HTMLTextAreaElement | HTMLInputElement>(
    'textarea, input[type="text"], input:not([type])',
  );
}

function optionLabel(input: HTMLInputElement): string {
  const label = input.labels?.[0]?.textContent ?? input.getAttribute("aria-label") ?? input.value;
  return (label.replace(/\s+/g, " ").trim() || input.value).slice(0, MAX_TEXT);
}

function promptOf(element: Element, ask: string): string {
  const legend =
    element.querySelector(":scope > legend")?.textContent ?? element.getAttribute("aria-label");
  return ((legend ?? ask).replace(/\s+/g, " ").trim() || ask).slice(0, MAX_TEXT);
}

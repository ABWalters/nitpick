// Brings hidden content into view: opens the <details> around it and tells the host page, which
// knows how to show its own slides or tabs.
export const REVEAL_EVENT = "nitpick-reveal";

export function reveal(target: Element | Range): void {
  // Not `instanceof Range`: a range from a same-origin iframe is another realm's Range.
  const node = "startContainer" in target ? target.startContainer : target;
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  if (!element) return;
  for (let current = element; current.parentElement; current = current.parentElement) {
    const parent = current.parentElement;
    // A summary shows while its <details> is closed, so that one stays as it is.
    if (parent.localName === "details" && current.localName !== "summary") {
      parent.setAttribute("open", "");
    }
  }
  const view = element.ownerDocument.defaultView;
  if (!view) return;
  element.dispatchEvent(new view.CustomEvent(REVEAL_EVENT, { bubbles: true, composed: true }));
}

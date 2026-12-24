// What a host page may change in the anchors. Each default is nitpick's own, so nitpick passes none.
export interface AnchorOptions {
  // The attribute that gives an element a stable name, e.g. data-host-id="save".
  authoredAttribute?: string;
  // A CSS selector for parts of the page that cannot be commented on. Replaces the default selector.
  excluded?: string;
  // More parts that cannot be commented on. Added to the excluded selector, never replacing it.
  excludeAlso?: string;
  // What a pick means. "interactive" (the default) moves a pick up to the named or control element
  // it is inside. "exact" keeps the element under the pointer, with no promotion.
  target?: "exact" | "interactive";
}

export interface ResolvedOptions {
  authoredAttribute: string;
  excluded: string;
  target: "exact" | "interactive";
}

const DEFAULT_AUTHORED_ATTRIBUTE = "data-nitpick-id";
const DEFAULT_EXCLUDED = "[data-nitpick-exclude], nitpick-ui";

export function withDefaults(options: AnchorOptions = {}): ResolvedOptions {
  const base = options.excluded ?? DEFAULT_EXCLUDED;
  return {
    authoredAttribute: options.authoredAttribute ?? DEFAULT_AUTHORED_ATTRIBUTE,
    excluded: options.excludeAlso ? `${base}, ${options.excludeAlso}` : base,
    target: options.target ?? "interactive",
  };
}

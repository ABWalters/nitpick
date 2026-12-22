// What a host page may change in the anchors. Each default is nitpick's own, so nitpick passes none.
export interface AnchorOptions {
  // The attribute that gives an element a stable name, e.g. data-host-id="save".
  authoredAttribute?: string;
  // A CSS selector for parts of the page that cannot be commented on, such as the host's own UI.
  excluded?: string;
}

export interface ResolvedOptions {
  authoredAttribute: string;
  excluded: string;
}

const DEFAULT_AUTHORED_ATTRIBUTE = "data-nitpick-id";
const DEFAULT_EXCLUDED = "[data-nitpick-exclude], nitpick-ui";

export function withDefaults(options: AnchorOptions = {}): ResolvedOptions {
  return {
    authoredAttribute: options.authoredAttribute ?? DEFAULT_AUTHORED_ATTRIBUTE,
    excluded: options.excluded ?? DEFAULT_EXCLUDED,
  };
}

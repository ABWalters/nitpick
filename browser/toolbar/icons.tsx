import type { IconName } from "./pill.js";

const PATHS: Record<IconName, string> = {
  say: "M4 5h16v11H11l-5 4v-4H4z",
  pen: "M4 20l1-4L16 5l3 3L8 19z",
  list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
  x: "M6 6l12 12M18 6L6 18",
  ok: "M5 13l4 4L19 7",
  ok2: "M2 13l4 4L15 8M11 16l1 1L22 7",
  undo: "M9 7L4 12l5 5M4 12h10a5 5 0 010 10",
  plus: "M12 5v14M5 12h14",
  copy: "M9 9h11v11H9zM5 15H4V4h11v1",
  bin: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13",
  send: "M4 12l16-8-6 16-3-7z",
  next: "M12 5v13M6 12l6 6 6-6",
  version: "M20 11a8 8 0 10-2 6M20 5v6h-6",
  busy: "M12 4a8 8 0 108 8",
  retry: "M4 13a8 8 0 102-6M4 5v6h6",
};

export function Icon(props: { name: IconName }) {
  return (
    <svg class="i" viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[props.name]} />
    </svg>
  );
}

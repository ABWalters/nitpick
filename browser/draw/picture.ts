// The picture an agent opens to see a drawing. Two kinds:
//   page:   a copy of the element as the reviewer saw it, with the ink on top
//   sketch: the element's outline and the boxes of the elements the ink touched, labelled, with the
//           ink on top. It needs no copy of the page, so it cannot fail for a page reason.
// A page copy that fails, or is too large, falls back to the sketch.
import { domToPng } from "modern-screenshot";
import { MAX_PICTURE_BYTES, type DrawingDraft } from "../../core/drawing.js";
import { inkColours } from "../host.js";
import { paintInk } from "./ink.js";
import type { PictureSource } from "../types.js";

export interface Picture {
  png: Uint8Array;
  source: PictureSource; // what the picture really is, after any fallback
}

const LABEL_COLOUR = "#1f2937";
const BOX_COLOUR = "#1d6fd6";
const FRAME_COLOUR = "#9ca3af";
const CAPTION_HEIGHT = 28; // CSS pixels, at the foot of both kinds
const MAX_PIXELS = 6_000_000; // the picture is drawn at most this many pixels, to keep it small
const MAX_SCALE = 2;
const LABEL_LIMIT = 40;
const PAGE_COPY_TIMEOUT = 20_000; // ms; a copy that takes longer falls back to the sketch

// Makes the picture. `on` is the element the drawing is on, in this page.
export async function makePicture(
  draft: DrawingDraft,
  on: Element,
  source: PictureSource,
): Promise<Picture> {
  if (source === "page") {
    try {
      const png = await withTimeout(
        pagePng(draft, on),
        PAGE_COPY_TIMEOUT,
        "the page copy timed out",
      );
      if (png.length <= MAX_PICTURE_BYTES) return { png, source: "page" };
    } catch {
      // Fall through to the sketch. The reviewer's drawing is kept either way.
    }
  }
  return { png: await sketchPng(draft), source: "sketch" };
}

async function pagePng(draft: DrawingDraft, on: Element): Promise<Uint8Array> {
  const [width, height] = draft.size;
  const scale = scaleFor(width, height);
  const dataUrl = await domToPng(on, {
    scale,
    timeout: 15_000,
    // nitpick's own layer is left out. Excluded parts stay in the copy's layout but are hidden,
    // so the rest of the page keeps the place the reviewer drew on.
    filter: (node) => !(node instanceof Element && node.localName === "nitpick-ui"),
    onCloneEachNode: (cloned) => {
      if (cloned instanceof HTMLElement && cloned.hasAttribute("data-nitpick-exclude")) {
        cloned.style.visibility = "hidden";
      }
    },
  });
  const image = await loadImage(dataUrl);
  const canvas = canvasFor(width, height, scale);
  const ctx = contextOf(canvas);
  // The element's own background is in the copy. Where the copy is see-through, the nearest
  // opaque background of the page shows, as it does on screen.
  ctx.fillStyle = backdropOf(on);
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, width * scale, height * scale);
  paintInk(ctx, draft.strokes, { scale, dx: 0, dy: 0 }, inkColours());
  paintCaption(ctx, draft, scale);
  return toPng(canvas);
}

// The colour an opaque background paints behind `element`: its own, else its nearest ancestor's.
function backdropOf(element: Element): string {
  for (let current: Element | null = element; current; current = current.parentElement) {
    const colour = getComputedStyle(current).backgroundColor;
    if (!isTransparent(colour)) return colour;
  }
  return "#ffffff";
}

function isTransparent(colour: string): boolean {
  if (colour === "" || colour === "transparent") return true;
  const parts =
    /rgba?\(([^)]*)\)/
      .exec(colour)?.[1]
      ?.split(/[\s,/]+/)
      .filter(Boolean) ?? [];
  return parts.length === 4 && Number(parts[3]) === 0;
}

async function sketchPng(draft: DrawingDraft): Promise<Uint8Array> {
  const [width, height] = draft.size;
  const scale = scaleFor(width, height);
  const canvas = canvasFor(width, height, scale);
  const ctx = contextOf(canvas);
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.strokeStyle = FRAME_COLOUR;
  ctx.lineWidth = scale;
  ctx.strokeRect(0.5 * scale, 0.5 * scale, width * scale - scale, height * scale - scale);

  for (const { ref, box } of draft.touches) {
    const [x, y, w, h] = box;
    const left = x * scale;
    const top = y * scale;
    ctx.fillStyle = "rgba(29, 111, 214, 0.06)";
    ctx.fillRect(left, top, w * scale, h * scale);
    ctx.setLineDash([4 * scale, 3 * scale]);
    ctx.strokeStyle = BOX_COLOUR;
    ctx.lineWidth = scale;
    ctx.strokeRect(left, top, w * scale, h * scale);
    ctx.setLineDash([]);
    paintLabel(ctx, truncate(ref.label, LABEL_LIMIT), left + 3 * scale, top + 3 * scale, scale);
  }

  paintInk(ctx, draft.strokes, { scale, dx: 0, dy: 0 }, inkColours());
  paintCaption(ctx, draft, scale);
  return toPng(canvas);
}

// Keeps the picture at most MAX_PIXELS and never more than MAX_SCALE times the CSS size.
function scaleFor(width: number, height: number): number {
  const area = Math.max(1, width * (height + CAPTION_HEIGHT));
  return Math.min(MAX_SCALE, Math.sqrt(MAX_PIXELS / area));
}

function canvasFor(width: number, height: number, scale: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round((height + CAPTION_HEIGHT) * scale));
  return canvas;
}

function contextOf(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("This browser cannot draw the picture.");
  return ctx;
}

// The element's name and heading path, so the picture says where it is.
function paintCaption(ctx: CanvasRenderingContext2D, draft: DrawingDraft, scale: number) {
  const { label, context } = draft.on;
  const text = truncate(context ? `${label} — ${context}` : label, 160);
  const top = ctx.canvas.height - CAPTION_HEIGHT * scale;
  ctx.fillStyle = "#f3f4f6";
  ctx.fillRect(0, top, ctx.canvas.width, CAPTION_HEIGHT * scale);
  ctx.fillStyle = LABEL_COLOUR;
  ctx.font = `${13 * scale}px system-ui, sans-serif`;
  ctx.textBaseline = "middle";
  ctx.fillText(text, 8 * scale, top + (CAPTION_HEIGHT * scale) / 2);
}

function paintLabel(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  scale: number,
) {
  ctx.font = `${11 * scale}px system-ui, sans-serif`;
  ctx.textBaseline = "top";
  const width = ctx.measureText(text).width;
  ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
  ctx.fillRect(x - scale, y - scale, width + 2 * scale, 14 * scale);
  ctx.fillStyle = LABEL_COLOUR;
  ctx.fillText(text, x, y);
}

function truncate(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

// Rejects with `message` when `work` has not settled in time. The work itself is not stopped.
function withTimeout<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

function loadImage(src: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = src;
  return image.decode().then(() => image);
}

function toPng(canvas: HTMLCanvasElement): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) return reject(new Error("The picture could not be made."));
      blob
        .arrayBuffer()
        .then((buffer) => resolve(new Uint8Array(buffer)))
        .catch(reject);
    }, "image/png");
  });
}

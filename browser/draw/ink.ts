// The ink, as the reviewer drew it: round-capped lines, and a dot for a single point. Used for the
// picture an agent reads and for the ink shown on the page.
export const INK = "#d62828";
export const INK_WIDTH = 3; // CSS pixels

export interface InkPlace {
  scale: number; // canvas pixels per CSS pixel
  dx: number; // where the element's top-left corner is on the canvas, in canvas pixels
  dy: number;
}

export function paintInk(
  ctx: CanvasRenderingContext2D,
  strokes: [number, number][][],
  place: InkPlace,
): void {
  const { scale, dx, dy } = place;
  const at = ([x, y]: [number, number]): [number, number] => [x * scale + dx, y * scale + dy];
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.strokeStyle = INK;
  ctx.fillStyle = INK;
  ctx.lineWidth = INK_WIDTH * scale;
  for (const stroke of strokes) {
    const first = stroke[0];
    if (!first) continue;
    if (stroke.length === 1) {
      const [x, y] = at(first);
      ctx.beginPath();
      ctx.arc(x, y, (INK_WIDTH * scale) / 2, 0, Math.PI * 2);
      ctx.fill();
      continue;
    }
    ctx.beginPath();
    stroke.forEach((point, index) => {
      const [x, y] = at(point);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }
}

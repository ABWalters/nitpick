// Rebuilds the latest page when the reviewer loads it, through the host's render hook. A changed
// page becomes a new revision under the same link; an unchanged one is not stored again.
// Rebuilds of one session run one after another, so two reloads cannot both store the same change.
// A render that throws, or takes longer than RENDER_MS, fails the load. The reviewer then sees an
// error page, and the page keeps its last version.
import { sha256, type Stored } from "./store.js";
import { publishRevision, type Context } from "./service.js";

const RENDER_MS = 5000;

export async function rebuildLatest(ctx: Context, stored: Stored): Promise<void> {
  const render = ctx.render;
  const source = stored.source;
  if (render === undefined || source === undefined) return;
  const id = stored.session.id;
  const earlier = ctx.rebuilding.get(id) ?? Promise.resolve();
  const job = earlier
    .catch(() => {})
    .then(async () => {
      const html = await within(
        Promise.resolve().then(() => render(source)),
        RENDER_MS,
      );
      if (typeof html !== "string") throw new Error("the render hook must return the page's HTML");
      if (stored.session.revisions.at(-1)?.sha256 === sha256(html)) return;
      await publishRevision(ctx, id, html, []);
    });
  ctx.rebuilding.set(id, job);
  try {
    await job;
  } finally {
    if (ctx.rebuilding.get(id) === job) ctx.rebuilding.delete(id);
  }
}

function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`the page did not rebuild within ${ms / 1000} seconds`)),
      ms,
    );
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

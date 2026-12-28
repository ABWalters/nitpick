// Rebuilds the latest page when the reviewer loads it, through the host's render hook. A changed
// page becomes a new revision under the same link; an unchanged one is not stored again. The render
// runs outside the session's lock, so a slow or re-entrant render cannot block a publish. Only the
// compare-and-store is locked. A render that throws, or takes longer than RENDER_MS, fails the load:
// the reviewer then sees an error page, and the page keeps its last version.
import type { Stored } from "./store.js";
import { latestRevision } from "../core/session.js";
import { versionIfChanged, type Context } from "./service.js";

const RENDER_MS = 5000;

export async function rebuildLatest(ctx: Context, stored: Stored): Promise<void> {
  const render = ctx.render;
  if (render === undefined) return;
  const id = stored.session.id;
  const basis = latestRevision(stored.session);
  const html = await within(
    Promise.resolve().then(() => render(id)),
    RENDER_MS,
  );
  if (html === undefined) return; // no render for this page now, or a render that is out of date
  if (typeof html !== "string") throw new Error("the render must return the page's HTML");
  await versionIfChanged(ctx, id, html, basis);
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

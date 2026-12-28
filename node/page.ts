// Small HTML helpers for published pages.

export function titleOf(html: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const text = (match?.[1] ?? "").replace(/\s+/g, " ").trim();
  return text === "" ? "Untitled page" : text.slice(0, 200);
}

export interface PageTag {
  session: string;
  revision: number;
  base: string; // the session's address, e.g. /s/<token>/; the browser builds its API paths from it
}

// Adds the toolbar script just before </body>, and a viewport tag when the page has none.
// Without that tag, phones draw the page at desktop width and shrink the toolbar with it.
// The page file on disk is never changed.
export function injectScript(html: string, tag: PageTag): string {
  const script =
    `<script type="module" src="/nitpick.js"` +
    ` data-nitpick-session="${escapeAttr(tag.session)}"` +
    ` data-nitpick-revision="${tag.revision}"` +
    ` data-nitpick-base="${escapeAttr(tag.base)}"></script>`;
  const withViewport = addViewport(html);
  const at = lastBodyEnd(withViewport);
  return at === -1
    ? `${withViewport}\n${script}`
    : `${withViewport.slice(0, at)}${script}${withViewport.slice(at)}`;
}

// The last </body>: a "</body>" inside a script string or an srcdoc comes earlier in the page.
function lastBodyEnd(html: string): number {
  let at = -1;
  for (const match of html.matchAll(/<\/body\s*>/gi)) at = match.index;
  return at;
}

const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">';

function addViewport(html: string): string {
  if (/<meta\s[^>]*name\s*=\s*["']?viewport/i.test(html)) return html;
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head)
    return `${html.slice(0, head.index + head[0].length)}${VIEWPORT}${html.slice(head.index + head[0].length)}`;
  return `${VIEWPORT}${html}`;
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
}

// The page shown when the latest version cannot be rebuilt. It has no toolbar and is not stored.
export function rebuildFailedPage(message: string): string {
  const text = message.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Page not rebuilt</title></head>
<body><h1>This page could not be rebuilt</h1><p>${text}</p>
<p>Reload the page to try again.</p></body></html>`;
}

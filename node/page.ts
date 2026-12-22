// Small HTML helpers for published pages.

export function titleOf(html: string): string {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const text = (match?.[1] ?? "").replace(/\s+/g, " ").trim();
  return text === "" ? "Untitled page" : text.slice(0, 200);
}

// Adds the toolbar script just before </body>. The page file on disk is never changed.
export function injectScript(html: string, src: string): string {
  const tag = `<script type="module" src="${src}"></script>`;
  const at = html.search(/<\/body\s*>/i);
  return at === -1 ? `${html}\n${tag}` : `${html.slice(0, at)}${tag}${html.slice(at)}`;
}

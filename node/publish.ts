// Checks a page and its extra files before they are stored. Only the HTML file is published on its
// own. Other files must be passed with --asset or --assets, and keep their folder-relative paths.
import { posix } from "node:path";
import { ServiceError } from "./errors.js";
import { MAX_ASSET_BYTES, MAX_ASSET_FILES, MAX_PAGE_BYTES } from "./limits.js";

export interface AssetFile {
  path: string; // relative to the page's folder, with / separators
  data: Buffer;
}

export interface PageCheck {
  errors: string[]; // refuse the publish
  warnings: string[]; // publish, but tell the agent
}

// Paths that the server uses for its own routes, so no page file may take them.
const RESERVED_FIRST_SEGMENTS = ["nitpick", "v"];

// A safe, folder-relative path, or null. Rejects absolute paths, `..`, empty parts and backslashes.
export function assetPath(input: string): string | null {
  if (input === "" || input.includes("\\") || input.includes("\0") || input.startsWith("/")) {
    return null;
  }
  const parts = input.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return null;
  if (RESERVED_FIRST_SEGMENTS.includes(parts[0] ?? "")) return null;
  return parts.join("/");
}

// The text inside script and style elements is code or CSS, so it is not read for links. The tags
// themselves stay, because a script's src is a link.
const RAW_TEXT = /(<(script|style)\b[^>]*>)[\s\S]*?(<\/\2\s*>)/gi;

// Every value of a src or href attribute in the page.
export function linkValues(html: string): string[] {
  const values: string[] = [];
  for (const tag of html.replace(RAW_TEXT, "$1$3").matchAll(/<[a-zA-Z][^>]*>/g)) {
    for (const attr of tag[0].matchAll(
      /\s(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi,
    )) {
      values.push(attr[1] ?? attr[2] ?? attr[3] ?? "");
    }
  }
  return values;
}

const SCHEME = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

// What a link outside the page's folder does: the command refuses the publish; an in-process host
// gets a warning, because it publishes no files that such a link could need.
export type OutsideLinks = "refuse" | "warn";

// Checks the page and the files it comes with. The server runs the same check before it stores.
export function checkPage(
  html: string,
  files: AssetFile[],
  maxPageBytes: number = MAX_PAGE_BYTES,
  outsideLinks: OutsideLinks = "refuse",
): PageCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (Buffer.byteLength(html) > maxPageBytes) {
    errors.push(`the page is larger than ${mebibytes(maxPageBytes)}`);
  }
  if (files.length > MAX_ASSET_FILES) errors.push(`more than ${MAX_ASSET_FILES} extra files`);
  const total = files.reduce((sum, file) => sum + file.data.length, 0);
  if (total > MAX_ASSET_BYTES) errors.push("the extra files are larger than 20 MiB in total");
  const published = new Set<string>();
  for (const file of files) {
    const rel = assetPath(file.path);
    if (rel === null) errors.push(`${JSON.stringify(file.path)} is not a usable file path`);
    else published.add(rel);
  }

  const missing = new Set<string>();
  const outside = new Set<string>();
  for (const value of linkValues(html)) {
    const target = localTarget(value);
    if (target === null) continue;
    if (target === "outside") outside.add(value);
    else if (!published.has(target)) missing.add(target);
  }
  for (const value of outside) {
    const message = `the page links to ${JSON.stringify(value)}, outside the page's folder`;
    if (outsideLinks === "refuse") errors.push(message);
    else warnings.push(`${message}; the server does not serve it`);
  }
  for (const target of missing) {
    warnings.push(
      `the page links to ${target}, which is not published; pass it with --asset or --assets`,
    );
  }
  return { errors, warnings };
}

export function mebibytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${bytes} bytes`;
  return `${Number((bytes / (1024 * 1024)).toFixed(2))} MiB`;
}

// The folder-relative file a link points to. Null for links that are not local files.
// "outside" marks a local link that leaves the page's folder.
function localTarget(value: string): string | null | "outside" {
  const link = value.trim();
  if (link === "" || link.startsWith("#") || link.startsWith("//") || SCHEME.test(link))
    return null;
  if (link === "/nitpick.js") return null;
  if (link.startsWith("/")) return "outside";
  let path: string;
  try {
    path = decodeURIComponent(link.split(/[?#]/)[0] ?? "");
  } catch {
    return "outside";
  }
  const normal = posix.normalize(path);
  if (normal === "." || normal === "") return null;
  if (normal === ".." || normal.startsWith("../") || normal.startsWith("/")) return "outside";
  return normal.replace(/^\.\//, "");
}

// The files the browser can request by path, with the content type that suits each one.
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
};

export function contentType(path: string): string {
  const dot = path.lastIndexOf(".");
  const ext = dot === -1 ? "" : path.slice(dot).toLowerCase();
  return TYPES[ext] ?? "application/octet-stream";
}

// Decodes the files an agent command sent: each has a path and base64 data.
export function decodeFiles(value: unknown): AssetFile[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new ServiceError(400, "files must be a list");
  return value.map((item) => {
    const { path, data } = (item ?? {}) as { path?: unknown; data?: unknown };
    if (typeof path !== "string" || typeof data !== "string") {
      throw new ServiceError(400, "each file needs a path and base64 data");
    }
    return { path, data: Buffer.from(data, "base64") };
  });
}

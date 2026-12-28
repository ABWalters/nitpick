// Who may reach the page server. There is no sign-in. The checks use the request's Host and Origin,
// and the content type of a write.
//
// - Host must be loopback or the public host. This stops DNS rebinding.
// - Origin, when a browser sends one, must be one of those hosts. A page on another site cannot
//   read or write through this server.
// - Writes must send application/json. A plain HTML form cannot, and a cross-site fetch would need
//   a preflight that this server never allows.
import type { IncomingMessage } from "node:http";

const LOOPBACK = ["localhost", "127.0.0.1", "[::1]"];

// The host names a request may carry: loopback, the link's own host, and any the host allowed.
export function allowedHosts(origin: string, extra: readonly string[]): Set<string> {
  return new Set([...LOOPBACK.map(hostnameOf), new URL(origin).hostname, ...extra.map(hostNameOf)]);
}

// The name an allowed host is checked by. A port given with it is dropped: "box.lan:8787" is
// "box.lan". Throws when the text is not a host name, such as an IPv6 address without brackets.
export function hostNameOf(entry: string): string {
  const name = hostnameOf(entry);
  if (name === "") {
    throw new Error(`${JSON.stringify(entry)} is not a host name (IPv6 needs brackets: [::1])`);
  }
  return name;
}

// The host name of a Host header value, without port. Empty when it is not a valid host.
function hostnameOf(hostPort: string): string {
  try {
    return new URL(`http://${hostPort}`).hostname;
  } catch {
    return "";
  }
}

export interface Refusal {
  status: 403 | 415;
  error: string;
}

export function refuse(
  req: IncomingMessage,
  allowed: ReadonlySet<string>,
  write: boolean,
): Refusal | null {
  const host = hostnameOf(req.headers.host ?? "");
  if (!allowed.has(host)) {
    return { status: 403, error: `host "${req.headers.host ?? ""}" is not allowed` };
  }
  const origin = req.headers.origin;
  if (origin !== undefined && !originAllowed(origin, allowed)) {
    return { status: 403, error: "this page's origin is not allowed" };
  }
  if (write && !isJson(req.headers["content-type"])) {
    return { status: 415, error: "send the request with Content-Type: application/json" };
  }
  return null;
}

function originAllowed(origin: string, allowed: ReadonlySet<string>): boolean {
  try {
    const url = new URL(origin);
    return (url.protocol === "http:" || url.protocol === "https:") && allowed.has(url.hostname);
  } catch {
    return false;
  }
}

function isJson(contentType: string | undefined): boolean {
  return (contentType ?? "").split(";")[0]?.trim().toLowerCase() === "application/json";
}

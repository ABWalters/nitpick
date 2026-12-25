// Where the server keeps its files, and the settings it runs with. Settings come only from command
// flags; nothing is saved between runs and no environment variable changes them.
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_PORT = 8787;

// An inclusive range of loopback ports, such as 8787-8800.
export interface PortRange {
  from: number;
  to: number;
}

// What --port asks for: a port, a range whose first free port is taken, or any free port.
export type PortSpec = number | "auto" | PortRange;

// What a server listens on and how its links name it.
export interface Settings {
  port: number; // loopback port of the page server; 0 picks a free one
  portRange?: PortRange; // when set, the first free port in it is taken, and port is 0
  publicUrl: string | undefined; // the address links use, as given; the Host check accepts its host
  tailscale: boolean; // the server runs `tailscale serve` for itself, on this computer's tailnet name
  implicit?: boolean; // started by a command that gave no server flags; a flagged command may replace it
}

// The settings a command asked for. An omitted flag is undefined, and it accepts whatever runs.
// timeoutMs is not a setting: a running server is never refused for it, and it only ever lengthens.
// implicit is set by a command with no server flags (read, reply, ack, show, pending, wait <id>). It
// starts the server on the default port, or else the first free port above it.
export interface Requested {
  port?: PortSpec;
  publicUrl?: string;
  tailscale?: boolean;
  timeoutMs?: number;
  implicit?: boolean;
}

// Where a server keeps its state. The agent socket is inside it, so one folder has one server.
export interface Paths {
  stateDir: string;
  socketPath: string;
}

export type Config = Paths & Settings;

export function pathsFrom(env: Record<string, string | undefined>): Paths {
  const stateHome = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  const stateDir = join(stateHome, "nitpick");
  return { stateDir, socketPath: join(stateDir, "agent.sock") };
}

// The settings a server starts with when the command gave none of them.
export function defaultsFor(requested: Requested): Settings {
  const implicit = requested.implicit === true;
  const port = requested.port ?? (implicit ? { from: DEFAULT_PORT, to: 65535 } : DEFAULT_PORT);
  return {
    port: typeof port === "number" ? port : 0,
    portRange: typeof port === "object" ? port : undefined,
    publicUrl: requested.publicUrl,
    tailscale: requested.tailscale ?? false,
    implicit,
  };
}

// The command-line flags that start a server with these settings, for a link or an error message.
export function flagsOf(settings: {
  port: number;
  publicUrl?: string;
  tailscale: boolean;
}): string {
  const parts = [`--port ${settings.port}`];
  if (settings.publicUrl) parts.push(`--public-url ${settings.publicUrl}`);
  if (settings.tailscale) parts.push("--tailscale");
  return parts.join(" ");
}

// A port number, a range of them such as 8787-8800 (lower first, both ends included), or auto.
export function parsePortSpec(value: string): PortSpec {
  if (value === "auto") return value;
  const match = /^(\d+)(?:-(\d+))?$/.exec(value);
  const from = Number(match?.[1]);
  const to = match?.[2] === undefined ? from : Number(match[2]);
  if (!match || !validPort(from) || !validPort(to) || from > to) {
    throw new Error(
      "--port must be a port number from 1 to 65535, a range such as 8787-8800, or auto",
    );
  }
  return match[2] === undefined ? from : { from, to };
}

function validPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

// The address that links use: a full origin such as https://box.example.test or
// http://box.local:8787. It is used as given, so the proxy or tailscale must serve that address.
export function publicUrlOf(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`--public-url must be a full address such as https://box.example.test`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`--public-url must start with https:// or http://, not ${value}`);
  }
  if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
    throw new Error("--public-url must be the origin only, such as https://box.example.test");
  }
  return url.origin;
}

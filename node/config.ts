// Where the server keeps its files, and the settings it runs with. Settings come only from command
// flags; nothing is saved between runs and no environment variable changes them.
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_PORT = 8787;

// What a server listens on and how its links name it.
export interface Settings {
  port: number; // loopback port of the page server; 0 picks a free one
  publicUrl: string | undefined; // the address links use, as given; the Host check accepts its host
  tailscale: boolean; // the server runs `tailscale serve` for itself, on this computer's tailnet name
}

// The settings a command asked for. An omitted flag is undefined, and it accepts whatever runs.
// timeoutMs is not a setting: a running server is never refused for it, and it only ever lengthens.
export interface Requested {
  port?: number | "auto";
  publicUrl?: string;
  tailscale?: boolean;
  timeoutMs?: number;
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
  return {
    port:
      requested.port === undefined ? DEFAULT_PORT : requested.port === "auto" ? 0 : requested.port,
    publicUrl: requested.publicUrl,
    tailscale: requested.tailscale ?? false,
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

export function parsePort(value: string): number {
  const port = Number(value);
  if (!/^\d+$/.test(value) || port < 1 || port > 65535) {
    throw new Error("--port must be a port number from 1 to 65535, or auto");
  }
  return port;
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

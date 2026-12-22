// Settings come from environment variables. Every value has a default.
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_PORT = 8787;

export interface Config {
  port: number; // loopback port for the page server; 0 picks a free one
  // Origin that browsers use, e.g. https://example.test. Unset means loopback.
  publicUrl: string | undefined;
  stateDir: string; // sessions and page revisions
  socketPath: string; // private Unix socket used by the nitpick command
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const stateHome = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  const stateDir = env.NITPICK_STATE_DIR || join(stateHome, "nitpick");
  const socketPath = env.NITPICK_SOCKET || defaultSocketPath(env.XDG_RUNTIME_DIR, stateDir);
  return {
    port: parsePort(env.NITPICK_PORT),
    publicUrl: env.NITPICK_PUBLIC_URL ? originOf(env.NITPICK_PUBLIC_URL) : undefined,
    stateDir,
    socketPath,
  };
}

// $XDG_RUNTIME_DIR is private to the user. The state folder is the fallback.
function defaultSocketPath(runtimeDir: string | undefined, stateDir: string): string {
  return runtimeDir
    ? join(runtimeDir, "nitpick", "agent.sock")
    : join(stateDir, "agent.sock");
}

function parsePort(value: string | undefined): number {
  if (value === undefined || value === "") return DEFAULT_PORT;
  const port = Number(value);
  if (!/^\d+$/.test(value) || port > 65535) {
    throw new Error("NITPICK_PORT must be a port number from 0 to 65535");
  }
  return port;
}

// The public address must be an origin only, because pages live at the root of it.
export function originOf(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("NITPICK_PUBLIC_URL must start with http:// or https://");
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new Error("NITPICK_PUBLIC_URL must be the origin only, with no path");
  }
  return url.origin;
}

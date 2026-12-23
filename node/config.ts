// Where the server keeps its files, and the settings it runs with. Settings come only from command
// flags; nothing is saved between runs and no environment variable changes them.
import { homedir } from "node:os";
import { join } from "node:path";

export const DEFAULT_PORT = 8787;

// What a server listens on and how its links name it.
export interface Settings {
  port: number; // loopback port of the page server; 0 picks a free one
  host: string | undefined; // name used in links and accepted by Host and Origin checks
  tailscale: boolean; // the server runs `tailscale serve` for itself, on this computer's tailnet name
}

// The settings a command asked for. An omitted flag is undefined, and it accepts whatever runs.
export interface Requested {
  port?: number | "auto";
  host?: string;
  tailscale?: boolean;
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
    host: requested.host,
    tailscale: requested.tailscale ?? false,
  };
}

// The command-line flags that start a server with these settings, for a link or an error message.
export function flagsOf(settings: { port: number; host?: string; tailscale: boolean }): string {
  const parts = [`--port ${settings.port}`];
  if (settings.host) parts.push(`--host ${settings.host}`);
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

// A host name only: letters, digits, dots and dashes. No scheme, port or path.
const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/;

// A name, or an address used as given: https://box.example.test or https://box.example.test:8443.
export function hostOf(value: string): string {
  if (/^https?:\/\//i.test(value)) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new Error(`--host ${value} is not a valid address`);
    }
    if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
      throw new Error(
        "--host as an address must be the origin only, such as https://box.example.test",
      );
    }
    return url.origin;
  }
  const host = value.toLowerCase();
  if (!HOST.test(host)) {
    throw new Error(
      `--host must be a host name such as box.example.test, or an address such as https://box.example.test`,
    );
  }
  return host;
}

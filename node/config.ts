// Settings come from three places, in this order: environment variables, the setup file written
// by `nitpick setup`, and the defaults.
import { readFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_PORT = 8787;

export interface Config {
  port: number; // loopback port for the page server; 0 picks a free one
  // Origin that browsers use, e.g. https://example.test. Unset means loopback.
  publicUrl: string | undefined;
  stateDir: string; // sessions and page revisions
  socketPath: string; // private Unix socket used by the nitpick command
}

// What `nitpick setup` saves. Each field is optional.
export interface Settings {
  publicUrl?: string;
  port?: number;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const stateHome = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  const stateDir = env.NITPICK_STATE_DIR || join(stateHome, "nitpick");
  const socketPath = env.NITPICK_SOCKET || defaultSocketPath(env.XDG_RUNTIME_DIR, stateDir);
  const saved = readSettings(configFilePath(env));
  return {
    port: env.NITPICK_PORT
      ? parsePort(env.NITPICK_PORT, "NITPICK_PORT")
      : (saved.port ?? DEFAULT_PORT),
    publicUrl: env.NITPICK_PUBLIC_URL ? originOf(env.NITPICK_PUBLIC_URL) : saved.publicUrl,
    stateDir,
    socketPath,
  };
}

// The setup file. NITPICK_CONFIG names another file; the default is in the XDG config folder.
export function configFilePath(env: Record<string, string | undefined>): string {
  if (env.NITPICK_CONFIG) return env.NITPICK_CONFIG;
  const configHome = env.XDG_CONFIG_HOME || join(homedir(), ".config");
  return join(configHome, "nitpick", "config.json");
}

// A missing file means no saved settings. A broken file is an error, so it is never ignored.
export function readSettings(path: string): Settings {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return {};
    throw new Error(`cannot read ${path}`);
  }
  try {
    return parseSettings(JSON.parse(text));
  } catch (err) {
    throw new Error(`${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function writeSettings(path: string, settings: Settings): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
}

function parseSettings(value: unknown): Settings {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("the settings must be a JSON object");
  }
  const { publicUrl, port } = value as Record<string, unknown>;
  const settings: Settings = {};
  if (publicUrl !== undefined && publicUrl !== null && publicUrl !== "") {
    if (typeof publicUrl !== "string") throw new Error("publicUrl must be text");
    settings.publicUrl = originOf(publicUrl);
  }
  if (port !== undefined && port !== null) settings.port = parsePort(String(port), "port");
  return settings;
}

// $XDG_RUNTIME_DIR is private to the user. The state folder is the fallback.
function defaultSocketPath(runtimeDir: string | undefined, stateDir: string): string {
  return runtimeDir ? join(runtimeDir, "nitpick", "agent.sock") : join(stateDir, "agent.sock");
}

export function parsePort(value: string, name: string): number {
  const port = Number(value);
  if (!/^\d+$/.test(value) || port > 65535) {
    throw new Error(`${name} must be a port number from 0 to 65535`);
  }
  return port;
}

// The public address must be an origin only, because pages live at the root of it.
export function originOf(value: string): string {
  const url = new URL(value);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("the public address must start with http:// or https://");
  }
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new Error("the public address must be the origin only, with no path");
  }
  return url.origin;
}

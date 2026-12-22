// `nitpick setup`: saves the address that other devices use to view pages, and the port, in the
// setup file. After that no environment variables are needed. Environment variables still win.
import { execFile, spawn } from "node:child_process";
import { createInterface, type Interface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import {
  configFilePath,
  DEFAULT_PORT,
  loadConfig,
  originOf,
  parsePort,
  readSettings,
  writeSettings,
  type Settings,
} from "./config.js";
import { probe } from "./launch.js";

export interface SetupOptions {
  url?: string; // save this address without asking
  clearUrl: boolean; // forget the address: pages are for this computer only
  port?: string; // save this port without asking
}

export async function setup(env: Record<string, string | undefined>, options: SetupOptions) {
  if (options.url !== undefined && options.clearUrl) {
    throw new Error("use either --url or --clear-url, not both");
  }
  const path = configFilePath(env);
  const saved = readSettings(path);
  const config = loadConfig(env);
  const settings: Settings = { port: saved.port ?? DEFAULT_PORT, publicUrl: saved.publicUrl };
  const asked = options.url === undefined && !options.clearUrl && options.port === undefined;
  let rl: Interface | undefined;

  if (asked) {
    if (!stdin.isTTY) {
      throw new Error(
        "nitpick setup asks in a terminal. Without one, pass --url <https://...>, " +
          "--clear-url or --port <number>.",
      );
    }
    rl = createInterface({ input: stdin, output: stdout });
    const tailnet = await tailscaleName();
    settings.publicUrl = await askAddress(rl, saved.publicUrl, tailnet);
    settings.port = await askPort(rl, settings.port ?? DEFAULT_PORT);
  } else {
    if (options.clearUrl) settings.publicUrl = undefined;
    if (options.url !== undefined) settings.publicUrl = originOf(options.url);
    if (options.port !== undefined) settings.port = portOf(options.port);
  }

  try {
    await writeSettings(path, settings);
    console.log(`Saved to ${path}:`);
    console.log(`  address: ${settings.publicUrl ?? "none (this computer only)"}`);
    console.log(`  port: ${settings.port}`);
    for (const name of ["NITPICK_PUBLIC_URL", "NITPICK_PORT"]) {
      if (env[name]) console.log(`Note: ${name} is set here, so it overrides the saved value.`);
    }
    const running = await probe(config.socketPath).catch(() => undefined);
    if (running) {
      console.log("A nitpick server is running with the old settings. Run `nitpick stop`;");
      console.log("the next command starts it again with the new ones.");
    }
    if (rl) await offerTailscale(rl, settings);
    else if (settings.publicUrl) await tailscaleHint(settings);
  } finally {
    rl?.close();
  }
}

// Asks for the address. Enter keeps the current one. "tailscale" uses this computer's tailnet name.
async function askAddress(
  rl: Interface,
  current: string | undefined,
  tailnet: string | undefined,
): Promise<string | undefined> {
  console.log("");
  console.log("Other devices, such as a phone, need an address that reaches this computer.");
  if (tailnet)
    console.log(`Tailscale is available. Its address for this computer: https://${tailnet}`);
  const shown = current ?? "none (this computer only)";
  const answer = (await rl.question(`Address [${shown}] (or "none"): `)).trim();
  if (answer === "") return current;
  if (answer === "none") return undefined;
  if (answer === "tailscale" && tailnet) return `https://${tailnet}`;
  return originOf(answer);
}

async function askPort(rl: Interface, current: number): Promise<number> {
  const answer = (await rl.question(`Port for the page server [${current}]: `)).trim();
  return answer === "" ? current : portOf(answer);
}

// Offers `tailscale serve` for an address that is this computer's tailnet name. It runs only after
// a yes, and the command is shown first.
async function offerTailscale(rl: Interface, settings: Settings): Promise<void> {
  const tailnet = await tailscaleName();
  if (!tailnet || !settings.publicUrl || new URL(settings.publicUrl).hostname !== tailnet) return;
  const args = serveArgs(settings.port ?? DEFAULT_PORT);
  console.log("");
  console.log("Tailscale can make the page server reachable at that address. The command is:");
  console.log(`  tailscale ${args.join(" ")}`);
  const answer = (await rl.question("Run it now? [y/N] ")).trim().toLowerCase();
  if (answer !== "y" && answer !== "yes") {
    console.log("Not run. Run the command yourself when you are ready.");
    return;
  }
  const code = await new Promise<number>((resolve) => {
    const child = spawn("tailscale", args, { stdio: "inherit" });
    child.once("error", () => resolve(1));
    child.once("exit", (exitCode) => resolve(exitCode ?? 1));
  });
  if (code === 0) console.log("Tailscale serve is set up.");
  else console.log(`The command failed (exit ${code}). Fix the problem, then run it yourself.`);
}

// Without a terminal, only shows the command when the address is this computer's tailnet name.
async function tailscaleHint(settings: Settings): Promise<void> {
  const tailnet = await tailscaleName();
  if (!tailnet || !settings.publicUrl || new URL(settings.publicUrl).hostname !== tailnet) return;
  console.log(
    `To reach it over Tailscale, run: tailscale ${serveArgs(settings.port ?? DEFAULT_PORT).join(" ")}`,
  );
}

function serveArgs(port: number): string[] {
  return ["serve", "--bg", `http://127.0.0.1:${port}`];
}

// The name of this computer on the tailnet, from `tailscale status --json`. Undefined when
// Tailscale is not installed or not running. The command only reads its status.
function tailscaleName(): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile("tailscale", ["status", "--json"], { timeout: 5000 }, (err, out) => {
      if (err) return resolve(undefined);
      try {
        const name = (JSON.parse(out) as { Self?: { DNSName?: unknown } }).Self?.DNSName;
        resolve(typeof name === "string" && name !== "" ? name.replace(/\.$/, "") : undefined);
      } catch {
        resolve(undefined);
      }
    });
  });
}

// A port the page server can listen on for `tailscale serve`, so 0 (a random port) is refused.
function portOf(value: string): number {
  const port = parsePort(value, "--port");
  if (port === 0) throw new Error("--port must be a port number from 1 to 65535");
  return port;
}

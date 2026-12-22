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
  type Config,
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
    // The settings the server will really use, with any environment variables applied.
    const effective = loadConfig(env);
    console.log(`Saved to ${path}:`);
    console.log(`  address: ${settings.publicUrl ?? "none (this computer only)"}`);
    console.log(`  port: ${settings.port}`);
    for (const name of ["NITPICK_PUBLIC_URL", "NITPICK_PORT"]) {
      if (env[name]) console.log(`Note: ${name} is set here, so it overrides the saved value.`);
    }
    const running = await probe(effective.socketPath).catch(() => undefined);
    if (running) {
      console.log("A nitpick server is running with the old settings. Run `nitpick stop`;");
      console.log("the next command starts it again with the new ones.");
    }
    await tailscaleStep(effective, rl);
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

// What Tailscale should do for the saved address, if anything.
export type TailscalePlan =
  | { kind: "off" } // the address is not this computer's tailnet name, or there is none
  | { kind: "set"; address: string } // Tailscale already forwards this address to this server
  | { kind: "ready"; address: string; args: string[] } // nothing there yet; this command adds it
  | { kind: "taken"; message: string } // another mapping uses the address; left alone
  | { kind: "unknown"; message: string }; // the state could not be read; left alone

// Reads `tailscale serve status --json` and plans one mapping. It never changes anything itself.
export async function planTailscale(config: Config): Promise<TailscalePlan> {
  if (!config.publicUrl) return { kind: "off" };
  const url = new URL(config.publicUrl);
  const tailnet = await tailscaleName();
  if (!tailnet || url.hostname !== tailnet) return { kind: "off" };

  const address = config.publicUrl;
  if (config.port === 0) {
    return {
      kind: "unknown",
      message:
        "The page server uses a random port (0), so Tailscale cannot forward to it. " +
        "Set a fixed port with: nitpick setup --port <number>",
    };
  }
  const https = url.protocol === "https:";
  const port = Number(url.port || (https ? 443 : 80));
  const target = `http://127.0.0.1:${config.port}`;

  let status: ServeStatus;
  try {
    status = (await tailscaleJson(["serve", "status", "--json"])) as ServeStatus;
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return { kind: "unknown", message: `Could not read tailscale serve status: ${why}` };
  }
  const web = status.Web?.[`${tailnet}:${port}`];
  if (web) {
    const proxy = web.Handlers?.["/"]?.Proxy;
    if (proxy === target) return { kind: "set", address };
    return {
      kind: "taken",
      message:
        `Tailscale already serves ${address} for ${proxy ?? "something else"}. ` +
        "Not replacing it. Look at it with: tailscale serve status",
    };
  }
  if (status.TCP?.[String(port)]) {
    return {
      kind: "taken",
      message: `Tailscale already has a TCP service on port ${port}. Not replacing it.`,
    };
  }
  const flag = https ? "--https" : "--http";
  return { kind: "ready", address, args: ["serve", "--bg", `${flag}=${port}`, target] };
}

// Shows the plan. With a terminal it asks before it runs `tailscale serve`.
async function tailscaleStep(config: Config, rl: Interface | undefined): Promise<void> {
  const plan = await planTailscale(config);
  if (plan.kind === "off") return;
  console.log("");
  if (plan.kind === "set") {
    console.log(`Tailscale already serves ${plan.address} with this server. Nothing to do.`);
    return;
  }
  if (plan.kind === "taken" || plan.kind === "unknown") {
    console.log(plan.message);
    console.log("Tailscale was not changed.");
    return;
  }
  console.log(`Tailscale can serve this server at ${plan.address}. The command is:`);
  console.log(`  tailscale ${plan.args.join(" ")}`);
  if (!rl) {
    console.log("Not run. Run it yourself when you are ready.");
    return;
  }
  const answer = (await rl.question("Run it now? [y/N] ")).trim().toLowerCase();
  if (answer !== "y" && answer !== "yes") {
    console.log("Not run. Run it yourself when you are ready.");
    return;
  }
  const code = await new Promise<number>((resolve) => {
    const child = spawn("tailscale", plan.args, { stdio: "inherit" });
    child.once("error", () => resolve(1));
    child.once("exit", (exitCode) => resolve(exitCode ?? 1));
  });
  if (code === 0) console.log("Tailscale serve is set up.");
  else console.log(`The command failed (exit ${code}). Fix the problem, then run it yourself.`);
}

interface ServeStatus {
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  TCP?: Record<string, unknown>;
}

// The name of this computer on the tailnet, from `tailscale status --json`. Undefined when
// Tailscale is not installed or not running. The command only reads its status.
function tailscaleName(): Promise<string | undefined> {
  return tailscaleJson(["status", "--json"]).then(
    (value) => {
      const name = (value as { Self?: { DNSName?: unknown } }).Self?.DNSName;
      return typeof name === "string" && name !== "" ? name.replace(/\.$/, "") : undefined;
    },
    () => undefined,
  );
}

function tailscaleJson(args: string[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile("tailscale", args, { timeout: 5000 }, (err, out) => {
      if (err) return reject(err);
      try {
        resolve(JSON.parse(out) as unknown);
      } catch {
        reject(new Error("the output was not JSON"));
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

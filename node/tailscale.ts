// Reads the tailscale command: this computer's tailnet name, and what is already served on the
// HTTPS port. It never changes serve settings. The server runs `tailscale serve` itself.
import { execFile } from "node:child_process";

export const TAILSCALE_PORT = 443; // the HTTPS port on the tailnet that the server uses

interface ServeStatus {
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  TCP?: Record<string, unknown>;
}

// The name of this computer on the tailnet, without the trailing dot. Throws with the reason when
// tailscale is missing, not running or not logged in.
export async function tailnetName(): Promise<string> {
  let value: unknown;
  try {
    value = await tailscaleJson(["status", "--json"]);
  } catch (err) {
    throw new Error(`--tailscale needs tailscale running on this computer: ${reason(err)}`);
  }
  const name = (value as { Self?: { DNSName?: unknown } }).Self?.DNSName;
  if (typeof name !== "string" || name === "") {
    throw new Error(
      "--tailscale needs this computer to have a tailnet name. Check tailscale status.",
    );
  }
  return name.replace(/\.$/, "");
}

// What already uses the HTTPS port of this name, as text. Undefined when nothing does.
export async function servedElsewhere(name: string): Promise<string | undefined> {
  let status: ServeStatus;
  try {
    status = (await tailscaleJson(["serve", "status", "--json"])) as ServeStatus;
  } catch (err) {
    throw new Error(`cannot read tailscale serve status, so nothing was changed: ${reason(err)}`);
  }
  const web = status.Web?.[`${name}:${TAILSCALE_PORT}`];
  if (web) return web.Handlers?.["/"]?.Proxy ?? "something else";
  if (status.TCP?.[String(TAILSCALE_PORT)]) return "a TCP service";
  return undefined;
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

function reason(err: unknown): string {
  return err instanceof Error ? (err.message.split("\n")[0] ?? "unknown error") : String(err);
}

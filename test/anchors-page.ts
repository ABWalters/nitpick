// The anchors code, bundled once and loaded into a page, so tests call it the way a host script would.
import { fileURLToPath } from "node:url";
import { chromium, type Browser } from "playwright-core";
import { build } from "vite";

declare global {
  interface Window {
    Anchors?: typeof import("../anchors/index.js");
  }
}

// Bundles the anchors entry into one script that sets window.Anchors. Nothing is written to disk.
export async function anchorsScript(): Promise<string> {
  const outputs = (await build({
    configFile: false,
    logLevel: "warn",
    build: {
      write: false,
      minify: false,
      lib: {
        entry: fileURLToPath(new URL("../../anchors/index.ts", import.meta.url)),
        formats: ["iife"],
        name: "Anchors",
        fileName: () => "anchors.js",
      },
    },
  })) as unknown as { output: { code: string }[] }[];
  const [chunk] = outputs[0]?.output ?? [];
  if (!chunk) throw new Error("the anchors bundle is empty");
  return chunk.code;
}

export function launch(): Promise<Browser> {
  return chromium.launch({ executablePath: process.env.NITPICK_CHROMIUM || undefined });
}

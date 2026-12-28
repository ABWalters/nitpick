// Checks the package the way a bundler-based host uses it. It packs this folder (or uses the
// tarball named by TARBALL), installs that tarball into a throwaway consumer, typechecks a file that
// imports both entries, bundles it, and fails if the bundle holds server, zod or Solid modules.
//
//   pnpm run smoke                  # packs, then checks
//   TARBALL=x.tgz node scripts/smoke-packed.mjs   # checks the given tarball (used by CI)
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "vite";

const root = resolve(import.meta.dirname, "..");
const work = mkdtempSync(join(process.env.RUNNER_TEMP ?? tmpdir(), "nitpick-smoke-"));
const consumer = join(work, "consumer");
mkdirSync(join(consumer, "src"), { recursive: true });

let tarball = process.env.TARBALL;
if (!tarball) {
  const packDir = join(work, "pack");
  mkdirSync(packDir);
  execFileSync("pnpm", ["pack", "--pack-destination", packDir], { cwd: root, stdio: "inherit" });
  const found = readdirSync(packDir).filter((name) => name.endsWith(".tgz"));
  if (found.length !== 1) throw new Error(`expected one tarball, found ${found.length}`);
  tarball = join(packDir, found[0]);
}
tarball = resolve(tarball);

writeFileSync(
  join(consumer, "package.json"),
  JSON.stringify({ name: "smoke-consumer", private: true, type: "module" }),
);
// The server entry's types refer to Node's, so the consumer installs them too.
execFileSync(
  "npm",
  ["install", "--no-audit", "--no-fund", "--ignore-scripts", tarball, "@types/node@^24"],
  {
    cwd: consumer,
    stdio: "inherit",
  },
);

// A host that changes both defaults, so the options are exercised through the published types.
const entry = join(consumer, "src", "main.ts");
writeFileSync(
  entry,
  `import { captureElement, captureText, contextOf, resolveElement, resolveText } from "@abwalters/nitpick/anchors";
import { describeAnchor, formatComments, MAX_BODY_CHARS } from "@abwalters/nitpick/core";
import type { Anchor, Comment, Kind, Ref } from "@abwalters/nitpick/core";
import type { AnchorOptions as Options } from "@abwalters/nitpick/anchors";
// Type-only, so the bundle keeps no server code: the server entry is checked by its types.
import type { startNitpick, Feedback, NitpickServer as Server, Page } from "@abwalters/nitpick/server";
import type { Nitpick, Report, Snapshot } from "@abwalters/nitpick/browser";

const options: Options = { authoredAttribute: "data-smoke-id", excluded: ".smoke-ui" };
const kind: Kind = "note";
const anchor: Anchor = { type: "page" };
const comments: Comment[] = [{ kind, anchor, body: "Smoke test" }];

export const api = {
  text: formatComments(comments),
  describe: describeAnchor(anchor),
  limit: MAX_BODY_CHARS,
  capture: (element: Element, root: Element): Ref => captureElement(element, root, options),
  resolve: (ref: Ref, root: Element) => resolveElement(ref, root, options),
  quote: (range: Range, root: Element) => captureText(range, root, options),
  find: (quote: Parameters<typeof resolveText>[0], root: Element) => resolveText(quote, root, options),
  heading: (node: Node, root: Element) => contextOf(node, root, options),
};

export type StartNitpick = typeof startNitpick;
export type ServerOf = Server;
// The embedded API as a plain ES2022 host sees it: the disposable type comes from the .d.ts itself.
export const embedded = {
  start: null as unknown as StartNitpick, // typed only: the bundle must not load the server
  publish: async (nitpick: Server, html: string): Promise<Feedback> => {
    const page: Page = await nitpick.publish("survey", html);
    return page.waitForFeedback();
  },
  disposable: (nitpick: Server): AsyncDisposable => nitpick,
};
export const page = {
  send: (api: Nitpick, report: Report): Promise<unknown> => api.send({ report }),
  waiting: (snapshot: Snapshot): boolean => snapshot.agentWaiting,
};
`,
);
writeFileSync(
  join(consumer, "tsconfig.json"),
  JSON.stringify({
    compilerOptions: {
      target: "ES2022",
      module: "ESNext",
      moduleResolution: "bundler",
      lib: ["ES2022", "DOM"],
      types: [],
      strict: true,
      noEmit: true,
      skipLibCheck: false,
    },
    include: ["src"],
  }),
);

// Typecheck against the published .d.ts files, with their own checks on.
execFileSync(join(root, "node_modules", ".bin", "tsc"), ["-p", join(consumer, "tsconfig.json")], {
  cwd: consumer,
  stdio: "inherit",
});
console.log("smoke: types of both entries check");

// Bundle with the same bundler the host would use (vite, from this package's devDependencies).
const output = await build({
  configFile: false,
  root: consumer,
  logLevel: "warn",
  build: {
    write: false,
    minify: false,
    lib: { entry, formats: ["es"], fileName: "main" },
  },
});
const chunks = (Array.isArray(output) ? output : [output]).flatMap((result) =>
  "output" in result ? result.output : [],
);
const bundle = chunks.find((chunk) => chunk.type === "chunk");
if (!bundle || bundle.type !== "chunk") throw new Error("smoke: no bundle was produced");

const installed = join(consumer, "node_modules", "@abwalters", "nitpick");
if (!existsSync(join(installed, "THIRD_PARTY_NOTICES.md"))) {
  throw new Error("smoke: the package does not ship THIRD_PARTY_NOTICES.md");
}

const moduleIds = Object.keys(bundle.modules);
const forbidden = [
  /\/zod\//,
  /\/solid-js\//,
  /\/modern-screenshot\//,
  /\/dist\/node\//,
  /\/dist\/browser\//,
];
for (const id of moduleIds) {
  for (const pattern of forbidden) {
    if (pattern.test(id)) throw new Error(`smoke: the bundle pulled in ${id}`);
  }
}
if (!bundle.code.includes("data-smoke-id")) throw new Error("smoke: the anchor options were lost");
console.log(`smoke: bundle has ${moduleIds.length} modules, none from the server, zod or Solid`);

// Builds the notes demo. The demo imports the package only through its public entries, "core" and
// "anchors". The aliases point those two names at the entries' source, so no prior build is needed.
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const from = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  root: from("."),
  resolve: {
    alias: [
      { find: /^@abwalters\/nitpick\/core$/, replacement: from("../../core/index.ts") },
      { find: /^@abwalters\/nitpick\/anchors$/, replacement: from("../../anchors/index.ts") },
    ],
  },
  build: {
    target: "es2022",
    outDir: from("dist"),
    emptyOutDir: true,
  },
});

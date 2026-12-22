// Bundles the browser code into dist/browser/nitpick.js: one ES module with no imports at run time.
// Solid and zod-free browser code are included; the server serves the file as /nitpick.js.
import { defineConfig } from "vite";
import solid from "vite-plugin-solid";

export default defineConfig({
  plugins: [solid()],
  build: {
    target: "es2022",
    outDir: "dist/browser",
    emptyOutDir: false,
    minify: true,
    lib: {
      entry: "browser/nitpick.ts",
      formats: ["es"],
      fileName: () => "nitpick.js",
    },
  },
});

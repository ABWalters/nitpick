// Element targets in a real browser: the keyboard's list of pickable parts, and heading paths
// inside a same-origin iframe. The anchors code is bundled once and loaded into the page, so the
// test calls it the way a host script would.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { build } from "vite";

declare global {
  interface Window {
    Anchors?: typeof import("../anchors/index.js");
  }
}

const PAGE = `<!doctype html><html><body>
<main id="page">
  <h1>Top</h1>
  <section>
    <h2>Sub</h2>
    <p id="body">Body text</p>
    <button id="save"><span id="label">Save</span></button>
    <nitpick-ui><button id="toolbar">Toolbar</button></nitpick-ui>
    <div data-nitpick-exclude><button id="own">Own control</button></div>
    <p id="hidden" hidden>Hidden text</p>
    <details id="more"><summary id="summary">More</summary><p id="closed">Closed text</p></details>
    <div role="button" id="outer">Outer <button id="inner">Inner</button> tail</div>
  </section>
</main>
</body></html>`;

// A same-origin iframe whose heading path must still reach the picked paragraph.
const FRAMED = `<!doctype html><html><body>
<iframe id="frame" srcdoc="<main id='page'><h1>Top</h1><section><h2>Sub</h2><p id='body'>Body</p><button id='save'>Save</button></section></main>"></iframe>
</body></html>`;

// Bundles the anchors entry into one script that sets window.Anchors. Nothing is written to disk.
async function anchorsScript(): Promise<string> {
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

describe("listTargets and framed headings", () => {
  let browser: Browser;
  let script: string;

  before(async () => {
    script = await anchorsScript();
    browser = await chromium.launch({ executablePath: process.env.NITPICK_CHROMIUM || undefined });
  });

  after(async () => {
    await browser?.close();
  });

  async function withPage(html: string, run: (page: Page) => Promise<void>): Promise<void> {
    const page = await browser.newPage();
    try {
      await page.setContent(html);
      await page.addScriptTag({ content: script });
      await run(page);
    } finally {
      await page.close();
    }
  }

  // The ids of the listed elements, in order; a part without an id is named by its tag.
  const idsFor = (page: Page, mode?: "exact" | "interactive") =>
    page.evaluate((target) => {
      const root = document.getElementById("page");
      if (!root) throw new Error("no page");
      const options = target ? { target } : {};
      return window.Anchors!.listTargets(root, options).map((el) => el.id || el.localName);
    }, mode);

  test("lists visible, pickable parts in document order, with the page first", () =>
    withPage(PAGE, async (page) => {
      assert.deepEqual(await idsFor(page), [
        "page",
        "h1",
        "section",
        "h2",
        "body",
        "save",
        "more",
        "summary",
        "outer",
        "inner",
      ]);
    }));

  test("exact mode keeps the element under the pointer, not its control", () =>
    withPage(PAGE, async (page) => {
      const ids = await idsFor(page, "exact");
      assert.ok(ids.includes("label"), "the span inside the button is listed");
      assert.ok(ids.indexOf("label") > ids.indexOf("save"));
      assert.ok(!ids.includes("toolbar") && !ids.includes("own") && !ids.includes("closed"));
    }));

  // Each listed part, picked directly, must name itself; none may throw.
  test("every listed part is what captureTarget names for it, in both modes", () =>
    withPage(PAGE, async (page) => {
      for (const target of ["interactive", "exact"] as const) {
        const unnamed = await page.evaluate((mode) => {
          const root = document.getElementById("page")!;
          const options = { target: mode };
          return window.Anchors!.listTargets(root, options).filter((el) => {
            try {
              return window.Anchors!.captureTarget(el, root, options).element !== el;
            } catch {
              return true;
            }
          }).length;
        }, target);
        assert.equal(unnamed, 0, `mode ${target}`);
      }
    }));

  test("a same-origin iframe keeps its heading path, and its parts are listed", () =>
    withPage(FRAMED, async (page) => {
      const result = await page.evaluate(() => {
        const frame = document.getElementById("frame") as HTMLIFrameElement;
        const root = frame.contentDocument!.getElementById("page")!;
        const paragraph = root.querySelector("#body")!;
        return {
          context: window.Anchors!.captureTarget(paragraph, root).ref.context,
          listed: window.Anchors!.listTargets(root).map((el) => el.id || el.localName),
        };
      });
      assert.equal(result.context, "Top › Sub");
      assert.deepEqual(result.listed, ["page", "h1", "section", "h2", "body", "save"]);
    }));
});

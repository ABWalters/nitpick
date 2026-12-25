// What a pick names, in a real browser: graphics count as one thing, grid cells are controls,
// labels read as they are laid out, and an authored name too long to store is refused.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { anchorsScript, launch } from "./anchors-page.js";

const GRAPHICS = `<!doctype html><html><body>
<main id="page">
  <p>Status <svg id="icon" width="20" height="20"><circle id="dot" cx="5" cy="5" r="4"></circle><path id="tick" d="M1 1"></path></svg></p>
  <svg id="chart" role="img" aria-label="Sales" width="20" height="20"><g id="bar"><rect id="rect" width="5" height="5"></rect></g></svg>
  <button id="save"><svg id="save-icon" width="10" height="10"><circle id="save-dot" cx="5" cy="5" r="3"></circle></svg> Save</button>
  <svg id="linked" width="20" height="20"><a id="link" href="#x"><circle id="linked-dot" cx="5" cy="5" r="3"></circle></a></svg>
  <svg id="grouped" width="20" height="20"><g id="grp" data-nitpick-id="grp"><circle id="grp-dot" cx="5" cy="5" r="2"></circle></g></svg>
</main>
</body></html>`;

const GRID = `<!doctype html><html><body>
<div id="page" role="grid">
  <div role="row"><div id="cell-a" role="gridcell" tabindex="-1"><span id="text-a">Cell A</span></div>
  <div id="cell-b" role="gridcell" tabindex="-1"><span id="text-b">Cell B</span></div></div>
</div>
</body></html>`;

const LABELS = `<!doctype html><html><head><style>.block { display: block; }</style></head><body>
<main id="page">
  <button id="split"><span>E</span>mail <span>now</span></button>
  <button id="break">Line<br>two</button>
  <button id="blocks"><span>One</span><span class="block">Two</span></button>
  <button id="marked">Mark <em>as</em> done</button>
</main>
</body></html>`;

const long = (length: number) => "x".repeat(length);
const AUTHORED = `<!doctype html><html><body>
<main id="page">
  <p id="too-long" data-nitpick-id="${long(2049)}">Long name</p>
  <p id="at-limit" data-nitpick-id="${long(2048)}">Limit name</p>
</main>
</body></html>`;

describe("what a pick names", () => {
  let browser: Browser;
  let script: string;

  before(async () => {
    script = await anchorsScript();
    browser = await launch();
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

  // The id of the element a pick on `id` would name, in the given mode.
  const namedBy = (page: Page, id: string, target: "interactive" | "exact" = "interactive") =>
    page.evaluate(
      ([name, mode]) => {
        const root = document.getElementById("page")!;
        const el = document.getElementById(name)!;
        return window.Anchors!.targetElementOf(el, root, { target: mode }).id;
      },
      [id, target] as const,
    );

  // A graphic is one thing: a pick on any shape in it names the outermost svg, img or role="img".
  test("a pick on a shape inside an svg names the whole graphic", () =>
    withPage(GRAPHICS, async (page) => {
      assert.equal(await namedBy(page, "dot"), "icon");
      assert.equal(await namedBy(page, "tick"), "icon");
      assert.equal(await namedBy(page, "rect"), "chart");
      const listed = await page.evaluate(() =>
        window.Anchors!.listTargets(document.getElementById("page")!).map((el) => el.id),
      );
      assert.ok(listed.includes("icon") && listed.includes("chart"));
      assert.ok(!listed.includes("dot") && !listed.includes("rect"));
    }));

  test("exact mode still picks inside a graphic", () =>
    withPage(GRAPHICS, async (page) => {
      assert.equal(await namedBy(page, "dot", "exact"), "dot");
    }));

  // The shapes inside a graphic yield to a control or an authored name inside or around them.
  test("a control or an authored name inside a graphic still wins", () =>
    withPage(GRAPHICS, async (page) => {
      assert.equal(await namedBy(page, "save-dot"), "save");
      assert.equal(await namedBy(page, "linked-dot"), "link");
      assert.equal(await namedBy(page, "grp-dot"), "grp");
    }));

  test("a grid cell with tabindex -1 is a control and is named as one", () =>
    withPage(GRID, async (page) => {
      assert.equal(await namedBy(page, "text-a"), "cell-a");
      assert.equal(await namedBy(page, "text-b"), "cell-b");
    }));

  test("text split by inline elements is joined as it is laid out", () =>
    withPage(LABELS, async (page) => {
      const labels = await page.evaluate(() => {
        const root = document.getElementById("page")!;
        return ["split", "break", "blocks", "marked"].map(
          (id) => window.Anchors!.captureTarget(document.getElementById(id)!, root).ref.label,
        );
      });
      assert.deepEqual(labels, ["Email now", "Line two", "One Two", "Mark as done"]);
    }));

  // A name over the locator limit (2048) cannot be stored, so capture refuses it; one at the limit
  // is accepted. Listing agrees with capture.
  test("an authored name longer than the locator limit is refused at capture", () =>
    withPage(AUTHORED, async (page) => {
      const result = await page.evaluate(() => {
        const root = document.getElementById("page")!;
        const attempt = (id: string) => {
          try {
            window.Anchors!.captureTarget(document.getElementById(id)!, root);
            return "ok";
          } catch (error) {
            return (error as Error).message;
          }
        };
        return {
          tooLong: attempt("too-long"),
          atLimit: attempt("at-limit"),
          listed: window.Anchors!.listTargets(root).map((el) => el.id),
        };
      });
      assert.match(result.tooLong, /too long/);
      assert.equal(result.atLimit, "ok");
      assert.deepEqual(result.listed, ["page", "at-limit"]);
    }));
});

// Labels keep words apart where a reader sees a gap: margin, padding, a flex gap, a spacer, or a
// hidden element that still takes up room. Touching text stays joined.
const GAPS = `<!doctype html><html><body>
<main id="page">
  <button id="margin"><span>For Priya</span><span style="margin-left: 6px">Ship</span></button>
  <button id="badge">11:40<span style="margin: 0 4px">ok</span>Got</button>
  <button id="spacer"><span>For Priya</span><span style="display: inline-block; width: 8px"></span>Ship</button>
  <button id="hidden">A<span style="visibility: hidden">|</span>B</button>
  <button id="flex"><span style="display: flex; gap: 6px"><span>Open</span><span>file</span></span></button>
  <button id="touch"><span>E</span>mail</button>
</main>
</body></html>`;

describe("labels and visual gaps", () => {
  let browser: Browser;
  let script: string;

  before(async () => {
    script = await anchorsScript();
    browser = await launch();
  });

  after(async () => {
    await browser?.close();
  });

  test("a visible gap separates words, and touching text stays joined", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(GAPS);
      await page.addScriptTag({ content: script });
      const labels = await page.evaluate(() => {
        const root = document.getElementById("page")!;
        return ["margin", "badge", "spacer", "hidden", "flex", "touch"].map(
          (id) => window.Anchors!.captureTarget(document.getElementById(id)!, root).ref.label,
        );
      });
      assert.deepEqual(labels, [
        "For Priya Ship",
        "11:40 ok Got",
        "For Priya Ship",
        "A B",
        "Open file",
        "Email",
      ]);
    } finally {
      await page.close();
    }
  });
});

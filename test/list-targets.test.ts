// Element targets in a real browser: the keyboard's list of pickable parts, and heading paths
// inside a same-origin iframe. The anchors code is bundled once and loaded into the page, so the
// test calls it the way a host script would.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { anchorsScript, launch } from "./anchors-page.js";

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

describe("listTargets and framed headings", () => {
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

describe("listing keeps content reachable and stays cheap", () => {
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

  const ids = (page: Page, candidates?: string) =>
    page.evaluate((selector) => {
      const root = document.getElementById("page")!;
      const options = selector ? { candidates: selector } : {};
      return window.Anchors!.listTargets(root, options).map((el) => el.id || el.localName);
    }, candidates);

  // A focusable scroll region (tabindex="0", no role) is a container: its content stays listed.
  test("a focusable container with no role does not swallow the content inside it", () =>
    withPage(
      `<main id="page"><div id="scroller" tabindex="0"><h2 id="h">Heading</h2>
       <p id="p">Paragraph</p><button id="b">Go</button></div></main>`,
      async (page) => {
        assert.deepEqual(await ids(page), ["page", "scroller", "h", "p", "b"]);
      },
    ));

  // A wrapper with display: contents has no box, so a reader cannot point at it; its content is listed.
  test("an authored wrapper with no box does not hide the content inside it", () =>
    withPage(
      `<main id="page"><div id="wrap" data-nitpick-id="wrap" style="display:contents">
       <h2 id="h">Heading</h2><p id="p">Paragraph</p></div></main>`,
      async (page) => {
        assert.deepEqual(await ids(page), ["page", "h", "p"]);
        assert.equal(
          await page.evaluate(() => {
            const root = document.getElementById("page")!;
            const p = document.getElementById("p")!;
            return window.Anchors!.targetElementOf(p, root).id;
          }),
          "p",
        );
      },
    ));

  test("candidates narrows the list, and a candidate inside a control names the control", () =>
    withPage(
      `<main id="page"><h1 id="t">Top</h1><section><h2 id="s">Sub</h2>
       <button id="b"><span id="x">Go</span></button><p id="q">Text</p></section></main>`,
      async (page) => {
        assert.deepEqual(await ids(page, "h1, h2"), ["t", "s"]);
        assert.deepEqual(await ids(page, "span"), ["b"]);
        assert.deepEqual(await ids(page, "section"), ["section"]);
      },
    ));

  // 500 sections, each with a heading, a row and a control: 2,501 listed parts on one page.
  test("listing a page of 500 headed rows is fast", () => {
    const rows = Array.from(
      { length: 500 },
      (_, i) =>
        `<section><h2>Heading ${i}</h2><div class="row"><p>Row ${i} text</p>` +
        `<button>Open ${i}</button></div></section>`,
    ).join("");
    return withPage(`<main id="page">${rows}</main>`, async (page) => {
      const timing = await page.evaluate(() => {
        const root = document.getElementById("page")!;
        const times: number[] = [];
        let count = 0;
        for (let run = 0; run < 3; run++) {
          const start = performance.now();
          count = window.Anchors!.listTargets(root).length;
          times.push(performance.now() - start);
        }
        return { count, best: Math.min(...times) };
      });
      assert.equal(timing.count, 2501);
      // The bound leaves room for slow machines; the old per-element naming took over a second.
      assert.ok(timing.best < 100, `one listing took ${timing.best.toFixed(1)} ms`);
    });
  });
});

describe("a control with no box does not hide its content", () => {
  let browser: Browser;
  let script: string;

  before(async () => {
    script = await anchorsScript();
    browser = await launch();
  });

  after(async () => {
    await browser?.close();
  });

  test("a display: contents element with role=button leaves its paragraph listed", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(
        `<main id="page"><div id="ctl" role="button" style="display: contents">` +
          `<p id="para">Paragraph text</p></div><button id="real">Go</button></main>`,
      );
      await page.addScriptTag({ content: script });
      const result = await page.evaluate(() => {
        const root = document.getElementById("page")!;
        return {
          listed: window.Anchors!.listTargets(root).map((el) => el.id || el.localName),
          named: window.Anchors!.targetElementOf(document.getElementById("para")!, root).id,
        };
      });
      assert.deepEqual(result.listed, ["page", "para", "real"]);
      assert.equal(result.named, "para");
    } finally {
      await page.close();
    }
  });
});

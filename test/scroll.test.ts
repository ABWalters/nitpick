// Highlights, pins and drawings on a page with sideways scrolling strips, as on a phone or tablet.
// The page scrolls inside a strip, not the window, so every overlay has to follow a nested scroller.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { after, before, describe, test } from "node:test";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "playwright-core";
import { startServer } from "../node/server.js";
import { cli, parseOpen, sandbox, type Sandbox } from "./support.js";

const phone = (n: number) => `<div class="phone" data-nitpick-id="phone-${n}">Mock ${n}</div>`;

const PAGE = `<!doctype html><html><head><title>Board</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;font:16px system-ui">
<h1 data-nitpick-id="title" style="margin:16px">Three flows</h1>
<section data-nitpick-id="flow" style="padding:0 16px">
<div id="strip" data-nitpick-id="strip" style="overflow-x:auto;white-space:nowrap;width:100%">
${[1, 2, 3, 4, 5, 6].map(phone).join("\n")}
</div></section>
<div style="height:1600px"></div>
<style>.phone{display:inline-block;vertical-align:top;width:220px;height:440px;margin-right:16px;
border:1px solid #888;border-radius:24px;background:#fff;white-space:normal}</style>
</body></html>`;

describe("overlays on sideways scrollers", () => {
  let browser: Browser;
  let server: Awaited<ReturnType<typeof startServer>>;
  let box: Sandbox;

  before(async () => {
    box = await sandbox();
    await writeFile(box.htmlFile, PAGE);
    server = await startServer(box.config);
    browser = await chromium.launch({ executablePath: process.env.NITPICK_CHROMIUM || undefined });
  });

  after(async () => {
    await browser?.close();
    await server?.close();
  });

  const ui = (page: Page, selector: string) => page.locator(`nitpick-ui ${selector}`);

  // A new session on the page (`html` by default), in a browser context of its own.
  async function withPage(
    run: (page: Page) => Promise<void>,
    options: BrowserContextOptions = {},
    html = PAGE,
  ): Promise<void> {
    await writeFile(box.htmlFile, html);
    const { token } = parseOpen((await cli(["open", box.htmlFile], box.env)).stdout);
    const context = await browser.newContext(options);
    try {
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${server.port}/s/${token}/`);
      await ui(page, ".pill").waitFor();
      await run(page);
    } finally {
      await context.close();
    }
  }

  // The rectangle of the mock under a point, as the reviewer sees it (its visible part).
  const mockAt = (page: Page, x: number, y: number) =>
    page.evaluate(
      ({ x: px, y: py }) => {
        const hit = document.elementFromPoint(px, py);
        const element = hit?.closest("[data-nitpick-id^=phone]") ?? null;
        if (!element) return null;
        const strip = document.getElementById("strip")!.getBoundingClientRect();
        const r = element.getBoundingClientRect();
        const left = Math.max(r.left, strip.left);
        const right = Math.min(r.right, strip.right);
        return { x: left, y: r.top, w: right - left, h: r.height };
      },
      { x, y },
    );

  const boxRect = (page: Page) =>
    ui(page, ".box").evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height, hidden: el.hasAttribute("hidden") };
    });

  // Starts the comment mode, which arms the pick that highlights parts under the pointer.
  async function startPicking(page: Page): Promise<void> {
    await ui(page, '.pill [data-a="comment"]').first().click();
  }

  test("a mouse highlight follows the part under the pointer after the strip scrolls", () =>
    withPage(
      async (page) => {
        await startPicking(page);
        await page.mouse.move(300, 300);
        await page.waitForFunction(() => {
          const box = document.querySelector("nitpick-ui")?.shadowRoot?.querySelector(".box");
          return box && !box.hasAttribute("hidden");
        });
        await page.evaluate(() => {
          document.getElementById("strip")!.scrollLeft = 300;
        });
        await page.waitForTimeout(200);
        const expected = await mockAt(page, 300, 300);
        const shown = await boxRect(page);
        assert.ok(expected, "a mock should be under the pointer");
        const drift = Math.max(
          Math.abs(shown.x - expected.x),
          Math.abs(shown.w - expected.w),
          Math.abs(shown.y - expected.y),
        );
        assert.ok(!shown.hidden && drift <= 2, JSON.stringify({ shown, expected }));
      },
      { viewport: { width: 1000, height: 800 } },
    ));

  test("a finger drag over a strip leaves no highlight behind", () =>
    withPage(
      async (page) => {
        await startPicking(page);
        const session = await page.context().newCDPSession(page);
        const at = { x: 300, y: 300 };
        await session.send("Input.dispatchTouchEvent", {
          type: "touchStart",
          touchPoints: [{ x: at.x, y: at.y }],
        });
        for (let i = 1; i <= 20; i++) {
          await session.send("Input.dispatchTouchEvent", {
            type: "touchMove",
            touchPoints: [{ x: at.x - i * 15, y: at.y }],
          });
        }
        await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
        await page.waitForTimeout(400);
        const scrolled = await page.evaluate(() => document.getElementById("strip")!.scrollLeft);
        assert.ok(scrolled > 0, "the strip should have scrolled");
        assert.equal((await boxRect(page)).hidden, true);
      },
      { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
    ));

  test("a drawing on a mock moves with the strip that scrolls it", () =>
    withPage(
      async (page) => {
        const at = await page.locator('[data-nitpick-id="phone-1"]').boundingBox();
        assert.ok(at);
        const y = at.y + at.height / 2;
        const from = at.x + 30;
        const to = at.x + 120;
        await startPicking(page);
        await ui(page, '.pill [data-a="draw"]').first().click();
        await page.mouse.move(from, y);
        await page.mouse.down();
        await page.mouse.move(to, y, { steps: 12 });
        await page.mouse.up();
        await ui(page, '.pill [data-a="drawn"]').first().click();
        await ui(page, '.card[role="dialog"] textarea').first().fill("ink");
        await ui(page, '[data-a="add"]').click();
        await ui(page, "canvas.live").waitFor();
        // Whether any ink is painted near a point of the page, in the live layer.
        const sample = (x: number) =>
          ui(page, "canvas.live").evaluate(
            (canvas: HTMLCanvasElement, point: { x: number; y: number }) => {
              const dpr = window.devicePixelRatio || 1;
              const ctx = canvas.getContext("2d")!;
              const cx = Math.round(point.x * dpr);
              const cy = Math.round(point.y * dpr);
              const pixels = ctx.getImageData(cx - 6, cy - 6, 13, 13).data;
              return pixels.some((value, index) => index % 4 === 3 && value > 0);
            },
            { x, y },
          );
        const before = await sample(to);
        assert.equal(before, true, "the ink should be on the mock before scrolling");
        await page.evaluate(() => {
          document.getElementById("strip")!.scrollLeft = 60;
        });
        await page.waitForTimeout(300);
        assert.equal(await sample(to), false, "the old place of the ink should be empty");
        assert.equal(await sample(to - 60), true, "the ink should move with the mock");
      },
      { viewport: { width: 430, height: 900 } },
    ));

  test("a pin for a comment whose target scrolled fully off the strip is hidden", () =>
    withPage(
      async (page) => {
        await page.locator('[data-nitpick-id="phone-1"]').hover();
        await ui(page, ".plus").click();
        await ui(page, '.card[role="dialog"] textarea').first().fill("first");
        await ui(page, '[data-a="add"]').click();
        await ui(page, ".pin").first().waitFor();
        const scrollTo = (left: number) =>
          page.evaluate((x) => {
            document.getElementById("strip")!.scrollLeft = x;
          }, left);
        // Partly visible still has its pin, at the edge where it shows.
        await scrollTo(100);
        await page.waitForTimeout(300);
        assert.equal(await ui(page, ".pin").count(), 1);
        await scrollTo(900);
        await page.waitForTimeout(300);
        assert.equal(await ui(page, ".pin").count(), 0);
      },
      { viewport: { width: 1000, height: 800 } },
    ));

  test("a drawing stroke that runs into the strip's gap stays on its mock as the strip scrolls", () =>
    withPage(
      async (page) => {
        const at = await page.locator('[data-nitpick-id="phone-1"]').boundingBox();
        assert.ok(at);
        const y = at.y + at.height / 2;
        // From inside the mock out into the gap between mocks, which is the strip itself.
        await startPicking(page);
        await ui(page, '.pill [data-a="draw"]').first().click();
        await page.mouse.move(at.x + 30, y);
        await page.mouse.down();
        await page.mouse.move(at.x + 232, y, { steps: 12 });
        await page.mouse.up();
        await ui(page, '.pill [data-a="drawn"]').first().click();
        await ui(page, '.card[role="dialog"] textarea').first().fill("gap");
        await ui(page, '[data-a="add"]').click();
        await ui(page, "canvas.live").waitFor();
        const sample = (x: number) => sampleInk(page, { x, y });
        assert.equal(await sample(at.x + 200), true);
        await page.evaluate(() => {
          document.getElementById("strip")!.scrollLeft = 60;
        });
        await page.waitForTimeout(300);
        assert.equal(await sample(at.x + 200), false, "the ink should not stay where it was");
        assert.equal(await sample(at.x + 140), true, "the ink should move with the mock");
      },
      { viewport: { width: 1000, height: 800 } },
    ));

  test("a drawing below short content stays visible", () =>
    withPage(
      async (page) => {
        await startPicking(page);
        await ui(page, '.pill [data-a="draw"]').first().click();
        await page.mouse.move(100, 300);
        await page.mouse.down();
        await page.mouse.move(300, 300, { steps: 10 });
        await page.mouse.up();
        await ui(page, '.pill [data-a="drawn"]').first().click();
        await ui(page, '.card[role="dialog"] textarea').first().fill("below");
        await ui(page, '[data-a="add"]').click();
        await ui(page, "canvas.live").waitFor();
        assert.equal(await sampleInk(page, { x: 200, y: 300 }), true);
      },
      { viewport: { width: 1000, height: 800 } },
      SHORT_PAGE,
    ));

  test("a pin for a badge that an unpositioned clipper does not cut stays", () =>
    withPage(
      async (page) => {
        await page.locator('[data-nitpick-id="badge"]').hover();
        await ui(page, ".plus").click();
        await ui(page, '.card[role="dialog"] textarea').first().fill("badge");
        await ui(page, '[data-a="add"]').click();
        await ui(page, ".pin").first().waitFor();
        assert.equal(await ui(page, ".pin").count(), 1);
      },
      { viewport: { width: 1000, height: 800 } },
      BADGE_PAGE,
    ));

  test("a pick box keeps the full height of a mock that sticks out of a sideways-only strip", () =>
    withPage(
      async (page) => {
        await startPicking(page);
        const at = await page.locator('[data-nitpick-id="tall"]').boundingBox();
        assert.ok(at);
        await page.mouse.move(at.x + 100, at.y + 300);
        await page.waitForTimeout(100);
        const shown = await boxRect(page);
        assert.equal(shown.hidden, false);
        assert.ok(Math.abs(shown.h - at.height) <= 2, JSON.stringify({ shown, at }));
      },
      { viewport: { width: 1000, height: 800 } },
      CLIP_AXIS_PAGE,
    ));
});

// Ink on the live page: whether any pixel near a point of the page is painted.
function sampleInk(page: Page, point: { x: number; y: number }): Promise<boolean> {
  return page
    .locator("nitpick-ui canvas.live")
    .evaluate((canvas: HTMLCanvasElement, at: { x: number; y: number }) => {
      const dpr = window.devicePixelRatio || 1;
      const ctx = canvas.getContext("2d")!;
      const pixels = ctx.getImageData(
        Math.round(at.x * dpr) - 6,
        Math.round(at.y * dpr) - 6,
        13,
        13,
      ).data;
      return pixels.some((value, index) => index % 4 === 3 && value > 0);
    }, point);
}

const SHORT_PAGE = `<!doctype html><html><head><title>Board</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;font:16px system-ui"><p style="margin:8px">Short note.</p></body></html>`;

// A badge that an unpositioned box with hidden overflow does not cut: its containing block is the
// frame, which is taller than the box.
const BADGE_PAGE = `<!doctype html><html><head><title>Board</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;font:16px system-ui">
<div style="position:relative;height:300px;margin:16px">
  <div style="overflow:hidden;height:100px">
    <div data-nitpick-id="badge" style="position:absolute;top:150px;left:10px;width:80px;height:30px;
background:#ddd">Badge</div>
  </div>
</div>
<div style="height:1200px"></div></body></html>`;

// A strip that clips sideways only: a mock taller than the strip shows all its height.
const CLIP_AXIS_PAGE = `<!doctype html><html><head><title>Board</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;font:16px system-ui">
<div style="overflow-x:clip;overflow-y:visible;height:120px;width:100%;white-space:nowrap;margin-top:16px">
  <div data-nitpick-id="tall" style="display:inline-block;width:200px;height:440px;border:1px solid #888">Tall</div>
</div>
<div style="height:1200px"></div></body></html>`;

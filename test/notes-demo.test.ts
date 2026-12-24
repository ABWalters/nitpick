// The notes demo in a real browser. It is nitpick's own consumer: it uses only the "core" and
// "anchors" entries, so these tests exercise the public API the way another host would.
// Needs Chromium: set NITPICK_CHROMIUM to a binary, or run `pnpm exec playwright install chromium`.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright-core";
import { build } from "vite";

const DEMO = fileURLToPath(new URL("../../examples/notes/", import.meta.url));
const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
};

// The route paragraph sits in the second section. Its only named ancestor is <main role="main">.
const ROUTE = "#page section:nth-of-type(2) p";
const ROUTE_TEXT = "The crew drives north on Monday and returns by Friday.";
const BUDGET_HEADING = "#page section:nth-of-type(1) h2";
const BUDGET_TEXT = "Budget The survey costs are due in March. Two quotes are still open.";

describe("notes demo", () => {
  let browser: Browser;
  let server: Server;
  let url: string;
  let outDir: string;

  before(async () => {
    const base = existsSync("/tmp/opencode") ? "/tmp/opencode" : tmpdir();
    outDir = await mkdtemp(join(base, "notes-demo-"));
    await build({
      configFile: join(DEMO, "vite.config.ts"),
      logLevel: "warn",
      build: { outDir, emptyOutDir: true },
    });
    ({ server, url } = await serve(outDir));
    browser = await chromium.launch({ executablePath: process.env.NITPICK_CHROMIUM || undefined });
  });

  after(async () => {
    await browser?.close();
    await new Promise<void>((done) => server?.close(() => done()) ?? done());
    await rm(outDir, { recursive: true, force: true });
  });

  // A fresh page for each test, so notes never leak between tests.
  async function withPage(run: (page: Page) => Promise<void>): Promise<void> {
    const page = await browser.newPage();
    try {
      await page.goto(url);
      await run(page);
    } finally {
      await page.close();
    }
  }

  test("hovering a paragraph highlights that paragraph", () =>
    withPage(async (page) => {
      await page.locator(ROUTE).hover();
      const [box, target] = await Promise.all([
        page.locator("#highlight").boundingBox(),
        page.locator(ROUTE).boundingBox(),
      ]);
      assert.ok(box && target);
      assert.equal(await page.locator("#highlight").isVisible(), true);
      assertSameBox(box, target);
    }));

  test("a click names the paragraph under the pointer, not the main region", () =>
    withPage(async (page) => {
      await page.locator(ROUTE).click();
      assert.deepEqual(await notes(page), [`(no text): "${ROUTE_TEXT}". On the page.`]);
      assert.match(await statusOf(page), /\(p\)\./);
    }));

  test("a click on a control's text names the control", () =>
    withPage(async (page) => {
      await page.locator("#save span").click();
      assert.match(await statusOf(page), /"Save draft" \(button\)/);
    }));

  test("exact mode names the element under the pointer, with no promotion", () =>
    withPage(async (page) => {
      await page.locator("#exact").click();
      await page.locator("#save span").click();
      assert.match(await statusOf(page), /"Save" \(span\)/);
    }));

  test("the toolbar is never picked, through excludeAlso", () =>
    withPage(async (page) => {
      await page.locator("#exact").click();
      assert.equal(await page.locator("#exact").isChecked(), true);
      await page.locator("#body").hover();
      assert.equal(await page.locator("#highlight").isVisible(), false);
      assert.deepEqual(await notes(page), []);
    }));

  test("notes survive a re-render, and report an element that was removed", () =>
    withPage(async (page) => {
      await page.fill("#body", "check the dates");
      await page.locator(ROUTE).click();
      await page.fill("#body", "quotes first");
      await page.locator(BUDGET_HEADING).click();
      await page.locator(ROUTE).evaluate((el) => el.setAttribute("data-old", "1"));

      await page.locator("#rerender").click();
      assert.equal(await page.locator("#page p[data-old]").count(), 0, "the page was rebuilt");
      assert.deepEqual(await notes(page), [
        `check the dates: "${ROUTE_TEXT}". On the page.`,
        `quotes first: "${BUDGET_TEXT}". On the page.`,
      ]);

      await page.evaluate(() => document.querySelector("#page section:nth-of-type(2)")?.remove());
      assert.deepEqual(await notes(page), [
        `check the dates: "${ROUTE_TEXT}". Not on the page any more.`,
        `quotes first: "${BUDGET_TEXT}". On the page.`,
      ]);
    }));
});

// What the status line says now.
async function statusOf(page: Page): Promise<string> {
  return (await page.locator("#status").textContent()) ?? "";
}

// The notes as the reader sees them, one line each.
async function notes(page: Page): Promise<string[]> {
  return page.locator("#notes li").allTextContents();
}

function assertSameBox(
  actual: { x: number; y: number; width: number; height: number },
  expected: { x: number; y: number; width: number; height: number },
): void {
  for (const key of ["x", "y", "width", "height"] as const) {
    assert.ok(
      Math.abs(actual[key] - expected[key]) < 1,
      `${key}: ${actual[key]} should be ${expected[key]}`,
    );
  }
}

// A static server for the built demo, on loopback and a free port.
function serve(dir: string): Promise<{ server: Server; url: string }> {
  const root = resolve(dir);
  const server = createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    const file = resolve(root, path === "/" ? "index.html" : `.${path}`);
    if (!file.startsWith(root)) return void response.writeHead(403).end();
    try {
      const body = await readFile(file);
      response.writeHead(200, {
        "content-type": TYPES[extname(file)] ?? "application/octet-stream",
      });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  return new Promise((done) =>
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as AddressInfo;
      done({ server, url: `http://127.0.0.1:${port}/` });
    }),
  );
}

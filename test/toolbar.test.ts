// The default toolbar on a served page, in a real browser. Needs Chromium, as notes-demo does.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { after, before, describe, test } from "node:test";
import { chromium, type Browser, type BrowserContextOptions, type Page } from "playwright-core";
import { startServer } from "../node/server.js";
import { cli, parseOpen, sandbox, type Sandbox } from "./support.js";

const PAGE = `<!doctype html><html><head><title>Board</title></head><body>
<h1 data-nitpick-id="title">Board</h1><p data-nitpick-id="intro">A short note.</p>
<div data-nitpick-id="tall" style="height:2000px">A very tall block.</div></body></html>`;

describe("default toolbar", () => {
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
  const pill = (page: Page, action: string) =>
    ui(page, `.pill > .pi:not(.old) [data-a="${action}"]`);
  const field = (page: Page) => ui(page, '.card[role="dialog"] textarea').first();

  // A new session and a fresh browser for each test.
  async function withPage(
    run: (page: Page, id: string) => Promise<void>,
    options: BrowserContextOptions = {},
  ): Promise<void> {
    const opened = (await cli(["open", box.htmlFile], box.env)).stdout;
    const { id, token } = parseOpen(opened);
    const context = await browser.newContext(options);
    try {
      const page = await context.newPage();
      await page.goto(`http://127.0.0.1:${server.port}/s/${token}/`);
      await ui(page, ".pill").waitFor();
      await run(page, id);
    } finally {
      await context.close();
    }
  }

  async function add(page: Page, target: string, text: string): Promise<void> {
    await page.locator(target).hover();
    await ui(page, ".plus").click();
    await field(page).fill(text);
    await ui(page, '[data-a="add"]').click();
  }

  test("a comment the server may have stays read only, and the retry stores it once", () =>
    withPage(async (page, id) => {
      await add(page, "h1", "first");
      // The server stores the round, but its answer is lost.
      await page.route("**/nitpick/rounds", async (route) => {
        await route.fetch();
        await route.abort();
      });
      await pill(page, "send").click();
      await ui(page, ".tip.bad").waitFor();
      await ui(page, ".pin").click();
      assert.equal(await field(page).isEditable(), false);
      await ui(page, ".card .btn.solid").click();
      await page.unroute("**/nitpick/rounds");
      await pill(page, "send").click();
      await ui(page, ".pill .done").waitFor();
      const read = (await cli(["read", id], box.env)).stdout;
      assert.equal(read.split("first").length - 1, 1);
    }));

  test("a comment on text that changed and was hidden is shown again, and marked moved", () =>
    withPage(async (page) => {
      await page.evaluate(() => {
        document
          .querySelector("h1")!
          .insertAdjacentHTML(
            "afterend",
            '<section><p id="slide">Before the launch, every export keeps its layout everywhere.</p></section>',
          );
        const text = document.getElementById("slide")!.firstChild!;
        const range = document.createRange();
        range.setStart(text, 19);
        range.setEnd(text, 48);
        getSelection()!.addRange(range);
      });
      await ui(page, ".bubble").click();
      await field(page).fill("which layout?");
      await ui(page, '[data-a="add"]').click();
      await page.evaluate(() => {
        const slide = document.getElementById("slide")!;
        slide.firstChild!.textContent =
          "After the launch, every export keeps its layout everywhere.";
        slide.parentElement!.hidden = true;
        document.addEventListener("nitpick-reveal", (event) => {
          (event.target as Element).closest("section")!.hidden = false;
        });
      });
      await pill(page, "list").click();
      await ui(page, ".it").first().click();
      await page.locator("#slide").waitFor();
      await page.keyboard.press("Escape");
      await pill(page, "list").click();
      await ui(page, ".it small").getByText("Moved").waitFor();
    }));

  test("a rejected comment can be changed and sent", () =>
    withPage(async (page, id) => {
      await add(page, "h1", "first");
      await page.route("**/nitpick/rounds", (route) =>
        route.fulfill({ status: 400, json: { ok: false, error: "no" } }),
      );
      await pill(page, "send").click();
      await ui(page, ".tip.bad").waitFor();
      await ui(page, ".pin").click();
      await field(page).fill("second");
      await ui(page, '[data-a="add"]').click();
      await page.unroute("**/nitpick/rounds");
      await pill(page, "send").click();
      await ui(page, ".pill .done").waitFor();
      assert.match((await cli(["read", id], box.env)).stdout, /second/);
    }));

  test("tapping the pin of the comment being edited keeps the new text", () =>
    withPage(async (page) => {
      await add(page, "h1", "first");
      await ui(page, ".pin").click();
      await field(page).fill("changed");
      await ui(page, ".pin").click();
      assert.equal(await field(page).inputValue(), "changed");
    }));

  test("going to a new version keeps open comment and reply text", () =>
    withPage(async (page, id) => {
      await add(page, "h1", "first");
      await pill(page, "send").click();
      await ui(page, ".pill .done").waitFor();
      await cli(["publish", id, box.htmlFile], box.env);
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await pill(page, "version").waitFor();
      await ui(page, ".pin").click();
      await ui(page, "textarea.rep").fill("half a reply");
      await ui(page, ".card .x").click();
      await add(page, "p", "not saved yet");
      await page.locator("p").hover();
      await ui(page, ".plus").click();
      await field(page).fill("still open");
      await Promise.all([page.waitForEvent("load"), pill(page, "version").click()]);
      await ui(page, ".pill").waitFor();
      await pill(page, "list").click();
      const list = await ui(page, ".listc").innerText();
      assert.match(list, /still open/);
      // A comment from the old version marks nothing here, and its box is not placed by a target.
      await ui(page, ".listc .it").filter({ hasText: "still open" }).click();
      assert.equal(await ui(page, ".ui > .box").count(), 0);
      assert.equal(await ui(page, ".card.corner").count(), 1);
      await ui(page, ".card .btn").filter({ hasText: "Cancel" }).click();
      await pill(page, "list").click();
      await ui(page, ".listc .it").filter({ hasText: "first" }).click();
      assert.equal(await ui(page, "textarea.rep").inputValue(), "half a reply");
    }));

  test("a block taller than the screen keeps its Comment button in reach", () =>
    withPage(
      async (page) => {
        await page.evaluate(() => window.scrollTo(0, 600));
        await page.touchscreen.tap(200, 600);
        const bubble = ui(page, ".bubble");
        const at = await bubble.boundingBox();
        assert.ok(at && at.y >= 0 && at.y + at.height <= 700 - 58, JSON.stringify(at));
        assert.equal(await field(page).count(), 0); // the first tap only offers
        await bubble.tap();
        await field(page).waitFor();
      },
      { viewport: { width: 390, height: 700 }, hasTouch: true, isMobile: true },
    ));

  test("edit refuses a comment that is being sent", () =>
    withPage(async (page) => {
      const message = await page.evaluate(async () => {
        const source = "/nitpick.js";
        const fb = (await import(source)).connect();
        fb.comment({ kind: "note", anchor: { type: "page" }, body: "first" });
        const post = fb.getSnapshot().drafts[0].id;
        const sending = fb.send();
        let thrown = "";
        try {
          fb.edit(post, { kind: "note", body: "late" });
        } catch (error) {
          thrown = (error as Error).message;
        }
        await sending;
        return thrown;
      });
      assert.match(message, /cannot be changed/);
    }));
});

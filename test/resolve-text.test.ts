// Finding a quote again after the page changed, in a real browser.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { Browser, Page } from "playwright-core";
import { anchorsScript, launch } from "./anchors-page.js";

const BEFORE = "The first release ships in spring, and ";
const QUOTE = "every export keeps its layout";
const AFTER = " when it is opened on another machine.";
const para = (before = BEFORE, after = AFTER) => `<p>${before}${QUOTE}${after}</p>`;
const OTHER = para("Nobody has checked whether ", ", says the old draft of this note.");
const stored = { exact: QUOTE, prefix: BEFORE, suffix: AFTER };

describe("resolveText and reveal", () => {
  let browser: Browser;
  let script: string;

  before(async () => {
    script = await anchorsScript();
    browser = await launch();
  });

  after(async () => {
    await browser?.close();
  });

  // Resolves the quote on a page: the status, the match, and the id of the block it landed in.
  async function resolve(html: string, quote: object = stored) {
    const page: Page = await browser.newPage();
    try {
      await page.setContent(`<body>${html}</body>`);
      await page.addScriptTag({ content: script });
      return await page.evaluate((q) => {
        const found = window.Anchors!.resolveText(q as never, document.body);
        if (found.status !== "available") return found.status;
        const block = found.range.startContainer.parentElement!.closest("[id]")?.id;
        return [found.match, found.hidden ? "hidden" : "shown", block, String(found.range)];
      }, quote);
    } finally {
      await page.close();
    }
  }

  const at = (match: string, seen: string, id: string) => [match, seen, id, QUOTE];
  const block = (id: string, inner: string, attributes = "") =>
    `<div id="${id}" ${attributes}>${inner}</div>`;

  test("unchanged context is exact, also when only 32 characters of it were stored", async () => {
    const html = block("a", para()) + block("b", OTHER);
    assert.deepEqual(await resolve(html), at("exact", "shown", "a"));
    const short = { exact: QUOTE, prefix: BEFORE.slice(-32), suffix: AFTER.slice(0, 32) };
    assert.deepEqual(await resolve(html, short), at("exact", "shown", "a"));
    const edited = block("a", para("Since June, ")) + block("b", OTHER);
    assert.deepEqual(await resolve(edited, short), at("moved", "shown", "a"));
  });

  test("an edit beside the quote is followed, and reported as moved", async () => {
    const html = block("b", OTHER) + block("a", para(BEFORE.replace("spring", "autumn")));
    assert.deepEqual(await resolve(html), at("moved", "shown", "a"));
  });

  test("context that is gone is missing, and two equally close places are ambiguous", async () => {
    assert.equal(await resolve(block("b", OTHER)), "missing");
    const twins = para(BEFORE, " in print.") + para(BEFORE, " on screen.");
    assert.equal(await resolve(twins), "ambiguous");
    assert.equal(await resolve(para() + para()), "ambiguous");
  });

  test("the heading tells two unchanged copies apart", async () => {
    const html = `<h2>Print</h2>${block("a", para())}<h2>Web</h2>${block("b", para())}`;
    assert.deepEqual(await resolve(html, { ...stored, context: "Web" }), at("exact", "shown", "b"));
  });

  test("hidden slides are searched, each as if it showed instead of the others", async () => {
    const slide = (id: string, title: string, body: string, attributes = "hidden") =>
      block(id, `<h2>${title}</h2><p>${body}</p>`, attributes);
    // Taken while slide b showed, so the context runs into the menu and the footer.
    const quote = { exact: QUOTE, prefix: "Menu Layout: ", suffix: " Footer of the deck" };
    const html =
      "<nav>Menu </nav>" +
      slide("a", "Intro", "Welcome to the talk about files.", "") +
      slide("b", "", `Layout: ${QUOTE}`) +
      slide("c", "End", "Thank you for listening today.") +
      "<footer> Footer of the deck</footer>";
    assert.deepEqual(await resolve(html, quote), at("exact", "hidden", "b"));
  });

  test("unchanged hidden text wins over a visible near match; visible wins a true copy", async () => {
    const near = block("b", para(BEFORE, " in the preview."));
    const html = block("a", para(), 'style="display:none"') + near;
    assert.deepEqual(await resolve(html), at("exact", "hidden", "a"));
    assert.deepEqual(
      await resolve(block("a", para(), "hidden") + block("c", para())),
      at("exact", "shown", "c"),
    );
  });

  test("reveal opens the details around a target and tells the page", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(
        `<details id="outer"><summary>More</summary><details id="inner"><summary>Yet more</summary>` +
          `<section hidden>${para()}</section></details></details>`,
      );
      await page.addScriptTag({ content: script });
      const result = await page.evaluate((quote) => {
        const root = document.body;
        document.addEventListener("nitpick-reveal", (event) => {
          (event.target as Element).closest("section")!.hidden = false;
        });
        const found = window.Anchors!.resolveText(quote, root);
        if (found.status !== "available") throw new Error(found.status);
        window.Anchors!.reveal(found.range);
        const again = window.Anchors!.resolveText(quote, root);
        return again.status === "available" && !again.hidden;
      }, stored);
      assert.equal(result, true);
    } finally {
      await page.close();
    }
  });
});

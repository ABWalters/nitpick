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
    const edited = block("a", para("Since June ships in spring, and ")) + block("b", OTHER);
    assert.deepEqual(await resolve(edited, short), at("moved", "shown", "a"));
  });

  test("an edit on one side is moved; an edit on both sides, or gone context, is missing", async () => {
    const edited = BEFORE.replace("spring", "autumn");
    const html = block("b", OTHER) + block("a", para(edited));
    assert.deepEqual(await resolve(html), at("moved", "shown", "a"));
    assert.equal(
      await resolve(block("a", para(edited, AFTER.replace("another", "a new")))),
      "missing",
    );
    assert.equal(await resolve(block("b", OTHER)), "missing");
    assert.equal(await resolve(block("a", para(BEFORE, " in print."))), "missing");
  });

  test("two places that both fit are ambiguous", async () => {
    assert.equal(await resolve(para() + para()), "ambiguous");
    const twins = para(BEFORE.replace("first", "next")) + para(BEFORE.replace("spring", "May"));
    assert.equal(await resolve(twins), "ambiguous");
  });

  const card = (name: string, words = QUOTE) =>
    `<h3>${name}</h3><p>This plan promises that ${words} for all of its readers.</p>`;
  const cardQuote = {
    exact: QUOTE,
    prefix: "This plan promises that ",
    suffix: " for all of its readers.",
    context: "Alpha",
  };

  test("a template card elsewhere is not taken while the stored heading exists", async () => {
    // The original card's quoted words were edited, or its text deleted.
    for (const html of [
      card("Alpha", "no export changes") + card("Beta"),
      "<h3>Alpha</h3>" + card("Beta"),
    ]) {
      assert.equal(await resolve(html, cardQuote), "missing");
    }
  });

  test("a lone copy under another heading needs both sides intact, and is moved", async () => {
    const renamed = block("a", card("Gamma"));
    assert.deepEqual(await resolve(renamed, cardQuote), at("moved", "shown", "a"));
    const changed = renamed.replace("all of its", "most of its");
    assert.equal(await resolve(changed, cardQuote), "missing");
  });

  test("hidden text is found, but a bare hidden copy is not", async () => {
    const html = block("a", para(), 'style="display:none"') + block("b", OTHER);
    assert.deepEqual(await resolve(html), at("exact", "hidden", "a"));
    assert.deepEqual(
      await resolve(block("a", para(), "hidden") + block("c", para())),
      at("exact", "shown", "c"),
    );
    // A template that holds the words only, where the removed original was.
    const template = `<p>${BEFORE}</p><div hidden>${QUOTE}</div><p>${AFTER}</p>`;
    assert.equal(await resolve(template), "missing");
  });

  test("an edited hidden original and a shown sibling tab are not guessed between", async () => {
    const hidden = block("a", para(BEFORE.replace("spring", "autumn")), "hidden");
    assert.deepEqual(await resolve(hidden), at("moved", "hidden", "a"));
    assert.equal(
      await resolve(hidden + block("b", para(BEFORE.replace("first", "next")))),
      "ambiguous",
    );
    const other = para(BEFORE.replace("spring", "May"));
    assert.equal(await resolve(block("a", para(), "hidden") + other), "ambiguous");
  });

  test("large pages resolve quickly", async () => {
    const sections = (attributes: string, count: number) =>
      Array.from(
        { length: count },
        (_, i) => `<section><h2>Part ${i}</h2><div ${attributes}>${para()}</div></section>`,
      ).join("");
    const page = await browser.newPage();
    try {
      await page.addScriptTag({ content: script });
      for (const html of [sections("", 1000), sections("hidden", 300)]) {
        const took = await page.evaluate(
          ([body, quote]) => {
            document.body.innerHTML = body as string;
            const began = performance.now();
            window.Anchors!.resolveText(quote as never, document.body);
            return performance.now() - began;
          },
          [html, { ...stored, context: "Part 150" }] as const,
        );
        assert.ok(took < 250, `took ${took} ms`);
      }
    } finally {
      await page.close();
    }
  });

  test("a quote stored without a heading path is exact on an unchanged page with one", async () => {
    const short = { exact: "Alpha", prefix: "Reading 1", suffix: " words only." };
    const card = block("a", "<h2>Reading 1</h2><p>Alpha words only.</p>");
    assert.deepEqual(await resolve(card, short), ["exact", "shown", "a", "Alpha"]);
    assert.deepEqual(await resolve(`<div hidden>${card}</div>`, short), [
      "exact",
      "hidden",
      "a",
      "Alpha",
    ]);
    assert.equal(await resolve(card + card, short), "ambiguous");
    assert.equal(await resolve(card.replace("only", "more"), short), "missing");
  });

  test("locked (inert) content is read as usual", async () => {
    const html = block("a", para(), "inert") + block("b", OTHER);
    assert.deepEqual(await resolve(html), at("exact", "shown", "a"));
  });

  test("a selection leaves hidden and excluded text out, and its quote is found again", async () => {
    const page = await browser.newPage();
    try {
      await page.setContent(
        `<h2>Title</h2><p id="p"><b>Read the</b> <i hidden>secret</i><s data-nitpick-exclude>Copy</s>` +
          `<em>whole note</em><u hidden>tail</u></p>`,
      );
      await page.addScriptTag({ content: script });
      const results = await page.evaluate(() => {
        const text = (selector: string) => document.querySelector(selector)!.firstChild!;
        const capture = (from: string, to: string) => {
          const range = document.createRange();
          range.setStart(text(from), 0);
          range.setEnd(text(to), text(to).textContent!.length);
          return window.Anchors!.captureText(range, document.body);
        };
        const quote = capture("b", "em");
        const found =
          typeof quote !== "string" && window.Anchors!.resolveText(quote, document.body);
        return {
          exact: typeof quote === "string" ? quote : quote.exact,
          match: found && found.status === "available" ? found.match : found,
          oneEnd: typeof capture("i", "em"),
          bothEnds: typeof capture("i", "u"),
          nothing: typeof capture("i", "s"),
        };
      });
      assert.deepEqual(results, {
        exact: "Read the whole note",
        match: "exact",
        oneEnd: "object",
        bothEnds: "string",
        nothing: "string",
      });
    } finally {
      await page.close();
    }
  });

  test("text hidden since the quote was taken still counts when all of it matches", async () => {
    const note = "Note: repacked on every request. ";
    const quote = { exact: "Packed page", prefix: "GET /index ", suffix: ` ${note}` };
    const row = (id: string, attributes: string) =>
      block(id, `<p>GET /index Packed page <span ${attributes}>${note}</span></p>`);
    const found = ["exact", "shown", "a", "Packed page"];
    assert.deepEqual(await resolve(row("a", "hidden"), quote), found);
    assert.equal(await resolve(row("a", "hidden") + row("b", "hidden"), quote), "ambiguous");
    const edited = row("a", "hidden").replace("every request", "each call");
    assert.equal(await resolve(edited, quote), "missing");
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

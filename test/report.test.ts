// A page that draws its own UI, in a real browser: a Send that carries only a report, and the page
// seeing whether an agent is waiting. Needs Chromium, as the toolbar tests do.
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { chromium, type Browser, type Page as BrowserPage } from "playwright-core";
import type { Nitpick as Browsing, SendResult } from "../browser/types.js";
import { startNitpick, type NitpickServer, type Page } from "../node/embed.js";

const SURVEY = `<!doctype html><html data-nitpick-ui="none"><head><title>Survey</title></head>
<body><h1>Survey</h1>
<script type="module">import { connect } from "/nitpick.js"; window.fb = connect();</script>
</body></html>`;

describe("a page's own UI", () => {
  let browser: Browser;
  let server: NitpickServer;
  let published: Page;
  let page: BrowserPage;

  before(async () => {
    const dir = await mkdtemp(join(tmpdir(), "nitpick-report-"));
    server = await startNitpick({ stateDir: join(dir, "state") });
    published = await server.publish("survey", SURVEY);
    browser = await chromium.launch({ executablePath: process.env.NITPICK_CHROMIUM || undefined });
    page = await browser.newPage();
    await page.goto(published.url);
    await page.waitForFunction(() => "fb" in window);
  });

  after(async () => {
    await browser?.close();
    await server?.close();
  });

  // Runs in the page: the page's own API.
  const send = (options: { report?: { text: string; data?: unknown } }) =>
    page.evaluate(
      (input) => (window as unknown as { fb: Browsing }).fb.send(input),
      options,
    ) as Promise<SendResult>;

  test("a report alone is a Send, and a report over the limit is refused", async () => {
    const refused = await send({ report: { text: "x".repeat(300 * 1024) } });
    assert.equal(refused.ok, false);
    assert.match(refused.ok ? "" : refused.error, /larger than 256 KiB/);

    const sent = await send({ report: { text: "Picked B", data: { choice: "B" } } });
    assert.deepEqual(sent, { ok: true, round: 1, agentWaiting: false });
    assert.match((await published.waitForFeedback()).text, /Report \(round 1\): Picked B/);
  });

  test("the page shows that an agent is waiting, and a Send ends the wait", async () => {
    // Confirm what is pending, so the next wait really waits.
    await (await published.waitForFeedback()).ack();
    const waiting = published.waitForFeedback();

    // A focus event makes the page check the server now, instead of on its next timer.
    const seen = await page.evaluate(
      () =>
        new Promise<boolean>((resolve) => {
          const fb = (window as unknown as { fb: Browsing }).fb;
          const check = () => {
            if (!fb.getSnapshot().agentWaiting) return;
            off();
            resolve(true);
          };
          const off = fb.subscribe(check);
          check();
          window.dispatchEvent(new Event("focus"));
        }),
    );
    assert.equal(seen, true);

    assert.deepEqual(await send({ report: { text: "Second" } }), {
      ok: true,
      round: 2,
      agentWaiting: true,
    });
    assert.equal((await waiting).rounds.length, 1);
  });
});

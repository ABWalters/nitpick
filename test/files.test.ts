// Which files a page publishes, and where the injected script goes. Checked on the command side.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { injectScript } from "../node/page.js";
import { gatherFiles } from "../node/files.js";

const TAG = { session: "abc123", revision: 1, base: "/s/tok/" };

async function pageFolder(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "nitpick-files-"));
  await mkdir(join(dir, "site"), { recursive: true });
  await writeFile(join(dir, "site", "index.html"), "<p>hi</p>");
  await writeFile(join(dir, "site", ".env"), "TOKEN=secret");
  await mkdir(join(dir, "site", ".git"), { recursive: true });
  await writeFile(join(dir, "site", ".git", "config"), "[core]");
  return dir;
}

test("--assets skips dot entries such as .env and .git", async () => {
  const dir = await pageFolder();
  const files = await gatherFiles(join(dir, "site", "index.html"), [], [join(dir, "site")]);
  assert.deepEqual(
    files.map((f) => f.path),
    ["index.html"],
  );
});

test("--asset refuses a file reached through a symlinked folder that leads out of the page", async () => {
  const dir = await pageFolder();
  await mkdir(join(dir, "outside"));
  await writeFile(join(dir, "outside", "secret.css"), "a{}");
  await symlink(join(dir, "outside"), join(dir, "site", "linkdir"));
  await assert.rejects(
    gatherFiles(join(dir, "site", "index.html"), [join(dir, "site", "linkdir", "secret.css")], []),
    /outside the page's folder/,
  );
});

test("the toolbar script goes before the last </body>, not one inside a script string", () => {
  const html = '<html><body><script>var s = "</body>";</script><p>x</p></body></html>';
  const out = injectScript(html, TAG);
  const script = out.indexOf("data-nitpick-session");
  assert.ok(script > out.indexOf('"</body>"'), "script must come after the string");
  assert.ok(script < out.lastIndexOf("</body>"), "script must come before the last </body>");
});

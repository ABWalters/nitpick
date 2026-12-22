// Settings: `nitpick setup` saves the address and port, the environment overrides them, and a
// broken setup file is an error rather than silently ignored.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_PORT, loadConfig } from "../node/config.js";
import { compareVersions } from "../node/version.js";
import { cli, sandbox } from "./support.js";

async function fileIn(name: string, text: string): Promise<string> {
  const base = existsSync("/tmp/opencode") ? "/tmp/opencode" : tmpdir();
  const dir = await mkdtemp(join(base, "nitpick-settings-"));
  const path = join(dir, name);
  await writeFile(path, text);
  return path;
}

test("setup saves the address and port, and the command reads them back", async () => {
  const box = await sandbox();
  const saved = await cli(
    ["setup", "--url", "https://pages.example.test/", "--port", "18788"],
    box.env,
  );
  assert.equal(saved.code, 0, saved.stderr);
  assert.match(saved.stdout, /address: https:\/\/pages\.example\.test/);

  const path = box.env.NITPICK_CONFIG ?? "";
  assert.deepEqual(JSON.parse(await readFile(path, "utf8")), {
    publicUrl: "https://pages.example.test",
    port: 18788,
  });
  const config = loadConfig({ NITPICK_CONFIG: path });
  assert.equal(config.port, 18788);
  assert.equal(config.publicUrl, "https://pages.example.test");
});

test("environment variables override the saved settings", async () => {
  const path = await fileIn(
    "config.json",
    JSON.stringify({ publicUrl: "https://saved.example.test", port: 18789 }),
  );
  const config = loadConfig({
    NITPICK_CONFIG: path,
    NITPICK_PORT: "18790",
    NITPICK_PUBLIC_URL: "https://env.example.test",
  });
  assert.equal(config.port, 18790);
  assert.equal(config.publicUrl, "https://env.example.test");
});

test("without a setup file or variables, the defaults apply", () => {
  const path = join(tmpdir(), `nitpick-no-setup-${process.pid}`, "config.json");
  const config = loadConfig({ NITPICK_CONFIG: path });
  assert.equal(config.port, DEFAULT_PORT);
  assert.equal(config.publicUrl, undefined);
});

test("a setup file with a bad address is refused, and the error names the file", async () => {
  const path = await fileIn("bad.json", JSON.stringify({ publicUrl: "https://example.test/x" }));
  assert.throws(
    () => loadConfig({ NITPICK_CONFIG: path }),
    (err: Error) => {
      assert.ok(err.message.startsWith(path), err.message);
      assert.match(err.message, /origin only/);
      return true;
    },
  );
});

test("compareVersions orders x.y.z versions", () => {
  assert.ok(compareVersions("0.2.0", "0.3.0") < 0);
  assert.equal(compareVersions("0.3.0", "0.3.0"), 0);
  assert.ok(compareVersions("1.0.0", "0.9.9") > 0);
  assert.ok(compareVersions("0.10.0", "0.9.0") > 0);
});

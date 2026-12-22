// The lint rule for core/: it imports only other core files, and it never touches the page or the
// file system. tsconfig.core.json adds the type check; this keeps the import rule explicit.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const CORE = fileURLToPath(new URL("../core/", import.meta.url));

test("core imports only core files and uses no page or Node globals", () => {
  const files = readdirSync(CORE).filter((name) => name.endsWith(".js"));
  assert.ok(files.length > 0);
  for (const name of files) {
    const text = readFileSync(join(CORE, name), "utf8");
    for (const match of text.matchAll(/from\s+"([^"]+)"/g)) {
      assert.match(match[1] ?? "", /^\.\//, `${name} imports ${match[1]}`);
    }
    assert.doesNotMatch(text, /\b(document|window|localStorage|Buffer|process)\b/, name);
  }
});

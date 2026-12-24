// The packages in the browser bundle are all listed, with their licence, in THIRD_PARTY_NOTICES.md.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const script = fileURLToPath(new URL("../../scripts/third-party.mjs", import.meta.url));

test("the notices file matches the packages the browser bundle includes", () => {
  // Fails with the names of the notices that are missing or out of date. Add a dependency
  // to the browser code, then run `pnpm run notices` and commit the file with it.
  const result = spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

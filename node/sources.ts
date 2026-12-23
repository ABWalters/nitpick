// Which session each page file became, so `nitpick wait <file>` reuses its link. The index lives in
// the state folder. Each entry keeps a hash of the page and its extra files as they were last sent.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { WireFile } from "./files.js";
import { takeLock, type Lock } from "./lock.js";

export interface Source {
  id: string; // the session
  hash: string; // the page and its extra files at the last publish
}

const INDEX = "sources.json";
const INDEX_LOCK = "sources.lock";
const LOCK_WAIT_MS = 10_000;

export async function sourceOf(stateDir: string, file: string): Promise<Source | undefined> {
  return (await readIndex(stateDir))[file];
}

// Commands can run at once, so the read and the write happen under a lock, and the temporary file
// has a name of its own.
export async function recordSource(stateDir: string, file: string, source: Source): Promise<void> {
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const lock = await acquire(join(stateDir, INDEX_LOCK));
  try {
    const index = await readIndex(stateDir);
    index[file] = source;
    const path = join(stateDir, INDEX);
    const temp = `${path}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temp, `${JSON.stringify(index, null, 2)}\n`, { mode: 0o600 });
    await rename(temp, path);
  } finally {
    await lock.release();
  }
}

async function acquire(path: string): Promise<Lock> {
  const until = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    const lock = await takeLock(path);
    if (lock) return lock;
    if (Date.now() > until) throw new Error("the page index is busy. Run the command again.");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

// The hash of what would be sent: the page, then each extra file by its name and contents.
export function hashPage(html: string, files: WireFile[]): string {
  const hash = createHash("sha256").update(html);
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    hash.update(`\0${file.path}\0${file.data}`);
  }
  return hash.digest("hex");
}

async function readIndex(stateDir: string): Promise<Record<string, Source>> {
  try {
    return JSON.parse(await readFile(join(stateDir, INDEX), "utf8")) as Record<string, Source>;
  } catch {
    return {}; // no index yet, or an unreadable one: pages publish again as new sessions
  }
}

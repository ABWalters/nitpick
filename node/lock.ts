// A lock file that holds the process ID of its owner. A lock whose owner has exited is taken over,
// so a crash never blocks the next run for longer than it takes to notice.
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export interface Lock {
  release(): Promise<void>;
}

// A lock with no readable PID is still being written. It counts as stale only after this long.
const UNREADABLE_STALE_MS = 2_000;

// Takes the lock at path, or returns undefined while a live process holds it.
export async function takeLock(path: string): Promise<Lock | undefined> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await writeFile(path, `${process.pid}\n`, { flag: "wx", mode: 0o600 });
      return { release: () => rm(path, { force: true }) };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    }
    if (!(await isStale(path))) return undefined;
    await rm(path, { force: true });
  }
  return undefined;
}

async function isStale(path: string): Promise<boolean> {
  let text: string;
  let modified: number;
  try {
    text = await readFile(path, "utf8");
    modified = (await stat(path)).mtimeMs;
  } catch {
    return false; // released while we looked; the next attempt sees that
  }
  const pid = Number.parseInt(text, 10);
  if (Number.isInteger(pid) && pid > 0) return !isAlive(pid);
  return Date.now() - modified > UNREADABLE_STALE_MS;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

// Keeps sessions on disk: one private folder per session, with its page revisions.
// Each session.json is replaced in one step (write a temp file, then rename), so a crash
// never leaves a half-written file.
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, open, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Session } from "../core/types.js";

export interface Stored {
  pageToken: string; // unguessable; the only key that opens the page
  session: Session;
}

const SESSION_FILE = "session.json";

export class Store {
  readonly #root: string;
  readonly #byId = new Map<string, Stored>();
  readonly #byToken = new Map<string, Stored>();
  readonly #writes = new Map<string, Promise<void>>();

  private constructor(root: string) {
    this.#root = root;
  }

  static async open(root: string, warn: (message: string) => void): Promise<Store> {
    const store = new Store(root);
    await mkdir(join(root, "sessions"), { recursive: true, mode: 0o700 });
    await chmod(root, 0o700);
    for (const name of await readdir(join(root, "sessions"))) {
      const loaded = await store.#load(name, warn);
      if (loaded) store.#index(loaded);
    }
    return store;
  }

  byId(id: string): Stored | undefined {
    return this.#byId.get(id);
  }

  byToken(token: string): Stored | undefined {
    return this.#byToken.get(token);
  }

  all(): Stored[] {
    return [...this.#byId.values()];
  }

  async create(title: string, html: string, at: string): Promise<Stored> {
    const id = this.#freshId();
    const dir = this.#dir(id);
    await mkdir(join(dir, "revisions"), { recursive: true, mode: 0o700 });
    await writeFile(join(dir, "revisions", "1.html"), html, { mode: 0o600 });
    const stored: Stored = {
      pageToken: randomBytes(24).toString("base64url"),
      session: {
        format: 1,
        id,
        title,
        revisions: [{ n: 1, sha256: sha256(html), at }],
        log: [],
        ackedThrough: 0,
      },
    };
    await this.#write(stored);
    this.#index(stored);
    return stored;
  }

  // Makes `next` the session in memory, then saves it. If the save fails, the old session is back.
  async commit(stored: Stored, next: Session): Promise<void> {
    const previous = stored.session;
    stored.session = next;
    try {
      await this.#write(stored);
    } catch (err) {
      if (stored.session === next) stored.session = previous;
      throw err;
    }
  }

  async revisionHtml(stored: Stored, n: number): Promise<string> {
    const path = join(this.#dir(stored.session.id), "revisions", `${n}.html`);
    return readFile(path, "utf8");
  }

  // Saves go in order per session, and each one writes the newest state.
  #write(stored: Stored): Promise<void> {
    const id = stored.session.id;
    const job = (this.#writes.get(id) ?? Promise.resolve()).then(() =>
      writeAtomic(
        join(this.#dir(id), SESSION_FILE),
        JSON.stringify({ pageToken: stored.pageToken, session: stored.session }, null, 2),
      ),
    );
    this.#writes.set(id, job.catch(() => {}));
    return job;
  }

  async #load(name: string, warn: (message: string) => void): Promise<Stored | null> {
    let text: string;
    try {
      text = await readFile(join(this.#root, "sessions", name, SESSION_FILE), "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
    try {
      const value: unknown = JSON.parse(text);
      if (isStored(value)) return value;
    } catch {
      // fall through to the warning
    }
    warn(`skipping unreadable session folder ${name}`);
    return null;
  }

  #index(stored: Stored): void {
    this.#byId.set(stored.session.id, stored);
    this.#byToken.set(stored.pageToken, stored);
  }

  #freshId(): string {
    let id: string;
    do {
      id = randomBytes(6).toString("hex");
    } while (this.#byId.has(id));
    return id;
  }

  #dir(id: string): string {
    return join(this.#root, "sessions", id);
  }
}

function isStored(value: unknown): value is Stored {
  if (typeof value !== "object" || value === null) return false;
  const { pageToken, session } = value as { pageToken?: unknown; session?: Partial<Session> };
  return (
    typeof pageToken === "string" &&
    typeof session === "object" &&
    session !== null &&
    session.format === 1 &&
    typeof session.id === "string" &&
    Array.isArray(session.revisions) &&
    Array.isArray(session.log) &&
    typeof session.ackedThrough === "number"
  );
}

async function writeAtomic(path: string, text: string): Promise<void> {
  const temp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  const handle = await open(temp, "w", 0o600);
  try {
    await handle.writeFile(text);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temp, path);
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

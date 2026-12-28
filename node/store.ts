// Keeps sessions on disk: one private folder per session, with its page revisions.
// Each session.json is replaced in one step (write a temp file, then rename), so a crash
// never leaves a half-written file.
//
// Layout of a session folder:
//   session.json
//   revisions/<n>.html          the page, as published
//   revisions/<n>.files/<path>  the extra files of that revision, at their page-relative paths
//   pictures/<sha256>.png       the picture of a drawing, named by its content
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, open, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { Session } from "../core/types.js";
import type { AssetFile } from "./publish.js";

export interface Stored {
  pageToken: string; // unguessable; the only key that opens the page
  session: Session;
  source?: string; // the key the host gave the page, when it publishes by source
}

const SESSION_FILE = "session.json";

export class Store {
  readonly #root: string;
  readonly #byId = new Map<string, Stored>();
  readonly #byToken = new Map<string, Stored>();
  readonly #writes = new Map<string, Promise<void>>();
  readonly #changes = new Map<string, Promise<void>>(); // the queue of changes to each session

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

  // The session published under a source, if there is one.
  bySource(source: string): Stored | undefined {
    return this.all().find((stored) => stored.source === source);
  }

  async create(
    title: string,
    html: string,
    files: AssetFile[],
    at: string,
    source?: string,
  ): Promise<Stored> {
    const id = this.#freshId();
    await mkdir(join(this.#dir(id), "revisions"), { recursive: true, mode: 0o700 });
    await this.#writeRevision(id, 1, html, files);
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
      source,
    };
    await this.#write(stored, stored.session);
    this.#index(stored);
    return stored;
  }

  // Stores the page as the next revision. Earlier revisions stay as they were. Call it under the
  // session's lock, so the number it takes is still the next one when it is stored.
  async addRevision(stored: Stored, html: string, files: AssetFile[], at: string): Promise<number> {
    const n = (stored.session.revisions.at(-1)?.n ?? 0) + 1;
    await this.#writeRevision(stored.session.id, n, html, files);
    await this.update(stored, (current) => ({
      ...current,
      revisions: [...current.revisions, { n, sha256: sha256(html), at }],
    }));
    return n;
  }

  // The one way to change a session. `change` gets the state as it is when its turn comes, and
  // returns the next state. The store writes that before any reader sees it. Changes to one session
  // run one at a time, each from the state the one before left, so none can overwrite another.
  // `change` must be synchronous, and must return the state it was given when nothing changes.
  update(stored: Stored, change: (current: Session) => Session): Promise<Session> {
    const id = stored.session.id;
    const job = (this.#changes.get(id) ?? Promise.resolve()).then(async () => {
      const next = change(stored.session);
      if (next === stored.session) return next;
      await this.#write(stored, next);
      stored.session = next;
      return next;
    });
    this.#changes.set(
      id,
      job.then(
        () => {},
        () => {},
      ),
    );
    return job;
  }

  async revisionHtml(stored: Stored, n: number): Promise<string> {
    return readFile(join(this.#dir(stored.session.id), "revisions", `${n}.html`), "utf8");
  }

  // A file of a revision, or null when the revision has no such file. `rel` must already be checked.
  async revisionFile(stored: Stored, n: number, rel: string): Promise<Buffer | null> {
    const path = join(this.#dir(stored.session.id), "revisions", `${n}.files`, ...rel.split("/"));
    try {
      return await readFile(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  // Saves a picture under its content hash. The same bytes are stored once; returns the file name.
  async savePicture(stored: Stored, bytes: Buffer): Promise<string> {
    const file = `${createHash("sha256").update(bytes).digest("hex")}.png`;
    const dir = join(this.#dir(stored.session.id), "pictures");
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await this.hasPicture(stored, file))) await writeAtomic(join(dir, file), bytes);
    return file;
  }

  async hasPicture(stored: Stored, file: string): Promise<boolean> {
    try {
      return (await stat(this.pictureFile(stored, file))).isFile();
    } catch {
      return false;
    }
  }

  // The absolute path of a saved picture. `file` must already be checked by the caller.
  pictureFile(stored: Stored, file: string): string {
    return resolve(join(this.#dir(stored.session.id), "pictures", file));
  }

  async readPicture(stored: Stored, file: string): Promise<Buffer | null> {
    try {
      return await readFile(this.pictureFile(stored, file));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  async #writeRevision(id: string, n: number, html: string, files: AssetFile[]): Promise<void> {
    const dir = join(this.#dir(id), "revisions");
    await writeAtomic(join(dir, `${n}.html`), html);
    for (const file of files) {
      const target = join(dir, `${n}.files`, ...file.path.split("/"));
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await writeFile(target, file.data, { mode: 0o600 });
    }
  }

  // Saves go in order per session, and each one writes the newest state.
  #write(stored: Stored, session: Session): Promise<void> {
    const id = session.id;
    const job = (this.#writes.get(id) ?? Promise.resolve()).then(() =>
      writeAtomic(
        join(this.#dir(id), SESSION_FILE),
        JSON.stringify({ pageToken: stored.pageToken, session, source: stored.source }, null, 2),
      ),
    );
    this.#writes.set(
      id,
      job.catch(() => {}),
    );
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

async function writeAtomic(path: string, data: string | Buffer): Promise<void> {
  const temp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  const handle = await open(temp, "w", 0o600);
  try {
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temp, path);
}

export function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

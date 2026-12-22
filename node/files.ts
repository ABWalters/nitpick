// The command side reads the extra files of a page and sends them to the server as base64.
// A file keeps its path relative to the page's folder, so the page's own links still work.
import { readFile, readdir, lstat, realpath } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export interface WireFile {
  path: string;
  data: string; // base64
}

// Reads every --asset file and every file under each --assets folder. Throws on the first problem.
export async function gatherFiles(
  htmlFile: string,
  assets: string[],
  folders: string[],
): Promise<WireFile[]> {
  const base = dirname(resolve(htmlFile));
  const found = new Map<string, WireFile>();
  for (const file of assets) {
    await addFile(base, resolve(file), found);
  }
  for (const folder of folders) {
    const root = resolve(folder);
    const info = await lstat(root).catch(() => null);
    if (!info?.isDirectory()) throw new Error(`--assets needs a folder: ${folder}`);
    for (const file of await listFiles(root)) await addFile(base, file, found);
  }
  return [...found.values()];
}

async function addFile(base: string, file: string, found: Map<string, WireFile>): Promise<void> {
  const rel = relative(base, file).split(sep).join("/");
  if (rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
    throw new Error(`${file} is outside the page's folder ${base}`);
  }
  const info = await lstat(file).catch(() => null);
  if (!info) throw new Error(`cannot read ${file}`);
  if (info.isSymbolicLink()) throw new Error(`${file} is a symbolic link; pass the real file`);
  if (!info.isFile()) throw new Error(`${file} is not a regular file`);
  // A parent folder can be a link that leads out of the page's folder. Check the real location.
  const real = await realpath(file);
  const realBase = await realpath(base);
  const inside = relative(realBase, real);
  if (inside === "" || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error(`${file} is outside the page's folder ${base}`);
  }
  found.set(rel, { path: rel, data: (await readFile(file)).toString("base64") });
}

// Every regular file under a folder. Symbolic links are returned as they are, so the caller refuses them.
// Dot entries (.env, .git and the like) are skipped: they are rarely meant for a reviewer.
async function listFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const path = join(root, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(path)));
    else out.push(path);
  }
  return out;
}

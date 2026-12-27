#!/usr/bin/env node
// The `nitpick` command. Every command except `serve` and `stop` talks to the server over the
// agent socket, and starts that server first when none runs.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { request, type Reply } from "./client.js";
import {
  defaultsFor,
  flagsOf,
  publicUrlOf,
  parsePortSpec,
  pathsFrom,
  type Paths,
  type PortSpec,
  type Requested,
} from "./config.js";
import { gatherFiles, type WireFile } from "./files.js";
import { formatDuration, parseDuration } from "./duration.js";
import { ensureServer, stopRunning, type Running } from "./launch.js";
import { MAX_PAGE_BYTES } from "./limits.js";
import { startServer } from "./server.js";
import { takeLock } from "./lock.js";
import { reclaimOrphanServe } from "./tailscale.js";
import { hashPage, recordSource, sourceOf } from "./sources.js";
import { VERSION } from "./version.js";

const USAGE = `usage:
  nitpick open <file.html> [files...]          publish a page as a new session
  nitpick publish <id> <file.html> [files...]  publish a new version of a session
  nitpick wait <file.html> [files...]          publish (or update) the page, then wait for Send
  nitpick wait <id>                            wait until a round is sent, then exit
  nitpick read <id>                            print the rounds not yet confirmed
  nitpick show <id>                            print the whole history of a session
  nitpick reply <id> <thread> [--seen <post>] [--resolve] <text|->
                                               answer in a thread; "-" reads the text from stdin
  nitpick ack <id> through <n>                 confirm rounds up to round n
  nitpick pending                              list sessions with unconfirmed rounds
  nitpick serve                                run the server in the foreground
  nitpick stop                                 stop the background server

server flags (open, publish, wait, serve):
  --port <n|from-to|auto>
                   loopback port of the page server (default 8787). A range such as 8787-8800
                   takes its first free port, both ends included. auto picks any free one.
                   With --tailscale, the same number is the tailnet HTTPS port, and a range
                   skips the ports that tailscale already serves.
  --public-url <https://origin>
                   the address that links use, as given, such as https://box.example.test or
                   http://box.local:8787. Without --tailscale, your own proxy must serve that
                   address and forward it to 127.0.0.1:<port>. Not allowed with --tailscale.
  --tailscale      runs tailscale serve in the foreground for this server: the same port over
                   HTTPS at this computer's tailnet name. The mapping ends with the server, and
                   it never replaces an existing mapping. auto picks a port that tailscale does
                   not use.
  --timeout <duration>
                   the server stops after this long with no activity, such as 30m, 24h or 7d
                   (units s, m, h, d; up to 365d). Activity is an agent command, or a reviewer
                   loading a page or sending a round. Background refresh and a blocked wait do
                   not count. Commands share one server, so the longest timeout wins. A command
                   without the flag changes nothing. Without any, the server runs until stopped.
  Without --public-url or --tailscale, links are on this computer only. A running server keeps its
  flags: a flag that differs from them is refused until nitpick stop. A different --timeout is not.

exit codes: 0 done, 1 error, 2 usage, 3 a wait ended because the server timed out.

files: --asset <file> (repeatable) and --assets <folder> (repeatable). Paths are relative to the
page's folder.`;

interface Parsed {
  positional: string[];
  assets: string[];
  folders: string[];
  resolve: boolean;
  seen?: string;
  port?: PortSpec;
  publicUrl?: string;
  tailscale: boolean;
  timeoutMs?: number;
  implicit: boolean;
}

class UsageError extends Error {}

// The exit code of a wait that ended because the server timed out, so a script can tell it apart.
const TIMED_OUT_EXIT = 3;

// The commands that take server flags.
const FLAG_COMMANDS = new Set(["open", "publish", "wait", "serve"]);

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  try {
    const args = parse(rest);
    if (args.implicit && command !== "serve") {
      throw new UsageError("--implicit is set by nitpick itself, for serve only");
    }
    if (usesFlags(args) && !FLAG_COMMANDS.has(command ?? "")) {
      throw new UsageError(
        `the server flags are for open, publish, wait and serve, not ${command}`,
      );
    }
    switch (command) {
      case "serve":
        return await serve(args);
      case "stop":
        return await stop();
      case "open":
        return await open(args);
      case "publish":
        return await publishCommand(args);
      case "wait":
        return await waitCommand(args);
      case "read":
        return await read(one(args, "read <id>"));
      case "show":
        return await show(one(args, "show <id>"));
      case "reply":
        return await replyCommand(args);
      case "ack":
        return await ackCommand(args.positional);
      case "pending":
        return await pending();
      default:
        throw new UsageError(USAGE);
    }
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(err.message);
      return 2;
    }
    console.error(`nitpick: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

const VALUE_OPTIONS = ["--asset", "--assets", "--seen", "--port", "--public-url", "--timeout"];

function parse(args: string[]): Parsed {
  const parsed: Parsed = {
    positional: [],
    assets: [],
    folders: [],
    resolve: false,
    tailscale: false,
    implicit: false,
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--resolve") parsed.resolve = true;
    else if (arg === "--tailscale") parsed.tailscale = true;
    else if (arg === "--implicit") parsed.implicit = true;
    else if (VALUE_OPTIONS.includes(arg)) {
      const value = args[++i];
      if (value === undefined || value === "") throw new UsageError(`${arg} needs a value`);
      if (arg === "--asset") parsed.assets.push(value);
      else if (arg === "--assets") parsed.folders.push(value);
      else if (arg === "--seen") parsed.seen = value;
      else if (arg === "--public-url") parsed.publicUrl = publicUrlOf(value);
      else if (arg === "--timeout") parsed.timeoutMs = parseDuration(value);
      else parsed.port = parsePortSpec(value);
    } else if (arg.startsWith("--") && arg !== "-") {
      throw new UsageError(`unknown option ${arg}\n${USAGE}`);
    } else parsed.positional.push(arg);
  }
  if (parsed.publicUrl !== undefined && parsed.tailscale) {
    throw new UsageError(
      "--public-url cannot be used with --tailscale, which sets the address itself",
    );
  }
  return parsed;
}

// Whether the command names a port, a public address or tailscale. A timeout alone does not count,
// since it does not choose where the server listens.
function hasLinkFlags(args: Parsed): boolean {
  return args.port !== undefined || args.publicUrl !== undefined || args.tailscale;
}

function usesFlags(args: Parsed): boolean {
  return (
    args.port !== undefined ||
    args.publicUrl !== undefined ||
    args.tailscale ||
    args.timeoutMs !== undefined
  );
}

// The flags a command gave. Omitted flags stay undefined, so they accept the running server.
function requestedOf(args: Parsed): Requested {
  const requested: Requested = {};
  if (args.port !== undefined) requested.port = args.port;
  if (args.publicUrl !== undefined) requested.publicUrl = args.publicUrl;
  if (args.tailscale) requested.tailscale = true;
  if (args.timeoutMs !== undefined) requested.timeoutMs = args.timeoutMs;
  return requested;
}

async function serve(args: Parsed): Promise<number> {
  if (args.positional.length > 0) throw new UsageError(USAGE);
  let shutDown: () => void = () => {};
  const stopped = new Promise<void>((resolveStop) => (shutDown = resolveStop));
  process.once("SIGINT", shutDown);
  process.once("SIGTERM", shutDown);
  const config = { ...pathsFrom(process.env), ...defaultsFor(requestedOf(args)) };
  const server = await startServer(config, {
    onStop: shutDown,
    timeoutMs: args.timeoutMs,
    implicit: args.implicit,
  });
  console.log(`nitpick: version ${VERSION}, pages at ${server.origin} (port ${server.port})`);
  console.log(`nitpick: agent socket ${server.socketPath}`);
  if (server.timeoutMs !== undefined) {
    console.log(`nitpick: stops after ${formatDuration(server.timeoutMs)} with no activity`);
  }
  await stopped;
  await server.close();
  return 0;
}

async function stop(): Promise<number> {
  const paths = pathsFrom(process.env);
  const stopped = await stopRunning(paths);
  if (!stopped && (await lockHeld(paths.stateDir))) {
    console.error(
      `nitpick: a server that runs inside a program holds ${paths.stateDir}. It has no agent ` +
        "socket, so this command cannot stop it. Stop it in that program.",
    );
    return 1;
  }
  console.log(stopped ? "Stopped the nitpick server." : "No nitpick server is running.");
  const ended = await reclaimOrphanServe(paths.stateDir);
  if (ended !== undefined) {
    console.log(`Ended the tailscale serve on port ${ended} that a killed server left behind.`);
  }
  return 0;
}

// Whether a live process holds the state folder's server lock.
async function lockHeld(stateDir: string): Promise<boolean> {
  const lock = await takeLock(join(stateDir, "server.lock"));
  if (lock === undefined) return true;
  await lock.release();
  return false;
}

async function open(args: Parsed): Promise<number> {
  const [file] = args.positional;
  if (!file || args.positional.length !== 1) {
    throw new UsageError("usage: nitpick open <file.html> [--asset <file>] [--assets <folder>]");
  }
  const page = await pageRequest(file, args);
  const paths = pathsFrom(process.env);
  const { server, reply } = await sendWith(paths, requestedOf(args), { cmd: "open", ...page });
  const id = String(reply.id);
  await recordSource(paths.stateDir, resolve(file), { id, hash: hashPage(page.html, page.files) });
  printWarnings(reply.warnings);
  console.log(`Published "${String(reply.title)}" as session ${id}, version 1.`);
  console.log(`Open in your browser: ${String(reply.url)}`);
  console.log(`Served with: ${flagsOf(server)}`);
  console.log(`Next, in the background, then end your turn: nitpick wait ${file}`);
  return 0;
}

async function publishCommand(args: Parsed): Promise<number> {
  const [id, file] = args.positional;
  if (!id || !file || args.positional.length !== 2) {
    throw new UsageError(
      "usage: nitpick publish <id> <file.html> [--asset <file>] [--assets <folder>]",
    );
  }
  const page = await pageRequest(file, args);
  const paths = pathsFrom(process.env);
  const { server, reply } = await sendWith(paths, requestedOf(args), {
    cmd: "publish",
    id,
    ...page,
  });
  await recordSource(paths.stateDir, resolve(file), { id, hash: hashPage(page.html, page.files) });
  printWarnings(reply.warnings);
  console.log(`Published version ${String(reply.revision)} of session ${id}.`);
  console.log(`Open in your browser: ${String(reply.url)}`);
  console.log(`Served with: ${flagsOf(server)}`);
  console.log(`Next, in the background, then end your turn: nitpick wait ${file}`);
  return 0;
}

// `wait <file>` publishes the page (or updates its session, so the link stays the same), prints
// the link at once, then blocks until a round is sent. `wait <id>` only blocks.
async function waitCommand(args: Parsed): Promise<number> {
  const [target, ...more] = args.positional;
  if (!target || more.length > 0) {
    throw new UsageError("usage: nitpick wait <file.html> | nitpick wait <id>");
  }
  if (!isFile(target)) {
    if (args.assets.length > 0 || args.folders.length > 0) {
      throw new UsageError("--asset and --assets are for a page file, not a session id");
    }
    const paths = pathsFrom(process.env);
    // A wait with no server flags is link-less, like read: it starts the server implicitly.
    await ensureServer(paths, { ...requestedOf(args), implicit: !hasLinkFlags(args) });
    return await waitFor(paths, target);
  }
  return await waitForFile(target, args);
}

async function waitForFile(file: string, args: Parsed): Promise<number> {
  const paths = pathsFrom(process.env);
  const page = await pageRequest(file, args);
  const hash = hashPage(page.html, page.files);
  const path = resolve(file);
  const known = await sourceOf(paths.stateDir, path);
  const requested = requestedOf(args);
  const server = await ensureServer(paths, requested);

  let id: string;
  let url: string;
  const link = known ? await send(paths, { cmd: "link", id: known.id }) : undefined;
  if (known && link?.found === true) {
    id = known.id;
    url = String(link.url);
    if (known.hash !== hash) {
      const reply = await send(paths, { cmd: "publish", id, ...page });
      await recordSource(paths.stateDir, path, { id, hash });
      printWarnings(reply.warnings);
      await say(`Published version ${String(reply.revision)} of session ${id}. Same link.`);
      url = String(reply.url);
    } else {
      await say(`The page has not changed since its last version of session ${id}. Same link.`);
    }
  } else {
    const reply = await send(paths, { cmd: "open", ...page });
    id = String(reply.id);
    url = String(reply.url);
    await recordSource(paths.stateDir, path, { id, hash });
    printWarnings(reply.warnings);
    await say(`Published "${String(reply.title)}" as session ${id}, version 1.`);
  }
  await say(`Open in your browser: ${url}`);
  await say(linkNote(server));
  if (server.timeoutMs !== undefined) {
    await say(
      `This server stops after ${formatDuration(server.timeoutMs)} with no activity. ` +
        "A reviewer's page load or Send keeps it running.",
    );
  }
  return await waitFor(paths, id);
}

// Blocks until the session has an unread round, then prints the command for it. When the server
// stops for its timeout first, says so and exits with TIMED_OUT_EXIT.
async function waitFor(paths: Paths, id: string): Promise<number> {
  const reply = await request(paths.socketPath, { cmd: "wait", id });
  if (reply.timedOut === true) {
    console.error(`nitpick: ${String(reply.error)}`);
    return TIMED_OUT_EXIT;
  }
  if (reply.ok !== true)
    throw new Error(String(reply.error ?? "the nitpick server refused the command"));
  await say(
    `nitpick: session ${id} has ${String(reply.unread)} unread round(s). Run: nitpick read ${id}`,
  );
  return 0;
}

// What a link needs from the server, and how to bring the same link back after a stop.
function linkNote(server: Running): string {
  return (
    `This link is served with: ${flagsOf(server)}. After nitpick stop, start the server with ` +
    "these flags again to reopen it."
  );
}

// The page and its extra files, ready to send.
async function pageRequest(
  file: string,
  args: Parsed,
): Promise<{ html: string; files: WireFile[] }> {
  const html = await readPage(file);
  const files = await gatherFiles(file, args.assets, args.folders);
  return { html, files };
}

function printWarnings(value: unknown): void {
  for (const warning of (value as string[] | undefined) ?? [])
    console.error(`nitpick: warning: ${warning}`);
}

async function readPage(file: string): Promise<string> {
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch {
    throw new Error(`cannot read ${file}`);
  }
  if (bytes.length > MAX_PAGE_BYTES) throw new Error("the page is larger than 5 MiB");
  return bytes.toString("utf8");
}

function isFile(path: string): boolean {
  return existsSync(path);
}

async function read(id: string): Promise<number> {
  const reply = await call({ cmd: "read", id });
  const rounds = reply.rounds as unknown[];
  if (rounds.length === 0) {
    console.log(`No unconfirmed rounds for ${id}.`);
    return 0;
  }
  console.log(String(reply.text));
  const remaining = Number(reply.remaining);
  const last = Number(String(reply.lastRound));
  console.log("");
  if (remaining > 0) {
    console.log(`${remaining} more unconfirmed round(s) follow. Read again after confirming.`);
  }
  console.log("Confirm what you have read with:");
  console.log(`  nitpick ack ${id} through ${last}`);
  return 0;
}

async function show(id: string): Promise<number> {
  const reply = await call({ cmd: "show", id });
  console.log(String(reply.text));
  return 0;
}

async function replyCommand(args: Parsed): Promise<number> {
  const [id, thread, ...words] = args.positional;
  if (!id || !thread || words.length === 0) {
    throw new UsageError("usage: nitpick reply <id> <thread> [--seen <post>] [--resolve] <text|->");
  }
  if (args.resolve && args.seen === undefined) {
    throw new UsageError(
      "nitpick reply: --resolve needs --seen <post>; copy the command that nitpick read printed",
    );
  }
  const body = words.length === 1 && words[0] === "-" ? await readStdin() : words.join(" ");
  const reply = await call({
    cmd: "reply",
    id,
    thread,
    body,
    resolve: args.resolve,
    ...(args.seen === undefined ? {} : { seen: args.seen }),
  });
  if (args.resolve && reply.resolved !== true) {
    console.log(`Replied in thread ${thread}, but did NOT resolve it: ${String(reply.refusal)}`);
  } else if (reply.resolved === true) {
    console.log(`Replied in thread ${thread} and resolved it.`);
  } else {
    console.log(`Replied in thread ${thread}.`);
  }
  return 0;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString("utf8").trim();
}

async function ackCommand(args: string[]): Promise<number> {
  const [id, word, value] = args;
  const through = Number(value);
  if (!id || word !== "through" || value === undefined || !Number.isInteger(through)) {
    throw new UsageError("usage: nitpick ack <id> through <n>");
  }
  await call({ cmd: "ack", id, through });
  console.log(`Confirmed rounds through ${through} for ${id}.`);
  return 0;
}

async function pending(): Promise<number> {
  const reply = await call({ cmd: "pending" });
  const sessions = reply.sessions as { id: string; title: string; unread: number }[];
  if (sessions.length === 0) {
    console.log("No sessions have unconfirmed rounds.");
    return 0;
  }
  for (const s of sessions) console.log(`${s.id}  ${s.unread} unread  ${s.title}`);
  return 0;
}

// Sends one command, with no flags asked for: a running server is used as it is.
async function call(body: Record<string, unknown>): Promise<Reply> {
  const paths = pathsFrom(process.env);
  await ensureServer(paths, { implicit: true });
  return send(paths, body);
}

// Ensures a server with the flags, then sends one command to it.
async function sendWith(
  paths: Paths,
  requested: Requested,
  body: Record<string, unknown>,
): Promise<{ server: Running; reply: Reply }> {
  const server = await ensureServer(paths, requested);
  return { server, reply: await send(paths, body) };
}

async function send(paths: Paths, body: Record<string, unknown>): Promise<Reply> {
  const reply = await request(paths.socketPath, body);
  if (!reply.ok) throw new Error(reply.error ?? "the nitpick server refused the command");
  return reply;
}

// Writes one line and waits until it is out, so a caller reading the output sees it before this
// command blocks.
function say(line: string): Promise<void> {
  return new Promise((resolveWrite) => process.stdout.write(`${line}\n`, () => resolveWrite()));
}

function one(args: Parsed, usage: string): string {
  const [value] = args.positional;
  if (!value || args.positional.length !== 1) throw new UsageError(`usage: nitpick ${usage}`);
  return value;
}

process.exitCode = await main(process.argv.slice(2));

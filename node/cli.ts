#!/usr/bin/env node
// The `nitpick` command. Every command except `serve` talks to the server over the agent socket.
import { readFile } from "node:fs/promises";
import { request } from "./client.js";
import { loadConfig } from "./config.js";
import { gatherFiles, type WireFile } from "./files.js";
import { ensureServer, stopRunning } from "./launch.js";
import { MAX_PAGE_BYTES } from "./limits.js";
import { setup } from "./setup.js";
import { startServer } from "./server.js";
import { VERSION } from "./version.js";

const USAGE = `usage:
  nitpick setup [--url <https://...>] [--clear-url] [--port <n>]
                                             save the address for other devices, and the port
  nitpick stop                               stop the background server
  nitpick serve                              run the server in the foreground
  nitpick open <file.html> [files...]        publish a page and print its link
  nitpick publish <id> <file.html> [files...] publish a new version of a session
  nitpick wait <id>                          wait until a round is sent, then exit
  nitpick read <id>                          print the rounds not yet confirmed
  nitpick show <id>                          print the whole history of a session
  nitpick reply <id> <thread> [--seen <post>] [--resolve] <text|->
                                             answer in a thread; "-" reads the text from stdin
  nitpick ack <id> through <n>               confirm rounds up to round n
  nitpick pending                            list sessions with unconfirmed rounds

files: --asset <file> (repeatable) and --assets <folder> (repeatable). Paths are relative to the
page's folder.`;

interface Parsed {
  positional: string[];
  assets: string[];
  folders: string[];
  resolve: boolean;
  seen?: string;
  url?: string;
  port?: string;
  clearUrl: boolean;
}

class UsageError extends Error {}

async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  try {
    const args = parse(rest);
    switch (command) {
      case "setup":
        return await setupCommand(args);
      case "stop":
        return await stop();
      case "serve":
        return await serve();
      case "open":
        return await open(args);
      case "publish":
        return await publishCommand(args);
      case "wait":
        return await wait(one(args, "wait <id>"));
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

const VALUE_OPTIONS = ["--asset", "--assets", "--seen", "--url", "--port"];

function parse(args: string[]): Parsed {
  const parsed: Parsed = {
    positional: [],
    assets: [],
    folders: [],
    resolve: false,
    clearUrl: false,
  };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i] ?? "";
    if (arg === "--resolve") parsed.resolve = true;
    else if (arg === "--clear-url") parsed.clearUrl = true;
    else if (VALUE_OPTIONS.includes(arg)) {
      const value = args[++i];
      if (value === undefined || value === "") throw new UsageError(`${arg} needs a value`);
      if (arg === "--asset") parsed.assets.push(value);
      else if (arg === "--assets") parsed.folders.push(value);
      else if (arg === "--seen") parsed.seen = value;
      else if (arg === "--url") parsed.url = value;
      else parsed.port = value;
    } else if (arg.startsWith("--") && arg !== "-") {
      throw new UsageError(`unknown option ${arg}\n${USAGE}`);
    } else parsed.positional.push(arg);
  }
  return parsed;
}

async function serve(): Promise<number> {
  let shutDown: () => void = () => {};
  const stopped = new Promise<void>((resolve) => (shutDown = resolve));
  process.once("SIGINT", shutDown);
  process.once("SIGTERM", shutDown);
  const server = await startServer(loadConfig(process.env), { onStop: shutDown });
  console.log(`nitpick: version ${VERSION}, pages at ${server.origin} (127.0.0.1:${server.port})`);
  console.log(`nitpick: agent socket ${server.socketPath}`);
  await stopped;
  await server.close();
  return 0;
}

async function stop(): Promise<number> {
  const stopped = await stopRunning(loadConfig(process.env));
  console.log(stopped ? "Stopped the nitpick server." : "No nitpick server is running.");
  return 0;
}

async function setupCommand(args: Parsed): Promise<number> {
  if (args.positional.length > 0) {
    throw new UsageError("usage: nitpick setup [--url <https://...>] [--clear-url] [--port <n>]");
  }
  await setup(process.env, { url: args.url, port: args.port, clearUrl: args.clearUrl });
  return 0;
}

async function open(args: Parsed): Promise<number> {
  const [file] = args.positional;
  if (!file || args.positional.length !== 1) {
    throw new UsageError("usage: nitpick open <file.html> [--asset <file>] [--assets <folder>]");
  }
  const reply = await call({ cmd: "open", ...(await pageRequest(file, args)) });
  const id = String(reply.id);
  printWarnings(reply.warnings);
  console.log(`Published "${String(reply.title)}" as session ${id}, version 1.`);
  console.log(`Open in your browser: ${String(reply.url)}`);
  console.log(`Next, in the background, then end your turn: nitpick wait ${id}`);
  return 0;
}

async function publishCommand(args: Parsed): Promise<number> {
  const [id, file] = args.positional;
  if (!id || !file || args.positional.length !== 2) {
    throw new UsageError(
      "usage: nitpick publish <id> <file.html> [--asset <file>] [--assets <folder>]",
    );
  }
  const reply = await call({ cmd: "publish", id, ...(await pageRequest(file, args)) });
  printWarnings(reply.warnings);
  console.log(`Published version ${String(reply.revision)} of session ${id}.`);
  console.log(`Open in your browser: ${String(reply.url)}`);
  console.log(`Next, in the background, then end your turn: nitpick wait ${id}`);
  return 0;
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

async function wait(id: string): Promise<number> {
  const reply = await call({ cmd: "wait", id });
  console.log(
    `nitpick: session ${id} has ${String(reply.unread)} unread round(s). ` +
      `Run: nitpick read ${id}`,
  );
  return 0;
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

async function call(body: Record<string, unknown>) {
  const config = loadConfig(process.env);
  await ensureServer(config);
  const reply = await request(config.socketPath, body);
  if (!reply.ok) throw new Error(reply.error ?? "the nitpick server refused the command");
  return reply;
}

function one(args: Parsed, usage: string): string {
  const [value] = args.positional;
  if (!value || args.positional.length !== 1) throw new UsageError(`usage: nitpick ${usage}`);
  return value;
}

process.exitCode = await main(process.argv.slice(2));

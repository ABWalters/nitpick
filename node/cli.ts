#!/usr/bin/env node
// The `nitpick` command. Every command except `serve` talks to the server over the agent socket.
import { readFile } from "node:fs/promises";
import { request } from "./client.js";
import { loadConfig } from "./config.js";
import { MAX_PAGE_BYTES } from "./limits.js";
import { startServer } from "./server.js";

const USAGE = `usage:
  nitpick serve                    run the server in the foreground
  nitpick open <file.html>         publish a page and print its link
  nitpick wait <id>                wait until a round is sent, then exit
  nitpick read <id>                print the rounds not yet confirmed
  nitpick ack <id> through <n>     confirm rounds up to round n
  nitpick pending                  list sessions with unconfirmed rounds`;

interface Round {
  n: number;
  at: string;
  revision: number;
  note?: string;
}

class UsageError extends Error {}

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  try {
    switch (command) {
      case "serve":
        return await serve();
      case "open":
        return await open(args[0]);
      case "wait":
        return await wait(one(args, "wait <id>"));
      case "read":
        return await read(one(args, "read <id>"));
      case "ack":
        return await ackCommand(args);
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

async function serve(): Promise<number> {
  const server = await startServer(loadConfig(process.env));
  console.log(`nitpick: pages at ${server.origin} (127.0.0.1:${server.port})`);
  console.log(`nitpick: agent socket ${server.socketPath}`);
  await new Promise<void>((resolve) => {
    process.once("SIGINT", () => resolve());
    process.once("SIGTERM", () => resolve());
  });
  await server.close();
  return 0;
}

async function open(file: string | undefined): Promise<number> {
  if (!file) throw new UsageError("usage: nitpick open <file.html>");
  const html = await readPage(file);
  const reply = await call({ cmd: "open", html });
  const id = String(reply.id);
  console.log(`Published "${String(reply.title)}" as session ${id}, revision 1.`);
  console.log(`Open in your browser: ${String(reply.url)}`);
  console.log(`Next, in the background, then end your turn: nitpick wait ${id}`);
  return 0;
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
  const rounds = reply.rounds as Round[];
  const remaining = Number(reply.remaining);
  if (rounds.length === 0) {
    console.log(`No unconfirmed rounds for ${id}.`);
    return 0;
  }
  console.log(`Session ${id}: ${String(reply.title)}`);
  for (const round of rounds) {
    console.log("");
    console.log(`Round ${round.n} (sent ${round.at}, page revision ${round.revision}):`);
    console.log(round.note ?? "");
  }
  const last = rounds[rounds.length - 1]?.n ?? 0;
  console.log("");
  if (remaining > 0) {
    console.log(`${remaining} more unconfirmed round(s) follow. Read again after confirming.`);
  }
  console.log("Confirm what you have read with:");
  console.log(`  nitpick ack ${id} through ${last}`);
  return 0;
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
  const reply = await request(loadConfig(process.env).socketPath, body);
  if (!reply.ok) throw new Error(reply.error ?? "the nitpick server refused the command");
  return reply;
}

function one(args: string[], usage: string): string {
  const [value] = args;
  if (!value) throw new UsageError(`usage: nitpick ${usage}`);
  return value;
}

process.exitCode = await main(process.argv.slice(2));

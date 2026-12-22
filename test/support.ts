// Test helpers: a temporary state folder, the CLI as a child process, and raw HTTP requests.
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after } from "node:test";
import type { Config } from "../node/config.js";

const CLI = fileURLToPath(new URL("../node/cli.js", import.meta.url));

export const PAGE = `<!doctype html><html><head><title>Board</title></head>
<body><h1>Board</h1></body></html>`;

export interface Sandbox {
  config: Config;
  env: Record<string, string>;
  htmlFile: string;
}

// Every sandbox made by this test file. A command can start a background server in one of them,
// so the file stops them all when it ends.
const sandboxEnvs: Record<string, string>[] = [];

after(async () => {
  for (const env of sandboxEnvs) await cli(["stop"], env);
});

export async function sandbox(): Promise<Sandbox> {
  const base = existsSync("/tmp/opencode") ? "/tmp/opencode" : tmpdir();
  const dir = await mkdtemp(join(base, "nitpick-test-"));
  const stateDir = join(dir, "state");
  const socketPath = join(dir, "agent.sock");
  const htmlFile = join(dir, "board.html");
  await writeFile(htmlFile, PAGE);
  // Port 0 keeps a background server off the default port. The setup file is absent here.
  const env = {
    NITPICK_STATE_DIR: stateDir,
    NITPICK_SOCKET: socketPath,
    NITPICK_PORT: "0",
    NITPICK_CONFIG: join(dir, "config.json"),
  };
  sandboxEnvs.push(env);
  return {
    config: { port: 0, publicUrl: undefined, stateDir, socketPath },
    env,
    htmlFile,
  };
}

export interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

export function cli(args: string[], env: Record<string, string>): Promise<Run> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      [CLI, ...args],
      { env: { ...process.env, ...env } },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

// A CLI command that is still running. `done` settles when it exits.
export interface Running {
  child: ChildProcess;
  done: Promise<Run>;
}

export function startCli(args: string[], env: Record<string, string>): Running {
  const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, ...env } });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  const done = new Promise<Run>((resolve) =>
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr })),
  );
  return { child, done };
}

export interface Http {
  status: number;
  body: string;
}

// A raw request to the loopback server. Headers can be set freely, including Host and Origin.
export function http(
  port: number,
  method: string,
  path: string,
  payload: string | undefined,
  headers: Record<string, string> = {},
): Promise<Http> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => (body += chunk));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end(payload);
  });
}

// A Send with one page-level note, the simplest round the browser can make.
export function sendRound(port: number, token: string, id: string, note: string): Promise<Http> {
  const body = {
    id,
    revision: 1,
    posts: [
      {
        do: "start",
        id: `post-${id}`,
        thread: `thread-${id}`,
        kind: "note",
        anchor: { type: "page" },
        body: note,
      },
    ],
    answers: [],
  };
  return http(port, "POST", `/s/${token}/nitpick/rounds`, JSON.stringify(body), {
    "Content-Type": "application/json",
  });
}

// The parts a test needs from `nitpick open` output.
export function parseOpen(stdout: string): { id: string; token: string } {
  const id = /nitpick wait (\S+)/.exec(stdout)?.[1];
  const url = /Open in your browser: (\S+)/.exec(stdout)?.[1];
  const token = url ? new URL(url).pathname.split("/")[2] : undefined;
  if (!id || !token) throw new Error(`unexpected open output:\n${stdout}`);
  return { id, token };
}

// A stand-in for the tailscale command in a folder of its own. Its status is fixed, and every call
// is logged, so a test can see whether `tailscale serve` was run and with which arguments.
export async function fakeTailscale(
  dir: string,
  serveStatus: object,
  dnsName = "box.example.test.",
): Promise<{ env: Record<string, string>; log: string }> {
  const bin = join(dir, "bin");
  const statusFile = join(dir, "serve-status.json");
  const log = join(dir, "tailscale.log");
  await mkdir(bin, { recursive: true });
  await writeFile(statusFile, JSON.stringify(serveStatus));
  await writeFile(
    join(bin, "tailscale"),
    `#!/bin/sh
echo "$*" >> "${log}"
if [ "$1" = status ]; then echo '{"Self":{"DNSName":"${dnsName}"}}'; exit 0; fi
if [ "$1" = serve ] && [ "$2" = status ]; then cat "${statusFile}"; exit 0; fi
exit 0
`,
    { mode: 0o755 },
  );
  return { env: { PATH: `${bin}:${process.env.PATH ?? ""}` }, log };
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

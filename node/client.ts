// The command side of the agent socket: sends one request and reads one JSON line back.
import { createConnection } from "node:net";

export type Reply = { ok: boolean; error?: string } & Record<string, unknown>;

export function request(socketPath: string, body: Record<string, unknown>): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let buffer = "";
    let settled = false;
    const fail = (message: string) => {
      if (settled) return;
      settled = true;
      reject(new Error(message));
    };

    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(`${JSON.stringify(body)}\n`));
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      const end = buffer.indexOf("\n");
      if (end === -1 || settled) return;
      settled = true;
      socket.destroy();
      try {
        resolve(JSON.parse(buffer.slice(0, end)) as Reply);
      } catch {
        reject(new Error("the nitpick server sent a reply that is not JSON"));
      }
    });
    socket.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT" || err.code === "ECONNREFUSED") {
        fail(
          `the nitpick server is not running (no socket at ${socketPath}). ` +
            "Start it in the background with: nitpick serve",
        );
      } else {
        fail(err.message);
      }
    });
    socket.on("close", () => fail("the nitpick server stopped; run the command again"));
  });
}

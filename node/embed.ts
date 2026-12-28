/// <reference lib="esnext.disposable" />
// A nitpick server run inside another program, with no daemon and no agent socket. The host
// publishes pages to it and waits for the feedback on them. The page routes call the same service
// functions as the command's socket, so a page and its feedback behave the same way.
import { mkdir } from "node:fs/promises";
import { publicUrlOf, type Settings } from "./config.js";
import { MAX_PAGE_BYTES } from "./limits.js";
import { hostNameOf } from "./security.js";
import { startServer } from "./server.js";
import {
  ackFeedback,
  feedbackOf,
  publishSource,
  requireSession,
  whenUnread,
  type FeedbackSnapshot,
  type Published,
} from "./service.js";

// After close() the page server keeps answering this long, so a reviewer still sees the last
// confirmations. The page's own refresh runs about every ten seconds.
const DRAIN_MS = 1500;

// The HTML of a page: a string, or a function that gives it. A function is called again each time
// a reviewer loads the page, and a changed result becomes a new version under the same link.
export type PageContent = string | (() => string | Promise<string>);

export interface NitpickOptions {
  // The folder for this server's files. One server at a time may use it.
  stateDir: string;
  // A port, the first free port of a range, or any free port. Default: any free port.
  port?: number | "auto" | { from: number; to: number };
  // The address to listen on. Default: 127.0.0.1. Any other address serves pages over plain HTTP,
  // and the page token in each link is then the only protection. Use it on a network you trust.
  host?: string;
  // Host names that requests may carry, besides the loopback names and the link's own host. A port
  // given with a name is ignored.
  allowedHosts?: string[];
  // The address that links use, such as https://notes.example.test. Your own proxy must serve it.
  // Default: the address the server listens on (a wildcard host is reached on loopback).
  publicUrl?: string;
  // The largest page that publish accepts. Default: 5 MiB.
  maxPageBytes?: number;
}

// One round of feedback, as the host sees it. Its comments are in Feedback.text.
export interface FeedbackRound {
  readonly id: string;
  readonly n: number; // the number of the round on this page, counted from 1
  readonly revision: number; // the page version the reviewer was looking at
  readonly at: string; // when the round was sent, as an ISO time
  readonly report?: { readonly text: string; readonly data?: unknown };
}

export interface Feedback {
  readonly rounds: readonly FeedbackRound[]; // every round not yet confirmed, oldest first
  readonly text: string; // the same rounds as text: comments, answers and reports
  // Confirms the rounds in this feedback. Rounds that arrive later stay unconfirmed. Confirming
  // again changes nothing.
  ack(): Promise<void>;
}

export interface Page {
  readonly id: string;
  readonly url: string; // the link the reviewer opens
  readonly title: string;
  readonly revision: number; // the version this publish stored or found; a later one does not change it
  // Problems in the page's latest version, such as a link out of its folder or a file it names that
  // was not published. A reload that stores a new version changes them. Read them after a publish
  // or a reviewer's load, not as a permanent list.
  readonly warnings: readonly string[];
  // Resolves at once with the unconfirmed feedback, or when a Send arrives. Rejects when the signal
  // aborts, or when the server closes. Other waits are not affected by an abort.
  waitForFeedback(options?: { signal?: AbortSignal }): Promise<Feedback>;
}

export interface NitpickServer extends AsyncDisposable {
  readonly origin: string; // the address that links are built from, with no path
  // Publishes the page under a key, such as a survey's name. The first call makes its page; later
  // calls keep the page and its feedback, add a version when the HTML changed, and replace the
  // content that renders it. A string content removes the render function.
  publish(key: string, content: PageContent): Promise<Page>;
  // Rejects the calls still waiting, and refuses new calls. Accepted writes finish first, and the
  // folder is released last. Calls after this one share its promise.
  close(): Promise<void>;
}

export async function startNitpick(options: NitpickOptions): Promise<NitpickServer> {
  await mkdir(options.stateDir, { recursive: true, mode: 0o700 });
  // The render function of each page, with a generation that changes on every publish. A render
  // that finishes after a newer publish has replaced its function is dropped.
  const renderers = new Map<string, { generation: number; html: () => string | Promise<string> }>();
  let generation = 0;
  const renderFor = async (id: string): Promise<string | undefined> => {
    const current = renderers.get(id);
    if (current === undefined) return undefined;
    const html = await current.html();
    return renderers.get(id)?.generation === current.generation ? html : undefined;
  };

  // The warnings of each page's latest version. A link out of the folder is a warning here: the
  // host publishes no files, and the server serves only the files it stores.
  const warnings = new Map<string, readonly string[]>();
  const server = await startServer(
    {
      stateDir: options.stateDir,
      socketPath: "",
      publicUrl: options.publicUrl === undefined ? undefined : publicUrlOf(options.publicUrl),
      tailscale: false,
      ...portSettings(options.port),
    },
    {
      host: options.host,
      allowedHosts: (options.allowedHosts ?? []).map(hostNameOf),
      maxPageBytes: options.maxPageBytes ?? MAX_PAGE_BYTES,
      render: renderFor,
      outsideLinks: "warn",
      onWarnings: (id, found) => warnings.set(id, found),
      socket: false,
    },
  );
  const ctx = server.context;
  const waits = new Set<(reason: unknown) => void>();
  let closed = false;
  let closing: Promise<void> | undefined;

  const open = (): void => {
    if (closed) throw new Error("the nitpick server is closed");
  };

  // Copies of the feedback, so the host cannot change what the server holds.
  const feedbackFrom = (id: string, snapshot: FeedbackSnapshot): Feedback => ({
    rounds: structuredClone(snapshot.rounds).map((round) => ({
      id: round.id,
      n: round.n,
      revision: round.revision,
      at: round.at,
      ...(round.report === undefined ? {} : { report: round.report }),
    })),
    text: snapshot.text,
    ack: async () => {
      open();
      await ackFeedback(ctx, id, snapshot.lastRound);
    },
  });

  const waitForFeedback = (id: string, signal?: AbortSignal): Promise<Feedback> =>
    new Promise((resolve, reject) => {
      open();
      requireSession(ctx, id);
      if (signal?.aborted) return reject(signal.reason);
      let stop = () => {};
      let settled = false;
      const finish = (then: () => void) => {
        if (settled) return;
        settled = true;
        waits.delete(cancel);
        signal?.removeEventListener("abort", onAbort);
        then();
      };
      const cancel = (reason: unknown) =>
        finish(() => {
          stop();
          reject(reason);
        });
      // The wait rejects with the reason the signal was aborted with, and nothing else changes.
      const onAbort = () => cancel(signal?.reason);
      waits.add(cancel);
      signal?.addEventListener("abort", onAbort, { once: true });
      stop = whenUnread(ctx, id, () =>
        finish(() => {
          const snapshot = feedbackOf(ctx, id);
          if (snapshot === undefined) reject(new Error("the feedback is no longer there"));
          else resolve(feedbackFrom(id, snapshot));
        }),
      );
    });

  const pageFrom = (published: Published): Page => ({
    id: published.id,
    url: published.url,
    title: published.title,
    revision: published.revision,
    get warnings() {
      return [...(warnings.get(published.id) ?? [])];
    },
    waitForFeedback: (options) => waitForFeedback(published.id, options?.signal),
  });

  // Starts at once: from here no call is accepted and no page can write. Only reads still answer,
  // for the drain. Then the stores already running finish, and no render can store one afterwards,
  // so the folder is released with nothing still writing to it.
  async function shutDown(): Promise<void> {
    closed = true;
    ctx.closing = true;
    for (const cancel of [...waits]) cancel(new Error("the nitpick server closed"));
    await new Promise((resolve) => setTimeout(resolve, DRAIN_MS));
    await ctx.locks.settled();
    await server.close();
  }

  const nitpick: NitpickServer = {
    origin: server.origin,
    async publish(key, content) {
      open();
      if (key === "") throw new Error("the page key must not be empty");
      const html = typeof content === "string" ? content : await content();
      if (typeof html !== "string") throw new Error("the page content must be a string");
      open(); // the host's own render may have taken a while, and the server may have closed
      const published = await publishSource(ctx, key, html);
      // Only a stored page replaces the function that renders it. A string removes it.
      generation += 1;
      if (typeof content === "string") renderers.delete(published.id);
      else renderers.set(published.id, { generation, html: content });
      return pageFrom(published);
    },
    close() {
      closing ??= shutDown();
      return closing;
    },
    [Symbol.asyncDispose]: () => nitpick.close(),
  };
  return nitpick;
}

function portSettings(
  port: NitpickOptions["port"],
): Pick<Settings, "port"> & { portRange?: { from: number; to: number } } {
  if (port === undefined || port === "auto") return { port: 0 };
  if (typeof port === "number") {
    if (!validPort(port)) throw new Error(`the port ${port} is not a port number`);
    return { port };
  }
  if (!validPort(port.from) || !validPort(port.to) || port.from > port.to) {
    throw new Error(`the port range ${port.from}-${port.to} is not a range of ports`);
  }
  return { port: 0, portRange: port };
}

function validPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

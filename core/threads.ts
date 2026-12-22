// Threads are not stored. They are worked out from the session log, in order.
import type { Anchor, Kind, Session } from "./types.js";

export interface Message {
  id: string; // post id for the reviewer, reply id for the agent
  from: "you" | "agent";
  at: string;
  round?: number; // only for the reviewer's posts
  body: string; // empty for a plain resolve
  resolved: boolean; // true when this message resolved the thread
}

export interface Thread {
  id: string;
  kind: Kind;
  revision: number; // the page revision the thread was started on
  anchor: Anchor;
  at: string; // when it was started
  state: "open" | "resolved";
  messages: Message[];
  latestPost: string; // id of the last post from the reviewer; replies use it as `seen`
  // Who is expected to act next. "none" once the thread is resolved.
  awaiting: "agent" | "you" | "none";
}

export function threadsOf(session: Session): Thread[] {
  const threads = new Map<string, Thread>();
  for (const entry of session.log) {
    if (entry.type === "round") {
      for (const post of entry.posts) {
        const message = { id: post.id, from: "you" as const, at: entry.at, round: entry.n };
        if (post.do === "start") {
          threads.set(post.thread, {
            id: post.thread,
            kind: post.kind,
            revision: entry.revision,
            anchor: post.anchor,
            at: entry.at,
            state: "open",
            messages: [{ ...message, body: post.body, resolved: false }],
            latestPost: post.id,
            awaiting: "agent",
          });
          continue;
        }
        const thread = threads.get(post.thread);
        if (!thread) continue; // accept() refuses such rounds, so this cannot happen
        thread.latestPost = post.id;
        if (post.do === "add") {
          thread.state = "open";
          thread.messages.push({ ...message, body: post.body, resolved: false });
        } else {
          thread.state = "resolved";
          thread.messages.push({ ...message, body: "", resolved: true });
        }
      }
    } else {
      const thread = threads.get(entry.thread);
      if (!thread) continue; // reply() refuses unknown threads, so this cannot happen
      thread.messages.push({
        id: entry.id,
        from: "agent",
        at: entry.at,
        body: entry.body,
        resolved: entry.resolve,
      });
      if (entry.resolve) thread.state = "resolved";
    }
  }
  return [...threads.values()].map(withAwaiting);
}

function withAwaiting(thread: Thread): Thread {
  const last = thread.messages.at(-1);
  let awaiting: Thread["awaiting"] = "none";
  if (thread.state === "open") awaiting = last?.from === "you" ? "agent" : "you";
  return { ...thread, awaiting };
}

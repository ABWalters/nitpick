// The data model shared by the browser and the server. Types only.
// Nothing in this folder may use DOM or Node APIs or import Node modules.
// tsconfig.core.json checks this, and test/core-rules.test.ts checks the imports.

// One published page and everything said about it, in order.
export interface Session {
  format: 1;
  id: string;
  title: string;
  revisions: Revision[];
  log: (Round | Reply)[];
  ackedThrough: number; // number of the last round the agent confirmed; 0 means none
  closedAt?: string;
}

// A frozen copy of the page. Publishing again makes a new revision.
export interface Revision {
  n: number;
  sha256: string;
  at: string;
}

// One press of Send. Written once and never changed afterwards.
export interface Round {
  type: "round";
  id: string; // chosen by the browser, so a retry can be recognised
  n: number; // position among the rounds, counted from 1
  revision: number; // the page revision the reviewer was looking at
  at: string;
  note?: string;
  posts: Post[];
  answers: Answer[];
}

// A reply from the agent.
export interface Reply {
  type: "reply";
  id: string;
  at: string;
  thread: string;
  body: string;
  resolve: boolean; // true only when the thread was actually resolved
  seen: string; // id of the last post from the reviewer that the agent had read
}

export type Kind = "question" | "change" | "note";

export type Post =
  | {
      do: "start";
      id: string;
      thread: string;
      kind: Kind;
      anchor: Anchor;
      body: string;
    }
  | { do: "add"; id: string; thread: string; body: string } // reopens a resolved thread
  | { do: "resolve"; id: string; thread: string };

export interface Option {
  value: string;
  label: string;
}

export interface Answer {
  ask: string;
  prompt: string;
  offered: Option[];
  chosen: Option[];
  text?: string;
}

export type Box = [x: number, y: number, w: number, h: number];

export interface Ref {
  locator: { kind: "authored" | "selector"; value: string };
  label: string;
}

export type Anchor =
  | { type: "page" }
  | { type: "element"; on: Ref }
  | { type: "text"; exact: string; prefix: string; suffix: string; within?: Ref }
  | { type: "lines"; path: string; from: number; to: number; quote: string }
  | {
      type: "drawing";
      on: Ref;
      size: [w: number, h: number];
      viewport: [w: number, h: number];
      strokes: [x: number, y: number][][];
      touches: { ref: Ref; box: Box }[];
      picture: { file: string; source: "page" | "sketch" };
    };

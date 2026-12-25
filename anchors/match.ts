// Which occurrence of a quote is the stored one. It never ranks places against each other: a place
// either passes these rules or not, and two places that pass are a tie.
import type { Quote } from "./text.js";

export interface Candidate {
  start: Text;
  from: number;
  end: Text;
  to: number;
  before: string;
  after: string;
  // For a hidden place: the text beside it inside its own hidden part.
  own?: { before: string; after: string };
}

export type Verdict =
  | { status: "available"; candidate: Candidate; match: "exact" | "moved" }
  | { status: "missing" | "ambiguous" };

interface Headings {
  has(path: string): boolean;
  of(node: Text): string | undefined;
}

const MIN_SIDE = 12; // characters of context that must survive on each side
const MIN_BLOCK = 6; // shorter runs, such as " the ", turn up in any two pieces of text

// - While the stored heading is on the page, only places under it count.
// - "exact": the context and the heading are unchanged. A shown copy wins over a hidden one. A quote
//   stored without a heading path says nothing about headings, so its context alone decides.
// - "moved" after a renamed heading: both sides of the context are unchanged.
// - "moved" under the same heading: one side is unchanged and most of the other survives.
// - A hidden place also needs context inside its own hidden part, or the whole stored context there,
//   so that a bare copy kept in a hidden template does not pass on the text around it.
export function judge(quote: Quote, candidates: Candidate[], headings: Headings): Verdict {
  const headingThere = quote.context !== undefined && headings.has(quote.context);
  const prefix = flat(quote.prefix);
  const suffix = flat(quote.suffix);
  const bothSides = prefix.length >= MIN_SIDE && suffix.length >= MIN_SIDE;
  const exact: Candidate[] = [];
  const moved: Candidate[] = [];
  for (const candidate of candidates) {
    const { before, after, own } = candidate;
    const intact = before.endsWith(quote.prefix) && after.startsWith(quote.suffix);
    const survived = bothSides && survives(prefix, suffix, before, after);
    if (!intact && !survived) continue;
    if (own && !hasOwnContext(quote, own)) continue;
    const under = headings.of(candidate.start) === quote.context;
    if (!under && headingThere) continue;
    if (intact && (under || quote.context === undefined)) exact.push(candidate);
    else if (under ? survived : intact && bothSides) moved.push(candidate);
  }
  const shown = exact.filter((candidate) => !candidate.own);
  const passed = shown.length > 0 ? shown : [...exact, ...moved];
  const [only] = passed;
  if (!only) return { status: "missing" };
  if (passed.length > 1) return { status: "ambiguous" };
  return { status: "available", candidate: only, match: exact.includes(only) ? "exact" : "moved" };
}

const flat = (text: string) => text.replace(/\s+/g, " ");

function survives(prefix: string, suffix: string, before: string, after: string): boolean {
  const left = flat(before);
  const right = flat(after);
  const wholeLeft = left.endsWith(prefix);
  const wholeRight = right.startsWith(suffix);
  if (!wholeLeft && !wholeRight) return false;
  const enough = (side: string, now: string) =>
    shared(side, now) >= Math.max(MIN_SIDE, side.length / 2);
  return (
    (wholeLeft || enough(prefix, left.slice(-prefix.length))) &&
    (wholeRight || enough(suffix, right.slice(0, suffix.length)))
  );
}

function hasOwnContext(quote: Quote, own: { before: string; after: string }) {
  // Short context, such as a title above a few words, is enough when all of it is in there.
  const whole =
    quote.prefix.length + quote.suffix.length >= MIN_SIDE &&
    own.before.endsWith(quote.prefix) &&
    own.after.startsWith(quote.suffix);
  const prefix = flat(quote.prefix);
  const suffix = flat(quote.suffix);
  return (
    whole ||
    shared(prefix, flat(own.before).slice(-prefix.length)) >= MIN_SIDE ||
    shared(suffix, flat(own.after).slice(0, suffix.length)) >= MIN_SIDE
  );
}

// How many characters two short strings have in common: the longest common run, then the same again
// to its left and to its right, so the order is kept.
function shared(a: string, b: string): number {
  let length = 0;
  let inA = 0;
  let inB = 0;
  let row = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const next = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) {
      if (a[i - 1] !== b[j - 1]) continue;
      next[j] = row[j - 1]! + 1;
      if (next[j]! > length) {
        length = next[j]!;
        inA = i - length;
        inB = j - length;
      }
    }
    row = next;
  }
  if (length < MIN_BLOCK) return 0;
  return (
    length +
    shared(a.slice(0, inA), b.slice(0, inB)) +
    shared(a.slice(inA + length), b.slice(inB + length))
  );
}

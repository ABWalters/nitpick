// Which occurrence of a quote is the stored one, judged by the text and headings around it.
import type { Quote } from "./text.js";

// One occurrence: where it is, and the text it sits in, read one or more ways.
export interface Candidate {
  start: Text;
  from: number;
  end: Text;
  to: number;
  around: { text: string; at: number }[];
}

export type Verdict =
  | { status: "available"; candidate: Candidate }
  | { status: "missing" | "ambiguous" };

type HeadingOf = (node: Text) => string | undefined;

const MIN_BLOCK = 6; // shorter runs, such as " the ", turn up in any two pieces of text
const MIN_MATCHED = 12; // characters of context that must still be there
const MIN_SCORE = 0.5; // for example one side untouched
const LEAD = 0.2; // how far the best must be ahead of the next
const HEADING_BONUS = 0.25;

// The place where the stored prefix and suffix are both unchanged. Several such places are told
// apart by the heading path only. Null when the context is unchanged nowhere.
export function exactMatch(
  quote: Quote,
  candidates: Candidate[],
  headingOf: HeadingOf,
): Verdict | null {
  let full = candidates.filter(({ around }) =>
    around.some(
      ({ text, at }) =>
        text.slice(0, at).endsWith(quote.prefix) &&
        text.startsWith(quote.suffix, at + quote.exact.length),
    ),
  );
  if (full.length === 0) return null;
  if (full.length > 1 && quote.context !== undefined) {
    const under = full.filter((candidate) => headingOf(candidate.start) === quote.context);
    if (under.length === 1) full = under;
  }
  const [only] = full;
  return full.length === 1 && only
    ? { status: "available", candidate: only }
    : { status: "ambiguous" };
}

// The place whose changed context is clearly closest to the stored one.
export function scoredMatch(quote: Quote, candidates: Candidate[], headingOf: HeadingOf): Verdict {
  const prefix = flat(quote.prefix);
  const suffix = flat(quote.suffix);
  const size = prefix.length + suffix.length;
  const scored = candidates.map((candidate) => {
    let matched = 0;
    for (const { text, at } of candidate.around) {
      const end = at + quote.exact.length;
      // Read twice as far, so collapsed white space does not shorten what is compared.
      const before = flat(text.slice(Math.max(0, at - 2 * quote.prefix.length), at));
      const after = flat(text.slice(end, end + 2 * quote.suffix.length));
      const kept =
        shared(prefix, before.slice(Math.max(0, before.length - prefix.length))) +
        shared(suffix, after.slice(0, suffix.length));
      matched = Math.max(matched, kept);
    }
    let score = size > 0 ? matched / size : 0;
    // Reading the heading path is slow, so only for places with some text in common.
    if (score >= MIN_SCORE - HEADING_BONUS && quote.context !== undefined) {
      if (headingOf(candidate.start) === quote.context) score += HEADING_BONUS;
    }
    return { candidate, matched, score };
  });
  scored.sort((a, b) => b.score - a.score);
  const [best, next] = scored;
  if (!best || best.matched < MIN_MATCHED || best.score < MIN_SCORE) return { status: "missing" };
  if (next && best.score - next.score < LEAD) return { status: "ambiguous" };
  return { status: "available", candidate: best.candidate };
}

const flat = (text: string) => text.replace(/\s+/g, " ");

// How many characters two short strings have in common: the longest common run, then the same again
// to its left and to its right, so the order is kept.
function shared(a: string, b: string): number {
  const min = Math.max(1, Math.min(MIN_BLOCK, a.length));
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
  if (length < min) return 0;
  return (
    length +
    shared(a.slice(0, inA), b.slice(0, inB)) +
    shared(a.slice(inA + length), b.slice(inB + length))
  );
}

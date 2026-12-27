// Text for an agent: the rounds it has been asked to act on, one section per thread.
// Each thread shows its target, the conversation so far, the new comments and ready-made commands.
import { describeAnchor, indent } from "./format.js";
import { threadsOf, type Message, type Thread } from "./threads.js";
import type { Report, Round, Session } from "./types.js";

// Where a saved picture is, as the agent should open it. The server passes its own path function.
export type PictureFile = (file: string) => string;

// The text an agent reads for the given rounds. Rounds are not confirmed by this function.
export function toMarkdown(
  session: Session,
  rounds: Round[],
  pictureFile: PictureFile = (file) => file,
  commands = true, // whether each thread names the nitpick reply commands
): string {
  if (rounds.length === 0) return "No rounds.";
  const threads = new Map(threadsOf(session).map((t) => [t.id, t]));
  const numbers = rounds.map((r) => r.n).join(", ");
  const lines: string[] = [
    `Session ${session.id}: ${JSON.stringify(session.title)}`,
    `Rounds: ${numbers}`,
  ];

  const touched = touchedThreads(rounds);
  for (const [id, ids] of touched) {
    const thread = threads.get(id);
    if (!thread) continue;
    lines.push("", ...threadSection(session.id, thread, ids, pictureFile, commands));
  }

  for (const round of rounds) {
    if (round.note) lines.push("", `Note (round ${round.n}): ${indent(round.note)}`);
    if (round.report) lines.push("", ...reportLines(round.n, round.report));
    if (round.answers.length > 0) {
      lines.push("", `Answers (round ${round.n}):`);
      for (const answer of round.answers) {
        const chosen = answer.chosen.map((o) => o.label).join(", ") || "no option chosen";
        const text = answer.text ? `; text: ${JSON.stringify(answer.text)}` : "";
        lines.push(`- ${JSON.stringify(answer.prompt)} (${answer.ask}): ${chosen}${text}`);
      }
    }
  }
  return lines.join("\n");
}

// The page's report as the page sent it. The data is printed as JSON and never interpreted.
function reportLines(n: number, report: Report): string[] {
  const lines = [`Report (round ${n}): ${indent(report.text)}`];
  if (report.data !== undefined) {
    lines.push(`Report data (round ${n}):`, `    ${indent(JSON.stringify(report.data, null, 2))}`);
  }
  return lines;
}

// Thread id mapped to the ids of the posts this set of rounds added, in order of first touch.
function touchedThreads(rounds: Round[]): Map<string, Set<string>> {
  const touched = new Map<string, Set<string>>();
  for (const round of rounds) {
    for (const post of round.posts) {
      const ids = touched.get(post.thread) ?? new Set<string>();
      ids.add(post.id);
      touched.set(post.thread, ids);
    }
  }
  return touched;
}

// "Earlier" is what came before the first new comment. "New" runs from that comment to the end of
// the thread, so a reply the agent wrote after it is never left out.
function threadSection(
  sessionId: string,
  thread: Thread,
  postIds: Set<string>,
  pictureFile: PictureFile,
  commands: boolean,
): string[] {
  const firstNew = Math.max(
    0,
    thread.messages.findIndex((m) => postIds.has(m.id)),
  );
  const earlier = thread.messages.slice(0, firstNew);
  const fresh = thread.messages.slice(firstNew);
  const seen = fresh.filter((m) => m.from === "you").at(-1)?.id ?? thread.latestPost;

  const lines = [
    `## Thread ${thread.id} (${thread.kind}, ${thread.state}, page version ${thread.revision})`,
    `Target: ${describeAnchor(thread.anchor)}`,
  ];
  if (thread.anchor.type === "drawing") {
    lines.push(
      `Picture (open it to see what was drawn): ${pictureFile(thread.anchor.picture.file)}`,
      `Picture source: ${thread.anchor.picture.source === "page" ? "a copy of the page with the ink on it" : "a sketch of the labelled element boxes with the ink on it"}`,
    );
  }
  if (earlier.length > 0) {
    lines.push("Earlier conversation:", ...earlier.map(messageLine));
  }
  lines.push("New:", ...fresh.map(messageLine));
  if (!commands) return lines;
  lines.push(
    "Reply with:",
    `  nitpick reply ${sessionId} ${thread.id} --seen ${seen} "<your reply>"`,
    `  nitpick reply ${sessionId} ${thread.id} --seen ${seen} --resolve "<your reply>"`,
  );
  return lines;
}

function messageLine(message: Message): string {
  const who = message.from === "you" ? "reviewer" : "agent";
  const round = message.round === undefined ? "" : ` (round ${message.round})`;
  if (message.resolved && message.body === "")
    return `- ${who}${round}: marked the thread resolved`;
  return `- ${who}${round}: ${indent(message.body)}`;
}

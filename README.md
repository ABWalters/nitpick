# nitpick

Feedback on an HTML page, sent back to the coding agent that made it.

An agent publishes a page with `nitpick open`. The reviewer opens the link, comments on an element
or a piece of text, answers the page's questions and presses Send. The comments are saved first.
The agent then runs `nitpick wait`, reads the round, replies in each thread and confirms the round.
Nothing is lost if the agent is busy or restarts.

Status: step 2 of the build, the usable product. Element and text comments, questions, replies,
resolve and Copy work on desktop and phone. Drawing, starting a turn in an idle session, hooks and
publishing to npm come later.

## Requirements

- Node 24 or newer, and pnpm.

## Build and test

```sh
pnpm install
pnpm check        # typecheck (including the core folder rules), build and tests
```

`pnpm run build` compiles the server and the command with `tsc`, and bundles the browser code into
`dist/browser/nitpick.js` with Vite. The server serves that file as `/nitpick.js`.

## Run

```sh
pnpm run build
node dist/node/cli.js serve          # foreground; or see examples/nitpick.service
node dist/node/cli.js open board.html
```

Once installed as the `nitpick` command, use `nitpick` in place of `node dist/node/cli.js`.

## Commands

| Command                                                               | Purpose                                                                                                  |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `nitpick serve`                                                       | Run the page server in the foreground.                                                                   |
| `nitpick open <file.html> [files]`                                    | Publish a page as a new session. Prints the link and the next command.                                   |
| `nitpick publish <id> <file.html> [files]`                            | Publish a new version of a session. The link stays the same.                                             |
| `nitpick wait <id>`                                                   | Exit with a notice once a round is unread. Returns at once if one is.                                    |
| `nitpick read <id>`                                                   | Print the rounds not yet confirmed, with each thread's target and reply commands. Does not confirm them. |
| `nitpick show <id>`                                                   | Print the whole history of a session, confirmed or not. Use it after losing context.                     |
| `nitpick reply <id> <thread> [--seen <post>] [--resolve] <text or ->` | Answer in a thread. `-` reads the text from stdin.                                                       |
| `nitpick ack <id> through <n>`                                        | Confirm rounds up to round `n`.                                                                          |
| `nitpick pending`                                                     | List sessions that have unconfirmed rounds.                                                              |

### Files with a page

Only the HTML file is published on its own. A page that uses other files (CSS, images, scripts,
other pages) must pass them:

- `--asset <file>` publishes one file. Repeat it for more files.
- `--assets <folder>` publishes every file under a folder. Repeat it for more folders.

Each file keeps its path relative to the page's folder, so the page's own links work. A file
outside that folder is refused. A link in the page that leads outside the folder, such as
`../secret.css` or `/root-path.css`, is refused too. A link to a file that is not published is
a warning.

Names `nitpick/` and `v/` at the top of a page's files are reserved for the server.

### Replies and resolve

`read` prints one ready-made command per thread, with `--seen` set to the last post the agent has
read. `reply --resolve` is refused when the reviewer wrote again after that post. The reply is
still kept, and the command says so. Read the new post, then reply again.

## Browser API

A published page gets the default toolbar. A page can draw its own UI instead. It sets
`<html data-nitpick-ui="none">` and imports the same module the toolbar uses:

```js
import { connect } from "/nitpick.js";
const fb = connect();

const anchor = await fb.pick(); // the next element the reviewer taps or clicks
// or: const anchor = fb.fromSelection();      // the selected text
fb.comment({ kind: "change", anchor, body: "Make this heading shorter" });
fb.answer("density", ["compact"]); // a question, by its name
fb.reply(threadId, "Done");
fb.resolve(threadId);
const result = await fb.send(); // { ok: true, round } or { ok: false, error }
await fb.copy(); // unsent comments, or else the last round
fb.subscribe(() => render(fb.getSnapshot()));
```

`getSnapshot()` returns the page's threads (with `anchorState`), unsent drafts, questions, the
send state and the round state. It is the shape `useSyncExternalStore` expects.

`examples/own-ui/` is a page with its own UI. It uses only this API.

### Markup

- `data-nitpick-id="name"` gives an element a stable name. Comments then survive edits that move
  the element. Without it, the element is found by its position.
- `data-nitpick-ask="name"` on a `<fieldset>` makes a question. Its radio buttons or checkboxes are
  the options. A `<textarea>` or text input inside adds free text.
- `data-nitpick-exclude` on an element keeps it out of comments.

## Settings

| Variable             | Default                               | Meaning                                                                                                  |
| -------------------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `NITPICK_PORT`       | `8787`                                | Loopback port of the page server. `0` picks a free port.                                                 |
| `NITPICK_PUBLIC_URL` | `http://127.0.0.1:<port>`             | Origin that browsers use. Set it when a reverse proxy serves the pages over HTTPS. Origin only, no path. |
| `NITPICK_STATE_DIR`  | `$XDG_STATE_HOME/nitpick`             | Sessions and page revisions.                                                                             |
| `NITPICK_SOCKET`     | `$XDG_RUNTIME_DIR/nitpick/agent.sock` | Private socket used by the commands.                                                                     |

## Reverse proxy

The server listens on `127.0.0.1` only. Forward the origin's `/s/` paths and `/nitpick.js` to
`127.0.0.1:<port>`. The toolbar sends to the page's own address, so no other path is needed.
Set `NITPICK_PUBLIC_URL` to the origin that browsers use. Requests with any other Host or Origin
are refused. Copy uses the clipboard, which browsers allow only on HTTPS.

## Decisions in this step

- **Viewport tag.** A served page without a `<meta name="viewport">` tag gets one. Without it, a
  phone draws the page at desktop width and shrinks the toolbar. The file on disk is not changed.
- **Toolbar placement.** The toolbar follows the visible part of the page, so it stays on screen
  when a wide page is scrolled sideways.
- **Pages and their files.** Each version keeps its own page and files. `/s/<token>/v/<n>/` shows an
  earlier version, so a thread from it can be viewed.

## Layout

- `core/`: data types and pure rules: rounds, replies, threads and the text for an agent. No DOM or
  Node imports. `tsconfig.core.json` and `test/core-rules.test.ts` check this.
- `browser/`: the public API (`connect`), element and text anchors, picking, the toolbar and the
  bundled module `/nitpick.js`.
- `node/`: the server, storage, the agent socket, input checks and the `nitpick` command.
- `test/`: rules, and behaviour over HTTP and the command line.
- `examples/`: an example page with its own UI, and an example systemd user unit (not installed).
- `skills/nitpick/SKILL.md`: the loop for an agent.

## Trust

Every published page shares one web origin. Treat each page you publish as trusted. Do not put
secrets in pages. The page token in the link is the only thing that opens a page, so share links
with care.

## Not yet

Drawing, starting a turn in an idle session, hooks, fuzzy matching of anchors, several reviewers,
npm publishing and a licence.

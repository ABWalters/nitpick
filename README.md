# nitpick

Feedback on an HTML page, sent back to the coding agent that made it.

An agent publishes a page with `nitpick open`. The reviewer opens the link, comments on an element
or a piece of text, answers the page's questions and presses Send. The comments are saved first.
The agent then runs `nitpick wait`, reads the round, replies in each thread and confirms the round.
Nothing is lost if the agent is busy or restarts.

Status: step 3 of the build, drawing. Element and text comments, drawings, questions, replies,
resolve and Copy work on desktop and phone. Starting a turn in an idle session and hooks come
later.

## Install

```sh
pnpm add -g @abwalters/nitpick
pnpm approve -g      # links the nitpick agent skill into your agents' skill folders
```

Needs pnpm 12.24 or newer and Node 24 or newer. The package is on GitHub Packages, so pnpm needs a
token for the `@abwalters` scope in `~/.npmrc`.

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

There is no server to start. The first command that needs it starts the server in the background.
Its log is `server.log` in the state folder. `nitpick stop` stops it. A server from an older version
is stopped and replaced the next time a command runs, on the same port and public address. `nitpick
serve` runs the server in the foreground instead, for example under systemd (see
`examples/nitpick.service`).

One state folder has one server. A second server that points at the same folder refuses to start. A
server that crashed leaves a lock, and the next server clears it once its process is gone.

From a checkout, run `pnpm run build` first, then `node dist/node/cli.js open board.html` in place of
`nitpick`.

## Other devices

To open the links on a phone, for example over Tailscale, run this once:

```sh
nitpick setup
```

It asks for the address that other devices use and for the port, then saves them in
`~/.config/nitpick/config.json`. With Tailscale, it can offer the name of this computer and can set
up `tailscale serve`. It uses the port the server really uses, and the scheme and port of the
address. It reads `tailscale serve status` first. It shows the exact command and runs it only after
you say yes. It never replaces an existing Tailscale mapping: it stops and tells you what is there.
The settings take effect when the server starts. Run `nitpick stop` if it is running. Without a
terminal, pass `--url <https://...>`, `--clear-url` or `--port <number>` instead.

The environment variables in [Settings](#settings) still override the saved values.

## Commands

| Command                                                               | Purpose                                                                                                  |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `nitpick setup`                                                       | Save the address for other devices and the port. Asks, or takes `--url`, `--clear-url`, `--port`.        |
| `nitpick stop`                                                        | Stop the background server.                                                                              |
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
send state, the round state and the open drawing. It is the shape `useSyncExternalStore` expects.

`fb.draw()` starts a drawing on the page. The reviewer draws with a mouse, pen or finger. The
result is a drawing anchor, which goes into `comment` like any other anchor:

```js
const drawing = fb.draw({ picture: "page" }); // or "sketch"; see Drawings
drawing.undo();
drawing.clear();
drawing.finish(); // makes and saves the picture, then settles `drawing.done`
const anchor = await drawing.done; // rejects with "Drawing was cancelled." on drawing.cancel()
fb.comment({ kind: "change", anchor, body: "Move this above the list" });
```

`getSnapshot().drawing` is `null` when no drawing is open. Otherwise it holds the stroke count, whether
the picture is being saved, and any problem to show.

`examples/own-ui/` is a page with its own UI. It uses only this API.

### Drawings

A drawing is ink on the page, attached to a comment. The ink is kept in CSS pixels from the top-left
of the page, so it survives scrolling during the drawing. While a drawing is open, a transparent
layer takes every stroke, so the page does not scroll under the ink. When no drawing is open there is
no layer, so scrolling is never blocked.

The anchor holds:

- `on`: the element the ink is on. It is the nearest element that contains every element the ink
  touched. The page itself when it touched nothing.
- `size` and `viewport`: the element's size and the window size, in CSS pixels.
- `strokes`: the ink, in the element's own CSS pixels.
- `touches`: each element the ink crossed, with its box inside `on`.
- `picture`: the saved PNG, by name.

Each element is named the same way as an element comment, with its heading path (see
[Heading paths](#heading-paths)).

**The picture.** The agent gets a PNG it can open, and `nitpick read` prints its path. There are two
kinds:

- `page` (the default): a copy of `on` as the reviewer saw it, with the ink on top. The copy is made
  in the browser with `modern-screenshot`.
- `sketch`: `on`'s outline and labelled boxes for the touched elements, with the ink on top. It has no
  page content.

If a page copy cannot be made, or is over 2 MiB, the sketch is saved instead. The anchor says which
one was saved (`picture.source`), and the agent is told.

Why `page` is the default: on a real board page, the copy showed the text, the state of each control
and the ink in place, so an agent could say what was circled and what it sat next to. The sketch
showed only element labels. Those were cut short, and on a page-sized element most of the picture was
empty. A label that repeats (such as "Review") did not say which one was meant.

**Limits.** A drawing has at most 200 strokes, 2,000 points per stroke and 8,000 points in all, and
touches at most 200 elements. A picture is at most 2 MiB. The server refuses anything above these.

**Saved drawings on the page.** A saved drawing is drawn again on the live page only when the element
it was drawn on keeps its size, and each touched element is still within 4 CSS pixels of its saved
box. Otherwise nothing is drawn. The picture the agent reads is the record either way.

### Markup

- `data-nitpick-id="name"` gives an element a stable name. Comments then survive edits that move
  the element. Without it, the element is found by its position.
- `data-nitpick-ask="name"` on a `<fieldset>` makes a question. Its radio buttons or checkboxes are
  the options. A `<textarea>` or text input inside adds free text.
- `data-nitpick-exclude` on an element keeps it out of comments.

### Heading paths

An element or text comment records the headings before it, outermost first, joined with " › ", for
example `Direction A › Numbered steps`. The toolbar and `nitpick read` show it. This tells apart
three "Review" buttons under different headings. Headings that contain the target are left out.

## Library

Two entry points let another page or extension reuse parts of nitpick without the server or a
session. Both are plain ES modules with `.d.ts` types.

```js
import { formatComments, MAX_BODY_CHARS } from "@abwalters/nitpick/core";
import {
  captureElement,
  resolveElement,
  captureText,
  resolveText,
  contextOf,
} from "@abwalters/nitpick/anchors";

const ref = captureElement(clickedElement, pageRoot); // a Ref: locator, label and heading path
const found = resolveElement(ref, pageRoot); // { status: "available", element } or "missing" / "ambiguous"
const text = formatComments([
  { kind: "change", anchor: { type: "element", on: ref }, body: "Shorter" },
]);
```

- `core`: the types (`Anchor`, `Ref`, `Kind`), `MAX_BODY_CHARS`, `describeAnchor` and
  `formatComments(comments)`. The formatter writes one numbered item per comment: its kind, its
  target and its body. It has no DOM and no Node imports.
- `anchors`: capture and resolve an element (`captureElement`, `resolveElement`), a selected text
  quote (`captureText`, `resolveText`) and the heading path above a node (`contextOf`).

Hosts can change two defaults, through an options object as the last argument of each function:

| Option              | Default                              | Meaning                                                         |
| ------------------- | ------------------------------------ | --------------------------------------------------------------- |
| `authoredAttribute` | `data-nitpick-id`                    | Attribute that gives an element a stable name.                  |
| `excluded`          | `[data-nitpick-exclude], nitpick-ui` | CSS selector for parts of the page that cannot be commented on. |

Installing needs access to GitHub Packages. Point the scope at it in `.npmrc`:

```ini
@abwalters:registry=https://npm.pkg.github.com
//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}
```

`pnpm run smoke` packs the package, installs the tarball in a throwaway project, typechecks both
entry points and bundles them. It fails if the bundle contains server, zod or Solid code.

### Release

Bump `version` in `package.json` in a pull request and merge it. Then tag the merged commit and
push the tag: `git tag v<version> && git push origin v<version>`. The `Publish package` workflow
checks the tag against the version and `main`, runs the checks, packs once, runs the smoke test on
that tarball and publishes it to GitHub Packages with `GITHUB_TOKEN`. A re-run is
`gh workflow run publish.yml --ref v<version>`.

## Settings

Each setting comes from an environment variable, then from the setup file that `nitpick setup`
writes, then from its default.

| Variable             | Default                                | Meaning                                                                                                  |
| -------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `NITPICK_PORT`       | `8787`                                 | Loopback port of the page server. `0` picks a free port.                                                 |
| `NITPICK_PUBLIC_URL` | `http://127.0.0.1:<port>`              | Origin that browsers use. Set it when a reverse proxy serves the pages over HTTPS. Origin only, no path. |
| `NITPICK_CONFIG`     | `$XDG_CONFIG_HOME/nitpick/config.json` | The setup file, with `publicUrl` and `port`.                                                             |
| `NITPICK_STATE_DIR`  | `$XDG_STATE_HOME/nitpick`              | Sessions, page revisions and `server.log`.                                                               |
| `NITPICK_SOCKET`     | `$XDG_RUNTIME_DIR/nitpick/agent.sock`  | Private socket used by the commands.                                                                     |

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
- **Drawing layer.** The drawing layer exists only while a drawing is open, so pages scroll normally
  otherwise. Pointer events are used for mouse, pen and touch alike. `touch-action: none` on the
  layer stops the browser from scrolling during a stroke.
- **Picture for a drawing.** The page copy is the default, for the reason given under
  [Drawings](#drawings). The sketch stays as a fallback and as an option for pages that should not be
  copied.
- **Pages and their files.** Each version keeps its own page and files. `/s/<token>/v/<n>/` shows an
  earlier version, so a thread from it can be viewed.

## Layout

- `core/`: data types and pure rules: rounds, replies, threads, the text for an agent and the plain
  list formatter. No DOM or Node imports. `tsconfig.core.json` and `test/core-rules.test.ts` check
  this. This is the `@abwalters/nitpick/core` entry point.
- `anchors/`: element and text anchors and heading paths, with the two host options. DOM code, no
  server or Solid imports. This is the `@abwalters/nitpick/anchors` entry point, and the browser
  code uses it too.
- `browser/`: the public API (`connect`), picking, the toolbar and the bundled module `/nitpick.js`.
- `node/`: the server, storage, the agent socket, input checks and the `nitpick` command.
- `test/`: rules, and behaviour over HTTP and the command line.
- `examples/`: an example page with its own UI, and an example systemd user unit (not installed).
- `skills/nitpick/SKILL.md`: the loop for an agent.
- `core/drawing.ts`: the limits for drawings, shared by the browser and the server.

## Trust

Every published page shares one web origin. Treat each page you publish as trusted. Do not put
secrets in pages. The page token in the link is the only thing that opens a page, so share links
with care.

## Not yet

Starting a turn in an idle session, hooks, fuzzy matching of anchors, several reviewers and a
licence.

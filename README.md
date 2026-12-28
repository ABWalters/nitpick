# nitpick

Feedback on an HTML page, sent back to the coding agent that made it.

An agent runs `nitpick wait <file.html>`. That publishes the page, starts the server if it is not
running, and prints the link. The reviewer opens the link, comments on an element or a piece of
text, answers the page's questions and presses Send. The comments are saved first. The command then
ends and names the next command: `nitpick read`, which the agent runs, replies in each thread and
confirms the round. Nothing is lost if the agent is busy or restarts.

Status: the reviewer side works on desktop and phone. Element and text comments, drawings, numbered
pins, questions, replies, resolve and Copy all work, and a next-step pill shows what to do next.
Starting a turn in an idle session and hooks are not built yet; see "Not yet" below.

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
`THIRD_PARTY_NOTICES.md` lists the packages that file includes, with their licences. Run
`pnpm run notices` to regenerate it. `pnpm check` fails when it is out of date.

## Run

There is no server to start by hand. A command that needs the server starts it in the background, with
the flags it was given. The server's log is `server.log` in the state folder. `nitpick stop` stops
it. A server from an older version is stopped and replaced the next time a command runs, with the
same settings. `nitpick serve` runs the server in the foreground instead.

One state folder has one server. The agent socket is inside the state folder, so a second server
for the same folder refuses to start. A server that crashed leaves a lock, and the next server clears
it once its process is gone.

From a checkout, run `pnpm run build` first, then `node dist/node/cli.js wait board.html` in place of
`nitpick`.

## Server flags

Every server flag is on the command line. Nothing is saved between runs, and no environment variable
changes the server.

| Flag                            | Meaning                                                                                                                                                                                                                                                                       |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--port <n\|from-to\|auto>`     | Loopback port of the page server. A range such as `8787-8800` takes its first free port, both ends included. `auto` picks any free port. Default `8787`. With `--tailscale`, the same number is the tailnet HTTPS port, and a range skips the ports tailscale already serves. |
| `--public-url <https://origin>` | The address that links use, as given, such as `https://box.example.test` or `http://box.local:8787`. The Host check accepts its host name. A full origin only.                                                                                                                |
| `--tailscale`                   | Runs `tailscale serve` in the foreground for this server: the same port over HTTPS at this computer's tailnet name. The name comes from tailscale.                                                                                                                            |
| `--timeout <duration>`          | Stops the server after this long with no activity, such as `30m`, `24h` or `7d`. Units `s`, `m`, `h`, `d`; up to `365d`. Default: run until stopped.                                                                                                                          |

Flags are given to `open`, `publish`, `wait` and `serve`. Without `--public-url` or `--tailscale`,
links are for this computer only.

**`--timeout`** stops the server when nothing has happened for that long, so a server that nobody
will use does not stay running. Activity is an agent command (`open`, `publish`, `wait`, `read`,
`reply`, and the rest), a reviewer loading a page, a drawing's picture being saved, or a reviewer's
Send. Typing a comment does not count: it stays in the browser until a Send. The toolbar's background
refresh does not count, and neither does a `wait` that is blocked, so an agent that waits and dies
does not keep the server alive. `--timeout 24h` lets an agent wait for a day.

Commands share one server, so the longest timeout wins. A later command may lengthen the timeout, but
it never shortens it, and a command without `--timeout` changes nothing. Unlike the other server
flags, a different `--timeout` is not refused. When the timeout passes, the server shuts down cleanly:
it removes its `tailscale serve` mapping and keeps its data. A `wait` that is blocked then prints that
the server timed out, with how to start it again, and exits with code 3. Starting again with the same
`--port`, `--public-url` or `--tailscale` gives the same links.

**`--port <from>-<to>`** gives the server a range of ports to choose from. It takes the first one that
is free, so `--port 8787-8800` may serve on 8789 when 8787 and 8788 are busy. If none is free, the
command fails and names the range. With `--tailscale`, the range also skips the ports that tailscale
already serves. A range can be given in place of a number on every command that takes `--port`.
The link carries the port that was taken, so a later command with `--port 8787-8800` finds the same
server. A running server meets a range only when its port is inside it, and is refused otherwise.
A single port that is busy is still an error, and it names `auto` and a range as the other ways.

**`--public-url` without `--tailscale`** does not start HTTPS or a proxy. Links use the address as
given, so your own proxy must serve that address and forward it to `127.0.0.1:<port>`. Use an
`https://` address when the proxy serves HTTPS.

**`--tailscale`** runs `tailscale serve` in the foreground, as the server's own child. It serves the
server's port over HTTPS on this computer's tailnet name. So `--port 8797 --tailscale` gives
`https://<name>:8797`, and `--port auto` picks a port that tailscale does not use. The mapping ends
with the server. The server never replaces an existing mapping. It refuses, names what is there, and
changes nothing. Remove a mapping yourself with `tailscale serve status` to look and
`tailscale serve --https=<port> off` to remove one of yours. `--public-url` cannot be combined with
`--tailscale`, because tailscale sets the address.

**A killed server.** If the server is killed with SIGKILL, it cannot stop its serve, so the serve
keeps its mapping for a while. The next command that starts a server with `--tailscale`, or
`nitpick stop`, ends that serve. It acts only on the serve that the server recorded in
`tailscale-serve.json` in the state folder, and only when that server is gone and the process still
runs with the recorded port. Until one of those commands runs, the mapping still answers, and it
returns errors because its server is gone.

**A command with no server flags** (`read`, `reply`, `ack`, `show`, `pending`, and `wait <id>`) starts
a server when none runs. That server takes port 8787, or the first free port above it when 8787 is busy.
It is marked as started without flags. A later command that gives flags the server does not have
replaces it: the old server stops and the new one starts with those flags, and it keeps the timeout it
had. Links on the old port stop working, so a reviewer on that page must reopen the link. A flagged
server is never replaced this way.

A running server keeps its settings. A command that gives no flag uses the running server. A command
that gives a flag the server does not have is refused, and the message names the server's flags.
Run `nitpick stop` first, then run the command with the flags you want.

A link carries the flags that serve it. After `nitpick stop`, the same link works only when a server
starts again with the same flags. The output of `open`, `publish` and `wait <file>` prints them.

## Commands

| Command                                                               | Purpose                                                                                                  |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| `nitpick wait <file.html> [files]`                                    | Publish the page (or a new version under the same link), print the link, wait for Send, then exit.       |
| `nitpick wait <id>`                                                   | Exit with a notice once a round is unread. Returns at once if one is.                                    |
| `nitpick open <file.html> [files]`                                    | Publish a page as a new session. Prints the link and the next command.                                   |
| `nitpick publish <id> <file.html> [files]`                            | Publish a new version of a session. The link stays the same.                                             |
| `nitpick serve`                                                       | Run the page server in the foreground.                                                                   |
| `nitpick stop`                                                        | Stop the background server, and with it any `tailscale serve` mapping it made.                           |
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

## The toolbar

Each comment is a numbered pin on the page. One pill at the bottom right names the next step: an
unanswered question or an agent's reply, Send, or a new version. Tap a block (hover it with a mouse)
or select text to comment on it, or press Comment and pick several. Drawing is inside Comment. All
colours are tokens in `browser/tokens.ts`.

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
const result = await fb.send(); // { ok: true, round, agentWaiting } or { ok: false, error }
await fb.send({ report: { text: "Picked B", data: { choice: "B" } } }); // a report alone is a Send
await fb.copy(); // unsent comments, or else the last round
const known = fb.fromElement(element); // an anchor for a part you already have
fb.locate(anchor); // { status: "available", target, match?, hidden? } or "missing" / "ambiguous" / "unsupported"
fb.edit(draftId, { kind: "note", body: "Shorter" }); // an unsent comment keeps its thread
fb.unsend(); // only when getSnapshot().send.rejected: otherwise the server may have the round
fb.subscribe(() => render(fb.getSnapshot()));
```

`getSnapshot()` returns the page's threads (with `anchorState`), unsent drafts, questions, the
send state, the round state and the open drawing. It is the shape `useSyncExternalStore` expects.

`rounds.sent` counts the rounds the server has. `rounds.read` counts the rounds the agent confirmed
with `nitpick ack`. The page then says "Agent confirmed it". That means the agent took the rounds in
and said so. It does not prove the agent read or acted on them. `agentWaiting` is true while an agent is blocked
in `nitpick wait` on this session. When it is false, a Send is still saved, and the agent reads it
at its next check.

`send({ report })` keeps a `text` and optional JSON `data` with the round. The report may be the only
thing sent. nitpick stores it, prints it in `nitpick read` and never reads the data. A report is
limited to 256 KiB as JSON, and a larger one is refused. One report waits at a time: a new one
replaces a report not sent yet. A Send made while another is in flight is queued after it, so no
report is dropped. The toolbar's own Send button carries no report; only `send({ report })` does.

`send()` result `agentWaiting` is true when an agent was blocked in `nitpick wait` when the Send
arrived, so that agent has the round now.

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

The entry points let another page, extension or program reuse parts of nitpick. `core`, `anchors`
and `browser` need no server. `server` runs one inside your program. All are ES modules with `.d.ts`
types.

```js
import { formatComments, MAX_BODY_CHARS } from "@abwalters/nitpick/core";
import {
  captureElement,
  resolveElement,
  captureText,
  resolveText,
  reveal,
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
  `resolveText(quote, root)` returns `{ status: "available", range, match }`, or `"missing"` or
  `"ambiguous"`. It searches shown and hidden text, and marks a hidden result with `hidden: true`.
  Content under `inert` counts as shown. `captureText` leaves hidden and excluded text out of a
  selection, and refuses it when nothing else is left or both its ends are in such text. It
  does not rank places: two places that pass these rules are `"ambiguous"`.

- While the stored heading is on the page, only places under it count.
- `"exact"`: the text around the quote and the heading are unchanged. A shown copy wins over a
  hidden one.
- `"moved"`: one side of the context is unchanged and most of the other survives, or the heading was
  renamed and both sides are unchanged.
- A hidden place also needs some of the context inside its own hidden element.

After the original is deleted, a near-identical passage under the same heading (or on a page with no
headings) can still be reported as `"moved"`.

`reveal(range)` (or `reveal(element)`) opens the `<details>` around the target and fires a bubbling
`nitpick-reveal` event on it, so a page can show the slide or tab it is in:

```js
document.addEventListener("nitpick-reveal", (event) => showSlideAround(event.target));
```

- `browser`: types only, for a page's own code: `import type { Nitpick, Snapshot, Report } from
  "@abwalters/nitpick/browser"`. It also declares `connect()`, the function that `/nitpick.js`
  provides. The page itself loads `/nitpick.js` as shown under [Browser API](#browser-api).

- `server`: a nitpick server inside your own program, with no `nitpick` command, no agent socket
  and no shared daemon. Give each run of your app its own `stateDir`; one server at a time may use
  it. Its pages and feedback are kept in that folder.

```js
import { startNitpick } from "@abwalters/nitpick/server";

const nitpick = await startNitpick({ stateDir: "/var/lib/my-app/nitpick/run-42" });
const page = await nitpick.publish("survey", () => buildSurvey()); // a string, or a function
console.log("Review at", page.url);

const feedback = await page.waitForFeedback(); // every unconfirmed round, oldest first
console.log(feedback.text); // the comments, answers and reports, as text
await feedback.ack(); // confirms those rounds; rounds that arrive later stay unconfirmed
await nitpick.close(); // or: await using nitpick = await startNitpick(...)
```

`publish(key, content)` makes the page the first time it sees a key, and returns a `Page` with `id`,
`url`, `title`, `revision` and `warnings`. Later calls keep the page and its feedback. A changed HTML
becomes a new version under the same link, and the same HTML adds none. A function is called on each
reload of the latest version, with the same rules.

`warnings` lists what the latest version of the page needs: a link to a file that is not published,
and a link that leaves the page's folder, such as `../notes.html` or `/root.html`. The in-process
server does not refuse those links, because it publishes no files. It serves only what it stores, so
a link out of the folder is a dead link, and nothing outside is read. Check `warnings` after a
publish, and after a reviewer's reload: a reload that stores a new version changes it. If it throws, or does not answer within 5
seconds, the reviewer sees an error page with the error's message, and no version is stored, so keep
secrets out of those messages. The new function replaces the old one only after `publish` succeeds. A
string removes the function. A restart keeps the pages and their feedback, but not the functions:
publish again to make reloads rebuild the page.

`page.waitForFeedback({ signal })` resolves at once if feedback is unconfirmed, or when a Send
arrives. Each call gets all unconfirmed rounds, so two waits can get the same rounds until one is
acked. A signal that aborts ends only its own wait. Feedback is a copy: changing it changes nothing
on the server. `feedback.ack()` confirms the rounds in that feedback. It never goes back, and calling
it again, or at the same time, changes nothing. A Send is shown only once its last request has
arrived, so the rounds of one Send are never read as a part.

`close()` rejects the waits still open and refuses new calls. Writes already accepted finish first,
and then the folder is released. Later calls to `close()`, and `await using`, share the same promise.
`close()` keeps answering pages for about 1.5 seconds, so a reviewer still sees the last
confirmations.

Limits: at most 1000 unconfirmed rounds and 16 MiB of them for one page, counting the rounds of
Sends still arriving. A Send that would pass this is refused whole with a 413 error. Nothing is cut
short. A Send whose last request does not come within an hour is dropped, and the page must send it
again.

| Option         | Default            | Meaning                                                                                                                                                     |
| -------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `stateDir`     | (required)         | Folder for this server's files.                                                                                                                             |
| `port`         | `"auto"`           | A number, `{ from, to }` for the first free port of a range, or `"auto"`.                                                                                   |
| `host`         | `127.0.0.1`        | Address to listen on. Any other address serves pages over plain HTTP, so the token in each link is the only protection. Use it only on a network you trust. |
| `allowedHosts` | none               | Host names that requests may carry, besides the loopback names and the link's host. A port given with a name is ignored.                                    |
| `publicUrl`    | the listen address | Address that links use. Your own proxy must serve it. A wildcard host (`0.0.0.0`, `::`) gives loopback links.                                               |
| `maxPageBytes` | 5 MiB              | Largest page that `publish` accepts.                                                                                                                        |

- `anchors`: capture and resolve an element (`captureElement`, `resolveElement`), list the parts
  a pick can name in document order for keyboard picking (`listTargets`, narrowed by an optional `candidates` selector), a selected text quote
  (`captureText`, `resolveText`) and the heading path above a node (`contextOf`).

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

`pnpm run smoke` packs the package, installs the tarball in a throwaway project, typechecks the entry
points and bundles them. It fails if the bundle contains server, zod or Solid code.

### Release

Bump `version` in `package.json` in a pull request and merge it. Then tag the merged commit and
push the tag: `git tag v<version> && git push origin v<version>`. The `Publish package` workflow
checks the tag against the version and `main`, runs the checks, packs once, runs the smoke test on
that tarball and publishes it to GitHub Packages with `GITHUB_TOKEN`. A re-run is
`gh workflow run publish.yml --ref v<version>`.

## Settings

Files live under `$XDG_STATE_HOME/nitpick` (default `~/.local/state/nitpick`): the sessions, the
`server.log`, the agent socket and the record of which page file became which session. The
commands read no other settings: no environment variable and no setup file.

## Reverse proxy

The server listens on `127.0.0.1` only. Put your proxy in front of it. Give `--public-url` the
address the proxy serves, such as `https://pages.example.test`, and have the proxy forward that
address to `127.0.0.1:<port>`. The proxy must forward the `/s/` paths and `/nitpick.js`. Copy uses
the clipboard, which browsers allow only on HTTPS.

## Decisions in this step

- **Viewport tag.** A served page without a `<meta name="viewport">` tag gets one. Without it, a
  phone draws the page at desktop width and shrinks the toolbar. The file on disk is not changed.
- **Toolbar placement.** The toolbar and its pins follow the visible part of the page, so they
  stay on screen when a wide page is scrolled sideways.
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
  `browser/types.ts` holds the public types, the only part of it that a package entry exports.
- `node/`: the server, storage, the agent socket, input checks and the `nitpick` command.
  `node/embed.ts` is the in-process server, `@abwalters/nitpick/server`.
- `test/`: rules, and behaviour over HTTP and the command line.
- `examples/`: an example page with its own UI.
- `skills/nitpick/SKILL.md`: the loop for an agent.
- `core/drawing.ts`: the limits for drawings, shared by the browser and the server.

## Trust

Every published page shares one web origin. Treat each page you publish as trusted. Do not put
secrets in pages. The page token in the link is the only thing that opens a page, so share links
with care.

## Not yet

Starting a turn in an idle session, hooks, fuzzy matching of anchors and several reviewers.

## Licence

[MIT](LICENSE).

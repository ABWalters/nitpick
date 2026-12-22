# nitpick

Feedback on an HTML page, sent back to the coding agent that made it.

An agent publishes a page with `nitpick open`. The reviewer opens the link, writes a note, and
presses Send. The note is saved first. The agent then runs `nitpick wait`, reads the round, and
confirms it. Nothing is lost if the agent is busy or restarts.

Status: step 1 of the build, the delivery test. The toolbar has one note box and a Send button.
Anchors, questions, replies, drawing and Copy come later.

## Requirements

- Node 24 or newer, and pnpm.

## Build and test

```sh
pnpm install
pnpm check        # typecheck (including the core folder rules), build and tests
```

## Run

```sh
pnpm run build
node dist/node/cli.js serve          # foreground; or see examples/nitpick.service
node dist/node/cli.js open board.html
```

Once installed as the `nitpick` command, use `nitpick` in place of `node dist/node/cli.js`.

## Commands

| Command | Purpose |
|---|---|
| `nitpick serve` | Run the page server in the foreground. |
| `nitpick open <file.html>` | Publish a copy of the page. Prints the link and the next command. |
| `nitpick wait <id>` | Exit with a notice once a round is unread. Returns at once if one is. |
| `nitpick read <id>` | Print unconfirmed rounds. Does not confirm them. |
| `nitpick ack <id> through <n>` | Confirm rounds up to round `n`. |
| `nitpick pending` | List sessions that have unconfirmed rounds. |

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `NITPICK_PORT` | `8787` | Loopback port of the page server. `0` picks a free port. |
| `NITPICK_PUBLIC_URL` | `http://127.0.0.1:<port>` | Origin that browsers use. Set it when a reverse proxy serves the pages over HTTPS. Origin only, no path. |
| `NITPICK_STATE_DIR` | `$XDG_STATE_HOME/nitpick` | Sessions and page revisions. |
| `NITPICK_SOCKET` | `$XDG_RUNTIME_DIR/nitpick/agent.sock` | Private socket used by the commands. |

## Reverse proxy

The server listens on `127.0.0.1` only. Forward the origin's `/s/` paths and `/nitpick.js` to
`127.0.0.1:<port>`. The toolbar sends to the page's own address, so no other path is needed.
Set `NITPICK_PUBLIC_URL` to the origin that browsers use. Requests with any other Host or Origin
are refused.

## Layout

- `core/`: data types and pure rules (`accept`, `ack`). No DOM or Node imports; `tsconfig.core.json` checks this.
- `browser/`: the toolbar script, served as `/nitpick.js`.
- `node/`: the server, storage, the agent socket and the `nitpick` command.
- `test/`: behaviour tests over HTTP and the command line.
- `skills/nitpick/SKILL.md`: the loop for an agent.
- `examples/nitpick.service`: an example systemd user unit. It is not installed.

## Trust

Every published page shares one web origin. Treat each page you publish as trusted. Do not put
secrets in pages. The page token in the link is the only thing that opens a page, so share links
with care.

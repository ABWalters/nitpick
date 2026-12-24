# Notes demo

A small host page that uses nitpick's public `core` and `anchors` entries and nothing else. It is
the package's own test consumer: hover to see what a pick would name, click to add a note, and
use "Re-render page" to check that notes still find their elements.

- Source: `src/app.ts`. Page and fixtures: `index.html`.
- Build: `pnpm exec vite build -c examples/notes/vite.config.ts`. The output goes to `examples/notes/dist/`.
- Browser test: `test/notes-demo.test.ts`, part of `pnpm run check`. It needs Chromium. Set
  `NITPICK_CHROMIUM` to a binary, or run `pnpm exec playwright install chromium`.

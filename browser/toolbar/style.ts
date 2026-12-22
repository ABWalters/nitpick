// Styles for the default toolbar. They live in the shadow root, so the page cannot change them.
export const TOOLBAR_CSS = `
  :host { all: initial; font: 14px/1.4 system-ui, -apple-system, sans-serif; }
  * { box-sizing: border-box; }
  .pill {
    position: absolute; right: 12px; bottom: 12px; pointer-events: auto; min-height: 44px;
    padding: 8px 16px; border: 1px solid #888; border-radius: 999px; background: #fff; color: #111;
    font: inherit; box-shadow: 0 2px 10px rgba(0, 0, 0, 0.2); cursor: pointer;
  }
  .badge { display: inline-block; min-width: 1.4em; padding: 0 5px; border-radius: 999px;
    background: #1d6fd6; color: #fff; text-align: center; font-size: 12px; }
  .panel {
    position: absolute; right: 8px; bottom: 8px; pointer-events: auto;
    width: min(380px, calc(100vw - 16px)); max-height: min(70vh, 640px); overflow: auto;
    display: grid; gap: 10px; padding: 10px; background: #fff; color: #111;
    border: 1px solid #888; border-radius: 10px; box-shadow: 0 2px 12px rgba(0, 0, 0, 0.25);
  }
  .bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  h2 { margin: 0; font-size: 15px; }
  h3 { margin: 0 0 4px; font-size: 13px; color: #444; text-transform: uppercase; letter-spacing: 0.03em; }
  section { display: grid; gap: 6px; }
  .muted { color: #555; font-size: 12px; }
  .notice { padding: 6px 8px; border-radius: 6px; background: #eef4fd; font-size: 13px; }
  .problem { padding: 6px 8px; border-radius: 6px; background: #fdecec; font-size: 13px; }
  .thread { display: grid; gap: 4px; padding: 8px; border: 1px solid #ddd; border-radius: 8px; }
  .thread.resolved { opacity: 0.7; }
  .msg { font-size: 13px; }
  .msg.agent { color: #0b5b3a; }
  .tag { font-size: 11px; text-transform: uppercase; padding: 1px 6px; border-radius: 4px; background: #eee; }
  .link { border: 0; background: none; padding: 0; color: #1d6fd6; font: inherit; text-align: left;
    cursor: pointer; overflow-wrap: anywhere; }
  button {
    min-height: 36px; padding: 6px 10px; border: 1px solid #999; border-radius: 6px;
    background: #f5f5f5; color: #111; font: inherit; cursor: pointer;
  }
  button.primary { background: #1d6fd6; border-color: #1d6fd6; color: #fff; }
  button:disabled { opacity: 0.5; cursor: default; }
  .row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  textarea, select {
    width: 100%; min-height: 56px; padding: 6px; border: 1px solid #aaa; border-radius: 6px;
    font: inherit; color: #111; background: #fff;
  }
  select { min-height: 36px; width: auto; }
  .draft { display: flex; justify-content: space-between; gap: 6px; font-size: 13px; }
  textarea.copy { min-height: 120px; font-family: ui-monospace, monospace; font-size: 12px; }
`;

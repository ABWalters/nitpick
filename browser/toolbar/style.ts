// Styles for the default toolbar. They live in the shadow root, so the page cannot change them.
// Colours come only from the tokens in ../tokens.ts.
export const TOOLBAR_CSS = `
  * { box-sizing: border-box; }
  .ui { position: absolute; inset: 0; color: var(--np-text);
    font: 14px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif; }
  button, a.meta { font: inherit; color: inherit; -webkit-tap-highlight-color: transparent; }
  button { background: none; border: 0; padding: 0; cursor: pointer; }
  :focus-visible { outline: 2px solid var(--np-text); outline-offset: 2px; }
  svg.i { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 1.9;
    stroke-linecap: round; stroke-linejoin: round; flex: none; display: block; }
  .phone svg.i { width: 20px; height: 20px; }

  .ui > .box, .ui > .wash, .ui > .ring, .ui > .hl { position: absolute; pointer-events: none; }
  .ui > .box { position: absolute; z-index: auto; border: 2px solid var(--np-mark);
    background: var(--np-tint); border-radius: 5px; }
  .ui > .box, .ui > .ring { box-shadow: 0 0 0 1.5px var(--np-halo); }
  .wash { background: var(--np-tint); border-radius: 6px; }
  .ring { border: 2px solid var(--np-mark); border-radius: 8px; animation: ring 1.6s forwards; }
  @keyframes ring { 0%, 60% { opacity: 1; } 100% { opacity: 0; } }
  .hl { background: var(--np-tint); border-bottom: 2px solid var(--np-mark);
    box-shadow: 0 1.5px 0 var(--np-halo); }
  .strokes { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
  .strokes polyline { fill: none; stroke: var(--np-mark); stroke-width: 3.5;
    stroke-linecap: round; stroke-linejoin: round; }
  .strokes polyline.case { stroke: var(--np-halo); stroke-width: 6.5; }

  .pin { position: absolute; pointer-events: auto; min-width: 26px; height: 26px;
    margin: -13px 0 0 -13px; border-radius: 13px 13px 13px 3px; background: var(--np-accent);
    color: var(--np-on-accent); font-weight: 680; font-size: 12.5px; line-height: 1; display: flex;
    align-items: center; justify-content: center; gap: 5px;
    box-shadow: 0 0 0 2px var(--np-pin-ring), 0 2px 6px var(--np-shadow); }
  .pin::after { content: ""; position: absolute; inset: -9px; }
  .pin.draft { background: var(--np-pin-draft); color: var(--np-accent);
    box-shadow: inset 0 0 0 2px var(--np-accent), 0 0 0 2px var(--np-pin-ring),
      0 2px 6px var(--np-shadow); }
  .pin.replied { background: var(--np-pin-replied); color: var(--np-on-pin); }
  .ui:not(.phone) .pin.replied { padding: 0 9px; }
  .pin.resolved { background: var(--np-pin-done); color: var(--np-on-pin); }
  .pin svg.i { width: 14px; height: 14px; stroke-width: 2.6; }
  .pin.pop { animation: pop 0.32s cubic-bezier(.2,.8,.2,1); }
  @keyframes pop { from { transform: scale(0.3); } }

  .plus { position: absolute; pointer-events: auto; width: 28px; height: 28px; display: grid;
    place-items: center; border-radius: 8px; background: var(--np-surface);
    border: 1px solid var(--np-line); box-shadow: 0 1px 3px var(--np-shadow); }
  .plus:hover { background: var(--np-solid); color: var(--np-on-solid); }
  .bubble { position: absolute; pointer-events: auto; height: 36px; padding: 0 13px;
    border-radius: 999px; background: var(--np-surface); border: 1px solid var(--np-line);
    display: flex; align-items: center; gap: 7px; font-weight: 580; white-space: nowrap;
    box-shadow: 0 6px 18px var(--np-shadow); transform: translateX(-50%); }
  .phone .bubble { height: 44px; padding: 0 16px; }

  .dockbar .pill { position: absolute; right: 12px; bottom: 12px; pointer-events: auto;
    display: flex; justify-content: flex-end; padding: 4px; border: 1px solid var(--np-line);
    border-radius: 999px; background: var(--np-surface); line-height: 1;
    font-variant-numeric: tabular-nums; box-shadow: 0 8px 22px -4px var(--np-shadow); }
  .phone .pill { right: 8px; bottom: 8px; }
  .pill.moving { overflow: clip; }
  .pi { display: flex; flex: none; align-items: center; gap: 4px; }
  .pill .old { position: absolute; right: 4px; top: 4px; pointer-events: none; }
  .pill :is(button, .pb) { height: 36px; min-width: 36px; padding: 0 13px; border-radius: 999px;
    display: flex; align-items: center; justify-content: center; gap: 7px; font-weight: 600;
    white-space: nowrap; flex: none; }
  .phone .pill :is(button, .pb) { height: 44px; min-width: 44px; padding: 0 14px; }
  .pill :is(button, .pb).ico, .phone .pill button[data-a="list"] { padding: 0 10px; }
  .phone .pill.tight :is(button, .pb) { min-width: 40px; padding: 0 8px; gap: 5px; }
  .phone .pill.tight .pi { gap: 2px; }
  .pill button:hover { background: var(--np-hover); }
  .pill .hair { width: 1px; height: 18px; background: var(--np-line); }
  .pill .n { min-width: 19px; height: 19px; padding: 0 5px; border-radius: 999px;
    background: var(--np-chip); display: grid; place-items: center; font-size: 12px; }
  .pill button.go, .pill .busy { background: var(--np-accent); color: var(--np-on-accent); }
  .pill button.go:hover { background: var(--np-accent-hover); }
  .pill button.go .n { background: var(--np-on-accent-chip); }
  .pill button.solid { background: var(--np-solid); color: var(--np-on-solid); }
  .pill button.solid:hover { opacity: 0.88; }
  .pill button:disabled { background: var(--np-hover); color: var(--np-quiet); cursor: default;
    opacity: 1; }
  .pill .ack { background: var(--np-tint); color: var(--np-accent-text); }
  .pill .status { color: var(--np-quiet); font-weight: 520; padding: 0 8px; }
  .pill .done { background: var(--np-ok-soft); color: var(--np-ok); }
  .pill .busy svg { animation: spin 0.9s linear infinite; }
  @keyframes spin { to { transform: rotate(1turn); } }
  .pill .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--np-mark);
    margin-left: -2px; }

  .tip { position: absolute; right: 12px; bottom: 66px; max-width: calc(100% - 24px);
    padding: 8px 13px; border-radius: 16px; border: 1px solid var(--np-line);
    background: var(--np-surface); color: var(--np-quiet); font-size: 13.5px; line-height: 1.35;
    box-shadow: 0 4px 14px var(--np-shadow); }
  .phone .tip { right: 8px; bottom: 70px; }
  .tip.bad { color: var(--np-text); border-radius: 12px; }
  .tip.bad b { color: var(--np-bad); }
  .tip.rc { opacity: 0; transition: opacity 0.12s; }
  .dockbar:has(.pill:hover) .tip.rc, .dockbar:has(.pill :focus-visible) .tip.rc { opacity: 1; }
  .owed { color: var(--np-accent-text); font-weight: 600; }

  .card { position: absolute; pointer-events: auto; background: var(--np-surface);
    border: 1px solid var(--np-line); border-radius: 12px; display: flex; flex-direction: column;
    overflow: hidden; box-shadow: 0 10px 32px -6px var(--np-shadow);
    max-height: calc(100% - 16px); }
  .card.at { width: 330px; }
  .card.corner { width: 350px; right: 12px; bottom: 68px; }
  .card.dockd { left: 8px; right: 8px; bottom: 8px; }
  .card.listc { right: 12px; bottom: 68px; width: 350px;
    max-height: min(440px, calc(100% - 84px)); }
  .phone .card.listc { left: 8px; right: 8px; width: auto; bottom: 70px;
    max-height: calc(100% - 86px); }
  .hd { display: flex; align-items: center; gap: 9px; padding: 11px 8px 0 14px; min-height: 40px;
    flex: none; }
  .hd .t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    font-weight: 630; font-size: 14.5px; }
  .hd .meta { white-space: nowrap; }
  .bd { padding: 9px 14px 13px; display: flex; flex-direction: column; gap: 10px; min-height: 0;
    overflow: auto; }
  .bd > * { flex: none; }
  .ft { display: flex; align-items: center; gap: 4px; padding: 7px 8px; flex: none;
    background: var(--np-band); border-top: 1px solid var(--np-line); }
  .ft .sp { flex: 1; }
  .btn { height: 36px; padding: 0 12px; border-radius: 8px; font-weight: 570; display: flex;
    align-items: center; gap: 7px; white-space: nowrap; }
  .phone .btn { height: 44px; }
  .btn:hover { background: var(--np-hover); }
  .btn.solid, .btn.solid:hover { background: var(--np-solid); color: var(--np-on-solid); }
  .btn.ico { padding: 0 9px; }
  .x { width: 36px; height: 36px; display: grid; place-items: center; border-radius: 8px;
    color: var(--np-quiet); flex: none; }
  .phone .x { width: 44px; height: 44px; }
  .x:hover { background: var(--np-hover); }
  .meta { font-size: 13px; color: var(--np-quiet); }
  textarea { width: 100%; font: 14.5px/1.4 system-ui, sans-serif; color: var(--np-text);
    background: var(--np-surface); border: 1px solid var(--np-field-line); border-radius: 8px;
    padding: 8px 10px; min-height: 62px; resize: none; display: block; }
  .phone textarea { font-size: 16px; }
  textarea.rep { min-height: 44px; height: 44px; }
  textarea:focus { outline: 2px solid var(--np-text); outline-offset: 0; }
  textarea.copy { margin: 8px 14px; width: calc(100% - 28px); height: 140px;
    font-family: ui-monospace, monospace; font-size: 12px; }
  .msgs { display: grid; gap: 10px; }
  .msg { overflow-wrap: anywhere; white-space: pre-wrap; }
  .msg b { display: block; font-size: 12.5px; color: var(--np-quiet); }
  .msg.ag { border-left: 3px solid var(--np-text); padding-left: 10px; }
  .undo { display: block; font-size: 13px; text-decoration: underline; color: var(--np-quiet);
    min-height: 28px; }
  .picture { max-width: 100%; max-height: 140px; border: 1px solid var(--np-line);
    border-radius: 8px; display: block; }
  .num { flex: none; min-width: 22px; height: 22px; border-radius: 11px; display: grid;
    place-items: center; font-weight: 680; font-size: 12px; line-height: 1;
    background: var(--np-accent); color: var(--np-on-accent); }
  .num.draft { background: none; color: var(--np-mark);
    box-shadow: inset 0 0 0 2px var(--np-mark); }
  .num.replied { background: var(--np-pin-replied); color: var(--np-on-pin); }
  .num.resolved { background: var(--np-pin-done); color: var(--np-on-pin); }
  .num.q { background: none; color: var(--np-quiet);
    box-shadow: inset 0 0 0 1.5px var(--np-quiet); }
  .num.q.a { background: var(--np-ok); box-shadow: none; color: var(--np-surface); }
  .num svg.i { width: 13px; height: 13px; stroke-width: 3; }
  .rows { overflow: auto; padding: 4px 0 8px; min-height: 0; }
  .rows h6 { margin: 0; padding: 9px 14px 2px; font-size: 12.5px; color: var(--np-quiet); }
  .line { display: flex; align-items: center; }
  .line a { color: inherit; font-size: 13px; padding: 8px 12px 8px 0; white-space: nowrap; }
  .it { display: flex; width: 100%; gap: 10px; padding: 8px 14px; text-align: left;
    align-items: flex-start; min-height: 44px; min-width: 0; }
  .it:hover { background: var(--np-hover); }
  .it > span:nth-child(2) { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .it small { display: block; color: var(--np-quiet); font-size: 13px; overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap; }
  .it em { font-style: normal; font-size: 13px; font-weight: 600; color: var(--np-accent-text); }
  .none { margin: 0; padding: 8px 14px; }
  .sumline { padding: 9px 14px; border-top: 1px solid var(--np-line); font-size: 13px;
    color: var(--np-quiet); flex: none; }
  .verrow { display: flex; align-items: center; gap: 8px; margin: 8px 8px 0 14px; }
  .verrow span { flex: 1; font-weight: 600; }

  @media (prefers-reduced-motion: reduce) {
    .pin.pop, .pill .busy svg { animation: none; }
  }
`;

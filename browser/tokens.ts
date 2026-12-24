// Every colour nitpick draws with, in one place, so changing the palette means changing values here.
// The host element gets data-theme="dark" when the page behind it is dark.
//
// accent: main button and sent pin. mark: outline, highlight edge, ring and ink.
// halo: a thin line around every mark, in the opposite tone. tint: highlight fill and "+1".
export const TOKENS_CSS = `
  :host {
    --np-accent: #c8321a; --np-accent-hover: #a62611; --np-on-accent: #fff;
    --np-on-accent-chip: rgba(255, 255, 255, 0.2);
    --np-mark: #c8321a; --np-halo: #fff; --np-tint: rgba(200, 50, 26, 0.12);
    --np-accent-text: #a62611;
    --np-surface: #fff; --np-text: #17191f; --np-quiet: #59606c; --np-band: #f5f6f8;
    --np-line: rgba(20, 24, 36, 0.17); --np-hover: rgba(20, 24, 36, 0.07);
    --np-chip: rgba(20, 24, 36, 0.12); --np-field-line: #858d9a;
    --np-ok: #17704a; --np-ok-soft: #dff1e8; --np-bad: #a93208;
    --np-solid: #17191f; --np-on-solid: #fff;
    --np-pin-ring: #fff; --np-pin-draft: #fff; --np-pin-replied: #17191f;
    --np-pin-done: #69707d; --np-on-pin: #fff;
    --np-shadow: rgba(12, 16, 28, 0.22);
  }
  :host([data-theme="dark"]) {
    --np-mark: #ff7d61; --np-halo: #17191f; --np-tint: rgba(255, 125, 97, 0.2);
    --np-accent-text: #ffb09e;
    --np-surface: #262c2a; --np-text: #eef2ef; --np-quiet: #aab4ae; --np-band: #2e3532;
    --np-line: rgba(255, 255, 255, 0.2); --np-hover: rgba(255, 255, 255, 0.09);
    --np-chip: rgba(255, 255, 255, 0.16);
    --np-ok: #8fdcb6; --np-ok-soft: #1f4635; --np-bad: #ffab8a;
    --np-solid: #eef2ef; --np-on-solid: #17191f;
  }
`;

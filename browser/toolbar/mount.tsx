import { render } from "solid-js/web";
import type { Nitpick } from "../connect.js";
import { toolbarLayer } from "../host.js";
import { Toolbar } from "./Toolbar.js";

// Adds the default toolbar to the page. It lives in nitpick's shadow root, so page styles cannot reach it.
export function mountToolbar(fb: Nitpick): void {
  const container = document.createElement("div");
  toolbarLayer().append(container);
  render(() => <Toolbar fb={fb} />, container);
}

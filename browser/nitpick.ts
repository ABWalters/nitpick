// The module the server serves as /nitpick.js. A published page loads it once, from a script tag
// the server adds. That load shows the default toolbar, unless the page sets
// <html data-nitpick-ui="none"> to draw its own UI with connect().
//
//   import { connect } from "/nitpick.js";
import { connect } from "./connect.js";
import { endpoints } from "./net.js";
import { mountToolbar } from "./toolbar/mount.js";

export { connect } from "./connect.js";
export type { Drawing, DrawingView, DrawOptions } from "./draw/session.js";
export type { Located } from "./locate.js";
export type { PictureSource } from "./draw/picture.js";
export type {
  AnchorState,
  AskView,
  CopyResult,
  DraftView,
  Nitpick,
  SendResult,
  Snapshot,
  ThreadView,
} from "./connect.js";
export type { Anchor, Kind } from "../core/types.js";

if (document.documentElement.getAttribute("data-nitpick-ui") !== "none" && endpoints()) {
  mountToolbar(connect());
}

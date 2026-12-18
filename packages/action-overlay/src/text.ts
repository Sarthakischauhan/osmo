// The words the overlay shows: label pills and the typed-text window.

import type { OverlayAction } from "./types";

export const TYPE_WINDOW_CHARS = 48;
export const LABEL_DISPLAY_CHARS = 56;
const ELLIPSIS = "…";

/** Typed text as it should be drawn: newline as ↵, tab as ⇥, other control characters dropped. */
export function displayText(text: string): string {
  let out = "";
  for (const ch of text) {
    if (ch === "\r") continue;
    if (ch === "\n") out += "↵";
    else if (ch === "\t") out += "⇥";
    else if (ch.charCodeAt(0) < 0x20 || ch === "\u007f") continue;
    else out += ch;
  }
  return out;
}

/** The last `max` characters (code points, so emoji stay whole), led by "…" when anything was cut. */
export function windowText(display: string, max = TYPE_WINDOW_CHARS): string {
  const chars = Array.from(display);
  if (chars.length <= max) return display;
  return ELLIPSIS + chars.slice(chars.length - max).join("");
}

/** What the typing card shows once `count` characters of `text` have been typed. */
export function typedWindow(text: string, count: number, max = TYPE_WINDOW_CHARS): string {
  const chars = Array.from(text);
  return windowText(displayText(chars.slice(0, Math.max(0, count)).join("")), max);
}

/** Shortens to `max` characters with a trailing "…". */
export function truncate(s: string, max: number): string {
  const chars = Array.from(s);
  return chars.length <= max ? s : chars.slice(0, Math.max(0, max - 1)).join("").trimEnd() + ELLIPSIS;
}

export function actionVerb(action: OverlayAction): string {
  switch (action.kind) {
    case "click":
      return action.button === "right" ? "Right-click" : "Click";
    case "type":
      return "Type";
    case "key":
      return "Press";
    case "scroll":
      return action.amount < 0 ? "Scroll down" : "Scroll up";
    case "look":
      return "Look";
    case "point":
      return "Here";
    case "highlight":
      return "See";
    case "arrow":
      return "From here";
    case "sketch":
    case "svg":
    case "diagram":
      return "Drawing";
    case "chart":
      return "Chart";
  }
}

/** "Click · the Send button", or null when the action has no label to show. */
export function labelText(action: OverlayAction, max = LABEL_DISPLAY_CHARS): string | null {
  if (action.kind === "look" || action.kind === "diagram" || action.kind === "chart") return null;
  const label = action.label?.replace(/\s+/g, " ").trim();
  if (!label) return null;
  return `${actionVerb(action)} · ${truncate(label, max)}`;
}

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

const ANNOTATION_LABEL_KINDS: ReadonlySet<OverlayAction["kind"]> = new Set(["point", "highlight", "arrow", "sketch", "svg"]);

/** "Click · the Send button" (an annotation's label alone), or null when the action has no label to show. */
export function labelText(action: OverlayAction, max = LABEL_DISPLAY_CHARS): string | null {
  if (action.kind === "look" || action.kind === "diagram" || action.kind === "chart") return null;
  const label = action.label?.replace(/\s+/g, " ").trim();
  if (!label) return null;
  // What the agent draws to explain carries its own words: a verb in front ("See · ...") only gets in their way.
  if (ANNOTATION_LABEL_KINDS.has(action.kind)) return truncate(label, max);
  return `${actionVerb(action)} · ${truncate(label, max)}`;
}

/** The agent's own words for a speech bubble or an annotation's label: whitespace collapsed, or null when empty. */
export function plainLabel(label: string | undefined): string | null {
  const s = label?.replace(/\s+/g, " ").trim();
  return s ? s : null;
}

/** Greedy word wrap of `text` into lines no wider than `maxWidth` (as `measure` says), at most `maxLines` of them;
 * a word too long for a line is broken between characters, and text that does not fit ends the last line with "…". */
export function wrapText(text: string, maxWidth: number, measure: (s: string) => number, maxLines = 3): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines: string[] = [];
  let line = "";
  let overflow = false;
  const push = (l: string): boolean => {
    if (lines.length >= maxLines) {
      overflow = true;
      return false;
    }
    lines.push(l);
    return true;
  };
  outer: for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (measure(candidate) <= maxWidth) {
      line = candidate;
      continue;
    }
    if (line && !push(line)) break;
    line = "";
    // The word alone: break it if it is too wide for a line of its own.
    let rest = Array.from(word);
    while (rest.length > 0 && measure(rest.join("")) > maxWidth) {
      let n = rest.length - 1;
      while (n > 1 && measure(rest.slice(0, n).join("")) > maxWidth) n--;
      if (!push(rest.slice(0, n).join(""))) break outer;
      rest = rest.slice(n);
    }
    line = rest.join("");
  }
  if (line && !overflow) push(line);
  if (overflow && lines.length > 0) {
    let last = Array.from(lines[lines.length - 1]!);
    while (last.length > 0 && measure(last.join("").trimEnd() + ELLIPSIS) > maxWidth) last = last.slice(0, -1);
    lines[lines.length - 1] = last.join("").trimEnd() + ELLIPSIS;
  }
  return lines;
}

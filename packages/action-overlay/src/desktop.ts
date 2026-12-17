// Turns the desktop app's computer-support actions into what the overlay draws.

import type { OverlayAction, Point } from "./types";

const LABEL_MAX = 200;
const KEY_NAMES = new Set([
  "ctrl", "alt", "shift", "command", "enter", "tab", "escape", "backspace", "delete", "space",
  "up", "down", "left", "right", "home", "end", "pageup", "pagedown",
]);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const unit = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

function label(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const s = v.trim();
  return s ? s.slice(0, LABEL_MAX) : undefined;
}

function point(v: unknown): Point | undefined {
  if (!isRecord(v) || !isFiniteNumber(v.x) || !isFiniteNumber(v.y)) return undefined;
  return { x: unit(v.x), y: unit(v.y) };
}

/** A key name the desktop app accepts: a modifier or named key, a-z or 0-9. */
export function isKeyName(key: unknown): key is string {
  return typeof key === "string" && (KEY_NAMES.has(key) || /^[a-z0-9]$/.test(key));
}

/** Maps one desktop action ({action:'click'|'type'|'key'|'scroll'|'screenshot', ...}) to an overlay action, or null
 * when it is malformed. `pointer` is where the real mouse is, for the actions that have no point of their own. Coordinates
 * are clamped to 0..1. Never throws. */
export function fromDesktopAction(action: unknown, pointer?: Point): OverlayAction | null {
  try {
    if (!isRecord(action)) return null;
    const at = point(pointer);
    const withPointer = <T extends object>(a: T): T => (at ? { ...a, pointer: at } : a);
    const withLabel = <T extends object>(a: T): T => {
      const l = label(action.label);
      return l ? { ...a, label: l } : a;
    };
    switch (action.action) {
      case "click": {
        if (!isFiniteNumber(action.x) || !isFiniteNumber(action.y)) return null;
        if (action.button !== undefined && action.button !== "left" && action.button !== "right") return null;
        const button: "left" | "right" = action.button === "right" ? "right" : "left";
        return withLabel({ kind: "click" as const, x: unit(action.x), y: unit(action.y), button });
      }
      case "type": {
        if (typeof action.text !== "string" || action.text.length === 0) return null;
        return withPointer(withLabel({ kind: "type" as const, text: action.text }));
      }
      case "key": {
        const keys = action.keys;
        if (!Array.isArray(keys) || keys.length === 0 || !keys.every(isKeyName)) return null;
        return withPointer(withLabel({ kind: "key" as const, keys: [...keys] }));
      }
      case "scroll": {
        if (!isFiniteNumber(action.amount) || action.amount === 0) return null;
        const amount = Math.max(-10, Math.min(10, action.amount));
        return withPointer(withLabel({ kind: "scroll" as const, amount }));
      }
      case "screenshot":
        return { kind: "look" };
      default:
        return null;
    }
  } catch {
    return null;
  }
}

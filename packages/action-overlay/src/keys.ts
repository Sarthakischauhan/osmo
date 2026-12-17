// What each key's cap says, and how wide it is (in key units; a letter is 1).

export interface KeyLegend {
  legend: string;
  /** Cap width in units of a square key. */
  width: number;
  /** A word ("esc", "space") rather than a symbol or letter: drawn smaller. */
  word: boolean;
}

const LEGENDS: Record<string, KeyLegend> = {
  command: { legend: "⌘", width: 1.25, word: false },
  shift: { legend: "⇧", width: 1.25, word: false },
  alt: { legend: "⌥", width: 1.25, word: false },
  ctrl: { legend: "⌃", width: 1.25, word: false },
  enter: { legend: "↵", width: 1.25, word: false },
  tab: { legend: "⇥", width: 1.25, word: false },
  escape: { legend: "esc", width: 1.1, word: true },
  backspace: { legend: "⌫", width: 1.25, word: false },
  delete: { legend: "⌦", width: 1.1, word: false },
  space: { legend: "space", width: 2.75, word: true },
  up: { legend: "↑", width: 1, word: false },
  down: { legend: "↓", width: 1, word: false },
  left: { legend: "←", width: 1, word: false },
  right: { legend: "→", width: 1, word: false },
  home: { legend: "home", width: 1.25, word: true },
  end: { legend: "end", width: 1.1, word: true },
  pageup: { legend: "pgup", width: 1.25, word: true },
  pagedown: { legend: "pgdn", width: 1.25, word: true },
};

export function keyLegend(key: string): KeyLegend {
  const name = key.trim().toLowerCase();
  const known = LEGENDS[name];
  if (known) return known;
  if (name.length === 1) return { legend: name.toUpperCase(), width: 1, word: false };
  // Not a key the desktop app sends, but draw something sensible rather than nothing.
  return { legend: name.slice(0, 6), width: Math.max(1.1, Math.min(2.5, 0.35 + name.length * 0.22)), word: true };
}

/** The legends of a chord, at most `max` keys (the desktop app never sends more, but a cap keeps the row on screen). */
export function keyRow(keys: readonly string[], max = 6): KeyLegend[] {
  return keys.slice(0, max).map(keyLegend);
}

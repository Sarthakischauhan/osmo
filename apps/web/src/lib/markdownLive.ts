import { syntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState, type StateCommand, type TransactionSpec } from "@codemirror/state";

/**
 * Live markdown for the notes editor, the way Linear's editor feels: the file stays plain markdown, but
 * marks (`**`, `#`, `` ` ``, `[ ]`, link targets) step out of the way unless the cursor is on them, lists
 * show bullets and checkboxes, and quotes, code blocks and rules look like what they are.
 *
 * Everything here works on an EditorState, so the tests run without a DOM; MarkdownEditor turns the
 * decorations into CodeMirror ones.
 */
export type LiveDecoration =
  /** Hide this text (a mark) until the cursor is on it. */
  | { kind: "hide"; from: number; to: number }
  /** A bullet in place of `-`, `*` or `+`. */
  | { kind: "bullet"; from: number; to: number }
  /** A checkbox in place of `- [ ]` / `- [x]`; `marker` is where the `[` is. */
  | { kind: "check"; from: number; to: number; checked: boolean; marker: number }
  /** A drawn rule in place of `---`. */
  | { kind: "rule"; from: number; to: number }
  /** A class on a whole line. */
  | { kind: "line"; at: number; cls: string }
  /** A class on a span of text. */
  | { kind: "mark"; from: number; to: number; cls: string };

type Range = { from: number; to: number };

/** Does any selection range touch [from, to] (ends included, so a cursor right after a mark shows it)? */
function touches(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((range) => range.from <= to && range.to >= from);
}

function onLine(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  return touches(state, line.from, line.to);
}

/** The mark plus the one space after it, when there is one (`# `, `> `). */
function withSpace(state: EditorState, from: number, to: number): Range {
  return { from, to: state.doc.sliceString(to, to + 1) === " " ? to + 1 : to };
}

const INLINE_MARKS: Record<string, string> = { Emphasis: "EmphasisMark", StrongEmphasis: "EmphasisMark", Strikethrough: "StrikethroughMark" };

/** What the live preview draws over the visible part of the note (`ranges`, or all of it). */
export function liveDecorations(state: EditorState, ranges: readonly Range[] = [{ from: 0, to: state.doc.length }]): LiveDecoration[] {
  const out: LiveDecoration[] = [];
  const tree = syntaxTree(state);
  const lines = (from: number, to: number, cls: (index: number, count: number) => string) => {
    const first = state.doc.lineAt(from).number;
    const last = state.doc.lineAt(to).number;
    for (let n = first; n <= last; n++) out.push({ kind: "line", at: state.doc.line(n).from, cls: cls(n - first, last - first + 1) });
  };

  for (const visible of ranges) {
    tree.iterate({
      from: visible.from,
      to: visible.to,
      enter: (node) => {
        const name = node.name;
        const heading = /^(ATX|Setext)Heading(\d)$/.exec(name);
        if (heading) {
          out.push({ kind: "line", at: state.doc.lineAt(node.from).from, cls: `cm-md-h${heading[2]}` });
          if (heading[1] === "ATX" && !onLine(state, node.from)) {
            const mark = node.node.getChild("HeaderMark");
            if (mark) out.push({ kind: "hide", ...withSpace(state, mark.from, mark.to) });
          }
          return;
        }
        if (name in INLINE_MARKS) {
          if (!touches(state, node.from, node.to)) {
            for (const mark of node.node.getChildren(INLINE_MARKS[name]!)) out.push({ kind: "hide", from: mark.from, to: mark.to });
          }
          return;
        }
        if (name === "InlineCode") {
          const marks = node.node.getChildren("CodeMark");
          const open = marks[0];
          const close = marks[marks.length - 1];
          if (open && close && open !== close) {
            out.push({ kind: "mark", from: node.from, to: node.to, cls: "cm-md-code" });
            if (!touches(state, node.from, node.to)) {
              out.push({ kind: "hide", from: open.from, to: open.to }, { kind: "hide", from: close.from, to: close.to });
            }
          }
          return false;
        }
        if (name === "Link") {
          const marks = node.node.getChildren("LinkMark");
          const textEnd = marks.find((mark) => state.doc.sliceString(mark.from, mark.to) === "]");
          if (marks[0] && textEnd && textEnd.from > marks[0].to) {
            out.push({ kind: "mark", from: marks[0].to, to: textEnd.from, cls: "cm-md-link" });
            if (!touches(state, node.from, node.to)) {
              out.push({ kind: "hide", from: marks[0].from, to: marks[0].to }, { kind: "hide", from: textEnd.from, to: node.to });
            }
          }
          return;
        }
        if (name === "Blockquote") {
          lines(node.from, node.to, () => "cm-md-quote");
          return;
        }
        if (name === "QuoteMark") {
          if (!onLine(state, node.from)) out.push({ kind: "hide", ...withSpace(state, node.from, node.to) });
          return;
        }
        if (name === "FencedCode" || name === "CodeBlock") {
          lines(node.from, node.to, (i, count) => ["cm-md-codeblock", i === 0 ? "cm-md-codeblock-first" : "", i === count - 1 ? "cm-md-codeblock-last" : ""].filter(Boolean).join(" "));
          if (name === "FencedCode") {
            for (const mark of node.node.getChildren("CodeMark")) {
              const line = state.doc.lineAt(mark.from);
              out.push({ kind: "mark", from: line.from, to: line.to, cls: "cm-md-fence" });
            }
          }
          return false;
        }
        if (name === "HorizontalRule") {
          if (!onLine(state, node.from)) out.push({ kind: "rule", from: node.from, to: node.to });
          return;
        }
        if (name === "ListItem") {
          const mark = node.node.getChild("ListMark");
          if (!mark) return;
          const ordered = node.node.parent?.name === "OrderedList";
          const task = node.node.getChild("Task");
          const marker = task?.getChild("TaskMarker");
          if (!ordered && task && marker) {
            const checked = /x/i.test(state.doc.sliceString(marker.from, marker.to));
            if (!touches(state, mark.from, marker.to)) out.push({ kind: "check", from: mark.from, to: marker.to, checked, marker: marker.from });
            if (checked && task.to > marker.to + 1) out.push({ kind: "mark", from: marker.to + 1, to: task.to, cls: "cm-md-done" });
          } else if (ordered) {
            out.push({ kind: "mark", from: mark.from, to: mark.to, cls: "cm-md-olmark" });
          } else if (!touches(state, mark.from, mark.to)) {
            out.push({ kind: "bullet", from: mark.from, to: mark.to });
          }
        }
      },
    });
  }
  return out;
}

/** Tick or untick the task whose `[` is at `marker`. */
export function toggleTask(state: EditorState, marker: number): TransactionSpec | undefined {
  const box = state.doc.sliceString(marker, marker + 3);
  if (!/^\[[ xX]\]$/.test(box)) return undefined;
  return { changes: { from: marker + 1, to: marker + 2, insert: box[1] === " " ? "x" : " " } };
}

/** `**bold**`, `*italic*`, `` `code` ``, `~~strike~~` around each selection; again takes them off. */
export function toggleInline(mark: string): StateCommand {
  return ({ state, dispatch }) => {
    const size = mark.length;
    const spec = state.changeByRange((range) => {
      const before = state.doc.sliceString(range.from - size, range.from);
      const after = state.doc.sliceString(range.to, range.to + size);
      const inner = state.sliceDoc(range.from, range.to);
      // Already wrapped just outside the selection: unwrap.
      if (before === mark && after === mark && !(mark === "*" && state.doc.sliceString(range.from - 2, range.from) === "**" && state.doc.sliceString(range.to, range.to + 2) === "**" && state.doc.sliceString(range.from - 3, range.from) !== "***")) {
        return {
          changes: [{ from: range.from - size, to: range.from }, { from: range.to, to: range.to + size }],
          range: EditorSelection.range(range.from - size, range.to - size),
        };
      }
      // The selection includes the marks: unwrap.
      if (inner.length >= size * 2 && inner.startsWith(mark) && inner.endsWith(mark)) {
        return {
          changes: { from: range.from, to: range.to, insert: inner.slice(size, inner.length - size) },
          range: EditorSelection.range(range.from, range.to - size * 2),
        };
      }
      return {
        changes: [{ from: range.from, insert: mark }, { from: range.to, insert: mark }],
        range: EditorSelection.range(range.from + size, range.to + size),
      };
    });
    dispatch(state.update(spec, { scrollIntoView: true, userEvent: "input.format" }));
    return true;
  };
}

/** `[selection]()` with the cursor where the address goes, or `[]()` with it where the text goes. */
export const insertLink: StateCommand = ({ state, dispatch }) => {
  const spec = state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to);
    const cursor = text ? range.from + text.length + 3 : range.from + 1;
    return { changes: { from: range.from, to: range.to, insert: `[${text}]()` }, range: EditorSelection.cursor(cursor) };
  });
  dispatch(state.update(spec, { scrollIntoView: true, userEvent: "input.format" }));
  return true;
};

export type BlockKind = "h1" | "h2" | "h3" | "bullet" | "ordered" | "task" | "quote";

// Whatever block prefix a line has: indentation, then a heading, quote, or list mark with an optional task box.
const PREFIX = /^(\s*)(#{1,6} |> ?|(?:[-*+]|\d+[.)]) (?:\[[ xX]\] )?)?/;

function kindOf(prefix: string): BlockKind | undefined {
  if (/^#{1,3} $/.test(prefix)) return `h${prefix.length - 1}` as BlockKind;
  if (prefix.startsWith(">")) return "quote";
  if (/\[[ xX]\] $/.test(prefix)) return "task";
  if (/^\d/.test(prefix)) return "ordered";
  if (/^[-*+] $/.test(prefix)) return "bullet";
  return undefined;
}

const PREFIX_FOR: Record<BlockKind, (n: number) => string> = {
  h1: () => "# ", h2: () => "## ", h3: () => "### ", quote: () => "> ",
  bullet: () => "- ", ordered: (n) => `${n}. `, task: () => "- [ ] ",
};

/** Turn the selected lines into headings, a list, a checklist or a quote; again turns them back into text. */
export function setBlock(kind: BlockKind): StateCommand {
  return ({ state, dispatch }) => {
    const seen = new Set<number>();
    const lines = state.selection.ranges.flatMap((range) => {
      const found = [];
      for (let n = state.doc.lineAt(range.from).number; n <= state.doc.lineAt(range.to).number; n++) {
        if (!seen.has(n)) { seen.add(n); found.push(state.doc.line(n)); }
      }
      return found;
    });
    const off = lines.every((line) => kindOf(PREFIX.exec(line.text)?.[2] ?? "") === kind);
    const changes = lines.map((line, i) => {
      const [whole = "", indent = ""] = PREFIX.exec(line.text) ?? [];
      // Headings and quotes start at the margin; lists keep their nesting.
      const keep = kind.startsWith("h") || kind === "quote" ? "" : indent;
      return { from: line.from, to: line.from + whole.length, insert: off ? indent : keep + PREFIX_FOR[kind](i + 1) };
    });
    dispatch(state.update({ changes, scrollIntoView: true, userEvent: "input.format" }));
    return true;
  };
}

/** Typing a space after `[]` at the start of a line (or a list item) makes a checklist item, as in Linear. */
export function taskShortcut(state: EditorState, from: number, to: number, text: string): TransactionSpec | undefined {
  if (text !== " " || from !== to) return undefined;
  const line = state.doc.lineAt(from);
  const before = state.doc.sliceString(line.from, from);
  const match = /^(\s*)(?:[-*+] )?\[\s?\]$/.exec(before);
  if (!match) return undefined;
  const insert = `${match[1]}- [ ] `;
  return { changes: { from: line.from, to: from, insert }, selection: { anchor: line.from + insert.length }, userEvent: "input.type" };
}

const URL_ONLY = /^https?:\/\/\S+$/;

/** Pasting a web address over selected text links the text, as Linear does. */
export function linkPaste(state: EditorState, pasted: string): TransactionSpec | undefined {
  const url = pasted.trim();
  if (!URL_ONLY.test(url)) return undefined;
  const ranges = state.selection.ranges;
  if (ranges.some((range) => range.empty || state.sliceDoc(range.from, range.to).includes("\n"))) return undefined;
  return state.changeByRange((range) => {
    const insert = `[${state.sliceDoc(range.from, range.to)}](${url})`;
    return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.cursor(range.from + insert.length) };
  });
}

/** The address of the link at `pos`, if there is one (for ⌘-click). */
export function linkAt(state: EditorState, pos: number): string | undefined {
  for (let node: ReturnType<typeof syntaxTree>["topNode"] | null = syntaxTree(state).resolveInner(pos, 1); node; node = node.parent) {
    if (node.name === "Link") {
      const url = node.getChild("URL");
      return url ? state.doc.sliceString(url.from, url.to) : undefined;
    }
    if (node.name === "URL") return state.doc.sliceString(node.from, node.to);
  }
  return undefined;
}

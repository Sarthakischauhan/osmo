import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree } from "@codemirror/language";
import { EditorSelection, EditorState, type StateCommand, type TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { type LiveDecoration, insertLink, linkAt, linkPaste, liveDecorations, setBlock, taskShortcut, toggleInline, toggleTask } from "../src/lib/markdownLive";

/** A note with the cursor at `|` (or a selection between two `|`). */
function note(text: string): EditorState {
  const marks = [...text.matchAll(/\|/g)].map((m, i) => m.index! - i);
  const doc = text.replace(/\|/g, "");
  const state = EditorState.create({
    doc,
    selection: marks.length === 2 ? EditorSelection.single(marks[0]!, marks[1]!) : EditorSelection.cursor(marks[0] ?? doc.length),
    extensions: [markdown({ base: markdownLanguage })],
  });
  ensureSyntaxTree(state, doc.length, 5000);
  return state;
}

/** The text each hidden/replaced range covers, for reading. */
const covered = (state: EditorState, items: LiveDecoration[], kind: LiveDecoration["kind"]) =>
  items.flatMap((item) => (item.kind === kind && "from" in item ? [state.sliceDoc(item.from, item.to)] : []));
const lineClasses = (state: EditorState, items: LiveDecoration[]) =>
  items.flatMap((item) => (item.kind === "line" ? [`${state.doc.lineAt(item.at).number}:${item.cls}`] : []));

function run(command: StateCommand, state: EditorState): EditorState {
  let next = state;
  command({ state, dispatch: (tr) => { next = tr.state; } });
  return next;
}
const apply = (state: EditorState, spec: TransactionSpec | undefined) => state.update(spec!).state;

describe("live markdown", () => {
  it("hides marks away from the cursor and shows them where it is", () => {
    const away = note("Some **bold**, *it*, ~~gone~~ and `code`\n|");
    const items = liveDecorations(away);
    expect(covered(away, items, "hide")).toEqual(["**", "**", "*", "*", "~~", "~~", "`", "`"]);
    expect(covered(away, items, "mark")).toEqual(["`code`"]);

    const inBold = note("Some **bo|ld** and *it*");
    expect(covered(inBold, liveDecorations(inBold), "hide")).toEqual(["*", "*"]);
  });

  it("styles headings by level and hides `# ` unless the cursor is on that line", () => {
    const state = note("# Title\n## Sub\n\ntext|");
    const items = liveDecorations(state);
    expect(lineClasses(state, items)).toEqual(["1:cm-md-h1", "2:cm-md-h2"]);
    expect(covered(state, items, "hide")).toEqual(["# ", "## "]);
    const onIt = note("# Ti|tle");
    expect(covered(onIt, liveDecorations(onIt), "hide")).toEqual([]);
  });

  it("shows a link's text and hides its address until the cursor is in it", () => {
    const state = note("See [the docs](https://example.com) now\n|");
    const items = liveDecorations(state);
    expect(covered(state, items, "mark")).toEqual(["the docs"]);
    expect(covered(state, items, "hide")).toEqual(["[", "](https://example.com)"]);
    expect(linkAt(state, 6)).toBe("https://example.com");
    expect(linkAt(state, 1)).toBeUndefined();
    const inside = note("See [the d|ocs](https://example.com)");
    expect(covered(inside, liveDecorations(inside), "hide")).toEqual([]);
  });

  it("draws bullets, checkboxes and done items, and keeps numbers", () => {
    const state = note("- one\n- [ ] todo\n- [x] done\n1. first\n\n|");
    const items = liveDecorations(state);
    expect(covered(state, items, "bullet")).toEqual(["-"]);
    const checks = items.filter((item) => item.kind === "check");
    expect(checks.map((c) => [state.sliceDoc(c.from, c.to), c.kind === "check" && c.checked])).toEqual([["- [ ]", false], ["- [x]", true]]);
    expect(covered(state, items, "mark")).toEqual(["done", "1."]);
  });

  it("shows the raw `- [ ]` when the cursor is on it, but not when it is in the item's text", () => {
    expect(liveDecorations(note("- [|] todo")).some((item) => item.kind === "check")).toBe(false);
    expect(liveDecorations(note("- [ ] to|do")).some((item) => item.kind === "check")).toBe(true);
  });

  it("gives quotes, code blocks and rules their own look", () => {
    const state = note("> quoted\n\n```ts\nlet a = 1\n```\n\n---\n\n|");
    const items = liveDecorations(state);
    expect(lineClasses(state, items)).toEqual([
      "1:cm-md-quote",
      "3:cm-md-codeblock cm-md-codeblock-first",
      "4:cm-md-codeblock",
      "5:cm-md-codeblock cm-md-codeblock-last",
    ]);
    expect(covered(state, items, "hide")).toEqual(["> "]);
    expect(covered(state, items, "rule")).toEqual(["---"]);
    expect(covered(state, items, "mark")).toEqual(["```ts", "```"]);
  });

  it("ticks and unticks a task in the file", () => {
    let state = note("- [ ] buy milk");
    state = apply(state, toggleTask(state, 2));
    expect(state.doc.toString()).toBe("- [x] buy milk");
    state = apply(state, toggleTask(state, 2));
    expect(state.doc.toString()).toBe("- [ ] buy milk");
    expect(toggleTask(state, 0)).toBeUndefined();
  });
});

describe("Linear's shortcuts", () => {
  it("wraps and unwraps bold, italic, code and strikethrough", () => {
    const bold = run(toggleInline("**"), note("make |this| bold"));
    expect(bold.doc.toString()).toBe("make **this** bold");
    expect(bold.sliceDoc(bold.selection.main.from, bold.selection.main.to)).toBe("this");
    expect(run(toggleInline("**"), bold).doc.toString()).toBe("make this bold");
    expect(run(toggleInline("**"), note("make |**this**| bold")).doc.toString()).toBe("make this bold");
    expect(run(toggleInline("*"), bold).doc.toString()).toBe("make ***this*** bold");
    expect(run(toggleInline("`"), note("run |ls|")).doc.toString()).toBe("run `ls`");
    expect(run(toggleInline("~~"), note("|old|")).doc.toString()).toBe("~~old~~");
    const empty = run(toggleInline("**"), note("a |b"));
    expect([empty.doc.toString(), empty.selection.main.head]).toEqual(["a ****b", 4]);
  });

  it("makes a link from the selection with the cursor where the address goes", () => {
    const linked = run(insertLink, note("read |this|"));
    expect([linked.doc.toString(), linked.selection.main.head]).toEqual(["read [this]()", 12]);
    const blank = run(insertLink, note("|"));
    expect([blank.doc.toString(), blank.selection.main.head]).toEqual(["[]()", 1]);
  });

  it("switches lines between headings, lists, checklists and quotes, and back", () => {
    const two = note("|first\nsecond|");
    expect(run(setBlock("bullet"), two).doc.toString()).toBe("- first\n- second");
    expect(run(setBlock("ordered"), two).doc.toString()).toBe("1. first\n2. second");
    expect(run(setBlock("task"), run(setBlock("bullet"), two)).doc.toString()).toBe("- [ ] first\n- [ ] second");
    expect(run(setBlock("bullet"), run(setBlock("bullet"), two)).doc.toString()).toBe("first\nsecond");
    expect(run(setBlock("h2"), note("- |item")).doc.toString()).toBe("## item");
    expect(run(setBlock("h1"), note("# |Title")).doc.toString()).toBe("Title");
    expect(run(setBlock("quote"), note("|said")).doc.toString()).toBe("> said");
    expect(run(setBlock("bullet"), note("  1. |nested")).doc.toString()).toBe("  - nested");
  });

  it("turns `[] ` at the start of a line into a checklist item", () => {
    const state = note("[]|");
    const done = apply(state, taskShortcut(state, 2, 2, " "));
    expect([done.doc.toString(), done.selection.main.head]).toEqual(["- [ ] ", 6]);
    const inList = note("  - []|");
    expect(apply(inList, taskShortcut(inList, 6, 6, " ")).doc.toString()).toBe("  - [ ] ");
    expect(taskShortcut(note("see []|"), 6, 6, " ")).toBeUndefined();
    expect(taskShortcut(note("[]|"), 2, 2, "x")).toBeUndefined();
  });

  it("links selected text when a web address is pasted over it", () => {
    const state = note("see |the docs| here");
    expect(apply(state, linkPaste(state, "https://example.com ")).doc.toString()).toBe("see [the docs](https://example.com) here");
    expect(linkPaste(state, "not a url")).toBeUndefined();
    expect(linkPaste(note("nothing selected|"), "https://example.com")).toBeUndefined();
  });
});

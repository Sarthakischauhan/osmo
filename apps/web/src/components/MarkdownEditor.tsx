import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { HighlightStyle, syntaxHighlighting, syntaxTree } from "@codemirror/language";
import { EditorState, type Range } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType, keymap, placeholder } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { useEffect, useRef } from "react";
import { type LiveDecoration, insertLink, linkAt, linkPaste, liveDecorations, setBlock, taskShortcut, toggleInline, toggleTask } from "@/lib/markdownLive";

export interface MarkdownEditorProps {
  /** The note's text when it was opened; a new `docKey` loads a new one. */
  value: string;
  docKey: string;
  onChange: (text: string) => void;
  onSave: () => void;
  readOnly?: boolean;
}

/** Headings, emphasis, links and code as the kit's type scale has them; colours come from the app's tokens. */
const osmoMarkdown = HighlightStyle.define([
  { tag: tags.heading1, fontSize: "20px", fontWeight: "600", lineHeight: "28px" },
  { tag: tags.heading2, fontSize: "16px", fontWeight: "600" },
  { tag: [tags.heading3, tags.heading4, tags.heading5, tags.heading6], fontWeight: "600" },
  { tag: tags.strong, fontWeight: "600" },
  { tag: tags.emphasis, fontStyle: "italic" },
  { tag: tags.strikethrough, textDecoration: "line-through" },
  { tag: tags.link, textDecoration: "underline" },
  { tag: [tags.url, tags.processingInstruction, tags.meta], color: "var(--muted-foreground)" },
  { tag: tags.monospace, fontFamily: "var(--font-mono)", fontSize: "12px" },
  { tag: tags.quote, color: "var(--muted-foreground)" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "14px", backgroundColor: "transparent", color: "var(--foreground)" },
  ".cm-scroller": { fontFamily: "var(--font-sans)", lineHeight: "22px" },
  ".cm-content": { padding: "16px 0", caretColor: "var(--foreground)" },
  ".cm-line": { padding: "0 20px" },
  "&.cm-focused": { outline: "none" },
  ".cm-cursor": { borderLeftColor: "var(--foreground)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "var(--surface-3)" },
  ".cm-placeholder": { color: "var(--muted-foreground)" },
  // Live markdown. Radii, borders and fills are the app's: 6px blocks like the calendar's event cards and the
  // automation prompt, 3px inline code with a 1px border like the music setup's, rules in --border.
  ".cm-md-h1": { paddingTop: "8px" },
  ".cm-md-h2": { paddingTop: "6px" },
  ".cm-md-h3, .cm-md-h4, .cm-md-h5, .cm-md-h6": { paddingTop: "4px" },
  ".cm-md-code": { padding: "1px 4px", border: "1px solid var(--border)", borderRadius: "3px", backgroundColor: "var(--surface-2)" },
  ".cm-md-link": { textDecoration: "underline", textDecorationColor: "var(--muted-foreground)", textUnderlineOffset: "3px" },
  ".cm-md-done": { color: "var(--muted-foreground)", textDecoration: "line-through" },
  ".cm-md-olmark": { color: "var(--muted-foreground)", fontVariantNumeric: "tabular-nums" },
  ".cm-line.cm-md-quote": { margin: "0 20px", padding: "0 0 0 12px", borderLeft: "2px solid var(--border)", color: "var(--muted-foreground)" },
  ".cm-line.cm-md-codeblock": {
    margin: "0 20px", padding: "0 12px", backgroundColor: "var(--surface-2)", fontFamily: "var(--font-mono)", fontSize: "12px",
    borderLeft: "1px solid var(--border)", borderRight: "1px solid var(--border)",
  },
  ".cm-line.cm-md-codeblock-first": { paddingTop: "6px", borderTop: "1px solid var(--border)", borderTopLeftRadius: "6px", borderTopRightRadius: "6px" },
  ".cm-line.cm-md-codeblock-last": { paddingBottom: "6px", borderBottom: "1px solid var(--border)", borderBottomLeftRadius: "6px", borderBottomRightRadius: "6px" },
  ".cm-md-fence": { color: "var(--muted-foreground)" },
  ".cm-md-bullet": { display: "inline-block", width: "1ch", color: "var(--muted-foreground)", textAlign: "center" },
  ".cm-md-check": {
    display: "inline-grid", placeItems: "center", width: "14px", height: "14px", margin: "0 2px 0 0", verticalAlign: "-2px",
    border: "1px solid var(--muted-foreground)", borderRadius: "3px", cursor: "pointer", boxSizing: "border-box",
  },
  ".cm-md-check[aria-checked='true']": { backgroundColor: "var(--foreground)", borderColor: "var(--foreground)", color: "var(--background)" },
  ".cm-md-check svg": { width: "10px", height: "10px" },
  ".cm-md-rule": { display: "inline-block", width: "100%", verticalAlign: "middle", borderTop: "1px solid var(--border)" },
});

class BulletWidget extends WidgetType {
  override eq() { return true; }
  toDOM() {
    const dot = document.createElement("span");
    dot.className = "cm-md-bullet";
    dot.textContent = "•";
    return dot;
  }
}

class CheckWidget extends WidgetType {
  constructor(readonly checked: boolean, readonly marker: number) { super(); }
  override eq(other: CheckWidget) { return other.checked === this.checked && other.marker === this.marker; }
  toDOM(view: EditorView) {
    const box = document.createElement("span");
    box.className = "cm-md-check";
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", String(this.checked));
    box.setAttribute("aria-label", this.checked ? "Mark not done" : "Mark done");
    if (this.checked) box.innerHTML = '<svg viewBox="0 0 10 10" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="M2 5.2 4.2 7.4 8 2.8"/></svg>';
    box.addEventListener("mousedown", (event) => {
      event.preventDefault();
      if (view.state.readOnly) return;
      const spec = toggleTask(view.state, this.marker);
      if (spec) view.dispatch(spec);
    });
    return box;
  }
  override ignoreEvent() { return true; }
}

class RuleWidget extends WidgetType {
  override eq() { return true; }
  toDOM() {
    const rule = document.createElement("span");
    rule.className = "cm-md-rule";
    return rule;
  }
}

const bullet = Decoration.replace({ widget: new BulletWidget() });
const rule = Decoration.replace({ widget: new RuleWidget() });
const hidden = Decoration.replace({});

function toDecoration(item: LiveDecoration): Range<Decoration> {
  switch (item.kind) {
    case "hide": return hidden.range(item.from, item.to);
    case "bullet": return bullet.range(item.from, item.to);
    case "rule": return rule.range(item.from, item.to);
    case "check": return Decoration.replace({ widget: new CheckWidget(item.checked, item.marker) }).range(item.from, item.to);
    case "line": return Decoration.line({ class: item.cls }).range(item.at);
    case "mark": return Decoration.mark({ class: item.cls }).range(item.from, item.to);
  }
}

function build(view: EditorView): DecorationSet {
  return Decoration.set(liveDecorations(view.state, view.visibleRanges).filter((item) => item.kind === "line" || item.kind === "mark" || item.from < item.to).map(toDecoration), true);
}

/** Marks step aside off the cursor's line or span, lists get bullets and checkboxes, blocks get their look. */
const livePreview = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = build(view); }
    update(update: ViewUpdate) {
      if (update.docChanged || update.selectionSet || update.viewportChanged || syntaxTree(update.startState) !== syntaxTree(update.state)) {
        this.decorations = build(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/** Linear's shortcuts: ⌘B/I/E, ⌘⇧X, ⌘K, ⌘⌥1–3 headings, ⌘⇧7/8/9 numbered, bulleted and checklists, ⌘⇧. quote. */
const formatKeymap = [
  { key: "Mod-b", run: toggleInline("**") },
  { key: "Mod-i", run: toggleInline("*") },
  { key: "Mod-e", run: toggleInline("`") },
  { key: "Mod-Shift-x", run: toggleInline("~~") },
  { key: "Mod-k", run: insertLink },
  { key: "Mod-Alt-1", run: setBlock("h1") },
  { key: "Mod-Alt-2", run: setBlock("h2") },
  { key: "Mod-Alt-3", run: setBlock("h3") },
  { key: "Mod-Shift-7", run: setBlock("ordered") },
  { key: "Mod-Shift-8", run: setBlock("bullet") },
  { key: "Mod-Shift-9", run: setBlock("task") },
  { key: "Mod-Shift-.", run: setBlock("quote") },
];

const liveInput = [
  EditorView.inputHandler.of((view, from, to, text) => {
    const spec = taskShortcut(view.state, from, to, text);
    if (!spec) return false;
    view.dispatch(spec);
    return true;
  }),
  EditorView.domEventHandlers({
    paste(event, view) {
      const spec = linkPaste(view.state, event.clipboardData?.getData("text/plain") ?? "");
      if (!spec) return false;
      event.preventDefault();
      view.dispatch({ ...spec, userEvent: "input.paste" });
      return true;
    },
    mousedown(event, view) {
      if (!(event.metaKey || event.ctrlKey)) return false;
      const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
      const url = pos === null ? undefined : linkAt(view.state, pos);
      if (!url || !/^https?:\/\//.test(url)) return false;
      event.preventDefault();
      window.open(url, "_blank", "noopener");
      return true;
    },
  }),
];

/** CodeMirror 6 on one note: live markdown (GitHub flavoured), Linear's shortcuts, undo history, ⌘S / Ctrl+S to save. */
export function MarkdownEditor({ value, docKey, onChange, onSave, readOnly = false }: MarkdownEditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView>();
  const handlers = useRef({ onChange, onSave });
  handlers.current = { onChange, onSave };

  useEffect(() => {
    if (!host.current) return;
    const editor = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: value,
        extensions: [
          history(),
          markdown({ base: markdownLanguage }),
          syntaxHighlighting(osmoMarkdown),
          livePreview,
          liveInput,
          EditorView.lineWrapping,
          placeholder("Write in markdown…"),
          theme,
          EditorState.readOnly.of(readOnly),
          keymap.of([{ key: "Mod-s", preventDefault: true, run: () => { handlers.current.onSave(); return true; } }, ...formatKeymap, indentWithTab, ...defaultKeymap, ...historyKeymap]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) handlers.current.onChange(update.state.doc.toString());
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = undefined;
    };
    // A new note (docKey) builds a new editor; typing must not rebuild it.
  }, [docKey, readOnly]);

  return <div ref={host} className="osmo-notes-editor" data-testid="markdown-editor" />;
}

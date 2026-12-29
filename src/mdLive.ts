// Markdown that looks finished while you type: marks such as `**` are hidden, except where
// the cursor is. The text itself stays plain Markdown.
// Self-check: npx tsx src/mdLive.ts
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorState, type Extension, type Range } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  type DecorationSet,
  type ViewUpdate,
} from "@codemirror/view";

class Bullet extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "md-live-bullet";
    s.textContent = "•";
    return s;
  }
}

class Rule extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "md-live-hr";
    return s;
  }
}

const hide = Decoration.replace({});
const bullet = Decoration.replace({ widget: new Bullet() });
const rule = Decoration.replace({ widget: new Rule() });

const INLINE: Record<string, string> = {
  StrongEmphasis: "md-live-strong",
  Emphasis: "md-live-em",
  Strikethrough: "md-live-strike",
  InlineCode: "md-live-codespan",
};
const LINES: Record<string, string> = {
  ATXHeading1: "md-live-h1",
  ATXHeading2: "md-live-h2",
  ATXHeading3: "md-live-h3",
  ATXHeading4: "md-live-h4",
  ATXHeading5: "md-live-h4",
  ATXHeading6: "md-live-h4",
  SetextHeading1: "md-live-h1",
  SetextHeading2: "md-live-h2",
  Blockquote: "md-live-quote",
  FencedCode: "md-live-code",
  CodeBlock: "md-live-code",
  Table: "md-live-table",
};

/** `focused` = show the marks at the cursor. */
export function liveDecorations(
  state: EditorState,
  ranges: readonly { from: number; to: number }[],
  focused: boolean,
): DecorationSet {
  const out: Range<Decoration>[] = [];
  const doc = state.doc;
  const touched = (from: number, to: number) =>
    focused && state.selection.ranges.some((r) => r.from <= to && r.to >= from);
  const lineTouched = (pos: number) => {
    const l = doc.lineAt(pos);
    return touched(l.from, l.to);
  };
  /** Hide a mark together with the space after it. */
  const hideMark = (from: number, to: number) => {
    const end = doc.sliceString(to, to + 1) === " " ? to + 1 : to;
    if (end > from) out.push(hide.range(from, end));
  };

  for (const { from, to } of ranges) {
    syntaxTree(state).iterate({
      from,
      to,
      enter: (n) => {
        const line = LINES[n.name];
        if (line) {
          const last = doc.lineAt(n.to).number;
          for (let i = doc.lineAt(n.from).number; i <= last; i++) {
            const l = doc.line(i);
            // Ranges can overlap one long block; each line is styled once.
            if (l.to >= from && l.from <= to) out.push(Decoration.line({ class: line }).range(l.from));
          }
        }
        const inline = INLINE[n.name];
        if (inline) out.push(Decoration.mark({ class: inline }).range(n.from, n.to));

        const parent = n.node.parent;
        switch (n.name) {
          case "HeaderMark":
            if (parent && !touched(doc.lineAt(parent.from).from, parent.to)) hideMark(n.from, n.to);
            break;
          case "QuoteMark":
            if (!lineTouched(n.from)) hideMark(n.from, n.to);
            break;
          case "EmphasisMark":
          case "StrikethroughMark":
            if (parent && !touched(parent.from, parent.to)) out.push(hide.range(n.from, n.to));
            break;
          case "CodeMark":
          case "CodeInfo":
            // Inline code: at the cursor. Fenced block: anywhere in the block.
            if (parent && !touched(parent.from, parent.to)) out.push(hide.range(n.from, n.to));
            break;
          case "ListMark":
            if (/^[-*+]$/.test(doc.sliceString(n.from, n.to)) && !lineTouched(n.from)) {
              out.push(bullet.range(n.from, n.to));
            }
            break;
          case "HorizontalRule":
            if (!lineTouched(n.from)) out.push(rule.range(n.from, n.to));
            break;
          case "Escape":
            if (!touched(n.from, n.to)) out.push(hide.range(n.from, n.from + 1));
            break;
          case "Link": {
            // `[text]` without an address is plain text.
            const url = n.node.getChild("URL");
            const marks = n.node.getChildren("LinkMark");
            if (!url || marks.length < 2) break;
            out.push(Decoration.mark({ class: "md-live-link" }).range(n.from, n.to));
            if (!touched(n.from, n.to) && marks[1].from > marks[0].to) {
              out.push(hide.range(marks[0].from, marks[0].to));
              // An address can be written over two lines; only one line can be hidden here.
              if (doc.lineAt(marks[1].from).to >= n.to) out.push(hide.range(marks[1].from, n.to));
            }
            break;
          }
          case "URL":
            if (parent?.name !== "Link" && parent?.name !== "Image") {
              out.push(Decoration.mark({ class: "md-live-link" }).range(n.from, n.to));
            }
            break;
        }
      },
    });
  }
  return Decoration.set(out, true);
}

export const markdownLive: Extension = [
  markdown({ base: markdownLanguage, completeHTMLTags: false }),
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = liveDecorations(view.state, view.visibleRanges, view.hasFocus);
      }
      update(u: ViewUpdate) {
        if (
          u.docChanged ||
          u.selectionSet ||
          u.viewportChanged ||
          u.focusChanged ||
          syntaxTree(u.startState) !== syntaxTree(u.state)
        ) {
          this.decorations = liveDecorations(u.view.state, u.view.visibleRanges, u.view.hasFocus);
        }
      }
    },
    { decorations: (v) => v.decorations },
  ),
];

/* ---------------- self-check (npx tsx src/mdLive.ts) ---------------- */
declare const process: { argv: string[] } | undefined;
if (typeof process !== "undefined" && process?.argv?.[1]?.endsWith("mdLive.ts")) {
  /** What the user sees; `|` in the text is the cursor (none = not focused). */
  const seen = (text: string) => {
    const at = text.indexOf("|");
    const doc = text.replace("|", "");
    const state = EditorState.create({
      doc,
      selection: { anchor: Math.max(at, 0) },
      extensions: [markdown({ base: markdownLanguage, completeHTMLTags: false })],
    });
    ensureSyntaxTree(state, doc.length, 5000);
    let out = "";
    let pos = 0;
    liveDecorations(state, [{ from: 0, to: doc.length }], at >= 0).between(0, doc.length, (from, to, d) => {
      if (d.spec.class || from < pos) return;
      out += doc.slice(pos, from) + (d.spec.widget instanceof Bullet ? "•" : d.spec.widget ? "―" : "");
      pos = to;
    });
    return out + doc.slice(pos);
  };
  for (const [text, want] of [
    ["**Saves:** `{{venueSlug}}`, *a* ~~b~~", "Saves: {{venueSlug}}, a b"],
    ["|x **bold** `code`", "x bold code"],
    ["x **bo|ld** `code`", "x **bold** code"],
    ["x **bold** `co|de`", "x bold `code`"],
    ["# Title\ntext", "Title\ntext"],
    ["# Ti|tle\n## Next", "# Title\nNext"],
    ["- a\n- |b\n* c", "• a\n- b\n• c"],
    ["1. a\n2. b", "1. a\n2. b"],
    ["> quote\n> more", "quote\nmore"],
    ["[docs](https://a.com) and [x]", "docs and [x]"],
    ["[do|cs](https://a.com)", "[docs](https://a.com)"],
    ["```json\n{}\n```", "\n{}\n"],
    ["```json\n{|}\n```", "```json\n{}\n```"],
    ["a\n\n---\n\nb", "a\n\n―\n\nb"],
    ["1 \\* 2", "1 * 2"],
    ["snake_case_name and {{base_url}}", "snake_case_name and {{base_url}}"],
    ["", ""],
  ]) {
    const got = seen(text);
    if (got !== want) throw new Error(`${JSON.stringify(text)}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`);
  }
  console.log("mdLive self-check ok");
}

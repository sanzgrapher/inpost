// Markdown that looks finished while you type: marks such as `**` and `##` are hidden. Only
// what has no other way to be edited (link addresses, code fences, rules) shows its marks at
// the cursor. The text itself stays plain Markdown.
// Self-check: npx tsx src/mdLive.ts
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorState, Prec, type Extension, type Range } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  WidgetType,
  keymap,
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

/** `focused` = there is a cursor. */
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
  const spaceAfter = (to: number) => doc.sliceString(to, to + 1) === " ";
  /** Hide a mark and its space. Without the space it is still being typed: wait for the cursor to leave. */
  const hideMark = (from: number, to: number) => {
    if (spaceAfter(to)) out.push(hide.range(from, to + 1));
    else if (to > from && !lineTouched(from)) out.push(hide.range(from, to));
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
          case "QuoteMark":
            hideMark(n.from, n.to);
            break;
          case "EmphasisMark":
          case "StrikethroughMark":
            out.push(hide.range(n.from, n.to));
            break;
          case "CodeMark":
          case "CodeInfo":
            if (parent && (parent.name === "InlineCode" || !touched(parent.from, parent.to))) {
              out.push(hide.range(n.from, n.to));
            }
            break;
          case "ListMark":
            if (/^[-*+]$/.test(doc.sliceString(n.from, n.to)) && spaceAfter(n.to)) {
              out.push(bullet.range(n.from, n.to));
            } else {
              out.push(Decoration.mark({ class: "md-live-number" }).range(n.from, n.to));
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

/** A place in the finished page: letters (spaces not counted) from the start of the block at `line`. */
export type SeenPos = { line: number; letters: number; atWordStart: boolean };

/** Where that place is in the Markdown text. */
export function sourcePos(state: EditorState, seen: SeenPos): number {
  const doc = state.doc;
  const start = doc.line(Math.min(seen.line + 1, doc.lines)).from;
  const tree = ensureSyntaxTree(state, doc.length, 1000) ?? syntaxTree(state);
  const skip = new Uint8Array(doc.length + 1);
  // What the finished page does not have as text: hidden marks, list numbers, table lines.
  liveDecorations(state, [{ from: start, to: doc.length }], false).between(start, doc.length, (from, to, d) => {
    if (!d.spec.class || d.spec.class === "md-live-number") skip.fill(1, from, to);
  });
  tree.iterate({
    from: start,
    enter: (n) => {
      if (n.name === "TableDelimiter") skip.fill(1, n.from, n.to);
    },
  });
  const text = doc.toString();
  let left = seen.letters;
  let after = start;
  for (let i = start; i < text.length; i++) {
    if (skip[i] || /\s/.test(text[i])) continue;
    if (left === 0) return seen.atWordStart ? i : after;
    left--;
    after = i + 1;
  }
  return left === 0 ? after : text.length;
}

/** The hidden inline mark that ends (`side` -1) or starts (1) at `pos`. */
function markAt(state: EditorState, pos: number, side: -1 | 1) {
  const n = syntaxTree(state).resolveInner(pos, side);
  const inline = /^(Emphasis|Strikethrough)Mark$/.test(n.name) || (n.name === "CodeMark" && n.parent?.name === "InlineCode");
  return inline && (side < 0 ? n.to : n.from) === pos ? n : null;
}

/** Position after stepping over the hidden marks beside `pos`. */
export function skipMarks(state: EditorState, pos: number, side: -1 | 1): number {
  for (let n = markAt(state, pos, side); n; n = markAt(state, pos, side)) pos = side < 0 ? n.from : n.to;
  return pos;
}

/**
 * Backspace and Delete act on the letter the user sees, not on a hidden mark beside it. The
 * last letter takes its marks along.
 */
export function deleteSeen(state: EditorState, side: -1 | 1): { from: number; to: number } | { at: number } | null {
  const sel = state.selection.main;
  if (!sel.empty) return null;
  const at = skipMarks(state, sel.head, side);
  const far = at + side;
  if (far >= 0 && far <= state.doc.length) {
    const a = skipMarks(state, Math.min(at, far), -1);
    const b = skipMarks(state, Math.max(at, far), 1);
    // Marks on both sides of one letter, and both belong to the same text.
    const left = markAt(state, Math.min(at, far), -1);
    const right = markAt(state, Math.max(at, far), 1);
    if (left && right && left.parent?.from === right.parent?.from && left.parent?.to === right.parent?.to) {
      return { from: a, to: b };
    }
  }
  return at === sel.head ? null : { at };
}

const deleteKey = (key: string, side: -1 | 1) => ({
  key,
  run: (view: EditorView) => {
    const d = deleteSeen(view.state, side);
    if (!d) return false;
    if ("at" in d) {
      // Only step over the marks; the normal command then deletes.
      view.dispatch({ selection: { anchor: d.at } });
      return false;
    }
    view.dispatch({ changes: d, userEvent: "delete" });
    return true;
  },
});

/** Home goes to the start of the text, not in front of a bullet or a hidden mark. */
const homeKey = {
  key: "Home",
  run: (view: EditorView) => {
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    const start = line.from + (/^\s*(?:(?:[-*+]|>|#{1,6}) +)+/.exec(line.text)?.[0].length ?? 0);
    // A wrapped line keeps its own Home.
    if (start === line.from || view.moveToLineBoundary(view.state.selection.main, false).head > start) return false;
    view.dispatch({ selection: { anchor: start }, scrollIntoView: true });
    return true;
  },
};

export const markdownLive: Extension = [
  Prec.highest(keymap.of([deleteKey("Backspace", -1), deleteKey("Delete", 1), homeKey])),
  markdown({ base: markdownLanguage, completeHTMLTags: false }),
  livePlugin(),
];

function livePlugin() {
  const plugin = ViewPlugin.fromClass(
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
    {
      decorations: (v) => v.decorations,
      // The cursor steps over what is hidden.
      provide: (p) =>
        EditorView.atomicRanges.of(
          (view) => view.plugin(p)?.decorations.update({ filter: (from, to, d) => from < to && !d.spec.class }) ?? Decoration.none,
        ),
    },
  );
  return plugin;
}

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
    ["x **bo|ld** `code`", "x bold code"],
    ["x **bold** `co|de`", "x bold code"],
    ["# Title\ntext", "Title\ntext"],
    ["# Ti|tle\n## Next", "Title\nNext"],
    ["#|", "#"],
    ["## |", ""],
    ["text\n-|", "text\n-"],
    ["- a\n- |b\n* c", "• a\n• b\n• c"],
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
  // Backspace / Delete: `|` is the cursor; the result is the text after stepping and deleting.
  for (const [text, side, want] of [
    ["a **bold**|", -1, "a **bol**"],
    ["a **|bold**", -1, "a**bold**"],
    ["a |**bold**", 1, "a **old**"],
    ["a ***bi***|", -1, "a ***b***"],
    ["a **x**| b", -1, "a  b"],
    ["a **x|** b", -1, "a  b"],
    ["a |`x` b", 1, "a  b"],
    ["ab|", -1, "a"],
    ["**a** **b**|", -1, "**a** "],
  ] as [string, -1 | 1, string][]) {
    const at = text.indexOf("|");
    const doc = text.replace("|", "");
    const state = EditorState.create({ doc, selection: { anchor: at }, extensions: [markdown({ base: markdownLanguage })] });
    ensureSyntaxTree(state, doc.length, 5000);
    const d = deleteSeen(state, side);
    const p = d && "at" in d ? d.at : at;
    const cut = d && "from" in d ? d : { from: Math.min(p, p + side), to: Math.max(p, p + side) };
    const got = doc.slice(0, cut.from) + doc.slice(cut.to);
    if (got !== want) throw new Error(`delete ${side} in ${JSON.stringify(text)}: ${JSON.stringify(got)} != ${JSON.stringify(want)}`);
  }
  // A click in the finished page: `|` is where the cursor must land.
  for (const [text, line, letters, atWordStart] of [
    ["## Ti|tle", 0, 2, false],
    ["a **bo|ld** x", 0, 3, false],
    ["a **|bold** x", 0, 1, true],
    ["a\n\nb [li|nk](https://bbb.com) end", 2, 3, false],
    ["b [link](https://bbb.com) e|nd", 0, 6, false],
    ["- one\n- t|wo", 1, 1, false],
    ["1. one\n2. t|wo", 1, 1, false],
    ["> a\n> b|c", 0, 2, false],
    ["```json\n{ |1 }\n```", 0, 1, true],
    ["| a | b |\n|---|---|\n| cc | d|d |", 2, 3, false],
    ["`x` end|", 0, 4, false],
    ["end|", 0, 99, false],
  ] as [string, number, number, boolean][]) {
    // Tables have `|` of their own: the cursor is the one between two letters there.
    const at = text.includes("d|d") ? text.indexOf("d|d") + 1 : text.indexOf("|");
    const doc = text.slice(0, at) + text.slice(at + 1);
    const state = EditorState.create({ doc, extensions: [markdown({ base: markdownLanguage })] });
    const got = sourcePos(state, { line, letters, atWordStart });
    if (got !== at) throw new Error(`click in ${JSON.stringify(text)}: ${got} != ${at}`);
  }
  console.log("mdLive self-check ok");
}

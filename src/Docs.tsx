// Postman-style documentation: rendered Markdown article + toolbar editor.
// Markdown is the storage format so descriptions stay valid OpenAPI CommonMark.
import { useRef, useState, type MouseEvent, type ReactNode } from "react";
import CodeMirror from "@uiw/react-codemirror";
import { Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import MarkdownIt from "markdown-it";
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Pencil,
  SquareCode,
  Strikethrough,
  TextQuote,
} from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { themeExt } from "./CodeEditor";
import { applyMdAction, type MdAction } from "./mdEdit";
import { markdownLive, skipMarks, sourcePos, type SeenPos } from "./mdLive";
import { Button, IconButton } from "./ui";

// html:false — user/agent markdown never injects raw HTML into the webview.
const md = new MarkdownIt({ html: false, linkify: true });

// Each block knows its line in the text, to put the cursor where the user double-clicks.
md.core.ruler.push("source_line", (state) => {
  for (const t of state.tokens) if (t.map && t.nesting >= 0) t.attrSet("data-line", String(t.map[0]));
});

const I = { size: 14, strokeWidth: 1.8 };

/** The clicked place in the finished page; null when it is not on text. */
function seenPos(e: MouseEvent): SeenPos | null {
  const caret = document.caretRangeFromPoint(e.clientX, e.clientY);
  const node = caret?.startContainer;
  const block = (node instanceof Element ? node : node?.parentElement)?.closest<HTMLElement>("[data-line]");
  if (!caret || !block || !e.currentTarget.contains(block)) return null;
  const before = document.createRange();
  before.setStart(block, 0);
  before.setEnd(caret.startContainer, caret.startOffset);
  const text = before.toString();
  return {
    line: Number(block.dataset.line),
    letters: text.replace(/\s/g, "").length,
    atWordStart: !text || /\s$/.test(text),
  };
}

export function Markdown({
  source,
  onEdit,
}: {
  source: string;
  /** Double-click; `at` is null below the text. */
  onEdit?: (at: SeenPos | null) => void;
}) {
  return (
    <div
      className={onEdit ? "md-body md-editable" : "md-body"}
      onDoubleClick={(e) => {
        if (onEdit && !(e.target as HTMLElement).closest("a")) onEdit(seenPos(e));
      }}
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest("a");
        if (!a?.href) return;
        e.preventDefault();
        if (/^https?:/i.test(a.href)) void openUrl(a.href);
      }}
      // Safe: markdown-it with html:false escapes all raw HTML.
      dangerouslySetInnerHTML={{ __html: md.render(source) }}
    />
  );
}

const TOOLBAR: { action: MdAction; tip: string; icon: ReactNode }[] = [
  { action: "h1", tip: "Heading 1", icon: <Heading1 {...I} /> },
  { action: "h2", tip: "Heading 2", icon: <Heading2 {...I} /> },
  { action: "h3", tip: "Heading 3", icon: <Heading3 {...I} /> },
  { action: "bold", tip: "Bold", icon: <Bold {...I} /> },
  { action: "italic", tip: "Italic", icon: <Italic {...I} /> },
  { action: "strike", tip: "Strikethrough", icon: <Strikethrough {...I} /> },
  { action: "ul", tip: "Bullet list", icon: <List {...I} /> },
  { action: "ol", tip: "Numbered list", icon: <ListOrdered {...I} /> },
  { action: "quote", tip: "Quote", icon: <TextQuote {...I} /> },
  { action: "code", tip: "Inline code", icon: <Code {...I} /> },
  { action: "codeblock", tip: "Code block", icon: <SquareCode {...I} /> },
  { action: "link", tip: "Link", icon: <LinkIcon {...I} /> },
];

/** Runs a toolbar action as one small edit, so undo takes back only that. */
function runMdAction(view: EditorView, action: MdAction) {
  // The user can't see whether the selection includes hidden marks: always act on the text inside.
  let { from, to } = view.state.selection.main;
  if (from < to) {
    const a = skipMarks(view.state, from, 1);
    const b = skipMarks(view.state, to, -1);
    if (a < b) [from, to] = [a, b];
  }
  const old = view.state.doc.toString();
  const next = applyMdAction(old, from, to, action);
  let start = 0;
  while (start < old.length && old[start] === next.text[start]) start++;
  let end = 0;
  const most = Math.min(old.length, next.text.length) - start;
  while (end < most && old[old.length - 1 - end] === next.text[next.text.length - 1 - end]) end++;
  view.dispatch({
    changes: { from: start, to: old.length - end, insert: next.text.slice(start, next.text.length - end) },
    selection: { anchor: next.selStart, head: next.selEnd },
    scrollIntoView: true,
  });
  view.focus();
}

const mdKey = (key: string, action: MdAction) => ({
  key,
  run: (view: EditorView) => {
    runMdAction(view, action);
    return true;
  },
});

const mdExtensions = [
  Prec.highest(keymap.of([mdKey("Mod-b", "bold"), mdKey("Mod-i", "italic"), mdKey("Mod-k", "link")])),
  markdownLive,
  EditorView.lineWrapping,
  EditorView.contentAttributes.of({ "aria-label": "Documentation, Markdown", spellcheck: "true" }),
];

export function MarkdownEditor({
  value,
  onChange,
  placeholder,
  autoFocus,
  cursor,
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  /** Where to start; null is the end, none is the start. */
  cursor?: SeenPos | null;
}) {
  const viewRef = useRef<EditorView | null>(null);
  return (
    <div className="md-editor">
      <div className="md-editor-bar">
          {TOOLBAR.map(({ action, tip, icon }) => (
            <IconButton
              key={action}
              label={tip}
              onMouseDown={(e) => e.preventDefault() /* keep selection */}
              onClick={() => viewRef.current && runMdAction(viewRef.current, action)}
            >
              {icon}
            </IconButton>
          ))}
      </div>
      <CodeMirror
        className="md-live"
        value={value}
        theme={themeExt}
        basicSetup={{
          lineNumbers: false,
          foldGutter: false,
          highlightActiveLine: false,
          highlightSelectionMatches: false,
          autocompletion: false,
          bracketMatching: false,
          closeBrackets: false,
        }}
        extensions={mdExtensions}
        placeholder={placeholder}
        autoFocus={autoFocus}
        onCreateEditor={(view) => {
          viewRef.current = view;
          if (cursor === undefined) return;
          const at = cursor ? sourcePos(view.state, cursor) : view.state.doc.length;
          // The margin keeps the line clear of the toolbar.
          view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { yMargin: 48 }) });
        }}
        onChange={onChange}
      />
    </div>
  );
}

/**
 * Centered documentation article with view/edit toggle.
 * `meta` renders under the title (e.g. method + URL chip).
 * `actions` renders next to the Edit/Done toggle (e.g. Save button).
 */
export function DocArticle({
  title,
  meta,
  value,
  onChange,
  placeholder,
  emptyHint,
  actions,
  readOnly = false,
}: {
  title: string;
  meta?: ReactNode;
  value: string;
  onChange: (next: string) => void;
  placeholder: string;
  emptyHint: string;
  actions?: ReactNode;
  /** History snapshot: view only, no Edit. */
  readOnly?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [cursor, setCursor] = useState<SeenPos | null>();
  return (
    <div className="doc-scroll">
      <div className="doc-article">
        <div className="doc-head">
          <h1 className="doc-title">{title || "Untitled"}</h1>
          <div className="doc-actions">
            {actions}
            {!readOnly && (
              <Button
                size="sm"
                onClick={() => {
                  setCursor(undefined);
                  setEditing((v) => !v);
                }}
              >
                {editing ? "Done" : "Edit"}
              </Button>
            )}
          </div>
        </div>
        {meta}
        {!readOnly && editing ? (
          <MarkdownEditor
            value={value}
            onChange={onChange}
            placeholder={placeholder}
            autoFocus
            cursor={cursor}
          />
        ) : value.trim() ? (
          <Markdown
            source={value}
            onEdit={
              readOnly
                ? undefined
                : (at) => {
                    setCursor(at);
                    setEditing(true);
                  }
            }
          />
        ) : readOnly ? (
          <p className="muted">{emptyHint}</p>
        ) : (
          <button
            type="button"
            className="doc-empty"
            onClick={() => setEditing(true)}
          >
            <Pencil {...I} /> {emptyHint}
          </button>
        )}
      </div>
    </div>
  );
}

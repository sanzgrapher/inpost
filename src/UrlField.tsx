import {
  useEffect,
  useRef,
  useState,
  type MutableRefObject,
  type RefObject,
} from "react";
import { pairsToMap, resolveVar, tokenizeUrl } from "./envVar";
import { EnvVarPop, useEnvVarHover } from "./EnvVarHover";

type EnvInfo = { id: string; name: string };
type Pair = { key: string; value: string; enabled?: boolean };

type Props = {
  value: string;
  onChange: (v: string) => void;
  /** Reset undo history when this changes (e.g. selected request id). */
  historyKey?: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  placeholder?: string;
  className?: string;
  /** Snapshot / history: same chrome, no edits or env hover. */
  readOnly?: boolean;
  /** Parent keeps a raw draft while focused so `?` / incomplete query aren't stripped. */
  onFocusChange?: (focused: boolean) => void;
  env: EnvInfo | null;
  envPairs: Pair[];
  globalPairs?: Pair[];
  onSaveVar: (name: string, value: string) => void | Promise<void>;
  onOpenEnv?: (envId: string) => void;
  /** Return true to take over the paste (e.g. a cURL command). */
  onPasteText?: (text: string) => boolean;
};

const HISTORY_CAP = 60;

export function UrlField({
  value,
  onChange,
  historyKey,
  inputRef,
  placeholder,
  className = "",
  readOnly = false,
  onFocusChange,
  env,
  envPairs,
  globalPairs = [],
  onSaveVar,
  onOpenEnv,
  onPasteText,
}: Props) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const localRef = useRef<HTMLInputElement>(null);
  const [focused, setFocused] = useState(false);
  const { hover, setHover, editing, setEditing, clearLeave, scheduleClose, openHover } =
    useEnvVarHover();
  // Controlled value kills browser undo — keep our own (typing + external overrides).
  const undoStack = useRef<string[]>([]);
  const redoStack = useRef<string[]>([]);
  const lastCommitted = useRef(value);

  useEffect(() => {
    undoStack.current = [];
    redoStack.current = [];
    lastCommitted.current = value;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only reset on key change
  }, [historyKey]);

  useEffect(() => {
    if (value === lastCommitted.current) return;
    // Params / load / paste-from-elsewhere rewrote the URL — make it undoable.
    undoStack.current.push(lastCommitted.current);
    if (undoStack.current.length > HISTORY_CAP) undoStack.current.shift();
    redoStack.current = [];
    lastCommitted.current = value;
  }, [value]);

  function commit(next: string) {
    if (next === value) return;
    undoStack.current.push(value);
    if (undoStack.current.length > HISTORY_CAP) undoStack.current.shift();
    redoStack.current = [];
    lastCommitted.current = next;
    onChange(next);
  }

  function undoUrl() {
    const prev = undoStack.current.pop();
    if (prev === undefined) return;
    redoStack.current.push(value);
    lastCommitted.current = prev;
    onChange(prev);
  }

  function redoUrl() {
    const next = redoStack.current.pop();
    if (next === undefined) return;
    undoStack.current.push(value);
    lastCommitted.current = next;
    onChange(next);
  }

  const activeMap = pairsToMap(envPairs);
  const globalMap = pairsToMap(globalPairs);
  const tokens = tokenizeUrl(value);

  function setInputRef(el: HTMLInputElement | null) {
    localRef.current = el;
    if (inputRef) {
      (inputRef as MutableRefObject<HTMLInputElement | null>).current = el;
    }
  }

  function renderTokens(interactive: boolean) {
    if (tokens.length === 0) {
      return <span className="url-field-ph">{placeholder || ""}</span>;
    }
    return tokens.map((tok, i) => {
      if (tok.kind === "text") {
        return (
          <span key={i} className="url-field-text">
            {tok.text}
          </span>
        );
      }
      const miss =
        resolveVar(tok.name, activeMap, globalMap).source === "missing";
      if (!interactive) {
        return (
          <span key={i} className={`url-var ${miss ? "missing" : ""}`}>
            {tok.text}
          </span>
        );
      }
      return (
        <span
          key={i}
          className={`url-var ${miss ? "missing" : ""}`}
          onMouseEnter={(e) => openHover(tok.name, e.currentTarget)}
          onMouseLeave={scheduleClose}
        >
          {tok.text}
        </span>
      );
    });
  }

  return (
    <div
      ref={wrapRef}
      className={`url-field ${focused && !readOnly ? "focused" : ""} ${readOnly ? "read-only" : ""} ${className}`.trim()}
      onClick={(e) => {
        if (readOnly) return;
        if (wrapRef.current?.contains(e.target as Node)) {
          localRef.current?.focus();
        }
      }}
    >
      <div className="url-field-mirror" aria-hidden>
        {renderTokens(false)}
      </div>
      <input
        ref={setInputRef}
        className="url-field-input"
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        readOnly={readOnly}
        tabIndex={readOnly ? -1 : undefined}
        onChange={(e) => {
          if (readOnly) return;
          commit(e.target.value);
        }}
        onPaste={(e) => {
          if (readOnly || !onPasteText) return;
          // Read before the input flattens newlines (multi-line cURL).
          if (onPasteText(e.clipboardData.getData("text"))) e.preventDefault();
        }}
        onFocus={() => {
          if (readOnly) return;
          setFocused(true);
          onFocusChange?.(true);
        }}
        onBlur={() => {
          setFocused(false);
          onFocusChange?.(false);
        }}
        onKeyDown={(e) => {
          if (readOnly) {
            e.preventDefault();
            return;
          }
          const mod = e.ctrlKey || e.metaKey;
          if (mod && e.key.toLowerCase() === "z") {
            e.preventDefault();
            if (e.shiftKey) redoUrl();
            else undoUrl();
            return;
          }
          if (mod && e.key.toLowerCase() === "y") {
            e.preventDefault();
            redoUrl();
          }
        }}
      />
      {!focused && !readOnly && (
        <div className="url-field-hit">{renderTokens(true)}</div>
      )}

      {!readOnly && hover && (
        <EnvVarPop
          hover={hover}
          editing={editing}
          setEditing={setEditing}
          clearLeave={clearLeave}
          scheduleClose={scheduleClose}
          env={env}
          envPairs={envPairs}
          globalPairs={globalPairs}
          onSaveVar={onSaveVar}
          onOpenEnv={onOpenEnv}
          onDismiss={() => {
            setEditing(false);
            setHover(null);
          }}
          anchorContains={(n) => !!wrapRef.current?.contains(n)}
        />
      )}
    </div>
  );
}

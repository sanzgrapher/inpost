import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { Check, ChevronDown, X } from "lucide-react";
import "./ui.css";

const Ism = { size: 14, strokeWidth: 1.75 } as const;

type BtnVariant = "primary" | "secondary" | "danger" | "ghost";

export function Button({
  variant = "secondary",
  size = "md",
  className = "",
  type = "button",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: BtnVariant;
  size?: "md" | "sm";
}) {
  return (
    <button
      type={type}
      className={`ui-btn ui-btn-${variant} ${size === "sm" ? "ui-btn-sm" : ""} ${className}`.trim()}
      {...props}
    />
  );
}

/**
 * Feedback for an action with no visible result: "busy" while it runs (at least `minMs`, so a
 * fast one is still seen), then "done" for a moment. Failures go to `onError`.
 */
export function useFeedback(
  work: () => Promise<unknown>,
  onError: (message: string) => void,
  minMs = 0,
) {
  const [state, setState] = useState<"busy" | "done" | null>(null);
  const latest = useRef(0);
  async function run() {
    const mine = ++latest.current;
    const show = (s: typeof state) => mine === latest.current && setState(s);
    show("busy");
    try {
      await Promise.all([work(), new Promise((r) => setTimeout(r, minMs))]);
      show("done");
      setTimeout(() => show(null), 1200);
    } catch (e) {
      show(null);
      onError(String(e));
    }
  }
  return [state, () => void run()] as const;
}

/** Save button label that confirms the save. */
export function SaveLabel({ done }: { done: boolean }) {
  return (
    <span className="ui-save-label" role="status">
      {done ? (
        <>
          <Check {...Ism} aria-hidden /> Saved
        </>
      ) : (
        "Save"
      )}
    </span>
  );
}

/** Icon-only button. `label` is both the tooltip and the accessible name. */
export function IconButton({
  label,
  active,
  className = "",
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  return (
    <button
      type="button"
      className={`ui-icon-btn ${active ? "active" : ""} ${className}`.trim()}
      data-tip={label}
      aria-label={label}
      {...props}
    >
      {children}
    </button>
  );
}

/** Left/Right (or Up/Down) moves between the buttons of a group and activates them. */
function arrowSelect(e: React.KeyboardEvent<HTMLElement>) {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
  if (!step) return;
  const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
  const at = items.indexOf(document.activeElement as HTMLButtonElement);
  if (at < 0) return;
  e.preventDefault();
  const next = items[(at + step + items.length) % items.length];
  next.focus();
  next.click();
}

export type TabItem<T extends string> = {
  id: T;
  label: string;
  /** Small text after the label: a count, or a word such as “Bearer”. */
  note?: ReactNode;
  tone?: "ok" | "bad";
};

export function Tabs<T extends string>({
  label,
  value,
  items,
  onChange,
}: {
  label: string;
  value: T;
  items: TabItem<T>[];
  onChange: (id: T) => void;
}) {
  return (
    <div className="ui-tabs" role="tablist" aria-label={label} onKeyDown={arrowSelect}>
      {items.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={t.id === value}
          tabIndex={t.id === value ? 0 : -1}
          onClick={() => onChange(t.id)}
        >
          {t.label}
          {t.note ? <span className={`ui-tab-note ${t.tone ?? ""}`}>{t.note}</span> : null}
        </button>
      ))}
    </div>
  );
}

/** Pick one of a few options. */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string;
  value: T;
  options: { id: T; label: string; icon?: ReactNode; disabled?: boolean; mark?: boolean }[];
  onChange: (id: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="ui-seg" role="radiogroup" aria-label={label} onKeyDown={arrowSelect}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={o.id === value}
          tabIndex={o.id === value ? 0 : -1}
          disabled={disabled || o.disabled}
          onClick={() => onChange(o.id)}
        >
          {o.icon}
          {o.label}
          {o.mark ? <span className="ui-dot" /> : null}
        </button>
      ))}
    </div>
  );
}

export function Switch({
  label,
  checked,
  onChange,
}: {
  label: string;
  /** null = still loading */
  checked: boolean | null;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="ui-switch"
      aria-label={label}
      aria-checked={checked === true}
      disabled={checked === null}
      onClick={() => onChange(!checked)}
    >
      <span />
    </button>
  );
}

export function Kbd({ keys }: { keys: string[] }) {
  return (
    <span className="ui-kbd">
      {keys.map((k) => (
        <kbd key={k}>{k}</kbd>
      ))}
    </span>
  );
}

/** Menu surface: focus moves in on open, arrows move, Escape closes. */
export function Menu({
  className = "",
  style,
  onClose,
  children,
}: {
  className?: string;
  style?: CSSProperties;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const from = document.activeElement as HTMLElement | null;
    const menu = ref.current;
    menu?.focus();
    return () => {
      // Give focus back, unless the chosen action already moved it.
      const at = document.activeElement;
      if (!at || at === document.body || menu?.contains(at)) from?.focus();
    };
  }, []);
  return (
    <div
      ref={ref}
      className={`ui-menu ${className}`.trim()}
      role="menu"
      tabIndex={-1}
      style={style}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
          return;
        }
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        const items = [
          ...e.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
        ];
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        const next =
          e.key === "ArrowDown" ? at + 1 : at < 0 ? items.length - 1 : at - 1 + items.length;
        items[next % items.length]?.focus();
      }}
    >
      {children}
    </div>
  );
}

export function MenuItem({
  icon,
  shortcut,
  danger,
  disabled,
  onClick,
  children,
}: {
  icon?: ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      className={danger ? "danger" : undefined}
      disabled={disabled}
      onClick={onClick}
    >
      <span className="ui-menu-icon" aria-hidden>
        {icon}
      </span>
      {children}
      {shortcut && <span className="ui-menu-key">{shortcut}</span>}
    </button>
  );
}

export function MenuSep() {
  return <div className="ui-menu-sep" role="separator" />;
}

/** Corner message with an optional action. Place inside `.ui-toasts`. */
export function Toast({
  icon,
  title,
  detail,
  error,
  action,
  onClose,
}: {
  icon?: ReactNode;
  title: string;
  detail: string;
  error?: string;
  action?: { label: string; onClick: () => void };
  onClose: () => void;
}) {
  return (
    <div className="ui-toast" role="status">
      {icon}
      <div className="ui-toast-text">
        <strong>{title}</strong>
        <span className="muted" data-tip={detail}>
          {detail}
        </span>
        {error && (
          <span className="ui-toast-error" role="alert">
            {error}
          </span>
        )}
      </div>
      {action && (
        <Button size="sm" variant="secondary" onClick={action.onClick}>
          {action.label}
        </Button>
      )}
      <IconButton label="Dismiss" onClick={onClose}>
        <X {...Ism} />
      </IconButton>
    </div>
  );
}

export function TextField({
  label,
  value,
  onChange,
  placeholder,
  autoFocus,
  onSubmit,
}: {
  label?: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  onSubmit?: () => void;
}) {
  const id = useId();
  return (
    <div className="ui-field">
      {label && (
        <label className="ui-label" htmlFor={id}>
          {label}
        </label>
      )}
      <input
        id={id}
        className="ui-input"
        value={value}
        placeholder={placeholder}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onSubmit?.();
          }
        }}
      />
    </div>
  );
}

/** Fixed position for a menu rendered in document.body, so no pane or modal clips it. */
function useMenuPos(anchor: RefObject<HTMLElement | null>, show: boolean) {
  const [pos, setPos] = useState<CSSProperties | null>(null);
  useLayoutEffect(() => {
    if (!show) {
      setPos(null);
      return;
    }
    function place() {
      const r = anchor.current?.getBoundingClientRect();
      if (!r) return;
      const below = window.innerHeight - r.bottom;
      setPos({
        left: r.left,
        width: r.width,
        ...(below < 250 && r.top > below
          ? { bottom: window.innerHeight - r.top + 4 }
          : { top: r.bottom + 4 }),
      });
    }
    place();
    window.addEventListener("resize", place);
    // Capture scroll from any ancestor (headers pane, etc.)
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [anchor, show]);
  return pos;
}

export function Select({
  value,
  options,
  onChange,
  placeholder = "Select…",
  className = "",
  tip,
  label,
  disabled = false,
}: {
  value: string;
  options: { id: string; label: string }[];
  onChange: (id: string) => void;
  placeholder?: string;
  className?: string;
  tip?: string;
  /** Accessible name when no visible label sits next to it. */
  label?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuPos = useMenuPos(rootRef, open && !disabled);
  const current = options.find((o) => o.id === value);
  const listId = useId();
  const [at, setAt] = useState(0);

  function show() {
    setAt(Math.max(0, options.findIndex((o) => o.id === value)));
    setOpen(true);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) {
      e.preventDefault();
      if (!open) show();
      else setAt((i) => Math.min(options.length - 1, Math.max(0, i + step)));
    } else if (open && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      if (options[at]) onChange(options[at].id);
      setOpen(false);
    } else if (open && e.key === "Escape") {
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  }

  useEffect(() => {
    if (open) menuRef.current?.children[at]?.scrollIntoView({ block: "nearest" });
  }, [open, at, menuPos]);

  useEffect(() => {
    if (!open) return;
    function onDoc(e: MouseEvent) {
      const t = e.target as Node;
      if (rootRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    }
    // Capture: Modal stops mousedown from bubbling to document.
    document.addEventListener("mousedown", onDoc, true);
    return () => document.removeEventListener("mousedown", onDoc, true);
  }, [open]);

  return (
    <div
      className={`ui-select ${disabled ? "disabled" : ""} ${className}`.trim()}
      ref={rootRef}
      data-tip={tip}
    >
      <button
        type="button"
        className={`ui-select-trigger ${open ? "open" : ""}`}
        role="combobox"
        aria-label={label ?? tip}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${at}` : undefined}
        disabled={disabled}
        onKeyDown={onKeyDown}
        onClick={() => (open ? setOpen(false) : show())}
      >
        <span className="ui-select-value">
          {current?.label ?? placeholder}
        </span>
        <span className="ui-select-chevron">
          <ChevronDown {...Ism} />
        </span>
      </button>
      {menuPos && createPortal(
        <div className="ui-select-menu" id={listId} role="listbox" ref={menuRef} style={menuPos}>
          {options.map((o, i) => (
            <button
              key={o.id}
              id={`${listId}-${i}`}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={o.id === value}
              className={`ui-select-option ${i === at ? "active" : ""}`}
              onMouseEnter={() => setAt(i)}
              onClick={() => {
                onChange(o.id);
                setOpen(false);
              }}
            >
              {o.label}
              {o.id === value && <Check {...Ism} aria-hidden />}
            </button>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}

/** Free-text input with a filtered suggestion menu (replaces native datalist). */
export function SuggestInput({
  value,
  onChange,
  suggestions,
  placeholder,
  readOnly,
  className = "",
  invalid,
}: {
  value: string;
  onChange: (v: string) => void;
  suggestions: string[];
  placeholder?: string;
  readOnly?: boolean;
  className?: string;
  /** Error message: red border + tooltip. */
  invalid?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    const q = value.trim().toLowerCase();
    const list = !q
      ? suggestions
      : suggestions.filter((s) => s.toLowerCase().includes(q));
    return [...list]
      .sort((a, b) => {
        if (!q) return a.localeCompare(b);
        return (
          Number(!a.toLowerCase().startsWith(q)) -
            Number(!b.toLowerCase().startsWith(q)) || a.localeCompare(b)
        );
      })
      .slice(0, 14);
  }, [value, suggestions]);

  const show = open && !readOnly && filtered.length > 0;

  const menuPos = useMenuPos(inputRef, show);

  useEffect(() => setActive(0), [filtered, open]);

  useEffect(() => {
    if (!show) return;
    listRef.current
      ?.querySelector(".ui-suggest-option.active")
      ?.scrollIntoView({ block: "nearest" });
  }, [active, show]);

  useEffect(() => {
    if (!open) return;
    function onDoc(e: MouseEvent) {
      const t = e.target as Node;
      if (rootRef.current?.contains(t)) return;
      if (listRef.current?.contains(t)) return;
      setOpen(false);
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  function pick(s: string) {
    onChange(s);
    setOpen(false);
    inputRef.current?.focus();
  }

  return (
    <div
      className={`ui-suggest ${invalid ? "invalid" : ""} ${className}`.trim()}
      ref={rootRef}
      data-tip={invalid || undefined}
    >
      <input
        ref={inputRef}
        type="text"
        aria-invalid={!!invalid || undefined}
        value={value}
        placeholder={placeholder}
        readOnly={readOnly}
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={() => {
          if (!readOnly) setOpen(true);
        }}
        onKeyDown={(e) => {
          if (!show) {
            if (e.key === "ArrowDown" && filtered.length) {
              e.preventDefault();
              setOpen(true);
            }
            return;
          }
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActive((i) => Math.min(i + 1, filtered.length - 1));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          } else if (e.key === "Enter" && filtered[active]) {
            e.preventDefault();
            pick(filtered[active]);
          } else if (e.key === "Escape") {
            e.preventDefault();
            setOpen(false);
          } else if (e.key === "Tab" && filtered[active]) {
            pick(filtered[active]);
          }
        }}
      />
      {show &&
        menuPos &&
        createPortal(
          <div
            className="ui-suggest-menu"
            ref={listRef}
            role="listbox"
            style={{ ...menuPos, minWidth: 180 }}
          >
            {filtered.map((s, i) => (
              <button
                key={s}
                type="button"
                role="option"
                aria-selected={i === active}
                className={`ui-suggest-option ${i === active ? "active" : ""}`}
                onMouseEnter={() => setActive(i)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(s);
                }}
              >
                {highlightSuggest(s, value)}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}

function highlightSuggest(label: string, needle: string): ReactNode {
  const q = needle.trim();
  if (!q) return label;
  const i = label.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return label;
  return (
    <>
      {label.slice(0, i)}
      <mark>{label.slice(i, i + q.length)}</mark>
      {label.slice(i + q.length)}
    </>
  );
}

export function Modal({
  open,
  title,
  children,
  onClose,
  footer,
  className = "",
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  onClose: () => void;
  footer?: ReactNode;
  className?: string;
}) {
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const from = document.activeElement as HTMLElement | null;
    if (!ref.current?.contains(from)) ref.current?.focus();
    return () => from?.focus();
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="ui-overlay"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`ui-modal ${className}`.trim()}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        ref={ref}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          // Keep Tab inside the dialog.
          if (e.key !== "Tab" || e.shiftKey) return;
          const items = e.currentTarget.querySelectorAll<HTMLElement>(
            "button:not(:disabled), input:not(:disabled), textarea",
          );
          if (document.activeElement !== items[items.length - 1]) return;
          e.preventDefault();
          items[0].focus();
        }}
      >
        <div className="ui-modal-head">
          <h2 className="ui-modal-title">{title}</h2>
          <IconButton label="Close" onClick={onClose}>
            <X {...Ism} />
          </IconButton>
        </div>
        <div className="ui-modal-body">{children}</div>
        {footer && <div className="ui-modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

type PromptOpts = {
  title: string;
  label?: string;
  defaultValue?: string;
  placeholder?: string;
  confirmLabel?: string;
};

type ConfirmOpts = {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
};

type UnsavedOpts = {
  title?: string;
  message: string;
};

export type UnsavedChoice = "save" | "discard" | "cancel";

type DialogApi = {
  prompt: (opts: PromptOpts) => Promise<string | null>;
  confirm: (opts: ConfirmOpts) => Promise<boolean>;
  unsaved: (opts: UnsavedOpts) => Promise<UnsavedChoice>;
};

const DialogContext = createContext<DialogApi | null>(null);

type DialogState =
  | {
      kind: "prompt";
      opts: PromptOpts;
      value: string;
      resolve: (v: string | null) => void;
    }
  | {
      kind: "confirm";
      opts: ConfirmOpts;
      resolve: (v: boolean) => void;
    }
  | {
      kind: "unsaved";
      opts: UnsavedOpts;
      resolve: (v: UnsavedChoice) => void;
    }
  | null;

export function DialogProvider({ children }: { children: ReactNode }) {
  const [dialog, setDialog] = useState<DialogState>(null);

  const prompt = useCallback((opts: PromptOpts) => {
    return new Promise<string | null>((resolve) => {
      setDialog({
        kind: "prompt",
        opts,
        value: opts.defaultValue ?? "",
        resolve,
      });
    });
  }, []);

  const confirm = useCallback((opts: ConfirmOpts) => {
    return new Promise<boolean>((resolve) => {
      setDialog({ kind: "confirm", opts, resolve });
    });
  }, []);

  const unsaved = useCallback((opts: UnsavedOpts) => {
    return new Promise<UnsavedChoice>((resolve) => {
      setDialog({ kind: "unsaved", opts, resolve });
    });
  }, []);

  const api = useMemo(
    () => ({ prompt, confirm, unsaved }),
    [prompt, confirm, unsaved],
  );

  function closePrompt(result: string | null) {
    if (dialog?.kind !== "prompt") return;
    dialog.resolve(result);
    setDialog(null);
  }

  function closeConfirm(result: boolean) {
    if (dialog?.kind !== "confirm") return;
    dialog.resolve(result);
    setDialog(null);
  }

  function closeUnsaved(result: UnsavedChoice) {
    if (dialog?.kind !== "unsaved") return;
    dialog.resolve(result);
    setDialog(null);
  }

  return (
    <DialogContext.Provider value={api}>
      {children}
      {dialog?.kind === "prompt" && (
        <Modal
          open
          title={dialog.opts.title}
          onClose={() => closePrompt(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => closePrompt(null)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  const v = dialog.value.trim();
                  closePrompt(v ? v : null);
                }}
              >
                {dialog.opts.confirmLabel ?? "Create"}
              </Button>
            </>
          }
        >
          <TextField
            label={dialog.opts.label}
            value={dialog.value}
            placeholder={dialog.opts.placeholder}
            autoFocus
            onChange={(value) =>
              setDialog((d) => (d?.kind === "prompt" ? { ...d, value } : d))
            }
            onSubmit={() => {
              const v = dialog.value.trim();
              closePrompt(v ? v : null);
            }}
          />
        </Modal>
      )}
      {dialog?.kind === "confirm" && (
        <Modal
          open
          title={dialog.opts.title}
          onClose={() => closeConfirm(false)}
          footer={
            <>
              <Button variant="ghost" onClick={() => closeConfirm(false)}>
                {dialog.opts.cancelLabel ?? "Cancel"}
              </Button>
              <Button
                variant={dialog.opts.danger ? "danger" : "primary"}
                onClick={() => closeConfirm(true)}
                autoFocus
              >
                {dialog.opts.confirmLabel ?? "Confirm"}
              </Button>
            </>
          }
        >
          <p className="ui-modal-message">{dialog.opts.message}</p>
        </Modal>
      )}
      {dialog?.kind === "unsaved" && (
        <Modal
          open
          title={dialog.opts.title ?? "Unsaved changes"}
          onClose={() => closeUnsaved("cancel")}
          footer={
            <>
              <Button variant="ghost" onClick={() => closeUnsaved("discard")}>
                Don&apos;t save
              </Button>
              <Button variant="ghost" onClick={() => closeUnsaved("cancel")}>
                Cancel
              </Button>
              <Button
                variant="primary"
                onClick={() => closeUnsaved("save")}
                autoFocus
              >
                Save
              </Button>
            </>
          }
        >
          <p className="ui-modal-message">{dialog.opts.message}</p>
        </Modal>
      )}
    </DialogContext.Provider>
  );
}

export function useDialogs(): DialogApi {
  const ctx = useContext(DialogContext);
  if (!ctx) throw new Error("useDialogs requires DialogProvider");
  return ctx;
}

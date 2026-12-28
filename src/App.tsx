import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  BookmarkPlus,
  ArrowUpCircle,
  BookOpen,
  Braces,
  Box,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  FileUp,
  Folder,
  FolderPlus,
  Hexagon,
  History,
  Keyboard,
  Layers,
  Library,
  Minus,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Square,
  Trash2,
  Upload,
  X,
  ExternalLink,
} from "lucide-react";
import {
  checkForUpdate,
  getDismissedUpdate,
  GITHUB_REPO,
  RELEASES_PAGE,
  REPO_URL,
  setDismissedUpdate,
  type LatestRelease,
} from "./appUpdate";
import { CodeEditor } from "./CodeEditor";
import { ResponseBody } from "./ResponseBody";
import { DocArticle } from "./Docs";
import { GlobalSearch } from "./GlobalSearch";
import { HistoryDetail } from "./HistoryDetail";
import { methodClass, methodLabel } from "./methodStyle";
import { PairTable, type Pair } from "./PairTable";
import { RequestChrome } from "./RequestChrome";
import {
  type IndexItem,
} from "./searchQuery";
import { VarField, type EnvVarHoverProps } from "./EnvVarHover";
import { AuthFields } from "./AuthFields";
import { SHORTCUTS, isInspectKey, matchShortcut, nextInCycle, type ShortcutAction } from "./shortcuts";
import {
  entriesToClose,
  idsToClose,
  insertTab,
  moveTabIndex,
  popClosed,
  pushClosed,
  tabCloseEnabled,
  tabSiblingShift,
  type ClosedTab,
  type TabCloseAction,
} from "./tabClose";
import { Button, Modal, Select, useDialogs } from "./ui";
import {
  sourceKeys,
  syncSelectedVars,
  uniqueEnvName,
} from "./envSync";
import {
  joinUrl,
  mergeQueryFromUrl,
  pairsToMap,
  resolveRequestUrl,
  splitUrl,
} from "./envVar";
import { diffTokens } from "./envSync";
import {
  AUTH_TYPE_OPTIONS,
  BODY_TYPE_OPTIONS,
  COMMON_HEADERS,
  autoHeaders,
  headerNameError,
  parseHistoryHeaders,
  pathVarNames,
  syncContentType,
  type AuthType,
  type BodyType,
} from "./reqMeta";
import {
  clampSidebar,
  clampSplit,
  emptySession,
  loadWorkspaceSession,
  saveLayoutDock,
  saveWorkspaceSession,
  deleteWorkspaceSession,
  type LayoutDock,
  type Rail,
  type WorkspaceSession,
} from "./workspaceSession";
import "./App.css";

/** Dense UI stroke — matches Yaak/Lucide desktop defaults. */
const I = { size: 14, strokeWidth: 1.75 } as const;
const Ism = { size: 12, strokeWidth: 1.75 } as const;
const Imd = { size: 15, strokeWidth: 1.75 } as const;

/** GitHub mark — lucide dropped brand icons. */
function GithubMark({ size = 16 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 98 96"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden
    >
      <path
        fill="currentColor"
        fillRule="evenodd"
        clipRule="evenodd"
        d="M48.854 0C21.839 0 0 22 0 49.217c0 21.756 13.993 40.172 33.405 46.69 2.427.49 3.316-1.059 3.316-2.362 0-1.141-.08-5.052-.08-9.127-13.59 2.934-16.42-5.867-16.42-5.867-2.184-5.704-5.42-7.17-5.42-7.17-4.448-3.015.324-3.015.324-3.015 4.934.326 7.523 5.052 7.523 5.052 4.367 7.496 11.404 5.378 14.235 4.074.404-3.178 1.699-5.378 3.074-6.6-10.839-1.141-22.243-5.378-22.243-24.283 0-5.378 1.94-9.778 5.014-13.2-.485-1.222-2.184-6.275.486-13.038 0 0 4.125-1.304 13.426 5.052a46.97 46.97 0 0 1 12.214-1.63c4.125 0 8.33.571 12.213 1.63 9.302-6.356 13.427-5.052 13.427-5.052 2.67 6.763.97 11.816.485 13.038 3.155 3.422 5.015 7.822 5.015 13.2 0 18.905-11.404 23.06-22.324 24.283 1.78 1.548 3.316 4.481 3.316 9.126 0 6.6-.08 11.897-.08 13.526 0 1.304.89 2.853 3.316 2.364 19.412-6.52 33.405-24.935 33.405-46.691C97.707 22 75.788 0 48.854 0z"
      />
    </svg>
  );
}
/** Solid fill for folder/collection marks in the tree. */
const Ifill = { size: 14, strokeWidth: 1.5, fill: "currentColor" } as const;

type Workspace = { id: string; name: string };
type Collection = {
  id: string;
  name: string;
  workspaceId?: string;
  description?: string;
};
type Folder = {
  id: string;
  collectionId: string;
  parentId: string | null;
  name: string;
  sortOrder: number;
};
type HttpRequest = {
  id: string;
  collectionId: string;
  folderId?: string | null;
  name: string;
  description?: string;
  method: string;
  url: string;
  headersJson: string;
  body: string;
  bodyType?: string;
  bodyPairsJson?: string;
  authType?: string;
  authJson?: string;
  pathVarsJson?: string;
  /** Query params with enabled flags; url holds enabled-only for the wire. */
  queryJson?: string;
  /** Post-response extractors: key = env var, value = JSONPath ($.data.id). */
  extractorsJson?: string;
  /** Response tests: key = what to check, value = expectation. */
  testsJson?: string;
  /** JavaScript run before sending / after the response (`inpost.*`, alias `pm`). */
  preRequestScript?: string;
  postResponseScript?: string;
  sortOrder?: number;
};
type SavedSnap = {
  name: string;
  description: string;
  method: string;
  url: string;
  headersJson: string;
  body: string;
  bodyType: string;
  bodyPairsJson: string;
  authType: string;
  authJson: string;
  pathVarsJson: string;
  queryJson: string;
  extractorsJson: string;
  testsJson: string;
  preRequestScript: string;
  postResponseScript: string;
};
type TreeKind = "folder" | "request";
type TreeSibling = { kind: TreeKind; id: string; name: string; sortOrder: number };
type Environment = {
  id: string;
  name: string;
  workspaceId: string;
  isGlobal: boolean;
  isActive: boolean;
  varsJson: string;
};
type ParentAuthKind = "collection" | "folder";
/** `effective_auth`: what goes on the wire for an `inherit` request, and where it came from. */
type EffectiveAuth = {
  authType: string;
  authJson: string;
  source: string;
  sourceKind: string;
  sourceId: string;
};
const authTypeLabel = (t: string) =>
  AUTH_TYPE_OPTIONS.find((o) => o.id === t)?.label ?? t;
type SendResult = {
  status: number;
  statusText: string;
  headers: [string, string][];
  body: string;
  bodyPretty: string | null;
  /** Bytes on the wire; image bodies are base64 (see reqMeta `isBase64Body`). */
  sizeBytes?: number;
  elapsedMs: number;
  resolvedUrl: string;
  /** Request headers as sent (auth, body Content-Type, Accept default included). */
  sentHeaders?: [string, string][];
  /** Undefined when viewing a stored run: tests only run on send. */
  tests?: { name: string; passed: boolean; message: string }[];
  /** Script output (`console.log`), same rule. */
  console?: string[];
  /** Stored run (or example) this response came from. */
  historyId?: string;
};
/** `send_request`: a failed send still has its history entry. */
type SendOutcome = {
  result: SendResult | null;
  error: string | null;
  tests: NonNullable<SendResult["tests"]>;
  console: string[];
  history: HistoryEntry | null;
};
type HistoryEntry = {
  id: string;
  workspaceId: string;
  requestId?: string | null;
  method: string;
  url: string;
  status?: number | null;
  statusText?: string | null;
  elapsedMs?: number | null;
  sizeBytes?: number | null;
  error?: string | null;
  body?: string | null;
  bodyPretty?: string | null;
  headersJson?: string | null;
  requestJson?: string | null;
  /** Set on saved response examples. */
  exampleName?: string | null;
  createdAt: number;
};
type ReqTab = "overview" | "params" | "headers" | "body" | "auth" | "extract" | "tests" | "scripts";
type ResTab = "body" | "headers" | "tests" | "console" | "history" | "examples";
type ScriptField = "preRequestScript" | "postResponseScript";
const SCRIPT_FIELDS: { id: ScriptField; label: string; hint: string; example: string }[] = [
  {
    id: "preRequestScript",
    label: "Before request",
    hint: "Can change the request and set variables. An error stops the send.",
    example: `const sign = inpost.crypto.hmacSha256(inpost.environment.get("secret"), inpost.request.body.raw);
inpost.request.headers.upsert("X-Signature", sign);`,
  },
  {
    id: "postResponseScript",
    label: "After response",
    hint: "Runs after Tests and Extract. An error shows as a failed test.",
    example: `inpost.test("created", () => inpost.expect(inpost.response.code).to.equal(201));
inpost.environment.set("requestId", inpost.response.headers.get("X-Request-Id"));`,
  },
];
type SettingsAppSection = "general" | "shortcuts" | "mcp";
type SettingsSection = SettingsAppSection | `ws:${string}`;

const WS_SETTINGS_PREFIX = "ws:";
function wsSettingsId(id: string): SettingsSection {
  return `${WS_SETTINGS_PREFIX}${id}`;
}
function parseWsSettings(section: SettingsSection): string | null {
  return section.startsWith(WS_SETTINGS_PREFIX)
    ? section.slice(WS_SETTINGS_PREFIX.length)
    : null;
}
type McpStatus = {
  running: boolean;
  port: number;
  bridgeUrl: string;
  stdioPath: string;
};
type McpLogEntry = {
  at: number;
  method: string;
  path: string;
  status: number;
  detail?: string | null;
};

const WS_KEY = "inpost.workspaceId";
const DEV_MODE_KEY = "inpost.devMode";
const AUTO_SAVE_KEY = "inpost.autoSave";
const AUTO_SAVE_DELAY_KEY = "inpost.autoSaveDelayMs";
const AUTO_SAVE_DELAY_DEFAULT = 1000;
const AUTO_SAVE_DELAY_MIN = 250;
const AUTO_SAVE_DELAY_MAX = 60_000;
/** Sentinel open-tab id — sits beside request tabs. */
const SETTINGS_ID = "__settings__";
/** Collection-docs tabs share the strip: `__coldoc__:<collectionId>`. */
const COLDOC_PREFIX = "__coldoc__:";
const coldocTabId = (collectionId: string) => `${COLDOC_PREFIX}${collectionId}`;
function parseColdocTab(id: string | null): string | null {
  return id?.startsWith(COLDOC_PREFIX) ? id.slice(COLDOC_PREFIX.length) : null;
}
/** History snapshot tabs: `__hist__:<entryId>`. */
const HIST_PREFIX = "__hist__:";
const histTabId = (entryId: string) => `${HIST_PREFIX}${entryId}`;
function parseHistTab(id: string | null): string | null {
  return id?.startsWith(HIST_PREFIX) ? id.slice(HIST_PREFIX.length) : null;
}
function isSpecialTab(id: string) {
  return (
    id === SETTINGS_ID ||
    id.startsWith(COLDOC_PREFIX) ||
    id.startsWith(HIST_PREFIX)
  );
}

function mcpCursorConfig(stdioPath: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        [import.meta.env.DEV ? "inpost-dev" : "inpost"]: {
          command: "node",
          args: [stdioPath],
        },
      },
    },
    null,
    2,
  );
}

function loadWorkspaceId(): string {
  try {
    return localStorage.getItem(WS_KEY) || "";
  } catch {
    return "";
  }
}

function saveWorkspaceId(id: string) {
  try {
    localStorage.setItem(WS_KEY, id);
  } catch {
    /* ignore */
  }
}

function loadDevMode(): boolean {
  try {
    return localStorage.getItem(DEV_MODE_KEY) === "1";
  } catch {
    return false;
  }
}

function saveDevMode(on: boolean) {
  try {
    localStorage.setItem(DEV_MODE_KEY, on ? "1" : "0");
  } catch {
    /* ignore */
  }
}

function loadAutoSave(): boolean {
  try {
    return localStorage.getItem(AUTO_SAVE_KEY) === "1";
  } catch {
    return false;
  }
}

function saveAutoSave(on: boolean) {
  try {
    localStorage.setItem(AUTO_SAVE_KEY, on ? "1" : "0");
  } catch {
    /* ignore */
  }
}

function clampAutoSaveDelay(ms: number): number {
  if (!Number.isFinite(ms)) return AUTO_SAVE_DELAY_DEFAULT;
  return Math.min(
    AUTO_SAVE_DELAY_MAX,
    Math.max(AUTO_SAVE_DELAY_MIN, Math.round(ms)),
  );
}

function loadAutoSaveDelayMs(): number {
  try {
    const raw = localStorage.getItem(AUTO_SAVE_DELAY_KEY);
    if (raw == null) return AUTO_SAVE_DELAY_DEFAULT;
    return clampAutoSaveDelay(Number(raw));
  } catch {
    return AUTO_SAVE_DELAY_DEFAULT;
  }
}

function saveAutoSaveDelayMs(ms: number) {
  try {
    localStorage.setItem(
      AUTO_SAVE_DELAY_KEY,
      String(clampAutoSaveDelay(ms)),
    );
  } catch {
    /* ignore */
  }
}

function asSettingsSection(v: string): SettingsSection {
  if (v === "general" || v === "shortcuts" || v === "mcp") return v;
  if (v.startsWith(WS_SETTINGS_PREFIX)) return v as SettingsSection;
  return "mcp";
}

function folderPath(
  folderId: string | null | undefined,
  folders: Folder[],
): string[] {
  const parts: string[] = [];
  let fid = folderId ?? null;
  let guard = 0;
  while (fid && guard++ < 64) {
    const f = folders.find((x) => x.id === fid);
    if (!f) break;
    parts.unshift(f.name);
    fid = f.parentId ?? null;
  }
  return parts;
}

function siblingsOf(
  parentId: string | null,
  folders: Folder[],
  requests: HttpRequest[],
): TreeSibling[] {
  const foldersHere = folders
    .filter((f) => (f.parentId ?? null) === parentId)
    .map((f) => ({
      kind: "folder" as const,
      id: f.id,
      name: f.name,
      sortOrder: f.sortOrder,
    }));
  const reqsHere = requests
    .filter((r) => (r.folderId ?? null) === parentId)
    .map((r) => ({
      kind: "request" as const,
      id: r.id,
      name: r.name,
      sortOrder: r.sortOrder ?? 0,
    }));
  return [...foldersHere, ...reqsHere].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name),
  );
}

/** null = show everything; otherwise only these folder/request ids. */
function computeTreeVisibility(
  needle: string,
  folders: Folder[],
  requests: HttpRequest[],
): { folders: Set<string>; requests: Set<string> } | null {
  const q = needle.trim().toLowerCase();
  if (!q) return null;
  const visF = new Set<string>();
  const visR = new Set<string>();
  const byId = new Map(folders.map((f) => [f.id, f]));

  function markAncestors(folderId: string | null | undefined) {
    let fid = folderId ?? null;
    let guard = 0;
    while (fid && guard++ < 64) {
      visF.add(fid);
      fid = byId.get(fid)?.parentId ?? null;
    }
  }

  function includeDescendants(folderId: string) {
    for (const f of folders) {
      if ((f.parentId ?? null) === folderId) {
        visF.add(f.id);
        includeDescendants(f.id);
      }
    }
    for (const r of requests) {
      if ((r.folderId ?? null) === folderId) visR.add(r.id);
    }
  }

  for (const r of requests) {
    if (
      r.name.toLowerCase().includes(q) ||
      r.url.toLowerCase().includes(q) ||
      r.method.toLowerCase().includes(q)
    ) {
      visR.add(r.id);
      markAncestors(r.folderId);
    }
  }
  for (const f of folders) {
    if (f.name.toLowerCase().includes(q)) {
      visF.add(f.id);
      markAncestors(f.parentId);
      includeDescendants(f.id);
    }
  }
  return { folders: visF, requests: visR };
}

function parsePairs(json: string): Pair[] {
  try {
    let arr = JSON.parse(json || "[]") as unknown;
    if (arr && typeof arr === "object" && !Array.isArray(arr)) {
      arr = Object.entries(arr).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]);
    }
    if (!Array.isArray(arr)) return [{ key: "", value: "", enabled: true }];
    const pairs = arr.map((item): Pair => {
      if (Array.isArray(item)) {
        const [key, value, kind] = item as [string, string, string?];
        return {
          key: key ?? "",
          value: value ?? "",
          enabled: true,
          type: kind === "file" ? "file" : "text",
        };
      }
      if (item && typeof item === "object") {
        const o = item as {
          key?: string;
          value?: string;
          enabled?: boolean;
          type?: string;
        };
        return {
          key: o.key ?? "",
          value: o.value ?? "",
          enabled: o.enabled !== false,
          type: o.type === "file" ? "file" : "text",
        };
      }
      return { key: "", value: "", enabled: true, type: "text" };
    });
    return pairs.length ? pairs : [{ key: "", value: "", enabled: true }];
  } catch {
    return [{ key: "", value: "", enabled: true }];
  }
}

/** False when stored pair JSON is a shape `parsePairs` would silently render as empty. */
function pairsReadable(json: string | null | undefined): boolean {
  if (!json?.trim()) return true;
  try {
    const v = JSON.parse(json) as unknown;
    if (v === null || (typeof v === "object" && !Array.isArray(v))) return true;
    return Array.isArray(v) && v.every((row) => row !== null && typeof row === "object");
  } catch {
    return false;
  }
}

/** Storage form `[{key,value,enabled}]` — disabled rows are kept; only send filters them. */
/** Suggestions for the Tests table; the syntax lives in inpost-core `check.rs`. */
const TEST_KEYS = ["status", "time", "body", "header Content-Type", "$."];

function pairsToJson(pairs: Pair[], withType = false): string {
  return JSON.stringify(
    pairs
      .filter((p) => p.key.trim() || (withType && (p.value || p.type === "file")))
      .map((p) => ({
        key: p.key.trim(),
        value: p.value,
        enabled: p.enabled !== false,
        ...(withType ? { type: p.type === "file" ? "file" : "text" } : {}),
      })),
  );
}

/** Body form pairs — keep `type` and half-filled rows so multipart Text/File survives save. */
function bodyPairsToJson(pairs: Pair[]): string {
  return pairsToJson(pairs, true);
}

/** Enabled rows flattened for request_as_curl (`Vec<(String,String)>`). */
function pairsForSend(pairs: Pair[]): [string, string][] {
  return pairs
    .filter((p) => p.enabled !== false && p.key.trim())
    .map((p) => [p.key, p.value]);
}

function asBodyType(s: string | undefined | null): BodyType {
  if (
    s === "none" ||
    s === "json" ||
    s === "text" ||
    s === "urlencoded" ||
    s === "multipart"
  ) {
    return s;
  }
  return "none";
}

function asAuthType(s: string | undefined | null): AuthType {
  if (s === "bearer" || s === "basic" || s === "apikey" || s === "none" || s === "inherit") {
    return s;
  }
  return "none";
}

function normalizeRequest(r: HttpRequest): HttpRequest {
  return {
    ...r,
    description: r.description ?? "",
    bodyType: r.bodyType ?? (r.body?.trim() ? "json" : "none"),
    bodyPairsJson: r.bodyPairsJson ?? "[]",
    authType: r.authType ?? "none",
    authJson: r.authJson ?? "{}",
    pathVarsJson: r.pathVarsJson ?? "[]",
    queryJson: r.queryJson ?? "[]",
    extractorsJson: r.extractorsJson ?? "[]",
    testsJson: r.testsJson ?? "[]",
    preRequestScript: r.preRequestScript ?? "",
    postResponseScript: r.postResponseScript ?? "",
  };
}

function mergePathPairs(url: string, stored: Pair[]): Pair[] {
  const names = pathVarNames(url);
  return names.map((name) => {
    const found = stored.find((p) => p.key === name);
    return { key: name, value: found?.value ?? "", enabled: true };
  });
}

/**
 * Editor-equivalent snapshot: parse DB JSON the same way the UI does, then
 * re-serialize. Raw DB fields false-dirty imports (e.g. pathVars `{}` vs
 * `[["id",""]]` after mergePathPairs).
 */
function snapFromRequest(r: HttpRequest): {
  snap: SavedSnap;
  draft: HttpRequest;
  headers: Pair[];
  query: Pair[];
  bodyPairs: Pair[];
  pathPairs: Pair[];
  urlBase: string;
} {
  const n = normalizeRequest(r);
  const headers = parsePairs(n.headersJson);
  const bodyPairs = parsePairs(n.bodyPairsJson!);
  const { base, query: fromUrl } = splitUrl(n.url);
  const stored = parsePairs(n.queryJson!);
  // queryJson is source of truth when it has rows (keeps disabled); else legacy URL parse.
  const query = stored.some((p) => p.key.trim()) ? stored : fromUrl;
  const pathPairs = mergePathPairs(base, parsePairs(n.pathVarsJson!));
  const url = joinUrl(base, query);
  const draft = { ...n, url, queryJson: pairsToJson(query) };
  return {
    snap: {
      name: draft.name,
      description: draft.description ?? "",
      method: draft.method,
      url,
      headersJson: pairsToJson(headers),
      body: draft.body,
      bodyType: draft.bodyType!,
      bodyPairsJson: bodyPairsToJson(bodyPairs),
      authType: draft.authType!,
      authJson: draft.authJson!,
      pathVarsJson: pairsToJson(pathPairs),
      queryJson: pairsToJson(query),
      extractorsJson: pairsToJson(parsePairs(n.extractorsJson ?? "[]")),
      testsJson: pairsToJson(parsePairs(n.testsJson ?? "[]")),
      preRequestScript: draft.preRequestScript!,
      postResponseScript: draft.postResponseScript!,
    },
    draft,
    headers,
    query,
    bodyPairs,
    pathPairs,
    urlBase: base,
  };
}

function snapDirty(
  saved: SavedSnap | undefined,
  cur: SavedSnap,
): boolean {
  if (!saved) return false;
  return (
    cur.name !== saved.name ||
    cur.description !== saved.description ||
    cur.method !== saved.method ||
    cur.url !== saved.url ||
    cur.headersJson !== saved.headersJson ||
    cur.body !== saved.body ||
    cur.bodyType !== saved.bodyType ||
    cur.bodyPairsJson !== saved.bodyPairsJson ||
    cur.authType !== saved.authType ||
    cur.authJson !== saved.authJson ||
    cur.pathVarsJson !== saved.pathVarsJson ||
    cur.queryJson !== saved.queryJson ||
    cur.extractorsJson !== saved.extractorsJson ||
    cur.testsJson !== saved.testsJson ||
    cur.preRequestScript !== saved.preRequestScript ||
    cur.postResponseScript !== saved.postResponseScript
  );
}

function parseVars(json: string): Pair[] {
  try {
    const obj = JSON.parse(json || "{}") as Record<string, string>;
    const pairs = Object.entries(obj).map(([key, value]) => ({
      key,
      value,
      enabled: true,
    }));
    return pairs.length ? pairs : [{ key: "", value: "", enabled: true }];
  } catch {
    return [{ key: "", value: "", enabled: true }];
  }
}

function varsToJson(pairs: Pair[]): string {
  const out: Record<string, string> = {};
  for (const p of pairs) {
    if (p.key.trim()) out[p.key.trim()] = p.value;
  }
  return JSON.stringify(out);
}

function countEnvVars(
  env: { id: string; varsJson: string },
  drafts: Record<string, Pair[]>,
): number {
  const pairs = drafts[env.id] ?? parseVars(env.varsJson);
  return pairs.filter((p) => p.key.trim()).length;
}

function envIsDirty(
  env: { id: string; varsJson: string },
  drafts: Record<string, Pair[]>,
): boolean {
  const draft = drafts[env.id];
  if (!draft) return false;
  return varsToJson(draft) !== env.varsJson;
}

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function formatHistoryBucket(ts: number): "Today" | "Yesterday" | "Older" {
  const now = new Date();
  const startToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  if (ts >= startToday) return "Today";
  if (ts >= startToday - 86400000) return "Yesterday";
  return "Older";
}

function formatHistoryTime(ts: number, bucket: "Today" | "Yesterday" | "Older") {
  const d = new Date(ts);
  const time = d.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  if (bucket === "Older") {
    const date = d.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
    return `${date} · ${time}`;
  }
  return time;
}

function groupHistory(entries: HistoryEntry[]) {
  const buckets: Record<"Today" | "Yesterday" | "Older", HistoryEntry[]> = {
    Today: [],
    Yesterday: [],
    Older: [],
  };
  for (const e of entries) {
    buckets[formatHistoryBucket(e.createdAt)].push(e);
  }
  return (["Today", "Yesterday", "Older"] as const)
    .filter((k) => buckets[k].length > 0)
    .map((k) => [k, buckets[k]] as [typeof k, HistoryEntry[]]);
}

function historyTitle(
  h: HistoryEntry,
  titles: Map<string, string>,
): string {
  if (h.exampleName) return h.exampleName;
  if (h.requestId) {
    const name = titles.get(h.requestId);
    if (name?.trim()) return name;
  }
  const raw = h.url.trim();
  if (!raw) return h.method;
  // Strip {{var}} prefix / host so a path segment can stand in as a title.
  const path = raw
    .replace(/^\{\{[^}]+\}\}/, "")
    .replace(/^https?:\/\/[^/?#]+/i, "")
    .replace(/^\//, "");
  const seg = path.split(/[/?#]/).filter(Boolean)[0];
  return seg || raw;
}

function historyMeta(h: HistoryEntry) {
  if (h.error) return "ERR";
  const parts: string[] = [];
  if (h.status != null) parts.push(String(h.status));
  if (h.elapsedMs != null) parts.push(`${h.elapsedMs} ms`);
  if (h.sizeBytes != null) parts.push(formatBytes(h.sizeBytes));
  return parts.join(" · ") || "—";
}

/** Boxy multipart/form-data editor — Text | File parts in card rows. */
function MultipartTable({
  pairs,
  onChange,
  envHover,
}: {
  pairs: Pair[];
  onChange: (next: Pair[]) => void;
  envHover?: EnvVarHoverProps;
}) {
  function ensureTrailing(next: Pair[]) {
    const last = next[next.length - 1];
    if (last && (last.key || last.value || last.type === "file")) {
      next.push({ key: "", value: "", enabled: true, type: "text" });
    }
    return next;
  }

  function update(i: number, patch: Partial<Pair>) {
    onChange(
      ensureTrailing(pairs.map((p, idx) => (idx === i ? { ...p, ...patch } : p))),
    );
  }

  function remove(i: number) {
    const next = pairs.filter((_, idx) => idx !== i);
    onChange(
      next.length
        ? next
        : [{ key: "", value: "", enabled: true, type: "text" }],
    );
  }

  return (
    <div className="mp-table">
      {pairs.map((p, i) => {
        const isFile = p.type === "file";
        return (
          <div className="mp-row" key={i}>
            <input
              type="checkbox"
              checked={p.enabled !== false}
              onChange={(e) => update(i, { enabled: e.target.checked })}
              aria-label="Enable part"
            />
            <input
              className={`mp-key ${p.value && !p.key.trim() ? "missing" : ""}`.trim()}
              placeholder={p.value ? "Key required" : "Key"}
              aria-invalid={(!!p.value && !p.key.trim()) || undefined}
              value={p.key}
              onChange={(e) => update(i, { key: e.target.value })}
            />
            <Select
              className="mp-kind"
              value={isFile ? "file" : "text"}
              options={[
                { id: "text", label: "Text" },
                { id: "file", label: "File" },
              ]}
              onChange={(id) =>
                update(i, {
                  type: id === "file" ? "file" : "text",
                  // Clear value when switching kinds so Text ↔ File don’t share junk.
                  value: "",
                })
              }
            />
            {isFile ? (
              <div className="mp-file">
                <button
                  type="button"
                  className="mp-file-btn"
                  title={p.value || undefined}
                  onClick={() =>
                    void openFileDialog({ multiple: false, directory: false }).then(
                      (path) => typeof path === "string" && update(i, { value: path }),
                    )
                  }
                >
                  {p.value ? p.value.split(/[\\/]/).pop() : "Choose file…"}
                </button>
                {p.value && (
                  <button
                    type="button"
                    className="mp-file-clear"
                    aria-label="Clear file"
                    onClick={() => update(i, { value: "" })}
                  >
                    <X {...Ism} />
                  </button>
                )}
              </div>
            ) : envHover ? (
              <VarField
                className="mp-value"
                value={p.value}
                placeholder="Value"
                env={envHover.env}
                envPairs={envHover.envPairs}
                globalPairs={envHover.globalPairs}
                onSaveVar={envHover.onSaveVar}
                onOpenEnv={envHover.onOpenEnv}
                onChange={(value) => update(i, { value })}
              />
            ) : (
              <input
                className="mp-value"
                placeholder="Value"
                value={p.value}
                onChange={(e) => update(i, { value: e.target.value })}
              />
            )}
            <button
              type="button"
              className="icon-btn"
              onClick={() => remove(i)}
              aria-label="Remove"
            >
              <Trash2 {...Ism} />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        className="link-btn"
        onClick={() => {
          const filled = pairs.filter(
            (p) => p.key || p.value || p.type === "file",
          );
          onChange([
            ...filled,
            { key: "", value: "", enabled: true, type: "text" },
          ]);
        }}
      >
        <Plus {...Ism} /> Add more
      </button>
    </div>
  );
}

function TitleBar({
  workspaces,
  workspaceId,
  onSelect,
  onCreate,
  search,
  onSearch,
  searchInputRef,
  searchIndex,
  searchLoading,
  onSearchOpen,
  onFocusSearch,
  onOpenSettings,
  onOpenWorkspaceSettings,
}: {
  workspaces: Workspace[];
  workspaceId: string;
  onSelect: (id: string) => void;
  onCreate: () => void;
  search: string;
  onSearch: (q: string) => void;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchIndex: IndexItem[];
  searchLoading?: boolean;
  onSearchOpen: (item: IndexItem) => void;
  onFocusSearch?: () => void;
  onOpenSettings: () => void;
  onOpenWorkspaceSettings: (id: string) => void;
}) {
  const win = getCurrentWindow();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const wsSearchRef = useRef<HTMLInputElement>(null);
  const current = workspaces.find((w) => w.id === workspaceId);
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return workspaces;
    return workspaces.filter((w) => w.name.toLowerCase().includes(needle));
  }, [workspaces, q]);

  useEffect(() => {
    if (!open) return;
    wsSearchRef.current?.focus();
    function onDoc(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQ("");
      }
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  return (
    <div className="titlebar" data-tauri-drag-region>
      <div className="titlebar-left" data-tauri-drag-region>
        <img
          className="titlebar-mark"
          src="/inpost_32.png"
          alt=""
          draggable={false}
          data-tauri-drag-region
        />
        <span className="titlebar-label" data-tauri-drag-region>
          {import.meta.env.DEV ? "Inpost Dev" : "Inpost"}
        </span>
        <div className="ws-picker" ref={rootRef}>
          <button
            type="button"
            className="ws-trigger"
            onClick={() => setOpen((v) => !v)}
            data-tip={current?.name ? `Workspace: ${current.name}` : "Switch workspace"}
          >
            <span className="ws-trigger-name">
              {current?.name ?? "Workspace"}
            </span>
            <span className="ws-chevron">
              <ChevronDown {...Ism} />
            </span>
          </button>
          {open && (
            <div className="ws-menu">
              <input
                ref={wsSearchRef}
                className="ws-search"
                placeholder="Search workspaces…"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setOpen(false);
                    setQ("");
                  } else if (e.key === "Enter" && filtered[0]) {
                    onSelect(filtered[0].id);
                    setOpen(false);
                    setQ("");
                  }
                }}
              />
              <ul className="ws-list">
                {filtered.length === 0 && (
                  <li className="ws-empty">No workspaces match</li>
                )}
                {filtered.map((w) => (
                  <li
                    key={w.id}
                    className={`ws-row ${w.id === workspaceId ? "active" : ""}`}
                  >
                    <button
                      type="button"
                      className="ws-row-main"
                      onClick={() => {
                        onSelect(w.id);
                        setOpen(false);
                        setQ("");
                      }}
                    >
                      <span className="ws-row-name">{w.name}</span>
                    </button>
                    <button
                      type="button"
                      className="ws-row-settings"
                      data-tip="Workspace settings"
                      aria-label={`Settings for ${w.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setOpen(false);
                        setQ("");
                        onOpenWorkspaceSettings(w.id);
                      }}
                    >
                      <Settings {...Ism} />
                    </button>
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className="ui-btn ui-btn-ghost ui-btn-sm ws-create"
                onClick={() => {
                  setOpen(false);
                  setQ("");
                  onCreate();
                }}
              >
                <Plus {...Ism} /> Create workspace
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="titlebar-center">
        <GlobalSearch
          query={search}
          onQuery={onSearch}
          inputRef={searchInputRef}
          index={searchIndex}
          loading={searchLoading}
          workspaceId={workspaceId}
          onOpen={onSearchOpen}
          onFocusSearch={onFocusSearch}
        />
      </div>

      <div className="titlebar-right">
        <button
          type="button"
          className="titlebar-settings"
          aria-label="Settings"
          data-tip="Settings"
          onClick={onOpenSettings}
        >
          <Settings {...Imd} />
        </button>
        <div className="titlebar-controls">
          <button
            type="button"
            aria-label="Minimize"
            onClick={() => void win.minimize()}
          >
            <Minus {...Ism} />
          </button>
          <button
            type="button"
            aria-label="Maximize"
            onClick={() => void win.toggleMaximize()}
          >
            <Square {...Ism} />
          </button>
          <button
            type="button"
            className="close"
            aria-label="Close"
            onClick={() => void win.close()}
          >
            <X {...Ism} />
          </button>
        </div>
      </div>
    </div>
  );
}

function CollectionDocView({
  collection,
  onSaved,
}: {
  collection: Collection | undefined;
  onSaved: (col: Collection) => void;
}) {
  const savedDesc = collection?.description ?? "";
  const [text, setText] = useState(savedDesc);
  const [saving, setSaving] = useState(false);
  const lastSaved = useRef(savedDesc);
  // Adopt the stored description once it (re)loads; keeps local edits otherwise.
  useEffect(() => {
    if (lastSaved.current !== savedDesc) {
      lastSaved.current = savedDesc;
      setText(savedDesc);
    }
  }, [savedDesc]);

  if (!collection) {
    return (
      <div className="empty-main">
        <h2>Collection not found</h2>
        <p>This collection may have been deleted.</p>
      </div>
    );
  }
  const dirty = text !== savedDesc;

  async function save() {
    if (!collection) return;
    setSaving(true);
    try {
      const updated = await invoke<Collection>("set_collection_description", {
        id: collection.id,
        description: text,
      });
      onSaved(updated);
    } finally {
      setSaving(false);
    }
  }

  return (
    <DocArticle
      key={collection.id}
      title={collection.name}
      value={text}
      onChange={setText}
      placeholder="Document this collection — Markdown supported. Exports as the OpenAPI info description."
      emptyHint="Document this collection…"
      actions={
        dirty ? (
          <Button variant="primary" onClick={() => void save()} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        ) : null
      }
    />
  );
}

function SettingsView({
  section,
  onSection,
  layoutDock,
  onLayoutDock,
  autoSave,
  onAutoSave,
  autoSaveDelayMs,
  onAutoSaveDelayMs,
  devMode,
  onDevMode,
  mcpStatus,
  onOpenMcpLogs,
  workspaces,
  workspaceId,
  onRenameWorkspace,
  onSwitchWorkspace,
  onDeleteWorkspace,
}: {
  section: SettingsSection;
  onSection: (s: SettingsSection) => void;
  layoutDock: LayoutDock;
  onLayoutDock: (d: LayoutDock) => void;
  autoSave: boolean;
  onAutoSave: (on: boolean) => void;
  autoSaveDelayMs: number;
  onAutoSaveDelayMs: (ms: number) => void;
  devMode: boolean;
  onDevMode: (on: boolean) => void;
  mcpStatus: McpStatus | null;
  onOpenMcpLogs: () => void;
  workspaces: Workspace[];
  workspaceId: string;
  onRenameWorkspace: (ws: Workspace) => void;
  onSwitchWorkspace: (id: string) => void;
  onDeleteWorkspace: (ws: Workspace) => void;
}) {
  const [stdioPath, setStdioPath] = useState<string | null>(null);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [updateCheck, setUpdateCheck] = useState<
    "idle" | "checking" | "current" | "available" | "error"
  >("idle");
  const [updateAvail, setUpdateAvail] = useState<LatestRelease | null>(null);
  const [copied, setCopied] = useState<"path" | "json" | "url" | "wsid" | null>(
    null,
  );
  const [filter, setFilter] = useState("");
  const [trustSystemCerts, setTrustSystemCerts] = useState<boolean | null>(null);

  const [keepRunning, setKeepRunning] = useState<boolean | null>(null);
  const [keepRunningError, setKeepRunningError] = useState<string | null>(null);

  async function applyKeepRunning(on: boolean) {
    try {
      await invoke("set_keep_running", { on });
      setKeepRunning(on);
      setKeepRunningError(null);
    } catch (e) {
      setKeepRunningError(String(e));
    }
  }

  async function applyTrustSystemCerts(on: boolean) {
    await invoke("set_trust_system_certs", { on });
    setTrustSystemCerts(on);
  }

  useEffect(() => {
    let cancelled = false;
    invoke<boolean>("get_keep_running")
      .then((on) => !cancelled && setKeepRunning(on))
      .catch(() => {});
    invoke<boolean>("get_trust_system_certs")
      .then((on) => !cancelled && setTrustSystemCerts(on))
      .catch(() => {});
    invoke<string>("mcp_stdio_path")
      .then((p) => {
        if (!cancelled) setStdioPath(p);
      })
      .catch(() => {
        if (!cancelled) setStdioPath(null);
      });
    getVersion()
      .then((v) => {
        if (!cancelled) setAppVersion(v);
      })
      .catch(() => {
        if (!cancelled) setAppVersion(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function runUpdateCheck() {
    setUpdateCheck("checking");
    try {
      const v = appVersion ?? (await getVersion());
      if (!appVersion) setAppVersion(v);
      const latest = await checkForUpdate(v);
      if (latest) {
        setUpdateAvail(latest);
        setUpdateCheck("available");
      } else {
        setUpdateAvail(null);
        setUpdateCheck("current");
      }
    } catch {
      setUpdateCheck("error");
    }
  }

  async function copy(
    kind: "path" | "json" | "url" | "wsid",
    text: string,
  ) {
    await navigator.clipboard.writeText(text);
    setCopied(kind);
    window.setTimeout(() => setCopied(null), 1500);
  }

  const sections: { id: SettingsAppSection; label: string; icon: ReactNode }[] = [
    { id: "general", label: "General", icon: <SlidersHorizontal {...I} /> },
    { id: "shortcuts", label: "Keyboard", icon: <Keyboard {...I} /> },
    { id: "mcp", label: "MCP", icon: <Hexagon {...I} /> },
  ];
  const needle = filter.trim().toLowerCase();
  const visible = needle
    ? sections.filter((s) => s.label.toLowerCase().includes(needle))
    : sections;
  const visibleWorkspaces = needle
    ? workspaces.filter(
        (w) =>
          w.name.toLowerCase().includes(needle) ||
          "workspace".includes(needle),
      )
    : workspaces;
  const showWorkspaceSep =
    visibleWorkspaces.length > 0 ||
    (!needle && workspaces.length === 0);
  const path = stdioPath ?? mcpStatus?.stdioPath ?? null;
  const selectedWsId = parseWsSettings(section);
  const selectedWs =
    selectedWsId != null
      ? (workspaces.find((w) => w.id === selectedWsId) ?? null)
      : null;

  return (
    <div className="settings-view">
      <nav className="settings-nav" aria-label="Settings">
        <input
          className="settings-search"
          placeholder="Search settings"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          aria-label="Search settings"
        />
        <div className="settings-nav-list">
          {visible.map((s) => (
            <button
              key={s.id}
              type="button"
              className={section === s.id ? "active" : ""}
              onClick={() => onSection(s.id)}
            >
              <span className="settings-nav-ico" aria-hidden>
                {s.icon}
              </span>
              {s.label}
            </button>
          ))}
          {showWorkspaceSep && (
            <>
              <div className="settings-nav-sep" role="presentation">
                Workspace
              </div>
              {visibleWorkspaces.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  className={selectedWsId === w.id ? "active" : ""}
                  onClick={() => onSection(wsSettingsId(w.id))}
                >
                  <span className="settings-nav-ico" aria-hidden>
                    <Box {...I} />
                  </span>
                  <span className="settings-nav-label">{w.name}</span>
                  {w.id === workspaceId && (
                    <span className="settings-nav-badge">Active</span>
                  )}
                </button>
              ))}
              {visibleWorkspaces.length === 0 && (
                <div className="settings-nav-empty">No workspaces yet</div>
              )}
            </>
          )}
          {visible.length === 0 && visibleWorkspaces.length === 0 && (
            <div className="settings-nav-empty">No matches</div>
          )}
        </div>
      </nav>
      <div className="settings-panel">
        <div className="settings-panel-inner">
        {section === "general" && (
          <>
            <h2 className="settings-title">General</h2>

            <h3 className="settings-group">About</h3>
            <div className="settings-stack">
              <div className="settings-card">
                <div className="settings-item settings-about-brand">
                  <img
                    className="settings-about-logo"
                    src="/inpost_32.png"
                    alt=""
                    width={32}
                    height={32}
                    draggable={false}
                  />
                  <div className="settings-item-text">
                    <div className="settings-item-title">Inpost</div>
                    <div className="settings-item-desc">
                      {appVersion ? (
                        <>
                          Version <span className="mono">{appVersion}</span>
                          {updateCheck === "available" && updateAvail && (
                            <> · {updateAvail.version} available</>
                          )}
                          {updateCheck === "current" && <> · Up to date</>}
                          {updateCheck === "error" && (
                            <> · Couldn’t check for updates</>
                          )}
                        </>
                      ) : (
                        "Loading…"
                      )}
                    </div>
                  </div>
                  {updateCheck === "available" && updateAvail ? (
                    <button
                      type="button"
                      className="settings-action"
                      onClick={() => void openUrl(updateAvail.url)}
                    >
                      Download
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="settings-action"
                      disabled={updateCheck === "checking" || !appVersion}
                      onClick={() => void runUpdateCheck()}
                    >
                      {updateCheck === "checking"
                        ? "Checking…"
                        : "Check for updates"}
                    </button>
                  )}
                </div>
                <div className="settings-item">
                  <span className="settings-about-gh" aria-hidden>
                    <GithubMark size={18} />
                  </span>
                  <div className="settings-item-text">
                    <div className="settings-item-title">GitHub</div>
                    <div className="settings-item-desc">
                      <button
                        type="button"
                        className="settings-link mono"
                        onClick={() => void openUrl(REPO_URL)}
                      >
                        {GITHUB_REPO}
                      </button>
                    </div>
                  </div>
                  <button
                    type="button"
                    className="settings-action"
                    onClick={() => void openUrl(REPO_URL)}
                  >
                    Open
                  </button>
                </div>
                <div className="settings-item">
                  <div className="settings-item-text">
                    <div className="settings-item-title">Local-first</div>
                    <div className="settings-item-desc">
                      No account required. Collections, environments, and history
                      stay on this device.
                    </div>
                  </div>
                </div>
              </div>
            </div>

            <h3 className="settings-group">Layout</h3>
            <div className="settings-stack">
              <div className="settings-card">
                <div className="settings-item">
                  <div className="settings-item-text">
                    <div className="settings-item-title">Response pane</div>
                    <div className="settings-item-desc">
                      Dock the response editor to the right of the request, or
                      below it. <kbd>Ctrl</kbd> <kbd>J</kbd> shows and hides it.
                    </div>
                  </div>
                  <div
                    className="settings-seg"
                    role="group"
                    aria-label="Response dock"
                  >
                    <button
                      type="button"
                      className={layoutDock === "right" ? "active" : ""}
                      onClick={() => onLayoutDock("right")}
                    >
                      Right
                    </button>
                    <button
                      type="button"
                      className={layoutDock === "bottom" ? "active" : ""}
                      onClick={() => onLayoutDock("bottom")}
                    >
                      Bottom
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <h3 className="settings-group">Save</h3>
            <div className="settings-stack">
              <div className="settings-card">
                <div className="settings-item">
                  <div className="settings-item-text">
                    <div className="settings-item-title">Auto save</div>
                    <div className="settings-item-desc">
                      Automatically save the open request after you stop editing.
                    </div>
                  </div>
                  <div
                    className="settings-seg"
                    role="group"
                    aria-label="Auto save"
                  >
                    <button
                      type="button"
                      className={autoSave ? "" : "active"}
                      onClick={() => onAutoSave(false)}
                    >
                      Off
                    </button>
                    <button
                      type="button"
                      className={autoSave ? "active" : ""}
                      onClick={() => onAutoSave(true)}
                    >
                      On
                    </button>
                  </div>
                </div>
                <div className="settings-item">
                  <div className="settings-item-text">
                    <div className="settings-item-title">Save after delay</div>
                    <div className="settings-item-desc">
                      Wait this many milliseconds after the last change, then
                      save ({AUTO_SAVE_DELAY_MIN}–{AUTO_SAVE_DELAY_MAX} ms).
                    </div>
                  </div>
                  <input
                    className="settings-num"
                    type="number"
                    min={AUTO_SAVE_DELAY_MIN}
                    max={AUTO_SAVE_DELAY_MAX}
                    step={50}
                    disabled={!autoSave}
                    value={autoSaveDelayMs}
                    aria-label="Auto save delay in milliseconds"
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      if (!Number.isFinite(n)) return;
                      onAutoSaveDelayMs(clampAutoSaveDelay(n));
                    }}
                    onBlur={(e) => {
                      onAutoSaveDelayMs(
                        clampAutoSaveDelay(Number(e.target.value)),
                      );
                    }}
                  />
                </div>
              </div>
            </div>

            <h3 className="settings-group">Requests</h3>
            <div className="settings-stack">
              <div className="settings-card">
                <div className="settings-item">
                  <div className="settings-item-text">
                    <div className="settings-item-title">
                      Trust system certificates
                    </div>
                    <div className="settings-item-desc">
                      Also accept HTTPS certificates from authorities installed on
                      this computer, such as mkcert or your company&apos;s. While
                      off, only public authorities are trusted.
                    </div>
                  </div>
                  <div
                    className="settings-seg"
                    role="group"
                    aria-label="Trust system certificates"
                  >
                    <button
                      type="button"
                      className={trustSystemCerts === false ? "active" : ""}
                      onClick={() => void applyTrustSystemCerts(false)}
                    >
                      Off
                    </button>
                    <button
                      type="button"
                      className={trustSystemCerts ? "active" : ""}
                      onClick={() => void applyTrustSystemCerts(true)}
                    >
                      On
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <h3 className="settings-group">Background</h3>
            <div className="settings-stack">
              <div className="settings-card">
                <div className="settings-item">
                  <div className="settings-item-text">
                    <div className="settings-item-title">
                      Keep running when the window is closed
                    </div>
                    <div className="settings-item-desc">
                      Closing hides the window and MCP keeps working. Use the tray
                      icon to open Inpost again or to quit it.
                    </div>
                    {keepRunningError && (
                      <div className="settings-item-desc" role="alert">
                        {keepRunningError}
                      </div>
                    )}
                  </div>
                  <div
                    className="settings-seg"
                    role="group"
                    aria-label="Keep running when the window is closed"
                  >
                    <button
                      type="button"
                      className={keepRunning === false ? "active" : ""}
                      onClick={() => void applyKeepRunning(false)}
                    >
                      Off
                    </button>
                    <button
                      type="button"
                      className={keepRunning ? "active" : ""}
                      onClick={() => void applyKeepRunning(true)}
                    >
                      On
                    </button>
                  </div>
                </div>
              </div>
            </div>

            <h3 className="settings-group">Developer</h3>
            <div className="settings-stack">
              <div className="settings-card">
                <div className="settings-item">
                  <div className="settings-item-text">
                    <div className="settings-item-title">Developer mode</div>
                    <div className="settings-item-desc">
                      While off, the right-click menu and inspector shortcuts
                      (<kbd>F12</kbd>, <kbd>Ctrl</kbd> <kbd>Shift</kbd>{" "}
                      <kbd>I</kbd>) are blocked.
                    </div>
                  </div>
                  <div
                    className="settings-seg"
                    role="group"
                    aria-label="Developer mode"
                  >
                    <button
                      type="button"
                      className={devMode ? "" : "active"}
                      onClick={() => onDevMode(false)}
                    >
                      Off
                    </button>
                    <button
                      type="button"
                      className={devMode ? "active" : ""}
                      onClick={() => onDevMode(true)}
                    >
                      On
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </>
        )}
        {section === "shortcuts" && (
          <>
            <h2 className="settings-title">Keyboard</h2>

            <h3 className="settings-group">Shortcuts</h3>
            <div className="settings-stack">
              <div className="settings-card">
                {SHORTCUTS.map((s) => (
                  <div className="settings-item compact" key={s.action}>
                    <div className="settings-item-text">
                      <div className="settings-item-title">{s.label}</div>
                      {s.note && (
                        <div className="settings-item-desc">{s.note}</div>
                      )}
                    </div>
                    <div className="settings-keys">
                      {s.keys.map((k) => (
                        <kbd key={k}>{k}</kbd>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
        {section === "mcp" && (
          <>
            <h2 className="settings-title">MCP</h2>

            <h3 className="settings-group">Status</h3>
            <div className="settings-stack">
              <div className="settings-card">
                <div className="settings-item">
                  <div className="settings-item-text">
                    <div className="settings-item-title">
                      <span
                        className={`mcp-dot ${
                          mcpStatus?.running ? "ok" : "bad"
                        }`}
                        aria-hidden
                      />
                      Bridge{" "}
                      {mcpStatus == null
                        ? "…"
                        : mcpStatus.running
                          ? "running"
                          : "not running"}
                    </div>
                    <div className="settings-item-desc">
                      {mcpStatus
                        ? `Port ${mcpStatus.port} · ${mcpStatus.bridgeUrl}`
                        : "Checking localhost bridge…"}
                      {" · "}
                      Keep Inpost open while agents use stdio.
                    </div>
                  </div>
                  <button
                    type="button"
                    className="settings-action"
                    onClick={onOpenMcpLogs}
                  >
                    Logs
                  </button>
                </div>
              </div>
              {mcpStatus && (
                <div className="settings-card">
                  <div className="settings-item">
                    <div className="settings-item-text">
                      <div className="settings-item-title">Bridge URL</div>
                      <div className="settings-item-desc">
                        Local HTTP endpoint the stdio proxy talks to.
                      </div>
                      <code className="settings-mono">
                        {mcpStatus.bridgeUrl}
                      </code>
                    </div>
                    <button
                      type="button"
                      className="settings-action"
                      onClick={() =>
                        void copy("url", mcpStatus.bridgeUrl)
                      }
                    >
                      {copied === "url" ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <h3 className="settings-group">Setup</h3>
            <div className="settings-stack">
              <div className="settings-card">
                <div className="settings-item">
                  <div className="settings-item-text">
                    <div className="settings-item-title">Stdio path</div>
                    <div className="settings-item-desc">
                      Point Cursor or another MCP client at this script. Keep
                      Inpost open — the path refreshes each launch.
                    </div>
                    <code className="settings-mono">
                      {path ?? "Loading…"}
                    </code>
                  </div>
                  <button
                    type="button"
                    className="settings-action"
                    disabled={!path}
                    onClick={() => path && void copy("path", path)}
                  >
                    {copied === "path" ? "Copied" : "Copy"}
                  </button>
                </div>
              </div>
            </div>

            <h3 className="settings-group">Cursor config</h3>
            <div className="settings-stack">
              <div className="settings-card">
                <div className="settings-item settings-item-stack">
                  <div className="settings-item-head">
                    <div className="settings-item-text">
                      <div className="settings-item-title">mcp.json snippet</div>
                      <div className="settings-item-desc">
                        Paste into your MCP client config.
                      </div>
                    </div>
                    <button
                      type="button"
                      className="settings-action"
                      disabled={!path}
                      onClick={() =>
                        path && void copy("json", mcpCursorConfig(path))
                      }
                    >
                      {copied === "json" ? "Copied" : "Copy"}
                    </button>
                  </div>
                  <pre className="settings-code">
                    {path ? mcpCursorConfig(path) : "Loading…"}
                  </pre>
                </div>
              </div>
            </div>
          </>
        )}
        {selectedWsId != null && (
          <>
            <h2 className="settings-title">
              {selectedWs?.name ?? "Workspace"}
            </h2>

            {selectedWs == null ? (
              <div className="settings-stack">
                <div className="settings-card">
                  <div className="settings-item">
                    <div className="settings-item-text">
                      <div className="settings-item-title">Not found</div>
                      <div className="settings-item-desc">
                        This workspace was removed. Pick another from the list.
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ) : (
              <>
                <h3 className="settings-group">Identity</h3>
                <div className="settings-stack">
                  <div className="settings-card">
                    <div className="settings-item">
                      <div className="settings-item-text">
                        <div className="settings-item-title">Name</div>
                        <div className="settings-item-desc">
                          Shown in the workspace picker and titlebar.
                        </div>
                      </div>
                      <button
                        type="button"
                        className="settings-action"
                        onClick={() => onRenameWorkspace(selectedWs)}
                      >
                        Rename
                      </button>
                    </div>
                  </div>
                  <div className="settings-card">
                    <div className="settings-item">
                      <div className="settings-item-text">
                        <div className="settings-item-title">Workspace ID</div>
                        <div className="settings-item-desc">
                          Use with MCP tools that take a workspaceId.
                        </div>
                        <code className="settings-mono">{selectedWs.id}</code>
                      </div>
                      <button
                        type="button"
                        className="settings-action"
                        onClick={() => void copy("wsid", selectedWs.id)}
                      >
                        {copied === "wsid" ? "Copied" : "Copy"}
                      </button>
                    </div>
                  </div>
                </div>

                <h3 className="settings-group">Switch</h3>
                <div className="settings-stack">
                  <div className="settings-card">
                    <div className="settings-item">
                      <div className="settings-item-text">
                        <div className="settings-item-title">
                          {selectedWs.id === workspaceId
                            ? "Currently active"
                            : "Open this workspace"}
                        </div>
                        <div className="settings-item-desc">
                          {selectedWs.id === workspaceId
                            ? "Collections, open tabs, dock, and history in the main view belong to this workspace and are restored when you return."
                            : "Switches the sidebar and restores this workspace’s open tabs and layout."}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="settings-action"
                        disabled={selectedWs.id === workspaceId}
                        onClick={() => onSwitchWorkspace(selectedWs.id)}
                      >
                        {selectedWs.id === workspaceId ? "Active" : "Switch"}
                      </button>
                    </div>
                  </div>
                </div>

                <h3 className="settings-group">Danger zone</h3>
                <div className="settings-stack">
                  <div className="settings-card">
                    <div className="settings-item">
                      <div className="settings-item-text">
                        <div className="settings-item-title">Delete workspace</div>
                        <div className="settings-item-desc">
                          {workspaces.length <= 1
                            ? "Create another workspace before deleting this one. At least one workspace must remain."
                            : "Permanently removes this workspace and all of its collections, folders, requests, and history."}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="settings-action danger"
                        disabled={workspaces.length <= 1}
                        onClick={() => onDeleteWorkspace(selectedWs)}
                      >
                        Delete
                      </button>
                    </div>
                  </div>
                </div>
              </>
            )}
          </>
        )}
        </div>
      </div>

    </div>
  );
}

/** Zero-size drag handle. Live layout is applied via DOM in `onDrag` (no React re-render). */
function Sash({
  axis,
  onDrag,
  onDragEnd,
  label,
}: {
  axis: "x" | "y";
  onDrag: (clientX: number, clientY: number) => void;
  onDragEnd: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      className={`sash sash-${axis === "x" ? "col" : "row"}`}
      aria-label={label}
      tabIndex={-1}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        el.classList.add("active");
        document.body.classList.add(
          "sash-dragging",
          axis === "x" ? "sash-dragging-col" : "sash-dragging-row",
        );
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        onDrag(e.clientX, e.clientY);
      }}
      onPointerUp={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        e.currentTarget.releasePointerCapture(e.pointerId);
        e.currentTarget.classList.remove("active");
        document.body.classList.remove(
          "sash-dragging",
          "sash-dragging-col",
          "sash-dragging-row",
        );
        onDragEnd();
      }}
      onPointerCancel={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId);
        }
        e.currentTarget.classList.remove("active");
        document.body.classList.remove(
          "sash-dragging",
          "sash-dragging-col",
          "sash-dragging-row",
        );
        onDragEnd();
      }}
    />
  );
}

function applyEditorSplitStyle(
  el: HTMLElement | null,
  axis: "x" | "y",
  ratio: number,
) {
  if (!el) return;
  if (axis === "x") {
    el.style.gridTemplateColumns = `minmax(140px, ${ratio}fr) 0px minmax(140px, ${1 - ratio}fr)`;
    el.style.gridTemplateRows = "1fr";
  } else {
    el.style.gridTemplateColumns = "1fr";
    el.style.gridTemplateRows = `minmax(100px, ${ratio}fr) 0px minmax(100px, ${1 - ratio}fr)`;
  }
}

function App() {
  const dialogs = useDialogs();
  const bootSession = useMemo(() => {
    const id = loadWorkspaceId();
    return loadWorkspaceSession(id) ?? emptySession();
  }, []);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState(loadWorkspaceId);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [collectionId, setCollectionId] = useState(bootSession.collectionId);
  const [folders, setFolders] = useState<Folder[]>([]);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>(
    () => bootSession.expandedFolders,
  );
  const [expandedCollections, setExpandedCollections] = useState<
    Record<string, boolean>
  >(() => bootSession.expandedCollections);
  /** VS Code-style create target: folder → inside; request → sibling; collection → root. */
  const [treeAnchor, setTreeAnchor] = useState<
    | { kind: "folder" | "request" | "collection"; id: string }
    | null
  >(null);
  const [treeSearch, setTreeSearch] = useState("");
  const [newReqMenuOpen, setNewReqMenuOpen] = useState(false);
  const newReqMenuRef = useRef<HTMLDivElement>(null);
  const [treeMenu, setTreeMenu] = useState<{
    target: "folder" | "request" | "collection" | "environment";
    id: string;
    kind: "add" | "more";
    top: number;
    left: number;
  } | null>(null);
  const [tabMenu, setTabMenu] = useState<{
    id: string;
    top: number;
    left: number;
  } | null>(null);
  const [closedTabs, setClosedTabs] = useState<ClosedTab[]>([]);
  const [envSync, setEnvSync] = useState<{
    sourceId: string;
    targetId: string;
    selected: string[];
  } | null>(null);
  const [renaming, setRenaming] = useState<{
    kind: "folder" | "request" | "collection";
    id: string;
  } | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const renameInputRef = useRef<HTMLInputElement>(null);
  const [requests, setRequests] = useState<HttpRequest[]>([]);
  const [envs, setEnvs] = useState<Environment[]>([]);
  const [draft, setDraft] = useState<HttpRequest | null>(null);
  const [headers, setHeaders] = useState<Pair[]>([
    { key: "", value: "", enabled: true },
  ]);
  const [query, setQuery] = useState<Pair[]>([
    { key: "", value: "", enabled: true },
  ]);
  const [bodyPairs, setBodyPairs] = useState<Pair[]>([
    { key: "", value: "", enabled: true },
  ]);
  const [pathPairs, setPathPairs] = useState<Pair[]>([]);
  const [urlBase, setUrlBase] = useState("");
  /** Raw URL while the bar is focused — keeps trailing `?` / incomplete query intact. */
  const [urlEdit, setUrlEdit] = useState<string | null>(null);
  const [result, setResult] = useState<SendResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sendingIds, setSendingIds] = useState<string[]>([]);
  const [reqTab, setReqTab] = useState<ReqTab>("params");
  const [scriptField, setScriptField] = useState<ScriptField>("preRequestScript");
  const [resTabPicked, setResTab] = useState<ResTab>("body");
  // The Tests tab only exists for a response that has test results.
  const resTab: ResTab =
    (resTabPicked === "tests" && !result?.tests?.length) ||
    (resTabPicked === "console" && !result?.console?.length)
      ? "body"
      : resTabPicked;
  const [envDrafts, setEnvDrafts] = useState<Record<string, Pair[]>>({});
  /** Dedicated environment editor (not under request Env tab). */
  const [envViewId, setEnvViewId] = useState<string | null>(
    () => bootSession.envViewId,
  );
  const [envVarFilter, setEnvVarFilter] = useState("");
  const [rail, setRail] = useState<Rail>(() => bootSession.rail);
  const [search, setSearch] = useState("");
  const [searchIndex, setSearchIndex] = useState<IndexItem[]>([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [requestHistory, setRequestHistory] = useState<HistoryEntry[]>([]);
  const [examples, setExamples] = useState<HistoryEntry[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [histCache, setHistCache] = useState<Record<string, HistoryEntry>>({});
  const [viewingHistoryId, setViewingHistoryId] = useState<string | null>(null);
  const [copiedHistId, setCopiedHistId] = useState<string | null>(null);
  const historyPopRef = useRef<HTMLDivElement>(null);
  const [layoutDock, setLayoutDock] = useState<LayoutDock>(
    () => bootSession.layoutDock,
  );
  const [responseHidden, setResponseHidden] = useState(
    () => bootSession.responseHidden,
  );
  const [sidebarWidth, setSidebarWidth] = useState(
    () => bootSession.sidebarWidth,
  );
  const [splitRatio, setSplitRatio] = useState(() => bootSession.splitRatio);
  const shellRef = useRef<HTMLDivElement>(null);
  const splitRef = useRef<HTMLDivElement>(null);
  const tabStripRef = useRef<HTMLDivElement>(null);
  const tabSearchRef = useRef<HTMLDivElement>(null);
  const tabSearchInputRef = useRef<HTMLInputElement>(null);
  const [tabSearchOpen, setTabSearchOpen] = useState(false);
  const [tabSearchQuery, setTabSearchQuery] = useState("");
  const [tabSearchIndex, setTabSearchIndex] = useState(0);
  const sidebarWidthRef = useRef(sidebarWidth);
  const splitRatioRef = useRef(splitRatio);
  sidebarWidthRef.current = sidebarWidth;
  splitRatioRef.current = splitRatio;
  const [devMode, setDevMode] = useState(loadDevMode);
  const [autoSave, setAutoSave] = useState(loadAutoSave);
  const [autoSaveDelayMs, setAutoSaveDelayMs] = useState(loadAutoSaveDelayMs);
  const [narrowSplit, setNarrowSplit] = useState(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(max-width: 1100px)").matches
      : false,
  );
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 1100px)");
    const onChange = () => setNarrowSplit(mq.matches);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  const editorSplitAxis: "x" | "y" =
    layoutDock === "bottom" || narrowSplit ? "y" : "x";
  const editorSplitAxisRef = useRef(editorSplitAxis);
  editorSplitAxisRef.current = editorSplitAxis;
  const [openTabs, setOpenTabs] = useState<string[]>(() => bootSession.openTabs);
  /** Browser-like tab drag: follow pointer + siblings slide; commit on release.
   *  Pointer events (not HTML5 DnD) — avoids GTK dnd-* cursor theme spam on WSL. */
  const [tabDrag, setTabDrag] = useState<null | {
    id: string;
    from: number;
    insertAt: number;
    width: number;
  }>(null);
  const tabDragRef = useRef(tabDrag);
  tabDragRef.current = tabDrag;
  const tabDragArmedRef = useRef(false);
  const suppressTabClickRef = useRef(false);
  const openTabsRef = useRef(openTabs);
  openTabsRef.current = openTabs;
  const [settingsSection, setSettingsSection] = useState<SettingsSection>(() =>
    asSettingsSection(bootSession.settingsSection),
  );
  const [selectedId, setSelectedId] = useState<string | null>(
    () => bootSession.selectedId,
  );
  const sending = !!selectedId && sendingIds.includes(selectedId);
  // Current values for work that finishes after the user has moved on.
  const selectedRef = useRef(selectedId);
  selectedRef.current = selectedId;
  const workspaceRef = useRef(workspaceId);
  workspaceRef.current = workspaceId;

  // Keep the active tab visible when switching or opening beyond the edge.
  useEffect(() => {
    tabStripRef.current
      ?.querySelector(".opentab.active")
      ?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [selectedId, openTabs]);
  const [mcpStatus, setMcpStatus] = useState<McpStatus | null>(null);
  const [mcpLogsOpen, setMcpLogsOpen] = useState(false);
  const [mcpLogs, setMcpLogs] = useState<McpLogEntry[]>([]);
  const mcpLogPopRef = useRef<HTMLDivElement>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importMode, setImportMode] = useState<"file" | "paste">("file");
  const [importText, setImportText] = useState("");
  const [importFileName, setImportFileName] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const [importDragOver, setImportDragOver] = useState(false);
  const importFileRef = useRef<HTMLInputElement>(null);
  const [exportToast, setExportToast] = useState<{
    path: string;
    revealError?: string;
  } | null>(null);
  const [updateToast, setUpdateToast] = useState<LatestRelease | null>(null);
  const [runToast, setRunToast] = useState<string | null>(null);
  const [copiedCurlId, setCopiedCurlId] = useState<string | null>(null);
  const [runBusy, setRunBusy] = useState(false);
  const [inheritedAuth, setInheritedAuth] = useState<EffectiveAuth | null>(null);
  const [parentAuthRev, setParentAuthRev] = useState(0);
  const [parentAuthEdit, setParentAuthEdit] = useState<{
    kind: ParentAuthKind;
    id: string;
    name: string;
    authType: AuthType;
    authJson: string;
  } | null>(null);

  // Auto-dismiss the export toast; a manual Dismiss button also clears it.
  useEffect(() => {
    if (!exportToast) return;
    const t = window.setTimeout(() => setExportToast(null), 8000);
    return () => window.clearTimeout(t);
  }, [exportToast]);

  useEffect(() => {
    if (!runToast) return;
    const t = window.setTimeout(() => setRunToast(null), 10000);
    return () => window.clearTimeout(t);
  }, [runToast]);

  // Notify-only update check once on launch (respects dismissed version).
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const v = await getVersion();
        const u = await checkForUpdate(v, {
          dismissed: getDismissedUpdate(),
        });
        if (!cancelled && u) setUpdateToast(u);
      } catch {
        /* offline / API down — stay quiet */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  const globalSearchRef = useRef<HTMLInputElement>(null);
  const [tabCache, setTabCache] = useState<
    Record<
      string,
      {
        draft: HttpRequest;
        headers: Pair[];
        query: Pair[];
        bodyPairs: Pair[];
        pathPairs: Pair[];
        urlBase: string;
        result: SendResult | null;
        error: string | null;
      }
    >
  >({});
  const [savedById, setSavedById] = useState<Record<string, SavedSnap>>({});
  /** Request ids changed by MCP while the tab had unsaved edits. */
  const [conflicts, setConflicts] = useState<Record<string, true>>({});
  const [crumbEditing, setCrumbEditing] = useState(false);
  const [crumbDraft, setCrumbDraft] = useState("");
  const urlRef = useRef<HTMLInputElement>(null);
  const editorRef = useRef({
    draft,
    headers,
    query,
    bodyPairs,
    pathPairs,
    urlBase,
    result,
    error,
  });
  editorRef.current = {
    draft,
    headers,
    query,
    bodyPairs,
    pathPairs,
    urlBase,
    result,
    error,
  };

  const sessionRef = useRef<WorkspaceSession>(bootSession);
  sessionRef.current = {
    openTabs,
    selectedId,
    collectionId,
    layoutDock,
    responseHidden,
    rail,
    expandedFolders,
    expandedCollections,
    settingsSection,
    envViewId,
    sidebarWidth,
    splitRatio,
  };
  const skipSessionPersist = useRef(true);

  function applyWorkspaceSession(session: WorkspaceSession) {
    skipSessionPersist.current = true;
    setOpenTabs(session.openTabs);
    setSelectedId(session.selectedId);
    setCollectionId(session.collectionId);
    setLayoutDock(session.layoutDock);
    setResponseHidden(session.responseHidden);
    setRail(session.rail);
    setExpandedFolders(session.expandedFolders);
    setExpandedCollections(session.expandedCollections);
    setSettingsSection(asSettingsSection(session.settingsSection));
    setEnvViewId(session.envViewId);
    setSidebarWidth(session.sidebarWidth);
    setSplitRatio(session.splitRatio);
    setDraft(null);
    setHeaders([{ key: "", value: "", enabled: true }]);
    setQuery([{ key: "", value: "", enabled: true }]);
    setBodyPairs([{ key: "", value: "", enabled: true }]);
    setPathPairs([]);
    setUrlBase("");
    setUrlEdit(null);
    setResult(null);
    setError(null);
    setTabCache({});
    setSavedById({});
    setHistoryOpen(false);
    setViewingHistoryId(null);
    setCrumbEditing(false);
    setClosedTabs([]);
    setTabMenu(null);
  }

  useEffect(() => {
    if (skipSessionPersist.current) {
      skipSessionPersist.current = false;
      return;
    }
    if (!workspaceId) return;
    saveWorkspaceSession(workspaceId, sessionRef.current);
  }, [
    workspaceId,
    openTabs,
    selectedId,
    collectionId,
    layoutDock,
    responseHidden,
    rail,
    expandedFolders,
    expandedCollections,
    settingsSection,
    envViewId,
    sidebarWidth,
    splitRatio,
  ]);

  useEffect(() => {
    let cancelled = false;
    async function tick() {
      try {
        const s = await invoke<McpStatus>("mcp_status");
        if (!cancelled) setMcpStatus(s);
      } catch {
        if (!cancelled) setMcpStatus(null);
      }
    }
    void tick();
    const id = window.setInterval(() => void tick(), 3000);
    return () => {
      cancelled = true;
      window.clearInterval(id);
    };
  }, []);

  async function refreshMcpLogs() {
    try {
      const list = await invoke<McpLogEntry[]>("mcp_logs");
      setMcpLogs([...list].reverse());
    } catch {
      setMcpLogs([]);
    }
  }

  function openMcpLogs() {
    setMcpLogsOpen(true);
    void refreshMcpLogs();
  }

  useEffect(() => {
    if (!mcpLogsOpen) return;
    void refreshMcpLogs();
    const id = window.setInterval(() => void refreshMcpLogs(), 1500);
    function onDoc(e: MouseEvent) {
      if (
        mcpLogPopRef.current &&
        !mcpLogPopRef.current.contains(e.target as Node)
      ) {
        setMcpLogsOpen(false);
      }
    }
    document.addEventListener("mousedown", onDoc);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("mousedown", onDoc);
    };
  }, [mcpLogsOpen]);

  const refreshEnvs = useCallback(async () => {
    if (!workspaceId) {
      setEnvs([]);
      setEnvDrafts({});
      return;
    }
    const list = await invoke<Environment[]>("list_environments", {
      workspaceId,
    });
    setEnvs(list);
    const drafts: Record<string, Pair[]> = {};
    for (const e of list) drafts[e.id] = parseVars(e.varsJson);
    setEnvDrafts(drafts);
  }, [workspaceId]);

  const refreshWorkspaces = useCallback(async () => {
    const list = await invoke<Workspace[]>("list_workspaces");
    setWorkspaces(list);
    setWorkspaceId((cur) => {
      const next =
        list.find((w) => w.id === cur)?.id || list[0]?.id || "";
      if (next) saveWorkspaceId(next);
      return next;
    });
  }, []);

  const refreshCollections = useCallback(async () => {
    if (!workspaceId) {
      setCollections([]);
      setCollectionId("");
      return;
    }
    const cols = await invoke<Collection[]>("list_collections", {
      workspaceId,
    });
    setCollections(cols);
    setCollectionId((cur) =>
      cols.find((c) => c.id === cur)?.id || cols[0]?.id || "",
    );
  }, [workspaceId]);

  function applyRequest(r: HttpRequest, cached?: {
    draft: HttpRequest;
    headers: Pair[];
    query: Pair[];
    bodyPairs: Pair[];
    pathPairs: Pair[];
    urlBase: string;
    result: SendResult | null;
    error: string | null;
  }) {
    setCrumbEditing(false);
    setUrlEdit(null);
    if (cached) {
      setDraft(cached.draft);
      setHeaders(cached.headers);
      setQuery(cached.query);
      setBodyPairs(cached.bodyPairs);
      setPathPairs(cached.pathPairs);
      setUrlBase(cached.urlBase);
      setResult(cached.result);
      setError(cached.error);
    } else {
      const loaded = snapFromRequest(r);
      setDraft(loaded.draft);
      setHeaders(loaded.headers);
      setBodyPairs(loaded.bodyPairs);
      setUrlBase(loaded.urlBase);
      setQuery(loaded.query);
      setPathPairs(loaded.pathPairs);
      setResult(null);
      setError(null);
      setSavedById((s) => ({ ...s, [r.id]: loaded.snap }));
    }
    setSelectedId(r.id);
  }

  function curSnap(d: HttpRequest, h: Pair[], q: Pair[], bp: Pair[], pp: Pair[], base: string): SavedSnap {
    return {
      name: d.name,
      description: d.description ?? "",
      method: d.method,
      url: joinUrl(base, q),
      headersJson: pairsToJson(h),
      body: d.body,
      bodyType: d.bodyType ?? "none",
      bodyPairsJson: bodyPairsToJson(bp),
      authType: d.authType ?? "none",
      authJson: d.authJson ?? "{}",
      pathVarsJson: pairsToJson(pp),
      queryJson: pairsToJson(q),
      extractorsJson: pairsToJson(parsePairs(d.extractorsJson ?? "[]")),
      testsJson: pairsToJson(parsePairs(d.testsJson ?? "[]")),
      preRequestScript: d.preRequestScript ?? "",
      postResponseScript: d.postResponseScript ?? "",
    };
  }

  function tabDirty(id: string): boolean {
    const saved = savedById[id];
    if (!saved) return false;
    if (id === selectedId && draft && selectedId !== SETTINGS_ID) {
      return snapDirty(
        saved,
        curSnap(draft, headers, query, bodyPairs, pathPairs, urlBase),
      );
    }
    const cached = tabCache[id];
    if (cached) {
      return snapDirty(
        saved,
        curSnap(
          cached.draft,
          cached.headers,
          cached.query,
          cached.bodyPairs,
          cached.pathPairs,
          cached.urlBase,
        ),
      );
    }
    return false;
  }

  function snapshotActive() {
    const cur = editorRef.current;
    if (!cur.draft) return;
    const id = cur.draft.id;
    setTabCache((c) => ({
      ...c,
      [id]: {
        draft: cur.draft!,
        headers: cur.headers,
        query: cur.query,
        bodyPairs: cur.bodyPairs,
        pathPairs: cur.pathPairs,
        urlBase: cur.urlBase,
        result: cur.result,
        error: cur.error,
      },
    }));
  }

  function openRequest(r: HttpRequest, at?: number) {
    snapshotActive();
    setEnvViewId(null);
    setOpenTabs((tabs) => insertTab(tabs, r.id, at ?? tabs.length));
    applyRequest(r, tabCache[r.id]);
    setRail("collections");
  }

  function openSettings(at?: number) {
    snapshotActive();
    setEnvViewId(null);
    setOpenTabs((tabs) => insertTab(tabs, SETTINGS_ID, at ?? tabs.length));
    setSelectedId(SETTINGS_ID);
  }

  function openWorkspaceSettings(id: string) {
    openSettings();
    setSettingsSection(wsSettingsId(id));
  }

  function openCollectionDocs(collectionId: string, at?: number) {
    snapshotActive();
    setEnvViewId(null);
    const tid = coldocTabId(collectionId);
    setOpenTabs((tabs) => insertTab(tabs, tid, at ?? tabs.length));
    setSelectedId(tid);
  }

  function openHistoryTab(h: HistoryEntry, at?: number) {
    snapshotActive();
    setEnvViewId(null);
    setHistCache((c) => ({ ...c, [h.id]: h }));
    const tid = histTabId(h.id);
    setOpenTabs((tabs) => insertTab(tabs, tid, at ?? tabs.length));
    setSelectedId(tid);
  }

  async function copyHistoryId(id: string) {
    await navigator.clipboard.writeText(id);
    setCopiedHistId(id);
    window.setTimeout(() => setCopiedHistId(null), 1500);
  }

  /**
   * Browser-like tab reorder: dragged tab follows the pointer; siblings slide
   * with CSS transitions; `openTabs` commits on release only.
   * Pointer-based (not HTML5 DnD) so GTK doesn't hunt for dnd-move/dnd-none cursors.
   */
  function stripTabPointer(id: string) {
    return {
      "data-tab-id": id,
      onPointerDown: (e: ReactPointerEvent) => {
        if (e.button !== 0) return;
        if ((e.target as HTMLElement).closest(".opentab-close")) return;
        window.getSelection()?.removeAllRanges();
        const startX = e.clientX;
        const el = e.currentTarget as HTMLElement;
        tabDragArmedRef.current = false;

        let layout: { id: string; center: number; width: number }[] = [];
        let from = -1;
        let width = 0;

        const onMove = (ev: PointerEvent) => {
          const strip = tabStripRef.current;
          if (!strip) return;
          if (!tabDragArmedRef.current) {
            if (Math.abs(ev.clientX - startX) < 5) return;
            const tabs = openTabsRef.current;
            from = tabs.indexOf(id);
            if (from < 0) return;
            const nodes = [
              ...strip.querySelectorAll<HTMLElement>(".opentab[data-tab-id]"),
            ];
            layout = nodes.map((node) => ({
              id: node.dataset.tabId!,
              center: node.offsetLeft + node.offsetWidth / 2,
              width: node.offsetWidth,
            }));
            width = layout[from]?.width ?? el.offsetWidth;
            tabDragArmedRef.current = true;
            suppressTabClickRef.current = true;
            setTabDrag({ id, from, insertAt: from, width });
            document.body.classList.add("opentab-reordering");
            window.getSelection()?.removeAllRanges();
          }
          const dx = ev.clientX - startX;
          el.style.transform = `translateX(${dx}px)`;

          const stripRect = strip.getBoundingClientRect();
          const edge = 36;
          if (ev.clientY >= stripRect.top - 4 && ev.clientY <= stripRect.bottom + 4) {
            if (ev.clientX < stripRect.left + edge) strip.scrollLeft -= 12;
            else if (ev.clientX > stripRect.right - edge) strip.scrollLeft += 12;
          } else {
            return;
          }

          const dragCenter = (layout[from]?.center ?? 0) + dx;
          let insertAt = 0;
          for (let i = 0; i < layout.length; i++) {
            if (i === from) continue;
            if (dragCenter > layout[i].center) insertAt++;
          }
          setTabDrag((prev) => {
            if (!prev || prev.id !== id) return prev;
            if (prev.insertAt === insertAt) return prev;
            return { ...prev, insertAt };
          });
        };

        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          el.style.transform = "";
          const drag = tabDragRef.current;
          document.body.classList.remove("opentab-reordering");
          tabDragArmedRef.current = false;
          setTabDrag(null);
          if (drag && drag.id === id) {
            setOpenTabs((tabs) =>
              moveTabIndex(tabs, drag.from, drag.insertAt),
            );
          }
          window.setTimeout(() => {
            suppressTabClickRef.current = false;
          }, 0);
        };

        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      },
    };
  }

  function tabDragStyle(id: string): CSSProperties | undefined {
    if (!tabDrag) return undefined;
    const i = openTabs.indexOf(id);
    if (i < 0) return undefined;
    if (id === tabDrag.id) {
      return {
        position: "relative",
        zIndex: 3,
        transition: "none",
        opacity: 0.92,
      };
    }
    const shift = tabSiblingShift(
      i,
      tabDrag.from,
      tabDrag.insertAt,
      tabDrag.width,
    );
    return {
      transform: `translateX(${shift}px)`,
      transition: "transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1)",
    };
  }

  function switchTab(id: string) {
    if (suppressTabClickRef.current) return;
    setEnvViewId(null);
    if (id === selectedId) return;
    snapshotActive();
    if (isSpecialTab(id)) {
      setSelectedId(id);
      return;
    }
    const fromList = requests.find((r) => r.id === id);
    if (!fromList) return;
    applyRequest(fromList, tabCache[id]);
  }

  function openEnvView(id: string) {
    setEnvViewId(id);
    setEnvVarFilter("");
    setRail("environments");
  }

  function stripTabIds(): string[] {
    return envViewId ? [...openTabs, `env:${envViewId}`] : openTabs;
  }

  function activeStripId(): string | null {
    if (envViewId) return `env:${envViewId}`;
    return selectedId;
  }

  function closeTab(id: string, remember = true) {
    if (remember) void requestCloseTabs([id], true);
    else closeTabs([id], false);
  }

  function dropTabState(ids: string[]) {
    setTabCache((c) => {
      const next = { ...c };
      for (const id of ids) {
        if (id !== SETTINGS_ID && !id.startsWith(HIST_PREFIX)) delete next[id];
      }
      return next;
    });
    setSavedById((s) => {
      const next = { ...s };
      for (const id of ids) {
        if (id !== SETTINGS_ID && !id.startsWith(HIST_PREFIX)) delete next[id];
      }
      return next;
    });
    setHistCache((c) => {
      const next = { ...c };
      for (const id of ids) {
        const hid = parseHistTab(id);
        if (hid) delete next[hid];
      }
      return next;
    });
  }

  function tabTitle(id: string): string {
    if (id === selectedId && draft) return draft.name || "Untitled";
    const cached = tabCache[id]?.draft;
    if (cached) return cached.name || "Untitled";
    return requests.find((r) => r.id === id)?.name || "Untitled";
  }

  async function saveTabById(id: string): Promise<boolean> {
    try {
      if (id === selectedId && draft) {
        const saved = await save();
        return !!saved;
      }
      const cached = tabCache[id];
      const fromList = requests.find((r) => r.id === id);
      if (!cached && !fromList) return true;
      const d = cached?.draft ?? fromList!;
      const h = cached?.headers ?? parsePairs(d.headersJson);
      const q = cached?.query ?? splitUrl(d.url).query;
      const base = cached?.urlBase ?? splitUrl(d.url).base;
      const bp = cached?.bodyPairs ?? parsePairs(d.bodyPairsJson || "[]");
      const pp =
        cached?.pathPairs ??
        mergePathPairs(base, parsePairs(d.pathVarsJson || "[]"));
      const request: HttpRequest = {
        ...normalizeRequest(d),
        url: joinUrl(base, q),
        headersJson: pairsToJson(h),
        bodyPairsJson: bodyPairsToJson(bp),
        pathVarsJson: pairsToJson(pp),
        queryJson: pairsToJson(q),
        extractorsJson: pairsToJson(parsePairs(d.extractorsJson ?? "[]")),
      testsJson: pairsToJson(parsePairs(d.testsJson ?? "[]")),
      };
      const saved = await invoke<HttpRequest>("upsert_request", { request });
      const loaded = snapFromRequest(saved);
      setSavedById((s) => ({ ...s, [saved.id]: loaded.snap }));
      setTabCache((c) => {
        if (!c[saved.id]) return c;
        return {
          ...c,
          [saved.id]: {
            ...c[saved.id]!,
            draft: loaded.draft,
            headers: loaded.headers,
            query: loaded.query,
            bodyPairs: loaded.bodyPairs,
            pathPairs: loaded.pathPairs,
            urlBase: loaded.urlBase,
          },
        };
      });
      await refreshRequests(saved.collectionId, saved.id);
      return true;
    } catch (e) {
      setError(String(e));
      return false;
    }
  }

  /** Prompt Save / Don't save / Cancel when closing dirty request tabs. */
  async function requestCloseTabs(ids: string[], remember = true) {
    const unique = [...new Set(ids.filter(Boolean))];
    if (unique.length === 0) return;
    const dirtyIds = unique.filter(
      (id) => !isSpecialTab(id) && !id.startsWith("env:") && tabDirty(id),
    );
    if (dirtyIds.length > 0) {
      const message =
        dirtyIds.length === 1
          ? `Save changes to "${tabTitle(dirtyIds[0])}" before closing?`
          : `${dirtyIds.length} tabs have unsaved changes. Save before closing?`;
      const choice = await dialogs.unsaved({ message });
      if (choice === "cancel") return;
      if (choice === "save") {
        for (const id of dirtyIds) {
          const ok = await saveTabById(id);
          if (!ok) return;
        }
      }
    }
    closeTabs(unique, remember);
  }

  function closeTabs(ids: string[], remember = true) {
    const unique = [...new Set(ids.filter(Boolean))];
    if (unique.length === 0) return;
    if (selectedId && unique.includes(selectedId)) snapshotActive();
    if (remember) {
      const focus = (() => {
        if (envViewId && unique.includes(`env:${envViewId}`)) {
          return `env:${envViewId}`;
        }
        if (selectedId && unique.includes(selectedId)) return selectedId;
        return undefined;
      })();
      const next = pushClosed(
        closedTabs,
        entriesToClose(stripTabIds(), unique, focus),
      );
      const evicted = closedTabs
        .filter((e) => !next.some((n) => n.id === e.id))
        .map((e) => e.id);
      setClosedTabs(next);
      if (evicted.length) dropTabState(evicted);
    } else {
      dropTabState(unique);
    }
    if (unique.some((id) => id.startsWith("env:"))) setEnvViewId(null);
    const tabIds = unique.filter((id) => !id.startsWith("env:"));
    if (tabIds.length === 0) return;
    const remove = new Set(tabIds);
    setOpenTabs((tabs) => {
      const next = tabs.filter((t) => !remove.has(t));
      if (selectedId && remove.has(selectedId)) {
        const fallback = next[next.length - 1];
        if (fallback && isSpecialTab(fallback)) {
          setSelectedId(fallback);
        } else if (fallback) {
          const r = requests.find((x) => x.id === fallback);
          if (r) applyRequest(r, tabCache[fallback]);
          else {
            setSelectedId(null);
            setDraft(null);
            setResult(null);
            setError(null);
          }
        } else {
          setSelectedId(null);
          setDraft(null);
          setResult(null);
          setError(null);
        }
      }
      return next;
    });
  }

  function canRestoreTab(id: string): boolean {
    if (id === SETTINGS_ID) return true;
    const colId = parseColdocTab(id);
    if (colId) return collections.some((c) => c.id === colId);
    const hid = parseHistTab(id);
    if (hid) {
      return !!(
        histCache[hid] ||
        history.find((h) => h.id === hid) ||
        requestHistory.find((h) => h.id === hid)
      );
    }
    if (id.startsWith("env:")) {
      return envs.some((e) => e.id === id.slice(4));
    }
    return requests.some((r) => r.id === id);
  }

  function restoreClosedTab(id: string, at: number) {
    if (id === SETTINGS_ID) {
      openSettings(at);
      return;
    }
    const colId = parseColdocTab(id);
    if (colId) {
      if (collections.some((c) => c.id === colId)) openCollectionDocs(colId, at);
      return;
    }
    const hid = parseHistTab(id);
    if (hid) {
      const h =
        histCache[hid] ??
        history.find((x) => x.id === hid) ??
        requestHistory.find((x) => x.id === hid);
      if (h) openHistoryTab(h, at);
      return;
    }
    if (id.startsWith("env:")) {
      const envId = id.slice(4);
      if (envs.some((e) => e.id === envId)) openEnvView(envId);
      return;
    }
    const r = requests.find((x) => x.id === id);
    if (r) openRequest(r, at);
  }

  function reopenClosedTab() {
    let rest = closedTabs;
    let entry: ClosedTab | null = null;
    while (rest.length) {
      const popped = popClosed(rest);
      if (!popped) break;
      rest = popped.rest;
      if (canRestoreTab(popped.entry.id)) {
        entry = popped.entry;
        break;
      }
    }
    if (!entry) return;
    setClosedTabs(rest);
    restoreClosedTab(entry.id, entry.index);
  }

  function openTabMenu(id: string, ev: { clientX: number; clientY: number }) {
    setTreeMenu(null);
    const width = 228;
    const height = 248;
    let left = ev.clientX;
    let top = ev.clientY;
    if (left + width > window.innerWidth - 8) {
      left = Math.max(8, window.innerWidth - width - 8);
    }
    if (top + height > window.innerHeight - 8) {
      top = Math.max(8, window.innerHeight - height - 8);
    }
    setTabMenu({ id, top, left });
  }

  async function confirmCloseAll() {
    const ids = stripTabIds();
    if (ids.length === 0) return;
    const dirtyN = ids.filter(
      (id) => !isSpecialTab(id) && !id.startsWith("env:") && tabDirty(id),
    ).length;
    if (dirtyN > 0) {
      await requestCloseTabs(ids);
      return;
    }
    const ok = await dialogs.confirm({
      title: "Close all tabs?",
      message: `Close ${ids.length} open tab${ids.length === 1 ? "" : "s"}? Reopen with Ctrl+Shift+T.`,
      confirmLabel: "Close all",
    });
    if (!ok) return;
    closeTabs(ids);
  }

  function runTabClose(action: TabCloseAction, id: string) {
    setTabMenu(null);
    if (action === "closeAll") {
      void confirmCloseAll();
      return;
    }
    const tabs = stripTabIds();
    const index = tabs.indexOf(id);
    void requestCloseTabs(idsToClose(action, tabs, index, tabDirty));
  }

  function openTabSearch() {
    setTabSearchOpen((was) => {
      if (was) {
        setTabSearchQuery("");
        setTabSearchIndex(0);
        return false;
      }
      setTabSearchQuery("");
      setTabSearchIndex(0);
      queueMicrotask(() => tabSearchInputRef.current?.focus());
      return true;
    });
  }

  function pickTabSearch(id: string) {
    setTabSearchOpen(false);
    setTabSearchQuery("");
    setTabSearchIndex(0);
    if (id.startsWith("env:")) {
      openEnvView(id.slice(4));
      return;
    }
    switchTab(id);
  }

  useEffect(() => {
    if (!tabSearchOpen) return;
    function onDoc(e: MouseEvent) {
      if (tabSearchRef.current && !tabSearchRef.current.contains(e.target as Node)) {
        setTabSearchOpen(false);
        setTabSearchQuery("");
        setTabSearchIndex(0);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        setTabSearchOpen(false);
        setTabSearchQuery("");
        setTabSearchIndex(0);
      }
    }
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [tabSearchOpen]);

  useEffect(() => {
    if (!tabSearchOpen) return;
    tabSearchRef.current
      ?.querySelector(".tab-search-item.kbd")
      ?.scrollIntoView({ block: "nearest" });
  }, [tabSearchOpen, tabSearchIndex, tabSearchQuery]);

  const refreshTree = useCallback(async (cid: string) => {
    if (!cid) return [] as HttpRequest[];
    const [list, folderList] = await Promise.all([
      invoke<HttpRequest[]>("list_requests", { collectionId: cid }),
      invoke<Folder[]>("list_folders", { collectionId: cid }),
    ]);
    setRequests(list);
    setFolders(folderList);
    setExpandedFolders((prev) => {
      const next = { ...prev };
      for (const f of folderList) {
        if (next[f.id] === undefined) next[f.id] = true;
      }
      return next;
    });
    return list;
  }, []);

  const refreshRequests = useCallback(
    async (cid: string, preferId?: string | null) => {
      if (!cid) return;
      const list = await refreshTree(cid);
      const pick =
        list.find((r) => r.id === preferId) ??
        list.find((r) => r.id === selectedId) ??
        list[0] ??
        null;
      if (pick) {
        setOpenTabs((tabs) =>
          tabs.includes(pick.id) ? tabs : [...tabs, pick.id],
        );
        applyRequest(pick);
      } else {
        setSelectedId(null);
        setDraft(null);
        setOpenTabs([]);
      }
    },
    [selectedId, refreshTree],
  );

  useEffect(() => {
    refreshWorkspaces().catch((e) => setError(String(e)));
  }, [refreshWorkspaces]);

  useEffect(() => {
    refreshEnvs().catch((e) => setError(String(e)));
  }, [refreshEnvs]);

  useEffect(() => {
    refreshCollections().catch((e) => setError(String(e)));
  }, [refreshCollections]);

  // Drop env editor if the viewed env is not in this workspace's list.
  useEffect(() => {
    if (envViewId && !envs.some((e) => e.id === envViewId)) {
      setEnvViewId(null);
    }
  }, [envs, envViewId]);

  useEffect(() => {
    if (collectionId) {
      refreshTree(collectionId).catch((e) => setError(String(e)));
    } else {
      setRequests([]);
      setFolders([]);
    }
    // intentionally only when collection changes
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collectionId]);

  // Restore editor for the selected request after the collection tree loads.
  useEffect(() => {
    if (!selectedId || isSpecialTab(selectedId) || envViewId) return;
    if (draft?.id === selectedId) return;
    const r = requests.find((x) => x.id === selectedId);
    if (r) applyRequest(r);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requests, selectedId, envViewId]);

  // First visit to a collection with no tabs: open the first request (old UX).
  useEffect(() => {
    if (!collectionId || requests.length === 0) return;
    if (selectedId && isSpecialTab(selectedId)) return;
    if (envViewId) return;
    if (selectedId && requests.some((r) => r.id === selectedId)) return;
    if (openTabs.some((t) => !isSpecialTab(t))) return;
    if (selectedId != null) return;
    const pick = requests[0];
    setOpenTabs((tabs) => (tabs.includes(pick.id) ? tabs : [...tabs, pick.id]));
    applyRequest(pick);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requests, collectionId]);

  const composedUrl = useMemo(() => joinUrl(urlBase, query), [urlBase, query]);
  const urlBarValue = urlEdit ?? composedUrl;
  const headerCount = headers.filter(
    (h) => h.enabled !== false && h.key.trim(),
  ).length;
  const bodyType = asBodyType(draft?.bodyType);
  const bodyHasContent =
    bodyType === "urlencoded" || bodyType === "multipart"
      ? bodyPairs.some((p) => p.enabled !== false && p.key.trim())
      : bodyType !== "none" && Boolean(draft?.body?.trim());
  const authType = asAuthType(draft?.authType);

  // Inherited auth preview for the Auth / Headers tabs; send() resolves again server-side.
  useEffect(() => {
    if (!draft || authType !== "inherit") {
      setInheritedAuth(null);
      return;
    }
    let cancelled = false;
    invoke<EffectiveAuth>("effective_auth", {
      authType: "inherit",
      authJson: "{}",
      collectionId: draft.collectionId,
      folderId: draft.folderId ?? null,
    })
      .then((a) => !cancelled && setInheritedAuth(a))
      .catch(() => !cancelled && setInheritedAuth(null));
    return () => {
      cancelled = true;
    };
  }, [draft?.id, draft?.collectionId, draft?.folderId, authType, parentAuthRev]);

  function setBodyType(next: BodyType) {
    if (!draft) return;
    setDraft({ ...draft, bodyType: next });
    setHeaders((h) => syncContentType(h, next));
  }

  function setAuthType(next: AuthType) {
    if (!draft) return;
    setDraft({
      ...draft,
      authType: next,
      authJson: next === "none" || next === "inherit" ? "{}" : draft.authJson || "{}",
    });
  }

  async function openParentAuth(kind: ParentAuthKind, id: string, name: string) {
    const [t, j] = await invoke<[string, string]>("get_parent_auth", { kind, id });
    setParentAuthEdit({ kind, id, name, authType: asAuthType(t), authJson: j });
  }

  async function saveParentAuth() {
    if (!parentAuthEdit) return;
    const { kind, id, authType: t, authJson: j } = parentAuthEdit;
    await invoke("set_parent_auth", {
      kind,
      id,
      authType: t,
      authJson: t === "none" || t === "inherit" ? "{}" : j,
    });
    setParentAuthEdit(null);
    setParentAuthRev((n) => n + 1);
  }

  function onUrlChange(next: string) {
    setUrlEdit(next);
    const { base, query: q } = splitUrl(next);
    setUrlBase(base);
    setQuery((prev) => mergeQueryFromUrl(prev, q));
    setPathPairs((prev) => mergePathPairs(base, prev));
  }

  /** Pasting a `curl …` command into the URL bar replaces the request with it. */
  function importCurl(text: string): boolean {
    if (!draft || !/^\s*curl(\.exe)?\s/i.test(text)) return false;
    type CurlImport = {
      method: string;
      url: string;
      headers: [string, string][];
      bodyType: BodyType;
      body: string;
      form: unknown[];
      authType: AuthType | null;
      authJson: string;
    };
    invoke<CurlImport>("parse_curl", { command: text })
      .then((c) => {
        const hdrs = c.headers.map(([key, value]) => ({ key, value, enabled: true }));
        const blank = { key: "", value: "", enabled: true };
        setHeaders(
          hdrs.some((h) => h.key.toLowerCase() === "content-type")
            ? [...hdrs, blank]
            : syncContentType(hdrs, c.bodyType),
        );
        setBodyPairs(c.form.length ? [...parsePairs(JSON.stringify(c.form)), blank] : [blank]);
        setDraft((d) =>
          d && {
            ...d,
            method: c.method,
            bodyType: c.bodyType,
            body: c.body,
            ...(c.authType ? { authType: c.authType, authJson: c.authJson } : {}),
          },
        );
        onUrlChange(c.url);
      })
      .catch((e) => setError(`cURL import: ${e}`));
    return true;
  }

  function onUrlFocusChange(focused: boolean) {
    if (focused) {
      setUrlEdit((cur) => cur ?? composedUrl);
    } else {
      setUrlEdit(null);
    }
  }

  function onQueryChange(next: Pair[]) {
    setQuery(next);
    // Params → URL bar (live while typing in the table, and while URL is focused).
    const joined = joinUrl(urlBase, next);
    setUrlEdit((cur) => (cur !== null ? joined : cur));
  }
  const activeEnvs = envs.filter((e) => !e.isGlobal);
  const activeEnv = activeEnvs.find((e) => e.isActive);
  const globalEnv = envs.find((e) => e.isGlobal) ?? null;
  const activeVarMap = useMemo(
    () =>
      pairsToMap(
        activeEnv
          ? (envDrafts[activeEnv.id] ?? parseVars(activeEnv.varsJson))
          : [],
      ),
    [activeEnv, envDrafts],
  );
  const globalVarMap = useMemo(
    () =>
      pairsToMap(
        globalEnv
          ? (envDrafts[globalEnv.id] ?? parseVars(globalEnv.varsJson))
          : [],
      ),
    [globalEnv, envDrafts],
  );
  const resolvedUrl = useMemo(
    () =>
      resolveRequestUrl(composedUrl, pathPairs, activeVarMap, globalVarMap),
    [composedUrl, pathPairs, activeVarMap, globalVarMap],
  );
  const requestTitles = useMemo(() => {
    const m = new Map<string, string>();
    for (const item of searchIndex) {
      if (item.kind === "request" && item.title.trim()) {
        m.set(item.id, item.title);
      }
    }
    for (const r of requests) {
      if (r.name.trim()) m.set(r.id, r.name);
    }
    return m;
  }, [searchIndex, requests]);

  const treeVis = useMemo(
    () => computeTreeVisibility(treeSearch, folders, requests),
    [treeSearch, folders, requests],
  );
  const treeSearchQ = treeSearch.trim().toLowerCase();
  const anyFolderExpanded =
    (collectionId ? expandedCollections[collectionId] !== false : false) ||
    folders.some((f) => expandedFolders[f.id] !== false);
  const viewingEnv = envViewId
    ? envs.find((e) => e.id === envViewId) ?? null
    : null;

  function buildTabSearchItems() {
    const items: {
      id: string;
      name: string;
      kind: "settings" | "request" | "env" | "docs" | "history";
      method?: string;
      dirty: boolean;
      active: boolean;
      haystack: string;
    }[] = [];
    for (const id of openTabs) {
      if (id === SETTINGS_ID) {
        items.push({
          id,
          name: "Settings",
          kind: "settings",
          dirty: false,
          active: !envViewId && selectedId === SETTINGS_ID,
          haystack: "settings",
        });
        continue;
      }
      const histId = parseHistTab(id);
      if (histId) {
        const h =
          histCache[histId] ??
          history.find((x) => x.id === histId) ??
          requestHistory.find((x) => x.id === histId);
        const name = h
          ? historyTitle(h, requestTitles)
          : "History";
        items.push({
          id,
          name,
          kind: "history",
          method: h?.method,
          dirty: false,
          active: !envViewId && selectedId === id,
          haystack: `${h?.method ?? ""} ${name} ${h?.url ?? ""} history`.toLowerCase(),
        });
        continue;
      }
      const docColId = parseColdocTab(id);
      if (docColId) {
        const name =
          collections.find((c) => c.id === docColId)?.name ?? "Docs";
        items.push({
          id,
          name,
          kind: "docs",
          dirty: false,
          active: !envViewId && selectedId === id,
          haystack: `${name} docs documentation`.toLowerCase(),
        });
        continue;
      }
      const cached = tabCache[id]?.draft;
      const fromList = requests.find((r) => r.id === id);
      const r =
        selectedId === id && draft ? draft : cached ?? fromList;
      if (!r) continue;
      const name = r.name || "Untitled";
      items.push({
        id,
        name,
        kind: "request",
        method: r.method,
        dirty: tabDirty(id),
        active: !envViewId && id === selectedId,
        haystack: `${r.method} ${name}`.toLowerCase(),
      });
    }
    if (viewingEnv) {
      items.push({
        id: `env:${viewingEnv.id}`,
        name: viewingEnv.name,
        kind: "env",
        dirty: false,
        active: !!envViewId,
        haystack: viewingEnv.name.toLowerCase(),
      });
    }
    return items;
  }

  const collection = collections.find((c) => c.id === collectionId);

  const refreshSearchIndex = useCallback(async () => {
    if (!workspaces.length) {
      setSearchIndex([]);
      return;
    }
    setSearchLoading(true);
    try {
      const all: IndexItem[] = [];
      for (const ws of workspaces) {
        const cols = await invoke<Collection[]>("list_collections", {
          workspaceId: ws.id,
        });
        for (const col of cols) {
          all.push({
            kind: "collection",
            id: col.id,
            title: col.name,
            path: [],
            collectionId: col.id,
            collectionName: col.name,
            workspaceId: ws.id,
            workspaceName: ws.name,
          });
          const [folderList, reqList] = await Promise.all([
            invoke<Folder[]>("list_folders", { collectionId: col.id }),
            invoke<HttpRequest[]>("list_requests", { collectionId: col.id }),
          ]);
          for (const f of folderList) {
            all.push({
              kind: "folder",
              id: f.id,
              title: f.name,
              path: folderPath(f.parentId, folderList),
              collectionId: col.id,
              collectionName: col.name,
              workspaceId: ws.id,
              workspaceName: ws.name,
              folderId: f.id,
            });
          }
          for (const r of reqList) {
            all.push({
              kind: "request",
              id: r.id,
              title: r.name,
              method: r.method,
              url: r.url,
              path: folderPath(r.folderId, folderList),
              collectionId: col.id,
              collectionName: col.name,
              workspaceId: ws.id,
              workspaceName: ws.name,
              folderId: r.folderId,
            });
          }
        }
      }
      setSearchIndex(all);
    } catch (e) {
      setError(String(e));
    } finally {
      setSearchLoading(false);
    }
  }, [workspaces]);

  async function onSearchOpen(item: IndexItem) {
    if (item.workspaceId !== workspaceId) {
      if (workspaceId) {
        saveWorkspaceSession(workspaceId, sessionRef.current);
      }
      setWorkspaceId(item.workspaceId);
      saveWorkspaceId(item.workspaceId);
      applyWorkspaceSession(
        loadWorkspaceSession(item.workspaceId) ?? emptySession(layoutDock),
      );
    }
    const cols = await invoke<Collection[]>("list_collections", {
      workspaceId: item.workspaceId,
    });
    setCollections(cols);
    setCollectionId(item.collectionId);
    setRail("collections");
    const [folderList, reqList] = await Promise.all([
      invoke<Folder[]>("list_folders", { collectionId: item.collectionId }),
      invoke<HttpRequest[]>("list_requests", { collectionId: item.collectionId }),
    ]);
    setFolders(folderList);
    setRequests(reqList);
    setExpandedFolders((prev) => {
      const next = { ...prev };
      for (const f of folderList) {
        if (next[f.id] === undefined) next[f.id] = true;
      }
      if (item.folderId) next[item.folderId] = true;
      if (item.kind === "folder") next[item.id] = true;
      return next;
    });
    if (item.kind === "request") {
      const r = reqList.find((x) => x.id === item.id);
      if (r) openRequest(r);
    }
  }

  useEffect(() => {
    if (workspaces.length) void refreshSearchIndex();
  }, [workspaces, refreshSearchIndex]);

  useEffect(() => {
    refreshWorkspaceHistory().catch((e) => setError(String(e)));
  }, [workspaceId]);

  useEffect(() => {
    const histId = parseHistTab(selectedId);
    if (histId) {
      setHistoryOpen(false);
      const known =
        histCache[histId] ??
        history.find((x) => x.id === histId) ??
        requestHistory.find((x) => x.id === histId);
      if (known) {
        setHistCache((c) => (c[histId] ? c : { ...c, [histId]: known }));
        return;
      }
      void invoke<HistoryEntry | null>("get_history", { id: histId })
        .then((e) => {
          if (e) setHistCache((c) => ({ ...c, [e.id]: e }));
        })
        .catch((e) => setError(String(e)));
      return;
    }
    if (!selectedId || isSpecialTab(selectedId)) {
      setHistoryOpen(false);
      return;
    }
    refreshRequestHistory(selectedId).catch((e) => setError(String(e)));
    setHistoryOpen(false);
    setViewingHistoryId(null);
  }, [selectedId]);

  useEffect(() => {
    if (!historyOpen) return;
    function onDoc(e: MouseEvent) {
      if (
        historyPopRef.current &&
        !historyPopRef.current.contains(e.target as Node)
      ) {
        setHistoryOpen(false);
      }
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [historyOpen]);

  /** The open request including unsaved editor state. */
  function editedRequest(d: HttpRequest): HttpRequest {
    return {
      ...normalizeRequest(d),
      url: composedUrl,
      headersJson: pairsToJson(headers),
      bodyPairsJson: bodyPairsToJson(bodyPairs),
      pathVarsJson: pairsToJson(pathPairs),
      queryJson: pairsToJson(query),
      extractorsJson: pairsToJson(parsePairs(d.extractorsJson ?? "[]")),
      testsJson: pairsToJson(parsePairs(d.testsJson ?? "[]")),
    };
  }

  async function save() {
    if (!draft) return null;
    const request = editedRequest(draft);
    const saved = await invoke<HttpRequest>("upsert_request", { request });
    clearConflict(saved.id);
    const loaded = snapFromRequest(saved);
    setDraft(loaded.draft);
    setHeaders(loaded.headers);
    setQuery(loaded.query);
    setBodyPairs(loaded.bodyPairs);
    setPathPairs(loaded.pathPairs);
    setUrlBase(loaded.urlBase);
    setUrlEdit(null);
    setSavedById((s) => ({ ...s, [saved.id]: loaded.snap }));
    setTabCache((c) => {
      const { [saved.id]: _, ...rest } = c;
      return rest;
    });
    await refreshRequests(saved.collectionId, saved.id);
    return loaded.draft;
  }

  const autoSaveBusy = useRef(false);
  useEffect(() => {
    if (!autoSave) return;
    if (!selectedId || isSpecialTab(selectedId) || envViewId) return;
    if (!draft || draft.id !== selectedId) return;
    if (!tabDirty(selectedId)) return;
    const delay = clampAutoSaveDelay(autoSaveDelayMs);
    const t = window.setTimeout(() => {
      if (autoSaveBusy.current) return;
      autoSaveBusy.current = true;
      void save()
        .catch((e) => setError(String(e)))
        .finally(() => {
          autoSaveBusy.current = false;
        });
    }, delay);
    return () => window.clearTimeout(t);
    // Intentionally keyed on editor fields + dirty baseline, not `save` identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    autoSave,
    autoSaveDelayMs,
    selectedId,
    envViewId,
    draft,
    headers,
    query,
    bodyPairs,
    pathPairs,
    urlBase,
    savedById,
  ]);

  async function refreshWorkspaceHistory() {
    if (!workspaceId) {
      setHistory([]);
      return;
    }
    const list = await invoke<HistoryEntry[]>("list_workspace_history", {
      workspaceId,
      limit: 100,
    });
    setHistory(list);
  }

  async function clearWorkspaceHistory() {
    if (!workspaceId || history.length === 0) return;
    const ok = await dialogs.confirm({
      title: "Clean up history?",
      message:
        "Delete all saved responses in this workspace. This cannot be undone.",
      confirmLabel: "Clean up",
      danger: true,
    });
    if (!ok) return;
    await invoke("clear_workspace_history", { workspaceId });
    closeTabs(
      openTabs.filter((id) => id.startsWith(HIST_PREFIX)),
      false,
    );
    setHistory([]);
    setRequestHistory([]);
    setHistCache({});
    setHistoryOpen(false);
  }

  async function refreshRequestHistory(requestId: string | null) {
    if (!requestId) {
      setRequestHistory([]);
      setExamples([]);
      return;
    }
    const [list, saved] = await Promise.all([
      invoke<HistoryEntry[]>("list_request_history", { requestId, limit: 50 }),
      invoke<HistoryEntry[]>("list_examples", { requestId }),
    ]);
    setRequestHistory(list);
    setExamples(saved);
  }

  /** The shown response, if its run is still stored (history can be cleared under it). */
  const savableId = [...requestHistory, ...examples].find(
    (h) => h.id === result?.historyId,
  )?.id;

  async function saveExample() {
    if (!savableId || !result || !selectedId) return;
    const name = await dialogs.prompt({
      title: "Save as example",
      label: "Example name",
      defaultValue: `${result.status} ${result.statusText}`.trim(),
      confirmLabel: "Save",
    });
    if (!name) return;
    await invoke("save_example", { historyId: savableId, name });
    await refreshRequestHistory(selectedId);
    setResTab("examples");
  }

  async function deleteExample(ex: HistoryEntry) {
    const ok = await dialogs.confirm({
      title: "Delete example?",
      message: `“${ex.exampleName}” will be removed from this request.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    await invoke("delete_example", { id: ex.id });
    setExamples((list) => list.filter((e) => e.id !== ex.id));
  }

  function applyHistoryEntry(h: HistoryEntry) {
    setViewingHistoryId(h.id);
    if (h.error) {
      setError(h.error);
      setResult(null);
      return;
    }
    setError(null);
    setResult({
      status: h.status ?? 0,
      statusText: h.statusText ?? "",
      headers: parseHistoryHeaders(h.headersJson),
      body: h.body ?? "",
      bodyPretty: h.bodyPretty ?? null,
      sizeBytes: h.sizeBytes ?? undefined,
      elapsedMs: h.elapsedMs ?? 0,
      resolvedUrl: h.url,
      historyId: h.id,
    });
    setResTab("body");
  }

  /** Args for `request_as_curl`: env maps + inherited auth resolved. */
  async function sendInputFor(req: HttpRequest) {
    const [activeVars, globalVars] = await invoke<
      [Record<string, string>, Record<string, string>]
    >("resolve_env_maps", { workspaceId });
    const auth = await invoke<EffectiveAuth>("effective_auth", {
      authType: req.authType ?? "none",
      authJson: req.authJson ?? "{}",
      collectionId: req.collectionId,
      folderId: req.folderId ?? null,
    });
    const form = parsePairs(req.bodyPairsJson || "[]");
    const input = {
      method: req.method,
      url: req.url,
      headers: pairsForSend(parsePairs(req.headersJson)),
      body: req.body || null,
      bodyType: req.bodyType ?? "none",
      bodyPairs: pairsForSend(form.filter((p) => p.type !== "file")),
      // Keyless files go along so the send fails with a reason instead of dropping them.
      bodyFiles: form
        .filter((p) => p.type === "file" && p.enabled !== false)
        .map((p): [string, string] => [p.key, p.value]),
      authType: auth.authType,
      authJson: auth.authJson,
      pathVars: pairsForSend(parsePairs(req.pathVarsJson || "[]")),
      activeVars,
      globalVars,
    };
    return { input, auth };
  }

  async function copyAsCurl(req: HttpRequest) {
    try {
      const { input } = await sendInputFor(
        draft && req.id === draft.id ? editedRequest(draft) : req,
      );
      await navigator.clipboard.writeText(await invoke<string>("request_as_curl", { input }));
      setCopiedCurlId(req.id);
      window.setTimeout(() => {
        setCopiedCurlId(null);
        setTreeMenu(null);
      }, 700);
    } catch (e) {
      setTreeMenu(null);
      setError(String(e));
    }
  }

  async function send() {
    if (!draft) return;
    if (draft.method.toUpperCase() === "WS") {
      setError("WebSocket send isn’t wired yet — HTTP only for now.");
      return;
    }
    const id = draft.id;
    if (sendingIds.includes(id)) return;
    setSendingIds((s) => [...s, id]);
    setError(null);
    setViewingHistoryId(null);
    // The window stays usable while waiting, so the user may have moved on by the time this lands.
    const finish = (res: SendResult | null, failed: string | null) => {
      if (selectedRef.current === id) {
        setError(failed);
        setResult(res);
        setResTab("body");
      } else {
        setTabCache((c) =>
          c[id] ? { ...c, [id]: { ...c[id], result: res, error: failed } } : c,
        );
      }
    };
    try {
      const saved = await save();
      if (!saved) return;
      const { result: res, error: failed, tests, console, history: entry } =
        await invoke<SendOutcome>("send_request", { requestId: saved.id });
      if (workspaceRef.current !== workspaceId) return;
      finish(res && { ...res, tests, console, historyId: entry?.id }, failed);
      if (entry) {
        setHistory((h) => [entry, ...h].slice(0, 100));
        setHistCache((c) => ({ ...c, [entry.id]: entry }));
        if (selectedRef.current === id) {
          setRequestHistory((h) => [entry, ...h].slice(0, 50));
          setViewingHistoryId(entry.id);
        }
      }
      // Extract and scripts may have changed variables.
      await refreshEnvs();
    } catch (e) {
      if (workspaceRef.current === workspaceId) finish(null, String(e));
    } finally {
      setSendingIds((s) => s.filter((x) => x !== id));
    }
  }

  function createParentFolderId(): string | null {
    if (treeAnchor?.kind === "folder") return treeAnchor.id;
    if (treeAnchor?.kind === "request") {
      return requests.find((r) => r.id === treeAnchor.id)?.folderId ?? null;
    }
    if (treeAnchor?.kind === "collection") return null;
    if (selectedId) {
      return requests.find((r) => r.id === selectedId)?.folderId ?? null;
    }
    return null;
  }

  async function newRequest(opts?: {
    folderId?: string | null;
    kind?: "http" | "websocket";
    collectionId?: string;
  }) {
    const cid = opts?.collectionId ?? collectionId;
    if (!cid) return;
    const folderId =
      opts?.folderId !== undefined ? opts.folderId : createParentFolderId();
    const kind = opts?.kind ?? "http";
    const req: HttpRequest = {
      id: crypto.randomUUID(),
      collectionId: cid,
      folderId,
      name: kind === "websocket" ? "New WebSocket" : "Untitled",
      method: kind === "websocket" ? "WS" : "GET",
      url: kind === "websocket" ? "ws://localhost/" : "{{baseUrl}}/",
      headersJson: "[]",
      body: "",
      bodyType: "none",
      bodyPairsJson: "[]",
      authType: "inherit",
      authJson: "{}",
      pathVarsJson: "[]",
      queryJson: "[]",
      extractorsJson: "[]",
      testsJson: "[]",
      preRequestScript: "",
      postResponseScript: "",
      sortOrder: 0,
    };
    const saved = await invoke<HttpRequest>("upsert_request", { request: req });
    if (cid !== collectionId) setCollectionId(cid);
    if (folderId) {
      setExpandedFolders((e) => ({ ...e, [folderId]: true }));
    }
    await refreshRequests(cid, saved.id);
    setTreeAnchor({ kind: "request", id: saved.id });
    setRail("collections");
    setNewReqMenuOpen(false);
  }

  async function newFolder(
    parentId?: string | null,
    targetCollectionId?: string,
  ) {
    const cid = targetCollectionId ?? collectionId;
    if (!cid) return;
    const target =
      parentId !== undefined ? parentId : createParentFolderId();
    const name = await dialogs.prompt({
      title: "New folder",
      label: "Folder name",
      defaultValue: "New Folder",
      confirmLabel: "Create",
    });
    if (!name) return;
    if (cid !== collectionId) setCollectionId(cid);
    const folder = await invoke<Folder>("create_folder", {
      collectionId: cid,
      parentId: target,
      name,
    });
    if (target) {
      setExpandedFolders((e) => ({ ...e, [target]: true }));
    }
    setExpandedFolders((e) => ({ ...e, [folder.id]: true }));
    setTreeAnchor({ kind: "folder", id: folder.id });
    await refreshTree(cid);
  }

  async function refreshExplorer() {
    if (!workspaceId) return;
    const cols = await invoke<Collection[]>("list_collections", { workspaceId });
    setCollections(cols);
    if (collectionId) await refreshTree(collectionId);
  }

  function collapseAllFolders() {
    const next: Record<string, boolean> = {};
    for (const f of folders) next[f.id] = false;
    setExpandedFolders(next);
    if (collectionId) {
      setExpandedCollections((prev) => ({ ...prev, [collectionId]: false }));
    }
  }

  function expandAllFolders() {
    const next: Record<string, boolean> = {};
    for (const f of folders) next[f.id] = true;
    setExpandedFolders(next);
    if (collectionId) {
      setExpandedCollections((prev) => ({ ...prev, [collectionId]: true }));
    }
  }

  async function removeFolder(id: string) {
    const ok = await dialogs.confirm({
      title: "Delete folder?",
      message: "Contents move up one level. This cannot be undone.",
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    await invoke("delete_folder", { id });
    setTreeMenu(null);
    if (treeAnchor?.kind === "folder" && treeAnchor.id === id) {
      setTreeAnchor(null);
    }
    await refreshTree(collectionId);
  }

  function startRename(
    kind: "folder" | "request" | "collection",
    id: string,
    name: string,
  ) {
    setTreeMenu(null);
    setRenaming({ kind, id });
    setRenameDraft(name);
  }

  async function commitRename() {
    if (!renaming) {
      setRenaming(null);
      return;
    }
    const name = renameDraft.trim();
    const { kind, id } = renaming;
    setRenaming(null);
    if (!name) return;
    try {
      if (kind === "collection") {
        const c = collections.find((x) => x.id === id);
        if (!c || c.name === name) return;
        await invoke<Collection>("rename_collection", { id, name });
        await refreshCollections();
        return;
      }
      if (!collectionId) return;
      if (kind === "folder") {
        const f = folders.find((x) => x.id === id);
        if (!f || f.name === name) return;
        await invoke<Folder>("rename_folder", { id, name });
      } else {
        const r = requests.find((x) => x.id === id);
        if (!r || r.name === name) return;
        const saved = await invoke<HttpRequest>("upsert_request", {
          request: { ...r, name },
        });
        if (draft?.id === id) setDraft({ ...draft, name: saved.name });
        setTabCache((c) => {
          const cur = c[id];
          if (!cur) return c;
          return { ...c, [id]: { ...cur, draft: { ...cur.draft, name: saved.name } } };
        });
        setSavedById((s) => {
          const prev = s[id];
          if (!prev) return s;
          return { ...s, [id]: { ...prev, name: saved.name } };
        });
      }
      await refreshTree(collectionId);
    } catch (e) {
      setError(String(e));
    }
  }

  async function removeCollection(id: string) {
    const c = collections.find((x) => x.id === id);
    const ok = await dialogs.confirm({
      title: "Delete collection?",
      message: `Delete “${c?.name || "Collection"}” and all of its folders and requests? This cannot be undone.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    await invoke("delete_collection", { id });
    setTreeMenu(null);
    if (treeAnchor?.kind === "collection" && treeAnchor.id === id) {
      setTreeAnchor(null);
    }
    if (collectionId === id) {
      setCollectionId("");
      setRequests([]);
      setFolders([]);
      setDraft(null);
      setSelectedId(null);
      setOpenTabs((tabs) => tabs.filter((t) => t === SETTINGS_ID));
    }
    await refreshCollections();
  }

  async function removeRequest(id: string) {
    const r = requests.find((x) => x.id === id);
    const ok = await dialogs.confirm({
      title: "Delete request?",
      message: `Delete “${r?.name || "Untitled"}”? This cannot be undone.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    await invoke("delete_request", { id });
    setTreeMenu(null);
    closeTab(id, false);
    await refreshTree(collectionId);
  }

  async function duplicateRequest(r: HttpRequest) {
    setTreeMenu(null);
    const saved = await invoke<HttpRequest>("upsert_request", {
      request: {
        ...r,
        id: crypto.randomUUID(),
        name: `${r.name || "Untitled"} Copy`,
        sortOrder: 0,
      },
    });
    await refreshRequests(collectionId, saved.id);
  }

  async function dropOnTree(
    drag: { kind: TreeKind; id: string },
    target: { kind: TreeKind; id: string; parentId: string | null },
    intoFolder: boolean,
  ) {
    if (!collectionId || drag.id === target.id) return;
    let newParent: string | null;
    let ordered: { kind: TreeKind; id: string }[];
    if (intoFolder && target.kind === "folder") {
      newParent = target.id;
      ordered = siblingsOf(newParent, folders, requests)
        .filter((s) => s.id !== drag.id)
        .map((s) => ({ kind: s.kind, id: s.id }));
      ordered.push({ kind: drag.kind, id: drag.id });
      setExpandedFolders((e) => ({ ...e, [target.id]: true }));
    } else {
      newParent = target.parentId;
      ordered = siblingsOf(newParent, folders, requests)
        .filter((s) => s.id !== drag.id)
        .map((s) => ({ kind: s.kind, id: s.id }));
      const idx = ordered.findIndex((s) => s.id === target.id);
      ordered.splice(idx >= 0 ? idx : ordered.length, 0, {
        kind: drag.kind,
        id: drag.id,
      });
    }
    try {
      await invoke("reorder_siblings", {
        collectionId,
        parentId: newParent,
        ordered,
      });
      const list = await refreshTree(collectionId);
      if (drag.kind === "request" && drag.id === selectedId) {
        const r = list.find((x) => x.id === drag.id);
        if (r) setDraft((d) => (d && d.id === r.id ? { ...d, folderId: r.folderId } : d));
      }
    } catch (e) {
      setError(String(e));
    }
  }

  async function dropOnRoot(drag: { kind: TreeKind; id: string }) {
    if (!collectionId) return;
    const ordered = siblingsOf(null, folders, requests)
      .filter((s) => s.id !== drag.id)
      .map((s) => ({ kind: s.kind, id: s.id }));
    ordered.push({ kind: drag.kind, id: drag.id });
    try {
      await invoke("reorder_siblings", {
        collectionId,
        parentId: null,
        ordered,
      });
      const list = await refreshTree(collectionId);
      if (drag.kind === "request" && drag.id === selectedId) {
        const r = list.find((x) => x.id === drag.id);
        if (r) setDraft((d) => (d && d.id === r.id ? { ...d, folderId: r.folderId } : d));
      }
    } catch (e) {
      setError(String(e));
    }
  }

  async function newCollection() {
    if (!workspaceId) return;
    const name = await dialogs.prompt({
      title: "New collection",
      label: "Collection name",
      defaultValue: "Collection",
      confirmLabel: "Create",
    });
    if (!name) return;
    const col = await invoke<Collection>("create_collection", {
      name,
      workspaceId,
    });
    await refreshCollections();
    setCollectionId(col.id);
  }

  async function newWorkspace() {
    const name = await dialogs.prompt({
      title: "New workspace",
      label: "Workspace name",
      defaultValue: "Workspace",
      confirmLabel: "Create",
    });
    if (!name) return;
    if (workspaceId) {
      saveWorkspaceSession(workspaceId, sessionRef.current);
    }
    const ws = await invoke<Workspace>("create_workspace", {
      name,
    });
    await refreshWorkspaces();
    setWorkspaceId(ws.id);
    saveWorkspaceId(ws.id);
    applyWorkspaceSession(emptySession(layoutDock));
  }

  function selectWorkspace(id: string) {
    if (id === workspaceId) return;
    if (workspaceId) {
      saveWorkspaceSession(workspaceId, sessionRef.current);
    }
    setWorkspaceId(id);
    saveWorkspaceId(id);
    applyWorkspaceSession(loadWorkspaceSession(id) ?? emptySession(layoutDock));
  }

  async function renameWorkspace(ws: Workspace) {
    const name = await dialogs.prompt({
      title: "Rename workspace",
      label: "Workspace name",
      defaultValue: ws.name,
      confirmLabel: "Rename",
    });
    if (!name || name.trim() === ws.name) return;
    try {
      await invoke<Workspace>("rename_workspace", {
        id: ws.id,
        name: name.trim(),
      });
      await refreshWorkspaces();
    } catch (e) {
      setError(String(e));
    }
  }

  async function removeWorkspace(ws: Workspace) {
    if (workspaces.length <= 1) return;
    const ok = await dialogs.confirm({
      title: "Delete workspace?",
      message: `Delete “${ws.name}” and all of its collections, folders, requests, environments, and history? This cannot be undone.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    const remaining = workspaces.filter((w) => w.id !== ws.id);
    const next = remaining[0];
    if (!next) return;
    try {
      await invoke("delete_workspace", { id: ws.id });
      deleteWorkspaceSession(ws.id);
      await refreshWorkspaces();
      if (ws.id === workspaceId) {
        setWorkspaceId(next.id);
        saveWorkspaceId(next.id);
        const saved = loadWorkspaceSession(next.id) ?? emptySession(layoutDock);
        const tabs = saved.openTabs.includes(SETTINGS_ID)
          ? saved.openTabs
          : [...saved.openTabs, SETTINGS_ID];
        applyWorkspaceSession({
          ...saved,
          openTabs: tabs,
          selectedId: SETTINGS_ID,
          settingsSection: "general",
          envViewId: null,
        });
      } else {
        setSettingsSection("general");
      }
    } catch (e) {
      setError(String(e));
    }
  }

  function switchWorkspaceFromSettings(id: string) {
    if (id === workspaceId) return;
    if (workspaceId) {
      saveWorkspaceSession(workspaceId, sessionRef.current);
    }
    setWorkspaceId(id);
    saveWorkspaceId(id);
    const saved = loadWorkspaceSession(id) ?? emptySession(layoutDock);
    const tabs = saved.openTabs.includes(SETTINGS_ID)
      ? saved.openTabs
      : [...saved.openTabs, SETTINGS_ID];
    applyWorkspaceSession({
      ...saved,
      openTabs: tabs,
      selectedId: SETTINGS_ID,
      settingsSection: wsSettingsId(id),
      envViewId: null,
    });
  }

  function openImportModal() {
    setImportOpen(true);
    setImportMode("file");
    setImportText("");
    setImportFileName(null);
    setImportError(null);
    setImportBusy(false);
    setImportDragOver(false);
  }

  function closeImportModal() {
    if (importBusy) return;
    setImportOpen(false);
    setImportError(null);
    setImportDragOver(false);
  }

  async function takeImportFile(file: File) {
    const max = 100 * 1024 * 1024;
    if (file.size > max) {
      setImportError("File is larger than 100 MB.");
      return;
    }
    const name = file.name.toLowerCase();
    if (!/\.(json|ya?ml)$/.test(name) && file.type && !/json|ya?ml|text/.test(file.type)) {
      setImportError("Use a .json, .yaml, or .yml OpenAPI file.");
      return;
    }
    try {
      const text = await file.text();
      setImportText(text);
      setImportFileName(file.name);
      setImportMode("file");
      setImportError(null);
    } catch (e) {
      setImportError(String(e));
    }
  }

  async function importOpenApiSpec() {
    if (!workspaceId) return;
    const spec = importText.trim();
    if (!spec) {
      setImportError("Drop a file, browse, or paste an OpenAPI spec.");
      return;
    }
    setImportBusy(true);
    setImportError(null);
    setError(null);
    try {
      const result = await invoke<{
        collection: Collection;
        requestCount: number;
        baseUrl: string | null;
      }>("import_openapi", { spec, workspaceId });
      await refreshCollections();
      await refreshEnvs();
      setCollectionId(result.collection.id);
      setRail("collections");
      setImportOpen(false);
    } catch (e) {
      setImportError(String(e));
    } finally {
      setImportBusy(false);
    }
  }

  async function exportOpenApi(targetId?: string) {
    const cid = targetId ?? collectionId;
    if (!cid) return;
    setError(null);
    try {
      const name =
        collections.find((c) => c.id === cid)?.name ||
        collection?.name ||
        "collection";
      const path = await invoke<string>("export_openapi", {
        collectionId: cid,
        fileName: name,
      });
      setExportToast({ path });
    } catch (e) {
      setError(String(e));
    }
  }

  type RunSequenceResult = {
    steps: {
      name: string;
      ok: boolean;
      status?: number | null;
      error?: string | null;
      extracted: Record<string, string>;
    }[];
    extracted: Record<string, string>;
    stoppedEarly: boolean;
  };

  async function runTreeSequence(kind: "folder" | "collection", id: string) {
    if (runBusy) return;
    setRunBusy(true);
    setError(null);
    setRunToast(kind === "folder" ? "Running folder…" : "Running collection…");
    try {
      const result = await invoke<RunSequenceResult>(
        kind === "folder" ? "run_folder" : "run_collection",
        kind === "folder"
          ? { folderId: id, environmentId: null }
          : { collectionId: id, environmentId: null },
      );
      const ok = result.steps.filter((s) => s.ok).length;
      const failed = result.steps.filter((s) => !s.ok).map((s) => s.name);
      const extractedKeys = Object.keys(result.extracted);
      const bits = [
        `${ok}/${result.steps.length} ok`,
        failed.length ? `failed: ${failed.join(", ")}` : null,
        result.stoppedEarly ? "stopped early" : null,
        extractedKeys.length
          ? `extracted ${extractedKeys.join(", ")}`
          : null,
      ].filter(Boolean);
      setRunToast(
        result.steps.length === 0
          ? "Nothing to run (empty folder)"
          : bits.join(" · "),
      );
      await refreshEnvs();
    } catch (e) {
      setRunToast(null);
      setError(String(e));
    } finally {
      setRunBusy(false);
    }
  }

  async function onEnvChange(id: string) {
    await invoke("set_active_environment", { id });
    await refreshEnvs();
  }

  function applyDock(next: LayoutDock) {
    setLayoutDock(next);
    setResponseHidden(false);
    saveLayoutDock(next);
  }

  function applyDevMode(on: boolean) {
    setDevMode(on);
    saveDevMode(on);
  }

  function applyAutoSave(on: boolean) {
    setAutoSave(on);
    saveAutoSave(on);
  }

  function applyAutoSaveDelayMs(ms: number) {
    const next = clampAutoSaveDelay(ms);
    setAutoSaveDelayMs(next);
    saveAutoSaveDelayMs(next);
  }

  async function saveEnvVar(name: string, value: string) {
    if (!activeEnv) return;
    const pairs = [
      ...(envDrafts[activeEnv.id] ?? parseVars(activeEnv.varsJson)),
    ];
    const i = pairs.findIndex((p) => p.key.trim() === name);
    if (i >= 0) pairs[i] = { ...pairs[i], key: name, value, enabled: true };
    else {
      // Replace trailing empty row if present
      const last = pairs[pairs.length - 1];
      if (last && !last.key.trim()) {
        pairs[pairs.length - 1] = { key: name, value, enabled: true };
      } else {
        pairs.push({ key: name, value, enabled: true });
      }
    }
    setEnvDrafts((d) => ({ ...d, [activeEnv.id]: pairs }));
    await invoke("upsert_environment", {
      environment: { ...activeEnv, varsJson: varsToJson(pairs) },
    });
    await refreshEnvs();
  }

  const envHover: EnvVarHoverProps = {
    env: activeEnv ? { id: activeEnv.id, name: activeEnv.name } : null,
    envPairs: activeEnv
      ? (envDrafts[activeEnv.id] ?? parseVars(activeEnv.varsJson))
      : [],
    globalPairs: globalEnv
      ? (envDrafts[globalEnv.id] ?? parseVars(globalEnv.varsJson))
      : [],
    onSaveVar: saveEnvVar,
    onOpenEnv: openEnvView,
  };

  async function saveEnv(env: Environment) {
    const pairs = envDrafts[env.id] ?? parseVars(env.varsJson);
    await invoke("upsert_environment", {
      environment: { ...env, varsJson: varsToJson(pairs) },
    });
    await refreshEnvs();
  }

  async function renameEnv(env: Environment) {
    const name = await dialogs.prompt({
      title: "Rename environment",
      label: "Name",
      defaultValue: env.name,
      confirmLabel: "Rename",
    });
    if (!name || name === env.name) return;
    await invoke("upsert_environment", {
      environment: { ...env, name },
    });
    setTreeMenu(null);
    await refreshEnvs();
  }

  async function duplicateEnv(env: Environment) {
    setTreeMenu(null);
    const name = uniqueEnvName(
      `${env.name} Copy`,
      envs.map((e) => e.name),
    );
    const pairs = envDrafts[env.id] ?? parseVars(env.varsJson);
    const copy: Environment = {
      id: crypto.randomUUID(),
      name,
      workspaceId,
      isGlobal: false,
      isActive: false,
      varsJson: varsToJson(pairs),
    };
    await invoke("upsert_environment", { environment: copy });
    await refreshEnvs();
    openEnvView(copy.id);
  }

  async function deleteEnv(env: Environment) {
    if (env.isGlobal) return;
    const ok = await dialogs.confirm({
      title: "Delete environment?",
      message: `Delete “${env.name}” and all of its variables? This cannot be undone.`,
      confirmLabel: "Delete",
      danger: true,
    });
    if (!ok) return;
    setTreeMenu(null);
    await invoke("delete_environment", { id: env.id });
    setEnvDrafts((d) => {
      const { [env.id]: _, ...rest } = d;
      return rest;
    });
    if (envViewId === env.id) setEnvViewId(null);
    await refreshEnvs();
  }

  function openEnvSync(targetId: string, sourceId?: string) {
    setTreeMenu(null);
    const others = envs.filter((e) => e.id !== targetId);
    const src =
      (sourceId && others.find((e) => e.id === sourceId)?.id) ||
      others[0]?.id ||
      "";
    if (!src) {
      setError("Need another environment to sync from.");
      return;
    }
    const source = envs.find((e) => e.id === src)!;
    const target = envs.find((e) => e.id === targetId)!;
    const srcPairs = envDrafts[source.id] ?? parseVars(source.varsJson);
    const tgtPairs = envDrafts[target.id] ?? parseVars(target.varsJson);
    const tgtKeys = new Set(
      tgtPairs.map((p) => p.key.trim()).filter(Boolean),
    );
    const keys = sourceKeys(srcPairs);
    // Default: pick keys missing on the target (the usual “Local has it, Prod doesn’t” case).
    const selected = keys.filter((k) => !tgtKeys.has(k));
    setEnvSync({
      sourceId: src,
      targetId,
      selected: selected.length > 0 ? selected : [...keys],
    });
  }

  async function applyEnvSync() {
    if (!envSync || envSync.selected.length === 0) return;
    const source = envs.find((e) => e.id === envSync.sourceId);
    const target = envs.find((e) => e.id === envSync.targetId);
    if (!source || !target) return;
    const srcPairs = envDrafts[source.id] ?? parseVars(source.varsJson);
    const tgtPairs = envDrafts[target.id] ?? parseVars(target.varsJson);
    const next = syncSelectedVars(tgtPairs, srcPairs, envSync.selected);
    setEnvDrafts((d) => ({ ...d, [target.id]: next }));
    await invoke("upsert_environment", {
      environment: { ...target, varsJson: varsToJson(next) },
    });
    setEnvSync(null);
    await refreshEnvs();
    openEnvView(target.id);
  }

  async function clearEnvVars(env: Environment) {
    const ok = await dialogs.confirm({
      title: "Delete all variables?",
      message: `Remove every variable in “${env.name}”?`,
      confirmLabel: "Delete all",
      danger: true,
    });
    if (!ok) return;
    setEnvDrafts((d) => ({
      ...d,
      [env.id]: [{ key: "", value: "", enabled: true }],
    }));
    await invoke("upsert_environment", {
      environment: { ...env, varsJson: "{}" },
    });
    await refreshEnvs();
  }

  async function newEnvironment() {
    if (!workspaceId) return;
    const name = await dialogs.prompt({
      title: "New environment",
      label: "Environment name",
      defaultValue: "Staging",
      confirmLabel: "Create",
    });
    if (!name) return;
    const env: Environment = {
      id: crypto.randomUUID(),
      name,
      workspaceId,
      isGlobal: false,
      isActive: true,
      varsJson: "{}",
    };
    await invoke("upsert_environment", { environment: env });
    await refreshEnvs();
    openEnvView(env.id);
  }

  const shortcutHandlerRef = useRef<(e: KeyboardEvent) => void>(() => {});
  shortcutHandlerRef.current = (e: KeyboardEvent) => {
    const action = matchShortcut(e);
    if (!action) return;
    // Tab moves focus unless we cancel in capture before the browser acts.
    e.preventDefault();
    e.stopPropagation();
    switch (action) {
      case "send":
        void send();
        break;
      case "save":
        void save();
        break;
      case "focusUrl":
        urlRef.current?.focus();
        urlRef.current?.select();
        break;
      case "newRequest":
        void newRequest();
        break;
      case "search":
        setRail("collections");
        globalSearchRef.current?.focus();
        globalSearchRef.current?.select();
        break;
      case "searchTabs":
        openTabSearch();
        break;
      case "toggleResponse":
        setResponseHidden((h) => !h);
        break;
      case "dockBottom":
        applyDock("bottom");
        break;
      case "dockRight":
        applyDock("right");
        break;
      case "cycleEnv": {
        const next = nextInCycle(
          activeEnvs.map((env) => env.id),
          activeEnv?.id,
        );
        if (next && next !== activeEnv?.id) void onEnvChange(next);
        break;
      }
      case "cycleTab":
      case "cycleTabPrev": {
        const next = nextInCycle(
          openTabs,
          selectedId,
          action === "cycleTabPrev" ? -1 : 1,
        );
        if (next) switchTab(next);
        break;
      }
      case "closeTab": {
        const id = activeStripId();
        if (id) closeTab(id);
        break;
      }
      case "closeAllTabs":
        void confirmCloseAll();
        break;
      case "reopenTab":
        reopenClosedTab();
        break;
    }
  };

  function clearConflict(id: string) {
    setConflicts((c) => {
      if (!c[id]) return c;
      const next = { ...c };
      delete next[id];
      return next;
    });
  }

  /** Replace a tab's editor state with the stored row (drops any cached edits). */
  function reloadTab(fresh: HttpRequest) {
    setTabCache((c) => {
      const next = { ...c };
      delete next[fresh.id];
      return next;
    });
    if (fresh.id === selectedId) applyRequest(fresh);
    else setSavedById((s) => ({ ...s, [fresh.id]: snapFromRequest(fresh).snap }));
    clearConflict(fresh.id);
  }

  async function reloadFromDb(id: string) {
    reloadTab(await invoke<HttpRequest>("get_request", { id }));
  }

  // MCP writes go through the in-process bridge, which emits `bridge-changed`.
  const bridgeChangedRef = useRef<(p: { method: string; path: string }) => Promise<void>>(
    async () => {},
  );
  bridgeChangedRef.current = async ({ method, path }) => {
    if (path === "/v1/parent-auth") setParentAuthRev((n) => n + 1);
    if (path.startsWith("/v1/examples") && selectedId && !isSpecialTab(selectedId)) {
      void refreshRequestHistory(selectedId);
    }
    await Promise.all([
      refreshWorkspaces(),
      refreshCollections(),
      refreshEnvs(),
      collectionId ? refreshTree(collectionId) : null,
    ]);
    const ids = new Set(
      [...openTabs, ...Object.keys(tabCache)].filter((id) => !isSpecialTab(id)),
    );
    for (const id of ids) {
      if (method.toLowerCase() === "delete" && path === `/v1/requests/${id}`) {
        if (openTabs.includes(id)) closeTab(id, false);
        else dropTabState([id]);
        continue;
      }
      const fresh = await invoke<HttpRequest>("get_request", { id }).catch(() => null);
      if (!fresh || !snapDirty(savedById[id], snapFromRequest(fresh).snap)) continue;
      if (tabDirty(id)) setConflicts((c) => ({ ...c, [id]: true }));
      else reloadTab(fresh);
    }
  };

  useEffect(() => {
    const off = listen<{ method: string; path: string }>("bridge-changed", (e) => {
      bridgeChangedRef.current(e.payload).catch((err) => setError(String(err)));
    });
    return () => {
      void off.then((f) => f());
    };
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      shortcutHandlerRef.current(e);
    }
    // Capture + stable listener (not re-bound every render) so Tab chords aren't missed.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // ponytail: webview-level guard only — blocks the right-click menu and inspector
  // keys. Upgrade = build release without Tauri's `devtools` feature so the
  // inspector isn't compiled in at all.
  useEffect(() => {
    if (devMode) return;
    function onContextMenu(e: MouseEvent) {
      e.preventDefault();
    }
    function onKey(e: KeyboardEvent) {
      if (!isInspectKey(e)) return;
      e.preventDefault();
      e.stopPropagation();
    }
    window.addEventListener("contextmenu", onContextMenu, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("contextmenu", onContextMenu, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [devMode]);

  useEffect(() => {
    if (!newReqMenuOpen) return;
    function onDoc(e: MouseEvent) {
      if (
        newReqMenuRef.current &&
        !newReqMenuRef.current.contains(e.target as Node)
      ) {
        setNewReqMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [newReqMenuOpen]);

  useEffect(() => {
    if (!treeMenu) return;
    function onDoc(e: MouseEvent) {
      const el = e.target as HTMLElement | null;
      if (el?.closest?.(".tree-item-actions")) return;
      if (el?.closest?.(".tree-row-menu-fixed")) return;
      setTreeMenu(null);
    }
    function onScroll() {
      setTreeMenu(null);
    }
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [treeMenu]);

  useEffect(() => {
    if (!tabMenu) return;
    function onDoc(e: MouseEvent) {
      const el = e.target as HTMLElement | null;
      if (el?.closest?.(".tab-ctx-menu")) return;
      setTabMenu(null);
    }
    function onScroll() {
      setTabMenu(null);
    }
    document.addEventListener("mousedown", onDoc);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [tabMenu]);

  useEffect(() => {
    if (!renaming) return;
    const t = window.setTimeout(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(t);
  }, [renaming]);

  const responseSize = result
    ? formatBytes(result.sizeBytes ?? new TextEncoder().encode(result.body).length)
    : null;

  function openTreeMenu(
    target: "folder" | "request" | "collection",
    id: string,
    kind: "add" | "more",
    btn: HTMLElement,
  ) {
    setTreeAnchor({ kind: target, id });
    setTreeMenu((m) => {
      if (m?.target === target && m?.id === id && m.kind === kind) return null;
      const r = btn.getBoundingClientRect();
      const width = 188;
      const height =
        kind === "add" ? 128 : target === "collection" ? 200 : 120;
      const gap = 4;
      let left = r.right + gap;
      if (left + width > window.innerWidth - 8) {
        left = Math.max(8, r.left - width - gap);
      }
      let top = r.top;
      if (top + height > window.innerHeight - 8) {
        top = Math.max(8, window.innerHeight - height - 8);
      }
      return { target, id, kind, top, left };
    });
  }

  function renderTreeLevel(parentId: string | null): ReactNode {
    const items = siblingsOf(parentId, folders, requests).filter((item) => {
      if (!treeVis) return true;
      return item.kind === "folder"
        ? treeVis.folders.has(item.id)
        : treeVis.requests.has(item.id);
    });
    return items.map((item) => {
      if (item.kind === "folder") {
        const open = treeVis ? true : expandedFolders[item.id] !== false;
        const anchored =
          treeAnchor?.kind === "folder" && treeAnchor.id === item.id;
        return (
          <li key={`f-${item.id}`}>
            <div
              className={`tree-row folder-row ${anchored ? "anchored" : ""} ${
                treeMenu?.target === "folder" && treeMenu.id === item.id
                  ? "menu-open"
                  : ""
              } ${
                renaming?.kind === "folder" && renaming.id === item.id
                  ? "renaming"
                  : ""
              }`}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData(
                  "application/inpost-tree",
                  JSON.stringify({ kind: "folder", id: item.id }),
                );
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragOver={(e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = "move";
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                try {
                  const drag = JSON.parse(
                    e.dataTransfer.getData("application/inpost-tree"),
                  ) as { kind: TreeKind; id: string };
                  const into = !e.shiftKey;
                  void dropOnTree(
                    drag,
                    { kind: "folder", id: item.id, parentId },
                    into,
                  );
                } catch {
                  /* ignore */
                }
              }}
            >
              <button
                type="button"
                className="tree-twist"
                onClick={() =>
                  setExpandedFolders((prev) => ({
                    ...prev,
                    [item.id]: !open,
                  }))
                }
                aria-label={open ? "Collapse" : "Expand"}
              >
                {open ? <ChevronDown {...Ism} /> : <ChevronRight {...Ism} />}
              </button>
              <span className="tree-folder-icon" aria-hidden>
                <Folder {...Ifill} />
              </span>
              {renaming?.kind === "folder" && renaming.id === item.id ? (
                <input
                  ref={renameInputRef}
                  className="tree-rename-input"
                  value={renameDraft}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  onBlur={() => void commitRename()}
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void commitRename();
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setRenaming(null);
                    }
                  }}
                />
              ) : (
                <button
                  type="button"
                  className="tree-folder-btn"
                  onClick={() => {
                    setTreeAnchor({ kind: "folder", id: item.id });
                    setExpandedFolders((prev) => ({
                      ...prev,
                      [item.id]: true,
                    }));
                  }}
                >
                  <span className="tree-name folder-name">{item.name}</span>
                </button>
              )}
              <div
                className={`tree-item-actions ${
                  treeMenu?.target === "folder" && treeMenu.id === item.id
                    ? "open"
                    : ""
                }`}
              >
                <button
                  type="button"
                  className="tree-action"
                  data-tip="Add"
                  onClick={(e) => {
                    e.stopPropagation();
                    openTreeMenu("folder", item.id, "add", e.currentTarget);
                  }}
                >
                  <Plus {...Ism} />
                </button>
                <button
                  type="button"
                  className="tree-action"
                  data-tip="More actions"
                  onClick={(e) => {
                    e.stopPropagation();
                    openTreeMenu("folder", item.id, "more", e.currentTarget);
                  }}
                >
                  <MoreHorizontal {...Ism} />
                </button>
              </div>
            </div>
            {open && (
              <ul className="tree nested">{renderTreeLevel(item.id)}</ul>
            )}
          </li>
        );
      }
      const req = requests.find((r) => r.id === item.id);
      if (!req) return null;
      const reqMenuOpen =
        treeMenu?.target === "request" && treeMenu.id === req.id;
      const reqRenaming =
        renaming?.kind === "request" && renaming.id === req.id;
      return (
        <li key={`r-${item.id}`}>
          <div
            className={`tree-row request-row ${
              req.id === selectedId ? "active" : ""
            } ${reqMenuOpen ? "menu-open" : ""} ${
              reqRenaming ? "renaming" : ""
            }`}
            draggable={!reqRenaming}
            onDragStart={(e) => {
              e.dataTransfer.setData(
                "application/inpost-tree",
                JSON.stringify({ kind: "request", id: item.id }),
              );
              e.dataTransfer.effectAllowed = "move";
            }}
            onDragOver={(e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
            }}
            onDrop={(e) => {
              e.preventDefault();
              e.stopPropagation();
              try {
                const drag = JSON.parse(
                  e.dataTransfer.getData("application/inpost-tree"),
                ) as { kind: TreeKind; id: string };
                void dropOnTree(
                  drag,
                  { kind: "request", id: item.id, parentId },
                  false,
                );
              } catch {
                /* ignore */
              }
            }}
          >
            <span className={methodClass(req.method)}>
              {methodLabel(req.method)}
            </span>
            {reqRenaming ? (
              <input
                ref={renameInputRef}
                className="tree-rename-input"
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onBlur={() => void commitRename()}
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void commitRename();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setRenaming(null);
                  }
                }}
              />
            ) : (
              <button
                type="button"
                className="tree-req-main"
                onClick={() => {
                  setTreeAnchor({ kind: "request", id: req.id });
                  openRequest(req);
                }}
              >
                <span className="tree-name">{req.name}</span>
              </button>
            )}
            <div
              className={`tree-item-actions ${reqMenuOpen ? "open" : ""}`}
            >
              <button
                type="button"
                className="tree-action"
                data-tip="More actions"
                onClick={(e) => {
                  e.stopPropagation();
                  openTreeMenu("request", req.id, "more", e.currentTarget);
                }}
              >
                <MoreHorizontal {...Ism} />
              </button>
            </div>
          </div>
        </li>
      );
    });
  }

  const crumbPath =
    draft != null
      ? [collection?.name, ...folderPath(draft.folderId, folders)].filter(
          (p): p is string => Boolean(p),
        )
      : [];

  function startCrumbEdit() {
    if (!draft) return;
    setCrumbDraft(draft.name);
    setCrumbEditing(true);
  }

  function commitCrumbEdit() {
    if (!draft) return;
    const name = crumbDraft.trim() || "Untitled";
    if (name !== draft.name) setDraft({ ...draft, name });
    setCrumbEditing(false);
  }

  return (
    <div className="app">
      <TitleBar
        workspaces={workspaces}
        workspaceId={workspaceId}
        onSelect={selectWorkspace}
        onCreate={() => void newWorkspace()}
        search={search}
        onSearch={setSearch}
        searchInputRef={globalSearchRef}
        searchIndex={searchIndex}
        searchLoading={searchLoading}
        onSearchOpen={(item) => void onSearchOpen(item)}
        onFocusSearch={() => void refreshSearchIndex()}
        onOpenSettings={openSettings}
        onOpenWorkspaceSettings={openWorkspaceSettings}
      />
      <div
        className="shell"
        ref={shellRef}
        style={
          {
            "--sidebar-w": `${sidebarWidth}px`,
          } as CSSProperties
        }
      >
        <nav className="rail" aria-label="Primary">
          <button
            type="button"
            className={rail === "collections" ? "active" : ""}
            data-tip="Collections"
            data-tip-side="right"
            aria-label="Collections"
            onClick={() => setRail("collections")}
          >
            <span className="rail-icon">
              <Library {...Imd} />
            </span>
          </button>
          <button
            type="button"
            className={rail === "environments" ? "active" : ""}
            data-tip="Environments"
            data-tip-side="right"
            aria-label="Environments"
            onClick={() => setRail("environments")}
          >
            <span className="rail-icon">
              <Braces {...Imd} />
            </span>
          </button>
          <button
            type="button"
            className={rail === "history" ? "active" : ""}
            data-tip="History"
            data-tip-side="right"
            aria-label="History"
            onClick={() => {
              setRail("history");
              void refreshWorkspaceHistory();
              void refreshSearchIndex();
            }}
          >
            <span className="rail-icon">
              <History {...Imd} />
            </span>
          </button>
        </nav>

        <aside className="sidebar">
          {rail === "collections" && (
            <>
              <div className="sidebar-toolbar">
                <div className="sidebar-toolbar-main">
                  <div className="explorer-new-wrap" ref={newReqMenuRef}>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setNewReqMenuOpen((o) => !o)}
                    >
                      <Plus {...Ism} /> New
                    </Button>
                    {newReqMenuOpen && (
                      <div className="explorer-menu explorer-menu-wide" role="menu">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => void newRequest({ kind: "http" })}
                          disabled={!collectionId}
                        >
                          <span className="explorer-menu-badge http">HTTP</span>
                          HTTP request
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => void newRequest({ kind: "websocket" })}
                          disabled={!collectionId}
                        >
                          <span className="explorer-menu-badge ws">WS</span>
                          WebSocket
                        </button>
                        <div className="explorer-menu-sep" />
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setNewReqMenuOpen(false);
                            void newCollection();
                          }}
                        >
                          <span className="explorer-menu-ico" aria-hidden>
                            <Layers {...Ifill} />
                          </span>
                          Collection
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setNewReqMenuOpen(false);
                            void newEnvironment();
                          }}
                        >
                          <span className="explorer-menu-ico" aria-hidden>
                            <Braces {...I} />
                          </span>
                          Environment
                        </button>
                        <div className="explorer-menu-sep" />
                        <button
                          type="button"
                          role="menuitem"
                          disabled={!collectionId}
                          onClick={() => {
                            setNewReqMenuOpen(false);
                            void exportOpenApi();
                          }}
                        >
                          <span className="explorer-menu-ico" aria-hidden>
                            <FileUp {...I} />
                          </span>
                          Export OpenAPI
                        </button>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    className="ui-btn ui-btn-secondary ui-btn-sm"
                    data-tip="Import OpenAPI"
                    disabled={!workspaceId}
                    onClick={openImportModal}
                  >
                    Import
                  </button>
                </div>
                <div className="explorer-actions">
                  <button
                    type="button"
                    className="explorer-icon-btn"
                    data-tip="New Folder…"
                    disabled={!collectionId}
                    onClick={() => void newFolder()}
                  >
                    <FolderPlus {...Imd} />
                  </button>
                  <button
                    type="button"
                    className="explorer-icon-btn"
                    data-tip="Refresh Explorer"
                    disabled={!workspaceId}
                    onClick={() => void refreshExplorer()}
                  >
                    <RefreshCw {...Imd} />
                  </button>
                </div>
              </div>
              <div className="sidebar-search-row">
                <div className="sidebar-search-wrap">
                  <Search className="sidebar-search-ico" {...I} aria-hidden />
                  <input
                    className="sidebar-search"
                    type="search"
                    placeholder="Search"
                    value={treeSearch}
                    onChange={(e) => setTreeSearch(e.target.value)}
                    aria-label="Search collections"
                  />
                  {treeSearch && (
                    <button
                      type="button"
                      className="sidebar-search-clear"
                      data-tip="Clear search"
                      onClick={() => setTreeSearch("")}
                    >
                      <X {...Ism} />
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  className="explorer-icon-btn tree-toggle-btn"
                  data-tip={anyFolderExpanded ? "Collapse all" : "Expand all"}
                  aria-label={anyFolderExpanded ? "Collapse all" : "Expand all"}
                  disabled={!collectionId || folders.length === 0}
                  onClick={() =>
                    anyFolderExpanded ? collapseAllFolders() : expandAllFolders()
                  }
                >
                  {anyFolderExpanded ? (
                    <ChevronUp {...Imd} />
                  ) : (
                    <ChevronDown {...Imd} />
                  )}
                </button>
              </div>
              {collections.length === 0 ? (
                <div className="empty-side">
                  No collections yet.{" "}
                  <button
                    type="button"
                    className="text-action"
                    onClick={() => void newCollection()}
                  >
                    Create one
                  </button>
                </div>
              ) : (
                <>
                  {treeSearchQ &&
                    collections.every((col) => {
                      if (col.name.toLowerCase().includes(treeSearchQ))
                        return false;
                      if (
                        col.id === collectionId &&
                        treeVis &&
                        (treeVis.folders.size > 0 || treeVis.requests.size > 0)
                      ) {
                        return false;
                      }
                      return true;
                    }) && (
                      <div className="empty-side">No matches</div>
                    )}
                <ul className="tree collection-forest">
                  {collections
                    .filter((col) => {
                      if (!treeSearchQ) return true;
                      if (col.name.toLowerCase().includes(treeSearchQ))
                        return true;
                      if (
                        col.id === collectionId &&
                        treeVis &&
                        (treeVis.folders.size > 0 || treeVis.requests.size > 0)
                      ) {
                        return true;
                      }
                      return false;
                    })
                    .map((col) => {
                    const active = col.id === collectionId;
                    const colOpen =
                      treeSearchQ || expandedCollections[col.id] !== false;
                    const colMenuOpen =
                      treeMenu?.target === "collection" &&
                      treeMenu.id === col.id;
                    const colRenaming =
                      renaming?.kind === "collection" &&
                      renaming.id === col.id;
                    return (
                      <li key={col.id}>
                        <div
                          className={`tree-row collection-row ${
                            active ? "active" : ""
                          } ${colMenuOpen ? "menu-open" : ""} ${
                            colRenaming ? "renaming" : ""
                          }`}
                          onClick={() => {
                            if (colRenaming) return;
                            if (!active) {
                              setCollectionId(col.id);
                              setExpandedCollections((prev) => ({
                                ...prev,
                                [col.id]: true,
                              }));
                            }
                            setTreeAnchor({ kind: "collection", id: col.id });
                          }}
                          onDragOver={(e) => {
                            if (!active) return;
                            e.preventDefault();
                            e.dataTransfer.dropEffect = "move";
                          }}
                          onDrop={(e) => {
                            if (!active) return;
                            e.preventDefault();
                            try {
                              const drag = JSON.parse(
                                e.dataTransfer.getData("application/inpost-tree"),
                              ) as { kind: TreeKind; id: string };
                              void dropOnRoot(drag);
                            } catch {
                              /* ignore */
                            }
                          }}
                          data-tip={
                            active
                              ? "Drop here to move to collection root"
                              : "Switch to this collection"
                          }
                        >
                          <button
                            type="button"
                            className="tree-twist"
                            aria-label={
                              active && colOpen ? "Collapse" : "Expand"
                            }
                            onClick={(e) => {
                              e.stopPropagation();
                              if (!active) {
                                setCollectionId(col.id);
                                setExpandedCollections((prev) => ({
                                  ...prev,
                                  [col.id]: true,
                                }));
                                setTreeAnchor({
                                  kind: "collection",
                                  id: col.id,
                                });
                                return;
                              }
                              setExpandedCollections((prev) => ({
                                ...prev,
                                [col.id]: !colOpen,
                              }));
                            }}
                          >
                            {active && colOpen ? (
                              <ChevronDown {...Ism} />
                            ) : (
                              <ChevronRight {...Ism} />
                            )}
                          </button>
                          <span className="tree-folder-icon col-icon" aria-hidden>
                            <Layers {...Ifill} />
                          </span>
                          {colRenaming ? (
                            <input
                              ref={renameInputRef}
                              className="tree-rename-input"
                              value={renameDraft}
                              onChange={(e) => setRenameDraft(e.target.value)}
                              onBlur={() => void commitRename()}
                              onClick={(e) => e.stopPropagation()}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  void commitRename();
                                } else if (e.key === "Escape") {
                                  e.preventDefault();
                                  setRenaming(null);
                                }
                              }}
                            />
                          ) : (
                            <span className="tree-name folder-name collection-name">
                              {col.name}
                            </span>
                          )}
                          <div
                            className={`tree-item-actions ${
                              colMenuOpen ? "open" : ""
                            }`}
                          >
                            <button
                              type="button"
                              className="tree-action"
                              data-tip="Add"
                              onClick={(e) => {
                                e.stopPropagation();
                                openTreeMenu(
                                  "collection",
                                  col.id,
                                  "add",
                                  e.currentTarget,
                                );
                              }}
                            >
                              <Plus {...Ism} />
                            </button>
                            <button
                              type="button"
                              className="tree-action"
                              data-tip="More actions"
                              onClick={(e) => {
                                e.stopPropagation();
                                openTreeMenu(
                                  "collection",
                                  col.id,
                                  "more",
                                  e.currentTarget,
                                );
                              }}
                            >
                              <MoreHorizontal {...Ism} />
                            </button>
                          </div>
                        </div>
                        {active && colOpen && (
                          <ul className="tree nested">
                            {requests.length === 0 && folders.length === 0 ? (
                              <li className="empty-side nested-empty">
                                Empty — use + on the collection or New
                              </li>
                            ) : (
                              renderTreeLevel(null)
                            )}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
                </>
              )}
            </>
          )}

          {rail === "environments" && (
            <>
              <div className="sidebar-head">
                <span className="sidebar-head-title">Environments</span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void newEnvironment()}
                >
                  <Plus {...Ism} /> New
                </Button>
              </div>
              <div className="sidebar-banner">
                Secrets stay on this device. Only keys sync later.
              </div>
              <ul className="tree">
                {envs.map((e) => {
                  const n = countEnvVars(e, envDrafts);
                  const dirty = envIsDirty(e, envDrafts);
                  const active = !e.isGlobal && e.isActive;
                  return (
                  <li key={e.id}>
                    <button
                      type="button"
                      className={`tree-req env-row ${
                        envViewId === e.id ? "active" : ""
                      }`}
                      onClick={() => openEnvView(e.id)}
                      onContextMenu={(ev) => {
                        ev.preventDefault();
                        setTreeMenu({
                          target: "environment",
                          id: e.id,
                          kind: "more",
                          top: ev.clientY,
                          left: ev.clientX,
                        });
                      }}
                    >
                      <span
                        className={`env-active-slot${active ? " on" : ""}`}
                        aria-hidden={!active}
                        data-tip={active ? "Active" : undefined}
                      />
                      <span className="tree-name">
                        {e.name}
                        {e.isGlobal ? " · global" : ""}
                      </span>
                      <span className="env-row-trail">
                        <span
                          className={`env-dirty-slot${dirty ? " on" : ""}`}
                          data-tip={dirty ? "Unsaved changes" : undefined}
                          aria-label={dirty ? "Unsaved changes" : undefined}
                          aria-hidden={!dirty}
                        />
                        <span
                          className="env-var-count"
                          data-tip={`${n} variable${n === 1 ? "" : "s"}`}
                        >
                          {n}
                        </span>
                      </span>
                    </button>
                  </li>
                  );
                })}
              </ul>
            </>
          )}

          {rail === "history" && (
            <>
              <div className="sidebar-head">
                <span className="sidebar-head-title">History</span>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={history.length === 0}
                  onClick={() => void clearWorkspaceHistory()}
                >
                  <Trash2 {...Ism} /> Clean up
                </Button>
              </div>
              <ul className="tree history-list">
                {history.length === 0 && (
                  <li className="empty-side">No history yet — send a request</li>
                )}
                {groupHistory(history).map(([label, rows]) => (
                  <li key={label} className="history-group">
                    <div className="history-group-label">{label}</div>
                    <ul className="tree">
                      {rows.map((h) => (
                        <li
                          key={h.id}
                          className={`history-row ${
                            parseHistTab(selectedId) === h.id ? "active" : ""
                          }`}
                        >
                          <button
                            type="button"
                            className="history-entry"
                            onClick={() => openHistoryTab(h)}
                          >
                            <span className={methodClass(h.method)}>
                              {methodLabel(h.method)}
                            </span>
                            <span className="history-entry-main">
                              <span className="history-entry-line">
                                <span className="history-entry-title">
                                  {historyTitle(h, requestTitles)}
                                </span>
                                <span
                                  className={`hist-status ${
                                    h.error || (h.status ?? 0) >= 400 ? "bad" : "ok"
                                  }`}
                                >
                                  {h.error ? "ERR" : h.status}
                                </span>
                              </span>
                              <span className="history-entry-line">
                                <span className="history-entry-url truncate">
                                  {h.url}
                                </span>
                                <span className="history-entry-time">
                                  {formatHistoryTime(h.createdAt, label)}
                                </span>
                              </span>
                            </span>
                          </button>
                          <button
                            type="button"
                            className="history-copy-id"
                            data-tip={
                              copiedHistId === h.id
                                ? "Copied"
                                : "Copy ID for MCP get_history"
                            }
                            aria-label="Copy history ID"
                            onClick={(e) => {
                              e.stopPropagation();
                              void copyHistoryId(h.id);
                            }}
                          >
                            {copiedHistId === h.id ? (
                              "✓"
                            ) : (
                              <Copy {...Ism} />
                            )}
                          </button>
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </>
          )}
        </aside>

        <Sash
          axis="x"
          label="Resize sidebar"
          onDrag={(clientX) => {
            const shell = shellRef.current;
            if (!shell) return;
            const left = shell.getBoundingClientRect().left + 48;
            const w = clampSidebar(clientX - left);
            sidebarWidthRef.current = w;
            shell.style.setProperty("--sidebar-w", `${w}px`);
          }}
          onDragEnd={() => setSidebarWidth(sidebarWidthRef.current)}
        />

        <section className="workspace">
          <div className="opentabs">
            <div
              className="opentabs-scroll"
              ref={tabStripRef}
              onWheel={(e) => {
                // Plain vertical wheel scrolls the strip horizontally (browser tab bar UX).
                if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
                  e.currentTarget.scrollLeft += e.deltaY;
                }
              }}
            >
              {openTabs.map((id) => {
                if (id === SETTINGS_ID) {
                  return (
                    <div
                      key={id}
                      className={`opentab env-tab ${
                        !envViewId && selectedId === SETTINGS_ID ? "active" : ""
                      }${tabDrag?.id === SETTINGS_ID ? " dragging" : ""}`}
                      style={tabDragStyle(SETTINGS_ID)}
                      {...stripTabPointer(SETTINGS_ID)}
                      onClick={() => switchTab(SETTINGS_ID)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        openTabMenu(SETTINGS_ID, e);
                      }}
                      onMouseDown={(e) => {
                        if (e.button === 1) {
                          e.preventDefault();
                          closeTab(SETTINGS_ID);
                        }
                      }}
                    >
                      <span className="settings-tab-mark" aria-hidden>
                        <Settings {...Ism} />
                      </span>
                      <span className="opentab-name">Settings</span>
                      <button
                        type="button"
                        className="opentab-close"
                        aria-label="Close settings"
                        onClick={(e) => {
                          e.stopPropagation();
                          closeTab(SETTINGS_ID);
                        }}
                      >
                        <X {...Ism} />
                      </button>
                    </div>
                  );
                }
                const docColId = parseColdocTab(id);
                if (docColId) {
                  const col = collections.find((c) => c.id === docColId);
                  return (
                    <div
                      key={id}
                      className={`opentab env-tab ${
                        !envViewId && selectedId === id ? "active" : ""
                      }${tabDrag?.id === id ? " dragging" : ""}`}
                      style={tabDragStyle(id)}
                      {...stripTabPointer(id)}
                      onClick={() => switchTab(id)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        openTabMenu(id, e);
                      }}
                      onMouseDown={(e) => {
                        if (e.button === 1) {
                          e.preventDefault();
                          closeTab(id);
                        }
                      }}
                    >
                      <span className="settings-tab-mark" aria-hidden>
                        <BookOpen {...Ism} />
                      </span>
                      <span className="opentab-name">
                        {col?.name ?? "Docs"}
                      </span>
                      <button
                        type="button"
                        className="opentab-close"
                        aria-label="Close documentation"
                        onClick={(e) => {
                          e.stopPropagation();
                          closeTab(id);
                        }}
                      >
                        <X {...Ism} />
                      </button>
                    </div>
                  );
                }
                const histId = parseHistTab(id);
                if (histId) {
                  const h =
                    histCache[histId] ??
                    history.find((x) => x.id === histId) ??
                    requestHistory.find((x) => x.id === histId);
                  return (
                    <div
                      key={id}
                      className={`opentab env-tab ${
                        !envViewId && selectedId === id ? "active" : ""
                      }${tabDrag?.id === id ? " dragging" : ""}`}
                      style={tabDragStyle(id)}
                      {...stripTabPointer(id)}
                      onClick={() => switchTab(id)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        openTabMenu(id, e);
                      }}
                      onMouseDown={(e) => {
                        if (e.button === 1) {
                          e.preventDefault();
                          closeTab(id);
                        }
                      }}
                    >
                      <span
                        className="opentab-hist-mark"
                        aria-hidden
                        data-tip="History snapshot"
                      >
                        <History {...Ism} />
                      </span>
                      <span className={methodClass(h?.method ?? "GET")}>
                        {methodLabel(h?.method ?? "GET")}
                      </span>
                      <span className="opentab-name">
                        {h ? historyTitle(h, requestTitles) : "History"}
                      </span>
                      <button
                        type="button"
                        className="opentab-close"
                        aria-label="Close history"
                        onClick={(e) => {
                          e.stopPropagation();
                          closeTab(id);
                        }}
                      >
                        <X {...Ism} />
                      </button>
                    </div>
                  );
                }
                const cached = tabCache[id]?.draft;
                const fromList = requests.find((r) => r.id === id);
                const r =
                  selectedId === id && draft ? draft : cached ?? fromList;
                if (!r) return null;
                return (
                  <div
                    key={id}
                    className={`opentab ${
                      !envViewId && id === selectedId ? "active" : ""
                    }${tabDrag?.id === id ? " dragging" : ""}`}
                    style={tabDragStyle(id)}
                    {...stripTabPointer(id)}
                    onClick={() => switchTab(id)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      openTabMenu(id, e);
                    }}
                    onMouseDown={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        closeTab(id);
                      }
                    }}
                  >
                    <span className={methodClass(r.method)}>{r.method}</span>
                    <span className="opentab-name">{r.name || "Untitled"}</span>
                    {tabDirty(id) && (
                      <span
                        className="opentab-dirty"
                        data-tip="Unsaved changes"
                        aria-label="Unsaved changes"
                      />
                    )}
                    <button
                      type="button"
                      className="opentab-close"
                      aria-label="Close tab"
                      onClick={(e) => {
                        e.stopPropagation();
                        closeTab(id);
                      }}
                    >
                      <X {...Ism} />
                    </button>
                  </div>
                );
              })}
              {viewingEnv && (
                <div
                  className={`opentab env-tab ${envViewId ? "active" : ""}`}
                  onClick={() => openEnvView(viewingEnv.id)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    openTabMenu(`env:${viewingEnv.id}`, e);
                  }}
                >
                  <span className="env-tab-mark" aria-hidden>
                    <Braces {...Ism} />
                  </span>
                  <span className="opentab-name">{viewingEnv.name}</span>
                  <button
                    type="button"
                    className="opentab-close"
                    aria-label="Close environment"
                    onClick={(e) => {
                      e.stopPropagation();
                      setEnvViewId(null);
                    }}
                  >
                    <X {...Ism} />
                  </button>
                </div>
              )}
              <button
                type="button"
                className="opentab-add"
                data-tip="New request"
                onClick={() => void newRequest()}
              >
                <Plus {...Imd} />
              </button>
            </div>
            <div className="opentabs-tools">
              <div className="tab-search" ref={tabSearchRef}>
                <button
                  type="button"
                  className={`tab-search-btn ${tabSearchOpen ? "open" : ""}`}
                  data-tip="Search tabs"
                  aria-label="Search tabs"
                  aria-expanded={tabSearchOpen}
                  onClick={() => openTabSearch()}
                >
                  <ChevronDown {...Ism} />
                </button>
                {tabSearchOpen && (
                  <div className="tab-search-pop" role="dialog" aria-label="Search tabs">
                    <div className="tab-search-head">
                      <span>Search tabs</span>
                      <span className="tab-search-keys">Ctrl+Shift+A</span>
                    </div>
                    <input
                      ref={tabSearchInputRef}
                      className="tab-search-input"
                      placeholder="Search tabs"
                      value={tabSearchQuery}
                      onChange={(e) => {
                        setTabSearchQuery(e.target.value);
                        setTabSearchIndex(0);
                      }}
                      onKeyDown={(e) => {
                        const q = tabSearchQuery.trim().toLowerCase();
                        const shown = buildTabSearchItems().filter(
                          (t) => !q || t.haystack.includes(q),
                        );
                        if (e.key === "ArrowDown") {
                          e.preventDefault();
                          if (shown.length === 0) return;
                          setTabSearchIndex((i) => (i + 1) % shown.length);
                          return;
                        }
                        if (e.key === "ArrowUp") {
                          e.preventDefault();
                          if (shown.length === 0) return;
                          setTabSearchIndex(
                            (i) => (i - 1 + shown.length) % shown.length,
                          );
                          return;
                        }
                        if (e.key === "Enter") {
                          const pick =
                            shown[
                              Math.min(
                                Math.max(tabSearchIndex, 0),
                                Math.max(shown.length - 1, 0),
                              )
                            ];
                          if (pick) {
                            e.preventDefault();
                            pickTabSearch(pick.id);
                          }
                        }
                      }}
                    />
                    <div className="tab-search-list">
                      {(() => {
                        const q = tabSearchQuery.trim().toLowerCase();
                        const shown = buildTabSearchItems().filter(
                          (t) => !q || t.haystack.includes(q),
                        );
                        if (shown.length === 0) {
                          return (
                            <div className="tab-search-empty">No matching tabs</div>
                          );
                        }
                        const kbd = Math.min(
                          Math.max(tabSearchIndex, 0),
                          shown.length - 1,
                        );
                        return shown.map((t, i) => (
                          <button
                            key={t.id}
                            type="button"
                            className={`tab-search-item ${
                              t.active ? "active" : ""
                            } ${i === kbd ? "kbd" : ""}`}
                            onMouseEnter={() => setTabSearchIndex(i)}
                            onClick={() => pickTabSearch(t.id)}
                          >
                            {t.kind === "settings" ? (
                              <span className="settings-tab-mark" aria-hidden>
                                <Settings {...Ism} />
                              </span>
                            ) : t.kind === "docs" ? (
                              <span className="settings-tab-mark" aria-hidden>
                                <BookOpen {...Ism} />
                              </span>
                            ) : t.kind === "history" ? (
                              <>
                                <span
                                  className="opentab-hist-mark"
                                  aria-hidden
                                >
                                  <History {...Ism} />
                                </span>
                                <span
                                  className={methodClass(t.method ?? "GET")}
                                >
                                  {methodLabel(t.method ?? "GET")}
                                </span>
                              </>
                            ) : t.kind === "env" ? (
                              <span className="env-tab-mark" aria-hidden>
                                <Braces {...Ism} />
                              </span>
                            ) : (
                              <span className={methodClass(t.method!)}>
                                {t.method}
                              </span>
                            )}
                            <span className="opentab-name">{t.name}</span>
                            {t.dirty && (
                              <span
                                className="opentab-dirty"
                                data-tip="Unsaved changes"
                                aria-label="Unsaved changes"
                              />
                            )}
                          </button>
                        ));
                      })()}
                    </div>
                  </div>
                )}
              </div>
              <Select
                className="opentabs-env env-picker"
                tip="Environment"
                value={activeEnv?.id ?? ""}
                options={activeEnvs.map((e) => ({ id: e.id, label: e.name }))}
                onChange={(id) => void onEnvChange(id)}
                placeholder="No environment"
              />
            </div>
          </div>

          {viewingEnv ? (
            <div className="env-view">
              <div className="env-view-head">
                <div className="env-view-title">
                  <button
                    type="button"
                    className="env-view-name"
                    data-tip="Rename"
                    onClick={() => void renameEnv(viewingEnv)}
                  >
                    {viewingEnv.name}
                    <span className="env-view-edit" aria-hidden>
                      <Pencil {...Ism} />
                    </span>
                  </button>
                  {viewingEnv.isGlobal && (
                    <span className="env-view-badge">Global</span>
                  )}
                  {!viewingEnv.isGlobal && viewingEnv.isActive && (
                    <span className="env-view-badge active">Active</span>
                  )}
                </div>
                <div className="env-view-actions">
                  {!viewingEnv.isGlobal && !viewingEnv.isActive && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => void onEnvChange(viewingEnv.id)}
                    >
                      Use
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => openEnvSync(viewingEnv.id)}
                    disabled={envs.length < 2}
                    data-tip="Copy selected variables from another environment"
                  >
                    Sync vars
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={() => void clearEnvVars(viewingEnv)}
                  >
                    Delete all
                  </Button>
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() => void saveEnv(viewingEnv)}
                  >
                    Save
                  </Button>
                </div>
              </div>
              <p className="env-view-hint">
                Secrets stay on this device. Use {"{{var}}"} in URLs, params, headers,
                body, and auth — hover a token to view or edit.
              </p>
              <div className="env-view-tools">
                <input
                  className="ui-input env-var-search"
                  placeholder="Search variables"
                  value={envVarFilter}
                  onChange={(e) => setEnvVarFilter(e.target.value)}
                />
              </div>
              <div className="env-view-table">
                <PairTable
                  pairs={envDrafts[viewingEnv.id] ?? parseVars(viewingEnv.varsJson)}
                  filter={envVarFilter}
                  onChange={(next) =>
                    setEnvDrafts((d) => ({
                      ...d,
                      [viewingEnv.id]: next,
                    }))
                  }
                  keyLabel="Name"
                />
              </div>
            </div>
          ) : selectedId === SETTINGS_ID ? (
            <SettingsView
              section={settingsSection}
              onSection={setSettingsSection}
              layoutDock={layoutDock}
              onLayoutDock={applyDock}
              autoSave={autoSave}
              onAutoSave={applyAutoSave}
              autoSaveDelayMs={autoSaveDelayMs}
              onAutoSaveDelayMs={applyAutoSaveDelayMs}
              devMode={devMode}
              onDevMode={applyDevMode}
              mcpStatus={mcpStatus}
              onOpenMcpLogs={openMcpLogs}
              workspaces={workspaces}
              workspaceId={workspaceId}
              onRenameWorkspace={(ws) => void renameWorkspace(ws)}
              onSwitchWorkspace={switchWorkspaceFromSettings}
              onDeleteWorkspace={(ws) => void removeWorkspace(ws)}
            />
          ) : parseHistTab(selectedId) ? (
            (() => {
              const hid = parseHistTab(selectedId)!;
              const entry =
                histCache[hid] ??
                history.find((x) => x.id === hid) ??
                requestHistory.find((x) => x.id === hid) ??
                null;
              if (!entry) {
                return (
                  <div className="empty-main">
                    <h2>History entry not found</h2>
                    <p>It may have been cleared. Close this tab or pick another run.</p>
                  </div>
                );
              }
              const reqName =
                entry.exampleName ??
                (entry.requestId ? requestTitles.get(entry.requestId) : null);
              const histReq = entry.requestId
                ? requests.find((r) => r.id === entry.requestId)
                : undefined;
              const histCrumb = histReq
                ? [
                    collections.find((c) => c.id === histReq.collectionId)
                      ?.name ?? collection?.name,
                    ...folderPath(histReq.folderId, folders),
                  ].filter((p): p is string => Boolean(p))
                : [];
              return (
                <HistoryDetail
                  key={entry.id}
                  entry={entry}
                  requestName={reqName}
                  requestDescription={histReq?.description ?? null}
                  crumbPath={histCrumb}
                  activeVars={activeVarMap}
                  globalVars={globalVarMap}
                  env={activeEnv ?? null}
                  envPairs={
                    activeEnv
                      ? (envDrafts[activeEnv.id] ??
                        parseVars(activeEnv.varsJson))
                      : []
                  }
                  globalPairs={
                    globalEnv
                      ? (envDrafts[globalEnv.id] ??
                        parseVars(globalEnv.varsJson))
                      : []
                  }
                  onOpenRequest={
                    entry.requestId
                      ? () => {
                          void (async () => {
                            const rid = entry.requestId!;
                            // Already open → focus that tab (insertTab skips dups).
                            const fromList = requests.find((r) => r.id === rid);
                            if (fromList) {
                              openRequest(fromList);
                              return;
                            }
                            if (!workspaceId) return;
                            const cols = await invoke<Collection[]>(
                              "list_collections",
                              { workspaceId },
                            );
                            for (const c of cols) {
                              const list = await invoke<HttpRequest[]>(
                                "list_requests",
                                { collectionId: c.id },
                              );
                              const r = list.find((x) => x.id === rid);
                              if (r) {
                                setCollections(cols);
                                setCollectionId(c.id);
                                setRequests(list);
                                openRequest(r);
                                return;
                              }
                            }
                          })();
                        }
                      : undefined
                  }
                />
              );
            })()
          ) : parseColdocTab(selectedId) ? (
            <CollectionDocView
              key={selectedId}
              collection={collections.find(
                (c) => c.id === parseColdocTab(selectedId),
              )}
              onSaved={(col) =>
                setCollections((cs) =>
                  cs.map((c) => (c.id === col.id ? col : c)),
                )
              }
            />
          ) : !draft ? (
            <div className="empty-main">
              <h2>No request open</h2>
              <p>Create a request or open an environment from the sidebar.</p>
              <Button variant="primary" onClick={() => void newRequest()}>
                <Plus {...Ism} /> New request
              </Button>
            </div>
          ) : (
            <>
              <RequestChrome
                crumbPath={crumbPath}
                titleSlot={
                  crumbEditing ? (
                    <input
                      className="req-crumb-title-input"
                      value={crumbDraft}
                      autoFocus
                      onChange={(e) => setCrumbDraft(e.target.value)}
                      onBlur={() => commitCrumbEdit()}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          commitCrumbEdit();
                        } else if (e.key === "Escape") {
                          e.preventDefault();
                          setCrumbEditing(false);
                        }
                      }}
                      aria-label="Request name"
                    />
                  ) : (
                    <button
                      type="button"
                      className="req-crumb-title"
                      onClick={startCrumbEdit}
                      data-tip="Rename request"
                    >
                      <span>{draft.name || "Untitled"}</span>
                      <span className="req-crumb-pencil" aria-hidden>
                        <Pencil {...Ism} />
                      </span>
                    </button>
                  )
                }
                resolvedUrl={resolvedUrl}
                method={draft.method}
                onMethodChange={(method) => setDraft({ ...draft, method })}
                url={urlBarValue}
                onUrlChange={onUrlChange}
                onUrlPaste={importCurl}
                onUrlFocusChange={onUrlFocusChange}
                urlHistoryKey={selectedId ?? ""}
                urlInputRef={urlRef}
                env={activeEnv ?? null}
                envPairs={
                  activeEnv
                    ? (envDrafts[activeEnv.id] ?? parseVars(activeEnv.varsJson))
                    : []
                }
                globalPairs={
                  globalEnv
                    ? (envDrafts[globalEnv.id] ?? parseVars(globalEnv.varsJson))
                    : []
                }
                onSaveVar={saveEnvVar}
                onOpenEnv={(id) => openEnvView(id)}
                actions={
                  <>
                    <Button
                      variant="primary"
                      className="send"
                      onClick={() => void send()}
                      disabled={sending}
                    >
                      {sending ? "…" : "Send"}
                    </Button>
                    <Button variant="secondary" onClick={() => void save()}>
                      Save
                    </Button>
                  </>
                }
              />

              {conflicts[draft.id] && (
                <div className="pane-warn" role="alert">
                  <span>
                    This request was changed outside Inpost (e.g. by MCP) while you had unsaved
                    edits. Saving now overwrites that change.
                  </span>
                  <Button variant="secondary" onClick={() => void reloadFromDb(draft.id)}>
                    Reload
                  </Button>
                  <Button variant="secondary" onClick={() => clearConflict(draft.id)}>
                    Keep mine
                  </Button>
                </div>
              )}

              <div
                ref={splitRef}
                className={`editor-split dock-${layoutDock} ${
                  responseHidden ? "response-hidden" : ""
                }${editorSplitAxis === "y" && layoutDock === "right" ? " stack-y" : ""}`}
                style={
                  responseHidden
                    ? undefined
                    : editorSplitAxis === "x"
                      ? {
                          gridTemplateColumns: `minmax(140px, ${splitRatio}fr) 0px minmax(140px, ${1 - splitRatio}fr)`,
                          gridTemplateRows: "1fr",
                        }
                      : {
                          gridTemplateColumns: "1fr",
                          gridTemplateRows: `minmax(100px, ${splitRatio}fr) 0px minmax(100px, ${1 - splitRatio}fr)`,
                        }
                }
              >
                <div className="request-pane">
                  <div className="section-tabs">
                    {(
                      [
                        ["overview", "Overview"],
                        ["params", "Params"],
                        ["headers", `Headers${headerCount ? ` (${headerCount})` : ""}`],
                        ["body", "Body"],
                        ["auth", "Auth"],
                        ["extract", "Extract"],
                        ["tests", "Tests"],
                        ["scripts", "Scripts"],
                      ] as [ReqTab, string][]
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className={reqTab === id ? "active" : ""}
                        onClick={() => setReqTab(id)}
                      >
                        {label}
                        {id === "overview" && (draft.description ?? "").trim() ? (
                          <span className="dot" />
                        ) : null}
                        {id === "body" && bodyHasContent ? (
                          <span className="dot" />
                        ) : null}
                        {id === "auth" &&
                        (authType === "inherit" ? (inheritedAuth?.authType ?? "none") : authType) !==
                          "none" ? (
                          <span className="dot" />
                        ) : null}
                        {id === "extract" &&
                        parsePairs(draft.extractorsJson ?? "[]").some((p) => p.key.trim()) ? (
                          <span className="dot" />
                        ) : null}
                        {id === "tests" &&
                        parsePairs(draft.testsJson ?? "[]").some((p) => p.key.trim()) ? (
                          <span className="dot" />
                        ) : null}
                        {id === "scripts" && SCRIPT_FIELDS.some((f) => draft[f.id]?.trim()) ? (
                          <span className="dot" />
                        ) : null}
                      </button>
                    ))}
                  </div>

                  <div className="section-body">
                    {reqTab === "overview" && (
                      <DocArticle
                        key={draft.id}
                        title={draft.name || "Untitled"}
                        meta={
                          <div className="doc-url">
                            <span className={methodClass(draft.method)}>
                              {draft.method}
                            </span>
                            <span className="doc-url-text">
                              {resolvedUrl || composedUrl}
                            </span>
                          </div>
                        }
                        value={draft.description ?? ""}
                        onChange={(description) =>
                          setDraft({ ...draft, description })
                        }
                        placeholder="Document this request — Markdown supported. Exports as the OpenAPI operation description."
                        emptyHint="Document this request…"
                      />
                    )}
                    {reqTab === "params" && (
                      <div className="params-stack">
                        <div className="params-block">
                          <PairTable
                            pairs={query}
                            onChange={onQueryChange}
                            keyLabel="Param"
                            tools
                            envHover={envHover}
                          />
                        </div>
                        {pathPairs.length > 0 && (
                          <div className="params-block">
                            <div className="params-label">Path variables</div>
                            <PairTable
                              pairs={pathPairs}
                              onChange={setPathPairs}
                              keyLabel="Variable"
                              lockKeys
                              tools
                              envHover={envHover}
                            />
                          </div>
                        )}
                      </div>
                    )}
                    {reqTab === "headers" && !pairsReadable(draft.headersJson) && (
                      <div className="pane-warn" role="alert">
                        <span>
                          Stored headers couldn’t be read, so none are sent. Saving replaces them
                          with the table below. Raw value: <code>{draft.headersJson}</code>
                        </span>
                      </div>
                    )}
                    {reqTab === "headers" && (
                      <PairTable
                        pairs={headers}
                        onChange={setHeaders}
                        keyLabel="Header"
                        keySuggestions={COMMON_HEADERS}
                        validateKey={headerNameError}
                        envHover={envHover}
                      />
                    )}
                    {reqTab === "headers" && (
                      <div className="auto-headers">
                        <div className="params-label">Sent automatically</div>
                        {autoHeaders({
                          headers,
                          bodyType: asBodyType(draft.bodyType),
                          body: draft.body,
                          authType: asAuthType(
                            authType === "inherit" ? inheritedAuth?.authType : authType,
                          ),
                          authJson:
                            (authType === "inherit" ? inheritedAuth?.authJson : draft.authJson) ??
                            "{}",
                        }).map((h, i) => (
                          <div key={`${h.key}-${i}`} className="auto-header-row">
                            <code>{h.key}</code>
                            <code>{h.value}</code>
                            <span className={h.replaces ? "auto-header-note replaces" : "auto-header-note"}>
                              {h.replaces ? `${h.note} · replaces yours` : h.note}
                            </span>
                          </div>
                        ))}
                        <div className="auto-header-row">
                          <code>Host, Content-Length</code>
                          <code>computed</code>
                          <span className="auto-header-note">transport</span>
                        </div>
                      </div>
                    )}
                    {reqTab === "body" && (
                      <div className="body-pane">
                        <div className="body-type-bar" role="radiogroup" aria-label="Body type">
                          {BODY_TYPE_OPTIONS.map((opt) => (
                            <label key={opt.id} className="body-type-opt">
                              <input
                                type="radio"
                                name="body-type"
                                checked={bodyType === opt.id}
                                onChange={() => setBodyType(opt.id)}
                              />
                              {opt.label}
                            </label>
                          ))}
                        </div>
                        {bodyType === "none" && (
                          <div className="body-empty muted">
                            This request does not have a body
                          </div>
                        )}
                        {(bodyType === "json" || bodyType === "text") && (
                          <div className="editor-fill">
                            <CodeEditor
                              value={draft.body}
                              language={bodyType === "json" ? "json" : "text"}
                              placeholder={bodyType === "json" ? "{ }" : ""}
                              onChange={(body) => setDraft({ ...draft, body })}
                              envHover={envHover}
                            />
                          </div>
                        )}
                        {bodyType === "urlencoded" && (
                          <PairTable
                            pairs={bodyPairs}
                            onChange={setBodyPairs}
                            keyLabel="Key"
                            envHover={envHover}
                          />
                        )}
                        {bodyType === "multipart" && (
                          <MultipartTable
                            pairs={bodyPairs}
                            onChange={setBodyPairs}
                            envHover={envHover}
                          />
                        )}
                      </div>
                    )}
                    {reqTab === "auth" && (
                      <div className="auth-pane">
                        <div className="auth-row">
                          <label className="auth-label">Authorization type</label>
                          <Select
                            className="auth-type-select"
                            value={authType}
                            options={AUTH_TYPE_OPTIONS.map((o) => ({
                              id: o.id,
                              label: o.label,
                            }))}
                            onChange={(id) => setAuthType(asAuthType(id))}
                          />
                        </div>
                        {authType === "none" && (
                          <div className="auth-empty">
                            <p>No authorization type selected for this request</p>
                            <p className="muted">
                              Select an authorization type above
                            </p>
                          </div>
                        )}
                        {authType === "inherit" && (
                          <div className="auth-empty">
                            <p>
                              {inheritedAuth?.authType && inheritedAuth.authType !== "none"
                                ? `Using ${authTypeLabel(inheritedAuth.authType)} from “${inheritedAuth.source}”`
                                : `No auth set on “${inheritedAuth?.source ?? "the collection"}”`}
                            </p>
                            {inheritedAuth?.sourceId && (
                              <Button
                                onClick={() =>
                                  void openParentAuth(
                                    inheritedAuth.sourceKind as ParentAuthKind,
                                    inheritedAuth.sourceId,
                                    inheritedAuth.source,
                                  )
                                }
                              >
                                Edit {inheritedAuth.sourceKind} auth
                              </Button>
                            )}
                          </div>
                        )}
                        <AuthFields
                          authType={authType}
                          authJson={draft.authJson ?? "{}"}
                          onChange={(authJson) => setDraft({ ...draft, authJson })}
                          envHover={envHover}
                        />
                      </div>
                    )}
                    {reqTab === "extract" && (
                      <div className="params-stack">
                        <p className="muted" style={{ margin: "0 0 8px", fontSize: 12 }}>
                          After Send, write response JSON into the active environment
                          (same enable checkbox as Params / Headers — uncheck to skip,
                          row stays). Variable ← JSONPath, e.g. bookingId ← $.data.id.
                        </p>
                        <div className="params-block">
                          <div className="params-label">
                            Variable → JSONPath
                          </div>
                          <PairTable
                            pairs={parsePairs(draft.extractorsJson ?? "[]")}
                            onChange={(pairs) =>
                              setDraft({
                                ...draft,
                                // Trimmed on save; doing it here eats spaces and value-first rows.
                                extractorsJson: JSON.stringify(pairs),
                              })
                            }
                            keyLabel="Variable"
                            tools
                          />
                        </div>
                      </div>
                    )}
                    {reqTab === "tests" && (
                      <div className="params-stack">
                        <p className="muted" style={{ margin: "0 0 8px", fontSize: 12 }}>
                          Checked after every Send. Check <code>status</code>,{" "}
                          <code>time</code> (ms), <code>body</code>,{" "}
                          <code>header Content-Type</code> or a JSON path like{" "}
                          <code>$.data.id</code>. Expect a value such as{" "}
                          <code>200</code>, or <code>!= x</code>, <code>&lt; 500</code>,{" "}
                          <code>contains x</code>, <code>exists</code>,{" "}
                          <code>missing</code>.
                        </p>
                        <div className="params-block">
                          <div className="params-label">Check → Expected</div>
                          <PairTable
                            pairs={parsePairs(draft.testsJson ?? "[]")}
                            onChange={(pairs) =>
                              setDraft({ ...draft, testsJson: JSON.stringify(pairs) })
                            }
                            keyLabel="Check"
                            keySuggestions={TEST_KEYS}
                            envHover={envHover}
                            tools
                          />
                        </div>
                      </div>
                    )}
                    {reqTab === "scripts" &&
                      SCRIPT_FIELDS.filter((f) => f.id === scriptField).map((f) => (
                        <div key={f.id} className="body-pane">
                          <div className="body-type-bar" role="radiogroup" aria-label="Script">
                            {SCRIPT_FIELDS.map((opt) => (
                              <label key={opt.id} className="body-type-opt">
                                <input
                                  type="radio"
                                  name="script-field"
                                  checked={scriptField === opt.id}
                                  onChange={() => setScriptField(opt.id)}
                                />
                                {opt.label}
                                {draft[opt.id]?.trim() ? <span className="dot" /> : null}
                              </label>
                            ))}
                          </div>
                          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                            {f.hint} JavaScript with <code>inpost.*</code>; <code>pm.*</code> works too.
                          </p>
                          <div className="editor-fill">
                            <CodeEditor
                              value={draft[f.id] ?? ""}
                              language="javascript"
                              placeholder={f.example}
                              onChange={(text) => setDraft({ ...draft, [f.id]: text })}
                            />
                          </div>
                        </div>
                      ))}
                  </div>
                </div>

                {!responseHidden && (
                  <Sash
                    axis={editorSplitAxis}
                    label="Resize request and response"
                    onDrag={(clientX, clientY) => {
                      const pane = splitRef.current;
                      if (!pane) return;
                      const r = pane.getBoundingClientRect();
                      const axis = editorSplitAxisRef.current;
                      const ratio = clampSplit(
                        axis === "y"
                          ? (clientY - r.top) / r.height
                          : (clientX - r.left) / r.width,
                      );
                      splitRatioRef.current = ratio;
                      applyEditorSplitStyle(pane, axis, ratio);
                    }}
                    onDragEnd={() => setSplitRatio(splitRatioRef.current)}
                  />
                )}

                <div className="response-pane">
                  <div className="response-top">
                    <div className="section-tabs">
                      <button
                        type="button"
                        className={resTab === "body" ? "active" : ""}
                        onClick={() => setResTab("body")}
                      >
                        Body
                      </button>
                      <button
                        type="button"
                        className={resTab === "headers" ? "active" : ""}
                        onClick={() => setResTab("headers")}
                      >
                        Headers
                        {result ? ` (${result.headers.length})` : ""}
                      </button>
                      {result?.tests?.length ? (
                        <button
                          type="button"
                          className={resTab === "tests" ? "active" : ""}
                          onClick={() => setResTab("tests")}
                        >
                          Tests{" "}
                          <span
                            className={`test-count ${
                              result.tests.every((t) => t.passed) ? "ok" : "bad"
                            }`}
                          >
                            {result.tests.filter((t) => t.passed).length}/
                            {result.tests.length}
                          </span>
                        </button>
                      ) : null}
                      {result?.console?.length ? (
                        <button
                          type="button"
                          className={resTab === "console" ? "active" : ""}
                          onClick={() => setResTab("console")}
                        >
                          Console ({result.console.length})
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className={resTab === "history" ? "active" : ""}
                        onClick={() => {
                          setResTab("history");
                          if (selectedId) void refreshRequestHistory(selectedId);
                        }}
                      >
                        History
                        {requestHistory.length
                          ? ` (${requestHistory.length})`
                          : ""}
                      </button>
                      <button
                        type="button"
                        className={resTab === "examples" ? "active" : ""}
                        onClick={() => setResTab("examples")}
                      >
                        Examples
                        {examples.length ? ` (${examples.length})` : ""}
                      </button>
                    </div>
                    <div className="response-actions">
                      {result && (
                        <div className="meta">
                          <span
                            className={`status ${result.status < 400 ? "ok" : "bad"}`}
                          >
                            {result.status} {result.statusText}
                          </span>
                          <span>{result.elapsedMs} ms</span>
                          <span>{responseSize}</span>
                        </div>
                      )}
                      <button
                        type="button"
                        className="hist-ico-btn"
                        data-tip="Save response as example"
                        aria-label="Save response as example"
                        disabled={!savableId}
                        onClick={() =>
                          void saveExample().catch((e) => setError(String(e)))
                        }
                      >
                        <BookmarkPlus {...I} />
                      </button>
                      <div className="req-history-wrap" ref={historyPopRef}>
                        <button
                          type="button"
                          className={`hist-ico-btn ${historyOpen ? "active" : ""}`}
                          data-tip="Response history for this request"
                          disabled={!selectedId}
                          onClick={() => {
                            setHistoryOpen((v) => !v);
                            if (selectedId)
                              void refreshRequestHistory(selectedId);
                          }}
                        >
                          <History {...I} />
                        </button>
                        {historyOpen && (
                          <div className="req-history-pop">
                            <div className="req-history-pop-head">
                              <strong>History</strong>
                              <button
                                type="button"
                                className="ui-btn ui-btn-ghost ui-btn-sm"
                                disabled={!selectedId || requestHistory.length === 0}
                                onClick={() => {
                                  void (async () => {
                                    if (!selectedId) return;
                                    const ok = await dialogs.confirm({
                                      title: "Clear request history?",
                                      message:
                                        "Delete this request’s past runs. Saved examples stay.",
                                      confirmLabel: "Delete all",
                                      danger: true,
                                    });
                                    if (!ok) return;
                                    await invoke("clear_request_history", {
                                      requestId: selectedId,
                                    });
                                    setRequestHistory([]);
                                    await refreshWorkspaceHistory();
                                  })();
                                }}
                              >
                                Delete all
                              </button>
                            </div>
                            {requestHistory.length === 0 ? (
                              <div className="req-history-empty">
                                No recent responses for this request
                              </div>
                            ) : (
                              <ul className="req-history-list">
                                {groupHistory(requestHistory).map(
                                  ([label, rows]) => (
                                    <li key={label}>
                                      <div className="history-group-label">
                                        {label}
                                      </div>
                                      {rows.map((h) => (
                                        <div
                                          key={h.id}
                                          className="req-history-row"
                                        >
                                          <button
                                            type="button"
                                            className={`req-history-item ${
                                              viewingHistoryId === h.id
                                                ? "current"
                                                : ""
                                            }`}
                                            onClick={() => {
                                              applyHistoryEntry(h);
                                              setHistoryOpen(false);
                                            }}
                                          >
                                            <span
                                              className={
                                                h.error
                                                  ? "bad"
                                                  : (h.status ?? 0) < 400
                                                    ? "ok"
                                                    : "bad"
                                              }
                                            >
                                              {historyMeta(h)}
                                            </span>
                                            {viewingHistoryId === h.id && (
                                              <span className="req-history-check">
                                                ✓
                                              </span>
                                            )}
                                          </button>
                                          <button
                                            type="button"
                                            className="req-history-popout"
                                            data-tip="Open full snapshot"
                                            aria-label="Open full snapshot"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              openHistoryTab(h);
                                              setHistoryOpen(false);
                                            }}
                                          >
                                            <ExternalLink {...Ism} />
                                          </button>
                                        </div>
                                      ))}
                                    </li>
                                  ),
                                )}
                              </ul>
                            )}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        className="dock-btn"
                        data-tip={
                          layoutDock === "right"
                            ? "Dock to bottom"
                            : "Dock to right"
                        }
                        aria-label={
                          layoutDock === "right"
                            ? "Dock to bottom"
                            : "Dock to right"
                        }
                        onClick={() =>
                          applyDock(layoutDock === "right" ? "bottom" : "right")
                        }
                      >
                        <span
                          className={`dock-ico ${
                            layoutDock === "right" ? "dock-bottom" : "dock-right"
                          }`}
                        />
                      </button>
                    </div>
                  </div>

                  {!result && !error && resTab !== "history" && resTab !== "examples" && (
                    <div className="empty-response">
                      <div className="empty-illustration">⇄</div>
                      <h3>No response yet</h3>
                      <ul className="shortcuts">
                        {SHORTCUTS.map((s) => (
                          <li key={s.action}>
                            {s.keys.map((k) => (
                              <kbd key={k}>{k}</kbd>
                            ))}{" "}
                            {s.label}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {error && resTab !== "history" && resTab !== "examples" && (
                    <div className="error-panel">
                      <h3>Request error — no response received</h3>
                      <pre>{error}</pre>
                    </div>
                  )}

                  {result && resTab === "body" && (
                    <ResponseBody
                      key={viewingHistoryId ?? "live"}
                      body={result.body}
                      bodyPretty={result.bodyPretty}
                      headers={result.headers}
                      url={result.resolvedUrl}
                    />
                  )}

                  {result && resTab === "headers" && (
                    <div className="kv-table read-only">
                      {result.headers.map(([k, v], i) => (
                        <div className="kv-row" key={i}>
                          <span />
                          <code>{k}</code>
                          <code>{v}</code>
                          <span />
                        </div>
                      ))}
                    </div>
                  )}

                  {result?.tests && resTab === "tests" && (
                    <ul className="test-results">
                      {result.tests.map((t, i) => (
                        <li key={i}>
                          <span className={`test-count ${t.passed ? "ok" : "bad"}`}>
                            {t.passed ? "PASS" : "FAIL"}
                          </span>
                          <span>
                            {t.name}
                            {t.message && <span className="muted"> — {t.message}</span>}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {result?.console && resTab === "console" && (
                    <pre className="script-console">{result.console.join("\n")}</pre>
                  )}

                  {resTab === "examples" && (
                    <div className="res-history-tab">
                      <div className="res-history-head">
                        <span className="muted">
                          Saved responses. Clearing history keeps them.
                        </span>
                      </div>
                      {examples.length === 0 ? (
                        <div className="req-history-empty">
                          No examples yet. Send the request, then use the
                          bookmark button above to save its response.
                        </div>
                      ) : (
                        <ul className="req-history-list res-history-list">
                          {examples.map((ex) => (
                            <li key={ex.id} className="req-history-row">
                              <button
                                type="button"
                                className={`req-history-item ${
                                  result?.historyId === ex.id ? "current" : ""
                                }`}
                                onClick={() => applyHistoryEntry(ex)}
                              >
                                <span className="truncate">{ex.exampleName}</span>
                                <span
                                  className={(ex.status ?? 0) < 400 ? "ok" : "bad"}
                                >
                                  {historyMeta(ex)}
                                </span>
                              </button>
                              <button
                                type="button"
                                className="req-history-popout"
                                data-tip="Open full snapshot"
                                aria-label={`Open ${ex.exampleName}`}
                                onClick={() => openHistoryTab(ex)}
                              >
                                <ExternalLink {...Ism} />
                              </button>
                              <button
                                type="button"
                                className="req-history-popout"
                                data-tip="Delete example"
                                aria-label={`Delete ${ex.exampleName}`}
                                onClick={() =>
                                  void deleteExample(ex).catch((e) =>
                                    setError(String(e)),
                                  )
                                }
                              >
                                <Trash2 {...Ism} />
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {resTab === "history" && (
                    <div className="res-history-tab">
                      <div className="res-history-head">
                        <span className="muted">Past responses for this request</span>
                        <button
                          type="button"
                          className="ui-btn ui-btn-ghost ui-btn-sm"
                          disabled={!selectedId || requestHistory.length === 0}
                          onClick={() => {
                            void (async () => {
                              if (!selectedId) return;
                              const ok = await dialogs.confirm({
                                title: "Clear request history?",
                                message:
                                  "Delete this request’s past runs. Saved examples stay.",
                                confirmLabel: "Delete all",
                                danger: true,
                              });
                              if (!ok) return;
                              await invoke("clear_request_history", {
                                requestId: selectedId,
                              });
                              setRequestHistory([]);
                              await refreshWorkspaceHistory();
                            })();
                          }}
                        >
                          Delete all
                        </button>
                      </div>
                      {requestHistory.length === 0 ? (
                        <div className="req-history-empty">
                          No recent responses for this request
                        </div>
                      ) : (
                        <ul className="req-history-list res-history-list">
                          {groupHistory(requestHistory).map(([label, rows]) => (
                            <li key={label}>
                              <div className="history-group-label">{label}</div>
                              {rows.map((h) => (
                                <div key={h.id} className="req-history-row">
                                  <button
                                    type="button"
                                    className={`req-history-item ${
                                      viewingHistoryId === h.id ? "current" : ""
                                    }`}
                                    onClick={() => applyHistoryEntry(h)}
                                  >
                                    <span
                                      className={
                                        h.error
                                          ? "bad"
                                          : (h.status ?? 0) < 400
                                            ? "ok"
                                            : "bad"
                                      }
                                    >
                                      {historyMeta(h)}
                                    </span>
                                    <span className="muted mono truncate">
                                      {h.url}
                                    </span>
                                    {viewingHistoryId === h.id && (
                                      <span className="req-history-check">✓</span>
                                    )}
                                  </button>
                                  <button
                                    type="button"
                                    className="req-history-popout"
                                    data-tip="Open full snapshot"
                                    aria-label="Open full snapshot"
                                    onClick={() => openHistoryTab(h)}
                                  >
                                    <ExternalLink {...Ism} />
                                  </button>
                                </div>
                              ))}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </section>
      </div>


      {treeMenu &&
        createPortal(
          <div
            className="explorer-menu tree-row-menu-fixed"
            role="menu"
            style={{ top: treeMenu.top, left: treeMenu.left }}
          >
            {treeMenu.kind === "add" ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const id = treeMenu.id;
                    const target = treeMenu.target;
                    setTreeMenu(null);
                    if (target === "collection") {
                      void newRequest({
                        folderId: null,
                        kind: "http",
                        collectionId: id,
                      });
                    } else {
                      void newRequest({ folderId: id, kind: "http" });
                    }
                  }}
                >
                  <span className="explorer-menu-badge http">HTTP</span>
                  HTTP request
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const id = treeMenu.id;
                    const target = treeMenu.target;
                    setTreeMenu(null);
                    if (target === "collection") {
                      void newRequest({
                        folderId: null,
                        kind: "websocket",
                        collectionId: id,
                      });
                    } else {
                      void newRequest({ folderId: id, kind: "websocket" });
                    }
                  }}
                >
                  <span className="explorer-menu-badge ws">WS</span>
                  WebSocket
                </button>
                <div className="explorer-menu-sep" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const id = treeMenu.id;
                    const target = treeMenu.target;
                    setTreeMenu(null);
                    if (target === "collection") {
                      void newFolder(null, id);
                    } else {
                      void newFolder(id);
                    }
                  }}
                >
                  <span className="explorer-menu-ico" aria-hidden>
                    <Folder {...Ifill} />
                  </span>
                  Folder
                </button>
              </>
            ) : treeMenu.target === "collection" ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  disabled={runBusy}
                  onClick={() => {
                    const id = treeMenu.id;
                    setTreeMenu(null);
                    void runTreeSequence("collection", id);
                  }}
                >
                  Run collection
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const c = collections.find((x) => x.id === treeMenu.id);
                    setTreeMenu(null);
                    if (c) void openParentAuth("collection", c.id, c.name);
                  }}
                >
                  Authorization…
                </button>
                <div className="explorer-menu-sep" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const c = collections.find((x) => x.id === treeMenu.id);
                    if (c) startRename("collection", c.id, c.name);
                    else setTreeMenu(null);
                  }}
                >
                  Rename
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const id = treeMenu.id;
                    setTreeMenu(null);
                    openCollectionDocs(id);
                  }}
                >
                  <span className="explorer-menu-ico" aria-hidden>
                    <BookOpen {...I} />
                  </span>
                  Documentation
                </button>
                <div className="explorer-menu-sep" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const id = treeMenu.id;
                    setTreeMenu(null);
                    void exportOpenApi(id);
                  }}
                >
                  <span className="explorer-menu-ico" aria-hidden>
                    <FileUp {...I} />
                  </span>
                  Export as OpenAPI 3.0
                </button>
                <div className="explorer-menu-sep" />
                <button
                  type="button"
                  role="menuitem"
                  className="danger"
                  onClick={() => void removeCollection(treeMenu.id)}
                >
                  Delete
                </button>
              </>
            ) : treeMenu.target === "folder" ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  disabled={runBusy}
                  onClick={() => {
                    const id = treeMenu.id;
                    setTreeMenu(null);
                    void runTreeSequence("folder", id);
                  }}
                >
                  Run folder
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const f = folders.find((x) => x.id === treeMenu.id);
                    setTreeMenu(null);
                    if (f) void openParentAuth("folder", f.id, f.name);
                  }}
                >
                  Authorization…
                </button>
                <div className="explorer-menu-sep" />
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const f = folders.find((x) => x.id === treeMenu.id);
                    if (f) startRename("folder", f.id, f.name);
                    else setTreeMenu(null);
                  }}
                >
                  Rename
                </button>
                <div className="explorer-menu-sep" />
                <button
                  type="button"
                  role="menuitem"
                  className="danger"
                  onClick={() => void removeFolder(treeMenu.id)}
                >
                  Delete
                </button>
              </>
            ) : treeMenu.target === "environment" ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const env = envs.find((x) => x.id === treeMenu.id);
                    if (env) void renameEnv(env);
                    else setTreeMenu(null);
                  }}
                >
                  Rename
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const env = envs.find((x) => x.id === treeMenu.id);
                    if (env) void duplicateEnv(env);
                    else setTreeMenu(null);
                  }}
                >
                  Duplicate
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => openEnvSync(treeMenu.id)}
                  disabled={envs.length < 2}
                >
                  Sync variables…
                </button>
                <div className="explorer-menu-sep" />
                <button
                  type="button"
                  role="menuitem"
                  className="danger"
                  disabled={
                    envs.find((x) => x.id === treeMenu.id)?.isGlobal === true
                  }
                  onClick={() => {
                    const env = envs.find((x) => x.id === treeMenu.id);
                    if (env) void deleteEnv(env);
                    else setTreeMenu(null);
                  }}
                >
                  Delete
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const r = requests.find((x) => x.id === treeMenu.id);
                    if (r) startRename("request", r.id, r.name || "Untitled");
                    else setTreeMenu(null);
                  }}
                >
                  Rename
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const r = requests.find((x) => x.id === treeMenu.id);
                    if (r) void duplicateRequest(r);
                    else setTreeMenu(null);
                  }}
                >
                  Duplicate
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    const r = requests.find((x) => x.id === treeMenu.id);
                    if (r) void copyAsCurl(r);
                    else setTreeMenu(null);
                  }}
                >
                  {copiedCurlId === treeMenu.id ? "Copied" : "Copy as cURL"}
                </button>
                <div className="explorer-menu-sep" />
                <button
                  type="button"
                  role="menuitem"
                  className="danger"
                  onClick={() => void removeRequest(treeMenu.id)}
                >
                  Delete
                </button>
              </>
            )}
          </div>,
          document.body,
        )}

      {tabMenu &&
        createPortal(
          (() => {
            const tabs = stripTabIds();
            const index = tabs.indexOf(tabMenu.id);
            const enabled = tabCloseEnabled(tabs, index, tabDirty);
            const key = (action: ShortcutAction) =>
              SHORTCUTS.find((s) => s.action === action)?.keys.join("+");
            const item = (
              action: TabCloseAction,
              label: string,
              shortcut?: string,
            ) => (
              <button
                type="button"
                role="menuitem"
                disabled={!enabled[action]}
                onClick={() => runTabClose(action, tabMenu.id)}
              >
                {label}
                {shortcut && <span className="tab-menu-key">{shortcut}</span>}
              </button>
            );
            return (
              <div
                className="explorer-menu tree-row-menu-fixed tab-ctx-menu"
                role="menu"
                style={{ top: tabMenu.top, left: tabMenu.left }}
              >
                {item("close", "Close", key("closeTab"))}
                {item("closeOthers", "Close Others")}
                {item("closeToRight", "Close to the Right")}
                {item("closeSaved", "Close Saved")}
                <div className="explorer-menu-sep" />
                {item("closeAll", "Close All", key("closeAllTabs"))}
                <div className="explorer-menu-sep" />
                <button
                  type="button"
                  role="menuitem"
                  disabled={closedTabs.length === 0}
                  onClick={() => {
                    setTabMenu(null);
                    reopenClosedTab();
                  }}
                >
                  Reopen Closed Tab
                  <span className="tab-menu-key">{key("reopenTab")}</span>
                </button>
              </div>
            );
          })(),
          document.body,
        )}

      {envSync && (() => {
        const source = envs.find((e) => e.id === envSync.sourceId);
        const target = envs.find((e) => e.id === envSync.targetId);
        const srcPairs = source
          ? (envDrafts[source.id] ?? parseVars(source.varsJson))
          : [];
        const tgtPairs = target
          ? (envDrafts[target.id] ?? parseVars(target.varsJson))
          : [];
        const tgtKeys = new Set(
          tgtPairs.map((p) => p.key.trim()).filter(Boolean),
        );
        const keys = sourceKeys(srcPairs);
        const selected = new Set(envSync.selected);

        const renderDiffSide = (
          d: ReturnType<typeof diffTokens>,
          side: "old" | "next",
        ): ReactNode =>
          (side === "old" ? d.old : d.next).map((seg, i) => {
            if (seg.kind === "equal") {
              return (
                <span key={i} className="env-diff-eq">
                  {seg.text}
                </span>
              );
            }
            if (seg.kind === "removed") {
              return (
                <span key={i} className="env-diff-del">
                  {seg.text}
                </span>
              );
            }
            return (
              <span key={i} className="env-diff-ins">
                {seg.text}
              </span>
            );
          });

        return (
          <Modal
            open
            title="Sync environment variables"
            className="env-sync-modal"
            onClose={() => setEnvSync(null)}
            footer={
              <>
                <Button variant="ghost" onClick={() => setEnvSync(null)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  disabled={envSync.selected.length === 0}
                  onClick={() => void applyEnvSync()}
                >
                  Copy {envSync.selected.length || ""} selected
                </Button>
              </>
            }
          >
            <div className="env-sync">
              <p className="env-sync-desc">
                Copy selected variables from the source into the target.
                Selected keys are
                <strong className="env-sync-pill add">added</strong>
                if missing or
                <strong className="env-sync-pill replace">replaced</strong>
                if already present. Anything not selected is left untouched —
                nothing is removed.
              </p>
              <div className="env-sync-row">
                <label className="env-sync-label">From</label>
                <Select
                  value={envSync.sourceId}
                  options={envs
                    .filter((e) => e.id !== envSync.targetId)
                    .map((e) => ({
                      id: e.id,
                      label: e.isGlobal ? `${e.name} · global` : e.name,
                    }))}
                  onChange={(id) => {
                    const s = envs.find((e) => e.id === id);
                    if (!s || !target) return;
                    const sp = envDrafts[s.id] ?? parseVars(s.varsJson);
                    const tp =
                      envDrafts[target.id] ?? parseVars(target.varsJson);
                    const existing = new Set(
                      tp.map((p) => p.key.trim()).filter(Boolean),
                    );
                    const ks = sourceKeys(sp);
                    const pick = ks.filter((k) => !existing.has(k));
                    setEnvSync({
                      sourceId: id,
                      targetId: envSync.targetId,
                      selected: pick.length > 0 ? pick : [...ks],
                    });
                  }}
                />
              </div>
              <div className="env-sync-row">
                <label className="env-sync-label">To</label>
                <Select
                  value={envSync.targetId}
                  options={envs
                    .filter((e) => e.id !== envSync.sourceId)
                    .map((e) => ({
                      id: e.id,
                      label: e.isGlobal ? `${e.name} · global` : e.name,
                    }))}
                  onChange={(id) => {
                    const t = envs.find((e) => e.id === id);
                    if (!t || !source) return;
                    const sp =
                      envDrafts[source.id] ?? parseVars(source.varsJson);
                    const tp = envDrafts[t.id] ?? parseVars(t.varsJson);
                    const existing = new Set(
                      tp.map((p) => p.key.trim()).filter(Boolean),
                    );
                    const ks = sourceKeys(sp);
                    const pick = ks.filter((k) => !existing.has(k));
                    setEnvSync({
                      sourceId: envSync.sourceId,
                      targetId: id,
                      selected: pick.length > 0 ? pick : [...ks],
                    });
                  }}
                />
              </div>
              <div className="env-sync-actions">
                <button
                  type="button"
                  className="text-action"
                  onClick={() =>
                    setEnvSync({ ...envSync, selected: [...keys] })
                  }
                >
                  Select all
                </button>
                <button
                  type="button"
                  className="text-action"
                  onClick={() =>
                    setEnvSync({
                      ...envSync,
                      selected: keys.filter((k) => !tgtKeys.has(k)),
                    })
                  }
                >
                  Missing only
                </button>
                <button
                  type="button"
                  className="text-action"
                  onClick={() => setEnvSync({ ...envSync, selected: [] })}
                >
                  Clear
                </button>
              </div>
              <ul className="env-sync-list">
                {keys.length === 0 && (
                  <li className="env-sync-empty">
                    Source has no variables to copy.
                  </li>
                )}
                {keys.map((k) => {
                  const val =
                    srcPairs.find((p) => p.key.trim() === k)?.value ?? "";
                  const tgtVal = tgtPairs.find(
                    (p) => p.key.trim() === k,
                  )?.value;
                  const exists = tgtKeys.has(k);
                  const tagClass = exists ? "replace" : "add";
                  const diffClass = exists
                    ? val === tgtVal
                      ? "same"
                      : "changed"
                    : "added";
                  return (
                    <li key={k}>
                      <label
                        className={`env-sync-item diff-${diffClass}`}
                      >
                        <input
                          type="checkbox"
                          checked={selected.has(k)}
                          onChange={(e) => {
                            const next = new Set(selected);
                            if (e.target.checked) next.add(k);
                            else next.delete(k);
                            setEnvSync({
                              ...envSync,
                              selected: [...next],
                            });
                          }}
                        />
                        <span className="env-sync-key">{k}</span>
                        <span
                          className={`env-sync-tag ${tagClass}`}
                          data-tip={
                            exists
                              ? `Replace existing "${k}" in target with source value`
                              : `Add "${k}" to target as a new variable`
                          }
                        >
                          <span className="env-sync-tag-sign">
                            {exists ? "~" : "+"}
                          </span>
                          {exists ? "replace" : "add"}
                        </span>
                        <code
                          className="env-sync-val"
                          data-tip={
                            exists
                              ? val === tgtVal
                                ? "value is identical — no change"
                                : `old: ${tgtVal ?? ""}\nnew: ${val}`
                              : `new value: ${val}`
                          }
                        >
                          {exists ? (
                            val === tgtVal ? (
                              <span className="env-sync-d-same">
                                <span className="env-sync-d-sign">=</span>
                                <span className="env-sync-d-text">
                                  {val || "—"}
                                </span>
                              </span>
                            ) : (
                              <span className="env-sync-d-change">
                                <span className="env-sync-d-old">
                                  <span className="env-sync-d-sign">−</span>
                                  <span className="env-sync-d-text">
                                    {renderDiffSide(
                                      diffTokens(tgtVal ?? "", val),
                                      "old",
                                    )}
                                  </span>
                                </span>
                                <span className="env-sync-d-mid" aria-hidden>
                                  ·
                                </span>
                                <span className="env-sync-d-new">
                                  <span className="env-sync-d-sign">+</span>
                                  <span className="env-sync-d-text">
                                    {renderDiffSide(
                                      diffTokens(tgtVal ?? "", val),
                                      "next",
                                    )}
                                  </span>
                                </span>
                              </span>
                            )
                          ) : (
                            <span className="env-sync-d-add">
                              <span className="env-sync-d-sign">+</span>
                              <span className="env-sync-d-text">
                                {val || "—"}
                              </span>
                            </span>
                          )}
                        </code>
                      </label>
                    </li>
                  );
                })}
              </ul>
            </div>
          </Modal>
        );
      })()}

      {parentAuthEdit && (
        <Modal
          open
          className="parent-auth-modal"
          title={`Authorization · ${parentAuthEdit.name}`}
          onClose={() => setParentAuthEdit(null)}
          footer={
            <>
              <Button variant="ghost" onClick={() => setParentAuthEdit(null)}>
                Cancel
              </Button>
              <Button variant="primary" onClick={() => void saveParentAuth()}>
                Save
              </Button>
            </>
          }
        >
          <div className="auth-pane">
            <p className="muted" style={{ margin: 0 }}>
              Requests set to “Inherit from parent” inside this {parentAuthEdit.kind} use this auth.
            </p>
            <div className="auth-row">
              <label className="auth-label">Authorization type</label>
              <Select
                className="auth-type-select"
                value={parentAuthEdit.authType}
                options={AUTH_TYPE_OPTIONS.filter(
                  (o) => o.id !== "inherit" || parentAuthEdit.kind === "folder",
                ).map((o) => ({ id: o.id, label: o.label }))}
                onChange={(id) =>
                  setParentAuthEdit({ ...parentAuthEdit, authType: asAuthType(id) })
                }
              />
            </div>
            <AuthFields
              authType={parentAuthEdit.authType}
              authJson={parentAuthEdit.authJson}
              onChange={(authJson) => setParentAuthEdit({ ...parentAuthEdit, authJson })}
              envHover={envHover}
            />
          </div>
        </Modal>
      )}

      {importOpen && (
        <Modal
          open
          className="import-openapi-modal"
          title="Import OpenAPI"
          onClose={closeImportModal}
          footer={
            <>
              <Button
                variant="ghost"
                disabled={importBusy}
                onClick={closeImportModal}
              >
                Close
              </Button>
              <Button
                variant="primary"
                disabled={importBusy || !importText.trim()}
                onClick={() => void importOpenApiSpec()}
              >
                {importBusy ? "Importing…" : "Import"}
              </Button>
            </>
          }
        >
          <div className="import-openapi">
            <div className="import-mode-tabs" role="tablist" aria-label="Import method">
              <button
                type="button"
                role="tab"
                aria-selected={importMode === "file"}
                className={importMode === "file" ? "active" : undefined}
                onClick={() => setImportMode("file")}
              >
                File
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={importMode === "paste"}
                className={importMode === "paste" ? "active" : undefined}
                onClick={() => setImportMode("paste")}
              >
                Paste
              </button>
            </div>

            {importMode === "file" ? (
              <div
                className={`import-drop${importDragOver ? " over" : ""}${importFileName ? " has-file" : ""}`}
                role="button"
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    importFileRef.current?.click();
                  }
                }}
                onClick={() => importFileRef.current?.click()}
                onDragEnter={(e) => {
                  e.preventDefault();
                  setImportDragOver(true);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setImportDragOver(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  if (e.currentTarget === e.target) setImportDragOver(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  setImportDragOver(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f) void takeImportFile(f);
                }}
              >
                <Upload className="import-drop-ico" size={28} strokeWidth={1.5} aria-hidden />
                {importFileName ? (
                  <>
                    <p className="import-drop-title">{importFileName}</p>
                    <p className="import-drop-hint">
                      {importText.length.toLocaleString()} characters · click or drop to replace
                    </p>
                  </>
                ) : (
                  <>
                    <p className="import-drop-title">
                      Drop file here or click to browse
                    </p>
                    <p className="import-drop-hint">
                      Supports JSON, YAML, YML · OpenAPI 3.x · Max 100 MB
                    </p>
                  </>
                )}
                <Button
                  variant="secondary"
                  size="sm"
                  className="import-browse-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    importFileRef.current?.click();
                  }}
                >
                  Browse files
                </Button>
                <input
                  ref={importFileRef}
                  type="file"
                  accept=".json,.yaml,.yml,application/json,text/yaml,text/x-yaml"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void takeImportFile(f);
                    e.target.value = "";
                  }}
                />
              </div>
            ) : (
              <label className="import-paste">
                <span className="import-paste-label">OpenAPI JSON or YAML</span>
                <textarea
                  className="import-paste-area"
                  spellCheck={false}
                  placeholder={'{\n  "openapi": "3.0.3",\n  "info": { "title": "…" },\n  "paths": { … }\n}'}
                  value={importText}
                  onChange={(e) => {
                    setImportText(e.target.value);
                    setImportFileName(null);
                    setImportError(null);
                  }}
                />
              </label>
            )}

            {importError && (
              <p className="import-error" role="alert">
                {importError}
              </p>
            )}
          </div>
        </Modal>
      )}

      {runToast && (
        <div className="export-toast" role="status">
          <div className="export-toast-text">
            <span className="export-toast-title">
              {runBusy ? "Running…" : "Run finished"}
            </span>
            <span className="export-toast-path">{runToast}</span>
          </div>
          <button
            type="button"
            className="export-toast-close"
            aria-label="Dismiss"
            onClick={() => setRunToast(null)}
          >
            <X {...Ism} />
          </button>
        </div>
      )}

      {exportToast && (
        <div
          className={`export-toast${runToast ? " export-toast-stack" : ""}`}
          role="status"
        >
          <FileUp {...I} aria-hidden />
          <div className="export-toast-text">
            <span className="export-toast-title">Collection exported</span>
            <span className="export-toast-path mono" data-tip={exportToast.path}>
              {exportToast.path}
            </span>
            {exportToast.revealError && (
              <span className="export-toast-err" role="alert">
                {exportToast.revealError}
              </span>
            )}
          </div>
          <button
            type="button"
            className="text-action"
            onClick={() => {
              void invoke("reveal_path", { path: exportToast.path })
                .then(() =>
                  setExportToast({ path: exportToast.path }),
                )
                .catch((e) =>
                  setExportToast({
                    path: exportToast.path,
                    revealError: String(e),
                  }),
                );
            }}
          >
            Show in folder
          </button>
          <button
            type="button"
            className="export-toast-close"
            aria-label="Dismiss"
            onClick={() => setExportToast(null)}
          >
            <X {...Ism} />
          </button>
        </div>
      )}

      {updateToast && (
        <div
          className={`export-toast${
            exportToast || runToast ? " export-toast-stack" : ""
          }`}
          role="status"
        >
          <ArrowUpCircle {...I} aria-hidden />
          <div className="export-toast-text">
            <span className="export-toast-title">
              Update available · {updateToast.version}
            </span>
            <span className="export-toast-path">
              Download the installer from GitHub Releases
            </span>
          </div>
          <button
            type="button"
            className="text-action"
            onClick={() => void openUrl(updateToast.url || RELEASES_PAGE)}
          >
            Download
          </button>
          <button
            type="button"
            className="export-toast-close"
            aria-label="Dismiss"
            onClick={() => {
              setDismissedUpdate(updateToast.version);
              setUpdateToast(null);
            }}
          >
            <X {...Ism} />
          </button>
        </div>
      )}

      <footer className="statusbar">
        <div className="statusbar-left">
          <span>Local-first · no account</span>
          <div className="mcp-status-wrap" ref={mcpLogPopRef}>
            <button
              type="button"
              className="mcp-status-btn"
              data-tip="MCP bridge status — click for logs"
              onClick={() => {
                if (mcpLogsOpen) setMcpLogsOpen(false);
                else openMcpLogs();
              }}
            >
              <span
                className={`mcp-dot ${mcpStatus?.running ? "ok" : "bad"}`}
                aria-hidden
              />
              Inpost MCP{" "}
              {mcpStatus == null
                ? "…"
                : mcpStatus.running
                  ? `· :${mcpStatus.port}`
                  : "· down"}
            </button>
            {mcpLogsOpen && (
              <div className="mcp-log-pop" role="dialog" aria-label="MCP logs">
                <div className="mcp-log-head">
                  <strong>MCP bridge log</strong>
                  <span className="muted">
                    {mcpStatus?.running
                      ? `listening :${mcpStatus.port}`
                      : "not running"}
                  </span>
                </div>
                <ul className="mcp-log-list">
                  {mcpLogs.length === 0 && (
                    <li className="muted">No requests yet — waiting for agents.</li>
                  )}
                  {mcpLogs.map((e, i) => (
                    <li key={`${e.at}-${i}`}>
                      <span className="mcp-log-time">
                        {new Date(e.at).toLocaleTimeString()}
                      </span>
                      <span
                        className={`mcp-log-status ${
                          e.status >= 400 ? "bad" : "ok"
                        }`}
                      >
                        {e.status}
                      </span>
                      <span className="mcp-log-msg mono">
                        {e.method} {e.path}
                        {e.detail ? ` — ${e.detail}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
        <span
          className="muted mono truncate"
          data-tip={resolvedUrl.trim() || undefined}
        >
          {resolvedUrl.trim() || "—"}
        </span>
      </footer>
    </div>
  );
}

export default App;

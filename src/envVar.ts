/** `{{var}}` tokenization + lookup for URL/header highlighting. */

export type UrlToken =
  | { kind: "text"; text: string }
  | { kind: "var"; text: string; name: string; start: number; end: number };

const VAR_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;

export function tokenizeUrl(raw: string): UrlToken[] {
  const out: UrlToken[] = [];
  let last = 0;
  const re = new RegExp(VAR_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    if (m.index > last) {
      out.push({ kind: "text", text: raw.slice(last, m.index) });
    }
    out.push({
      kind: "var",
      text: m[0],
      name: m[1].trim(),
      start: m.index,
      end: m.index + m[0].length,
    });
    last = m.index + m[0].length;
  }
  if (last < raw.length) out.push({ kind: "text", text: raw.slice(last) });
  if (out.length === 0 && raw) out.push({ kind: "text", text: raw });
  return out;
}

/** Value for `name` from active then global maps (active wins). */
export function resolveVar(
  name: string,
  active: Record<string, string>,
  global: Record<string, string> = {},
): { value: string; source: "active" | "global" | "missing" } {
  if (Object.prototype.hasOwnProperty.call(active, name)) {
    return { value: active[name], source: "active" };
  }
  if (Object.prototype.hasOwnProperty.call(global, name)) {
    return { value: global[name], source: "global" };
  }
  return { value: "", source: "missing" };
}

export function pairsToMap(
  pairs: { key: string; value: string; enabled?: boolean }[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of pairs) {
    if (p.enabled === false) continue;
    const k = p.key.trim();
    if (k) out[k] = p.value;
  }
  return out;
}

/** Resolve `{{key}}` tokens. Missing keys are left as-is. Active wins over global. */
export function substituteVars(
  input: string,
  active: Record<string, string>,
  global: Record<string, string> = {},
): string {
  return input.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (m, key: string) => {
    if (Object.prototype.hasOwnProperty.call(active, key)) return active[key];
    if (Object.prototype.hasOwnProperty.call(global, key)) return global[key];
    return m;
  });
}

type QueryPair = { key: string; value: string; enabled?: boolean; description?: string };

const emptyQuery = (): QueryPair => ({ key: "", value: "", enabled: true });

/** Parse `?a=1&b=2` from a URL into pair rows (all enabled — URLs can't store the flag). */
export function splitUrl(url: string): { base: string; query: QueryPair[] } {
  const i = url.indexOf("?");
  if (i < 0) return { base: url, query: [emptyQuery()] };
  const base = url.slice(0, i);
  const query = url
    .slice(i + 1)
    .split("&")
    .filter(Boolean)
    .map((part) => {
      const eq = part.indexOf("=");
      if (eq < 0) {
        try {
          return { key: decodeURIComponent(part), value: "", enabled: true };
        } catch {
          return { key: part, value: "", enabled: true };
        }
      }
      try {
        return {
          key: decodeURIComponent(part.slice(0, eq)),
          value: decodeURIComponent(part.slice(eq + 1)),
          enabled: true,
        };
      } catch {
        return {
          key: part.slice(0, eq),
          value: part.slice(eq + 1),
          enabled: true,
        };
      }
    });
  return {
    base,
    query: query.length ? query : [emptyQuery()],
  };
}

/** Build URL with only enabled query rows (disabled stay in the Params table, not here). */
export function joinUrl(base: string, query: QueryPair[]): string {
  const qs = query
    .filter((p) => p.enabled !== false && p.key.trim())
    .map((p) => {
      const k = encodeQueryPart(p.key);
      // Omit `=` when value is empty so typing `?foo` in the URL bar round-trips
      // (join→split→join) without forcing `?foo=` on every keystroke.
      return p.value === "" ? k : `${k}=${encodeQueryPart(p.value)}`;
    })
    .join("&");
  return qs ? `${base}?${qs}` : base;
}

/** Rows rebuilt from text (URL, "Edit as text") keep what the text can't say: description, tick. */
export function keepRowMeta<T extends { key: string }>(prev: T[], next: T[]): T[] {
  const left = [...prev];
  return next.map((row) => {
    const i = left.findIndex((p) => p.key === row.key);
    return i < 0 ? row : { ...left.splice(i, 1)[0], ...row };
  });
}

/**
 * URL-bar edit → Params table: take enabled rows from the URL, keep previously
 * disabled rows that aren't named in the new URL (same as headers / Postman).
 */
export function mergeQueryFromUrl(prev: QueryPair[], fromUrl: QueryPair[]): QueryPair[] {
  const enabled = keepRowMeta(prev, fromUrl.filter((p) => p.key.trim()));
  const keys = new Set(enabled.map((p) => p.key));
  const disabled = prev.filter(
    (p) => p.enabled === false && p.key.trim() && !keys.has(p.key),
  );
  const merged = [...enabled, ...disabled];
  const last = merged[merged.length - 1];
  if (!merged.length || last.key || last.value) merged.push(emptyQuery());
  return merged;
}

/**
 * Percent-encode a query key/value while leaving `{{var}}` tokens literal.
 * encodeURIComponent turns `{{` into `%7B%7B`, which breaks URL-bar hover
 * highlighting and env substitution — keep those spans intact.
 */
export function encodeQueryPart(s: string): string {
  const re = /\{\{\s*[^{}]+?\s*\}\}/g;
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) {
    out += encodeURIComponent(s.slice(last, m.index));
    out += m[0];
    last = m.index + m[0].length;
  }
  out += encodeURIComponent(s.slice(last));
  return out;
}

/** Replace `:name` and `{name}` (not `{{name}}`) path placeholders. */
export function applyPathVars(
  url: string,
  pairs: { key: string; value: string; enabled?: boolean }[],
): string {
  let out = url;
  for (const p of pairs) {
    if (p.enabled === false) continue;
    const k = p.key.trim();
    if (!k) continue;
    out = replaceSingleBraces(out, k, p.value);
    out = out.split(`:${k}`).join(p.value);
  }
  return out;
}

function replaceSingleBraces(url: string, name: string, value: string): string {
  const needle = `{${name}}`;
  let out = "";
  let i = 0;
  while (i < url.length) {
    const at = url.indexOf(needle, i);
    if (at < 0) {
      out += url.slice(i);
      break;
    }
    const beforeOk = at === 0 || url[at - 1] !== "{";
    const after = at + needle.length;
    const afterOk = after >= url.length || url[after] !== "}";
    if (beforeOk && afterOk) {
      out += url.slice(i, at) + value;
      i = after;
    } else {
      out += url.slice(i, at + 1);
      i = at + 1;
    }
  }
  return out;
}

/**
 * Same order as the Rust send path: env-sub path values → apply path vars →
 * env-sub the final URL. Missing `{{vars}}` stay as tokens.
 */
export function resolveRequestUrl(
  url: string,
  pathPairs: { key: string; value: string; enabled?: boolean }[],
  active: Record<string, string>,
  global: Record<string, string> = {},
): string {
  const path = pathPairs.map((p) => ({
    ...p,
    value: substituteVars(p.value, active, global),
  }));
  return substituteVars(applyPathVars(url, path), active, global);
}

/**
 * Resolve `{{vars}}` in history snapshot pair rows (`[k,v]` or `{key,value,…}`).
 * Used when writing request_json and when rendering older template snapshots.
 */
export function substituteInPairsJson(
  raw: unknown,
  active: Record<string, string>,
  global: Record<string, string> = {},
): unknown {
  if (!Array.isArray(raw)) return raw;
  return raw.map((row) => {
    if (Array.isArray(row) && row.length >= 2) {
      const next = row.slice();
      next[0] = substituteVars(String(row[0] ?? ""), active, global);
      next[1] = substituteVars(String(row[1] ?? ""), active, global);
      return next;
    }
    if (row && typeof row === "object") {
      const o = row as Record<string, unknown>;
      return {
        ...o,
        key: substituteVars(String(o.key ?? ""), active, global),
        value: substituteVars(String(o.value ?? ""), active, global),
      };
    }
    return row;
  });
}

// Runnable self-check: `npx tsx src/envVar.ts`
declare const process: { argv: string[] } | undefined;
if (typeof process !== "undefined" && process.argv[1]?.includes("envVar")) {
  const t = tokenizeUrl("{{baseUrl}}/api/{{id}}");
  console.assert(t.length === 3, `tokens ${t.length}`);
  console.assert(t[0].kind === "var" && t[0].name === "baseUrl", "baseUrl");
  console.assert(t[1].kind === "text" && t[1].text === "/api/", "text");
  console.assert(t[2].kind === "var" && t[2].name === "id", "id");

  const spaced = tokenizeUrl("{{ base_url }}/x");
  console.assert(
    spaced[0].kind === "var" && spaced[0].name === "base_url",
    "trim name",
  );

  const r = resolveVar("a", { a: "1" }, { a: "g", b: "2" });
  console.assert(r.source === "active" && r.value === "1", "active wins");
  console.assert(resolveVar("b", {}, { b: "2" }).source === "global", "global");
  console.assert(resolveVar("z", {}, {}).source === "missing", "missing");

  console.assert(
    Object.keys(pairsToMap([{ key: " x ", value: "y", enabled: true }]))[0] ===
      "x",
    "trim key",
  );

  console.assert(
    substituteVars("{{baseUrl}}/v1?t={{token}}", { baseUrl: "https://a" }, { token: "g" }) ===
      "https://a/v1?t=g",
    "substitute active+global",
  );
  console.assert(
    substituteVars("{{missing}}/x", {}, {}) === "{{missing}}/x",
    "missing left intact",
  );
  console.assert(
    encodeQueryPart("{{limit}}") === "{{limit}}",
    "encode keeps {{var}}",
  );
  console.assert(
    encodeQueryPart("a b{{limit}}c d") === "a%20b{{limit}}c%20d",
    "encode around {{var}}",
  );
  console.assert(
    encodeQueryPart("x&y") === "x%26y",
    "encode still escapes &",
  );
  console.assert(
    tokenizeUrl("?limit={{limit}}&offset={{offset}}").filter((t) => t.kind === "var")
      .length === 2,
    "tokenize query vars",
  );
  console.assert(
    applyPathVars("https://x/{{id}}/:id/{id}", [{ key: "id", value: "3" }]) ===
      "https://x/{{id}}/3/3",
    "path vars skip {{id}}",
  );
  console.assert(
    resolveRequestUrl(
      "{{baseUrl}}/type/:id",
      [{ key: "id", value: "{{typeId}}" }],
      { baseUrl: "https://pokeapi.co/api/v2", typeId: "3" },
    ) === "https://pokeapi.co/api/v2/type/3",
    "resolve pipeline",
  );
  console.assert(
    JSON.stringify(
      substituteInPairsJson(
        [
          ["A", "{{t}}"],
          { key: "{{k}}", value: "{{t}}", enabled: true },
        ],
        { t: "1", k: "X" },
      ),
    ) === JSON.stringify([["A", "1"], { key: "X", value: "1", enabled: true }]),
    "substitute pairs json",
  );

  const { base, query: q0 } = splitUrl("https://a.b/c?x=1&y=2");
  console.assert(base === "https://a.b/c" && q0.length === 2 && q0[0].key === "x", "splitUrl");
  console.assert(
    joinUrl(base, [
      { key: "x", value: "1", enabled: true },
      { key: "y", value: "2", enabled: false },
    ]) === "https://a.b/c?x=1",
    "joinUrl skips disabled",
  );
  console.assert(
    joinUrl("https://a.b/c", [{ key: "foo", value: "", enabled: true }]) ===
      "https://a.b/c?foo",
    "joinUrl omits = for empty value",
  );
  console.assert(
    splitUrl("https://a.b/c?foo").query[0].key === "foo" &&
      splitUrl("https://a.b/c?foo").query[0].value === "",
    "splitUrl key-only query",
  );
  console.assert(
    joinUrl(
      "https://a.b/c",
      mergeQueryFromUrl(
        [emptyQuery()],
        splitUrl("https://a.b/c?a=1&b=2").query,
      ),
    ) === "https://a.b/c?a=1&b=2",
    "URL↔Params round-trip",
  );
  const merged = mergeQueryFromUrl(
    [
      { key: "x", value: "1", enabled: true, description: "page" },
      { key: "dbg", value: "1", enabled: false },
      emptyQuery(),
    ],
    splitUrl("https://a.b/c?x=9").query,
  );
  console.assert(
    merged.some((p) => p.key === "x" && p.value === "9" && p.enabled !== false) &&
      merged.some((p) => p.key === "dbg" && p.enabled === false),
    "merge keeps disabled across URL edit",
  );
  console.assert(merged[0].description === "page", "merge keeps descriptions across URL edit");
  const rows = keepRowMeta<QueryPair>(
    [
      { key: "a", value: "1", description: "first" },
      { key: "a", value: "2", enabled: false, description: "second" },
    ],
    [{ key: "a", value: "9" }, { key: "a", value: "2" }, { key: "b", value: "" }],
  );
  console.assert(
    rows.map((r) => `${r.value}:${r.description}:${r.enabled}`).join() ===
      "9:first:undefined,2:second:false,:undefined:undefined",
    "keepRowMeta matches repeated keys in order",
  );

  console.log("envVar self-check ok");
}

// The `inpost` API (alias `pm`) a request script sees. `script.rs` evaluates this file and
// calls it with the input; it returns a function that collects what the script changed.
(function (inputJson, native) {
  const input = JSON.parse(inputJson);
  const out = { environment: {}, globals: {}, tests: [], console: [] };
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

  // Reading a name that isn't there throws. Otherwise a mistyped check would silently pass.
  const strict = (target, path) =>
    new Proxy(target, {
      get(t, k) {
        if (typeof k === "symbol" || k in t || k === "toJSON" || k === "then") return t[k];
        throw new Error(`${path}.${k} isn't supported in Inpost scripts`);
      },
      set(t, k, v) {
        if (!(k in t)) throw new Error(`${path}.${String(k)} can't be set in Inpost scripts`);
        t[k] = v;
        return true;
      },
    });

  const show = (v) => {
    if (typeof v === "string") return v;
    if (v instanceof Error) return `${v.name}: ${v.message}`;
    if (typeof v === "function") return `[function ${v.name}]`;
    try {
      const s = JSON.stringify(v);
      return s === undefined ? String(v) : s;
    } catch {
      return String(v);
    }
  };
  const short = (v) => {
    const s = typeof v === "string" ? JSON.stringify(v) : show(v);
    return s.length > 200 ? s.slice(0, 200) + "…" : s;
  };

  // ---- console ----
  const log = (prefix) => (...args) => {
    if (out.console.length === 500) out.console.push("… more output not shown");
    if (out.console.length > 500) return;
    const line = prefix + args.map(show).join(" ");
    out.console.push(line.length > 10000 ? line.slice(0, 10000) + "…" : line);
  };
  globalThis.console = {
    log: log(""), info: log(""), debug: log(""), warn: log("warn: "), error: log("error: "),
  };

  // ---- variables ----
  const { active, globals, locals } = input;
  const toValue = (name, v) => {
    if (v === undefined) throw new Error(`variable "${name}": the value is undefined`);
    if (v === null) return "";
    return typeof v === "object" ? JSON.stringify(v) : String(v);
  };
  const scope = (vars, writes, path) =>
    strict(
      {
        get: (k) => (own(vars, k) ? vars[k] : undefined),
        has: (k) => own(vars, k),
        set: (k, v) => {
          if (typeof k !== "string" || !k.trim()) throw new Error(`${path}.set needs a variable name`);
          vars[k] = toValue(k, v);
          if (writes) writes[k] = vars[k];
        },
        unset: (k) => {
          delete vars[k];
          if (writes) writes[k] = null;
        },
        toObject: () => ({ ...vars }),
      },
      path,
    );
  const lookup = (k) => [locals, active, globals].find((vars) => own(vars, k))?.[k];
  const variables = strict(
    {
      get: lookup,
      has: (k) => lookup(k) !== undefined,
      // For this request only: never saved.
      set: scope(locals, null, "inpost.variables").set,
      unset: (k) => void delete locals[k],
      replaceIn: (s) =>
        String(s).replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (all, k) => lookup(k) ?? all),
      toObject: () => ({ ...globals, ...active, ...locals }),
    },
    "inpost.variables",
  );

  // ---- headers ----
  const headerList = (rows, path, editable) => {
    const same = (a, b) => a.toLowerCase() === String(b).toLowerCase();
    const remove = (name) => {
      for (let i = rows.length - 1; i >= 0; i--) if (same(rows[i][0], name)) rows.splice(i, 1);
    };
    const row = (a, b) => (a && typeof a === "object" ? [String(a.key), String(a.value)] : [String(a), String(b)]);
    const list = {
      get: (name) => {
        const hits = rows.filter(([k]) => same(k, name));
        return hits.length ? hits.map(([, v]) => v).join(", ") : undefined;
      },
      has: (name) => rows.some(([k]) => same(k, name)),
      all: () => rows.map(([key, value]) => ({ key, value })),
      toObject: () => Object.fromEntries(rows),
    };
    if (editable) {
      list.add = (a, b) => void rows.push(row(a, b));
      list.upsert = (a, b) => {
        const next = row(a, b);
        remove(next[0]);
        rows.push(next);
      };
      list.set = list.upsert;
      list.remove = remove;
    }
    return strict(list, path);
  };

  // ---- request ----
  const editable = !input.response;
  const req = input.request;
  const field = (name) => ({
    enumerable: true,
    get: () => req[name],
    set: (v) => {
      if (!editable) throw new Error("the request was already sent; change it in the pre-request script");
      req[name] = String(v);
    },
  });
  const setBody = (v) => {
    if (!editable) throw new Error("the request was already sent; change it in the pre-request script");
    if (req.bodyType === "urlencoded" || req.bodyType === "multipart") {
      throw new Error("a script can't replace a form body; use {{variables}} in the form fields");
    }
    req.body = typeof v === "string" ? v : JSON.stringify(v);
    if (req.bodyType === "none") req.bodyType = typeof v === "string" ? "text" : "json";
  };
  const body = strict(
    Object.defineProperties(
      { update: setBody, toString: () => req.body },
      {
        raw: { enumerable: true, get: () => req.body, set: setBody },
        mode: { enumerable: true, get: () => req.bodyType },
      },
    ),
    "inpost.request.body",
  );
  const request = strict(
    Object.defineProperties(
      { headers: headerList(req.headers, "inpost.request.headers", editable) },
      {
        method: field("method"),
        url: field("url"),
        body: { enumerable: true, get: () => body, set: setBody },
      },
    ),
    "inpost.request",
  );

  // ---- expect ----
  const typeOf = (v) => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);
  const equal = (a, b) => {
    if (Object.is(a, b) || a === b) return true;
    if (typeOf(a) !== typeOf(b) || typeof a !== "object" || a === null) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((k) => own(b, k) && equal(a[k], b[k]));
  };
  const WORDS = ["to", "be", "been", "is", "that", "which", "and", "has", "have", "with", "at", "of", "same", "does"];
  const expect = (got, label, not = false, deep = false) => {
    const next = (value, n = not, d = deep) => expect(value, label, n, d);
    const check = (pass, text) => {
      if (!!pass === not) {
        throw new Error(`${label ? label + ": " : ""}expected ${short(got)} ${not ? "not " : ""}${text}`);
      }
      return next(got);
    };
    const number = (v) => {
      if (typeof v !== "number") throw new Error(`expected a number, got ${short(v)}`);
      return v;
    };
    const size = () => {
      const n = got?.length;
      if (typeof n !== "number") throw new Error(`expected something with a length, got ${short(got)}`);
      return n;
    };
    const m = {};
    const names = (list, fn) => list.forEach((n) => (m[n] = fn));
    const words = (list, get) =>
      list.forEach((n) => Object.defineProperty(m, n, { enumerable: true, get }));
    words(WORDS, () => next(got));
    words(["not"], () => next(got, !not));
    words(["deep"], () => next(got, not, true));
    words(["ok"], () => check(got, "to be truthy"));
    words(["true"], () => check(got === true, "to be true"));
    words(["false"], () => check(got === false, "to be false"));
    words(["null"], () => check(got === null, "to be null"));
    words(["undefined"], () => check(got === undefined, "to be undefined"));
    words(["exist"], () => check(got !== null && got !== undefined, "to exist"));
    words(["empty"], () =>
      check((typeOf(got) === "object" ? Object.keys(got).length : size()) === 0, "to be empty"));
    names(["equal", "equals", "eq"], (v) => check(deep ? equal(got, v) : got === v, `to equal ${short(v)}`));
    names(["eql", "eqls"], (v) => check(equal(got, v), `to deeply equal ${short(v)}`));
    names(["above", "greaterThan", "gt"], (v) => check(number(got) > number(v), `to be above ${short(v)}`));
    names(["below", "lessThan", "lt"], (v) => check(number(got) < number(v), `to be below ${short(v)}`));
    names(["least", "gte"], (v) => check(number(got) >= number(v), `to be at least ${short(v)}`));
    names(["most", "lte"], (v) => check(number(got) <= number(v), `to be at most ${short(v)}`));
    names(["within"], (a, b) => check(number(got) >= a && number(got) <= b, `to be within ${a}..${b}`));
    names(["a", "an"], (t) => check(typeOf(got) === String(t).toLowerCase(), `to be of type ${t}`));
    names(["match"], (re) => check(re.test(String(got)), `to match ${re}`));
    names(["oneOf"], (list) => check(list.some((v) => v === got), `to be one of ${short(list)}`));
    names(["length", "lengthOf"], (n) => check(size() === n, `to have length ${n}`));
    names(["include", "includes", "contain", "contains"], (v) => {
      const kind = typeOf(got);
      if (kind === "string") return check(got.includes(v), `to include ${short(v)}`);
      if (kind === "array") {
        return check(got.some((x) => (deep ? equal(x, v) : x === v)), `to include ${short(v)}`);
      }
      if (kind === "object" && typeOf(v) === "object") {
        return check(Object.keys(v).every((k) => own(got, k) && equal(got[k], v[k])), `to include ${short(v)}`);
      }
      throw new Error(`can't check what ${short(got)} includes`);
    });
    names(["property"], (...args) => {
      const [k, v] = args;
      const has = got !== null && got !== undefined && k in Object(got);
      const pass = has && (args.length < 2 || (deep ? equal(got[k], v) : got[k] === v));
      check(pass, `to have property ${short(k)}${args.length < 2 ? "" : ` equal to ${short(v)}`}`);
      return next(has ? got[k] : undefined, false);
    });
    names(["keys"], (...ks) =>
      check(equal(Object.keys(got).sort(), ks.flat().map(String).sort()), `to have keys ${short(ks.flat())}`));
    return strict(m, "expect(…)");
  };

  // ---- response ----
  const makeResponse = (res) => {
    const headers = headerList(res.headers, "inpost.response.headers", false);
    const json = () => {
      try {
        return JSON.parse(res.body);
      } catch {
        throw new Error("the response body is not JSON");
      }
    };
    const have = strict(
      {
        status: (want) =>
          void expect(typeof want === "number" ? res.status : res.statusText, "status").to.equal(want),
        header: (name, ...v) => {
          expect(headers.has(name), `header ${name} is present`).to.equal(true);
          if (v.length) expect(headers.get(name), `header ${name}`).to.equal(v[0]);
        },
        body: (...v) => void (v.length ? expect(res.body).to.equal(v[0]) : expect(res.body).not.empty),
        jsonBody: (...v) => void (v.length ? expect(json()).to.eql(v[0]) : json()),
      },
      "inpost.response.to.have",
    );
    const be = {};
    const status = (name, pass) =>
      Object.defineProperty(be, name, {
        enumerable: true,
        get: () => {
          if (!pass(res.status)) throw new Error(`expected the response to be ${name}, got status ${res.status}`);
        },
      });
    status("ok", (s) => s >= 200 && s < 300);
    status("success", (s) => s >= 200 && s < 300);
    status("clientError", (s) => s >= 400 && s < 500);
    status("serverError", (s) => s >= 500);
    status("notFound", (s) => s === 404);
    status("unauthorized", (s) => s === 401);
    status("forbidden", (s) => s === 403);
    status("badRequest", (s) => s === 400);
    return strict(
      {
        code: res.status,
        status: res.statusText,
        responseTime: res.elapsedMs,
        responseSize: res.sizeBytes,
        headers,
        text: () => res.body,
        json,
        to: strict({ have, be: strict(be, "inpost.response.to.be") }, "inpost.response.to"),
      },
      "inpost.response",
    );
  };

  // ---- test ----
  const test = (name, fn) => {
    const row = { name: String(name), passed: true, message: "" };
    try {
      if (typeof fn !== "function") throw new Error("test needs a name and a function");
      const result = fn();
      if (result && typeof result.then === "function") {
        throw new Error("async tests aren't supported; use a plain function");
      }
    } catch (e) {
      row.passed = false;
      row.message = e instanceof Error ? e.message : show(e);
    }
    out.tests.push(row);
  };

  const api = {
    environment: scope(active, out.environment, "inpost.environment"),
    globals: scope(globals, out.globals, "inpost.globals"),
    variables,
    request,
    test,
    expect: (v, label) => expect(v, label),
    // encoding: "hex" (default), "base64" or "base64url"
    crypto: strict(
      {
        sha256: (text, encoding = "hex") => native.sha256(String(text), encoding),
        hmacSha256: (key, text, encoding = "hex") => native.hmacSha256(String(key), String(text), encoding),
      },
      "inpost.crypto",
    ),
    base64: strict(
      {
        encode: (text) => native.base64Encode(String(text)),
        decode: (text) => native.base64Decode(String(text)),
      },
      "inpost.base64",
    ),
    get response() {
      throw new Error("inpost.response is only available in the post-response script");
    },
  };
  if (input.response) Object.defineProperty(api, "response", { value: makeResponse(input.response) });
  globalThis.inpost = globalThis.pm = strict(api, "inpost");

  return () => JSON.stringify({ ...out, locals, request: req });
});

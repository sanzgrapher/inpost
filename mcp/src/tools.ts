import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { bridge, toolText } from "./bridge.js";

type RequestRow = {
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
  queryJson?: string;
  /** Post-response extractors: [{"key":"bookingId","value":"$.data.id","enabled":true}] */
  extractorsJson?: string;
  /** Response tests: [{"key":"status","value":"200","enabled":true}] */
  testsJson?: string;
  preRequestScript?: string;
  postResponseScript?: string;
  sortOrder?: number;
};

type ExampleRow = {
  id: string;
  exampleName: string;
  method: string;
  url: string;
  status?: number | null;
  statusText?: string | null;
  headersJson?: string | null;
  body?: string | null;
};

type EnvRow = {
  id: string;
  name: string;
  workspaceId: string;
  isGlobal: boolean;
  isActive: boolean;
  varsJson: string;
};

/**
 * Shared agent guidance: docs are OpenAPI-valid CommonMark, not rich-text JSON.
 * Kept short enough for tool descriptions but explicit about can / cannot.
 */
const DOC_FIELD_GUIDE = [
  "Documentation is CommonMark Markdown stored as a plain string.",
  "OpenAPI mapping: request.description → operation.description; collection.description → info.description.",
  "ALLOWED: # headings, paragraphs, **bold**, *italic*, ~~strike~~, -/* lists, 1. numbered lists, > quotes,",
  "`inline code`, fenced ```code blocks```, [links](https://…), ![images](https://…) via remote URL only, --- rules.",
  "NOT AVAILABLE: raw HTML/script (escaped, never executed); Editor.js / rich-text JSON; uploaded or pasted image files",
  "(no local image hosting — use https URLs); folder-level docs; structured OpenAPI schemas/examples inside the field",
  "(use request body/headers/auth fields for those). Empty string clears the docs.",
].join(" ");

const descriptionParam = z
  .string()
  .optional()
  .describe(
    "Markdown documentation for this request (OpenAPI operation.description). " +
      DOC_FIELD_GUIDE,
  );

const SCRIPT_GUIDE = [
  "Synchronous only. API: inpost.* (pm.* is the same object).",
  "environment / globals: get, set, unset, has (saved); variables: get, set (this request only), replaceIn;",
  "crypto.sha256(text, encoding), crypto.hmacSha256(key, text, encoding) with encoding hex | base64 | base64url; base64.encode/decode; console.log (returned as console).",
  "NOT AVAILABLE: sendRequest, require, CryptoJS, timers, files, network. Unknown inpost.* names throw. Limit 5 seconds.",
].join(" ");

const requestFields = {
  headersJson: z
    .string()
    .optional()
    .describe(
      'JSON string. Canonical: [{"key":"Accept","value":"application/json","enabled":true},{"key":"X-Debug","value":"1","enabled":false}]. ' +
        "enabled:false rows are stored (shown unchecked in the app) but not sent; missing enabled = true. " +
        'Also accepted and converted on save: [["Accept","application/json"]], {"Accept":"application/json"}, ' +
        "Postman/Insomnia {key|name,value,disabled}, Hoppscotch {key,value,active}. Anything else is rejected with an error. " +
        "Keys and values support {{envVar}}. When not set, send adds Content-Type (application/json for json, text/plain for text; urlencoded/multipart always override), Accept: */* and User-Agent: Inpost/<version>. Invalid names (spaces, braces) or values (line breaks) fail the send with an error naming the header.",
    ),
  body: z.string().optional().describe("Raw body for bodyType json/text (supports {{envVar}})."),
  bodyType: z
    .enum(["none", "json", "text", "urlencoded", "multipart"])
    .optional()
    .describe(
      "Defaults to json when body is given, else none. urlencoded/multipart read bodyPairsJson and set Content-Type themselves.",
    ),
  bodyPairsJson: z
    .string()
    .optional()
    .describe(
      'Form fields for urlencoded/multipart: [{"key":"name","value":"Ada","type":"text","enabled":true}] (same formats and enabled:false rule as headersJson). ' +
        'Multipart type "file": value = absolute filesystem path on this machine (supports {{var}}); bytes are read and uploaded at send.',
    ),
  authType: z
    .enum(["inherit", "none", "bearer", "basic", "apikey"])
    .optional()
    .describe(
      "Defaults to none. inherit = use the nearest folder/collection auth (set with set_parent_auth).",
    ),
  authJson: z
    .string()
    .optional()
    .describe(
      'bearer: {"token":"…"} · basic: {"username":"…","password":"…"} · apikey: {"key":"X-Api-Key","value":"…","in":"header"|"query"}. Supports {{envVar}}.',
    ),
  pathVarsJson: z
    .string()
    .optional()
    .describe('Values for :id / {id} URL placeholders: [{"key":"id","value":"42"}].'),
  queryJson: z
    .string()
    .optional()
    .describe(
      'Query params: [{"key":"limit","value":"20","enabled":true},{"key":"debug","value":"1","enabled":false}] ' +
        "(same formats and enabled:false rule as headersJson). enabled:false rows stay in the Params table but are omitted from the URL / send. " +
        "When omitted on create, params are taken from the URL query string.",
    ),
  extractorsJson: z
    .string()
    .optional()
    .describe(
      'Post-response extractors (same row shape as headersJson / queryJson). ' +
        'Canonical: [{"key":"bookingId","value":"$.data.id","enabled":true},{"key":"slot","value":"$.data.slot","enabled":false}]. ' +
        "enabled:false rows stay in the Extract table (unchecked) but are not written to the env — same rule as Params/Headers. " +
        "key = env var name; value = JSONPath ($.a.b, $.items[0].id, $[\"a\"]['b'], $.items[*].id → JSON array). Missing paths are skipped. " +
        "Applied by run_request / run_folder / run_collection and the UI Send.",
    ),
  testsJson: z
    .string()
    .optional()
    .describe(
      'Checks run on every response (same row shape as extractorsJson): [{"key":"status","value":"200"},{"key":"$.data.id","value":"exists"},{"key":"time","value":"< 500"},{"key":"header Content-Type","value":"contains json"}]. ' +
        "key = status | time (ms) | body | header <Name> | JSONPath. " +
        "value = x (equals) | != x | < n | <= n | > n | >= n | contains x | exists | missing; status also takes 2xx. {{vars}} work in value. " +
        "enabled:false rows are skipped. Results come back as tests: [{name, passed, message}].",
    ),
  preRequestScript: z
    .string()
    .optional()
    .describe(
      "JavaScript run before sending, for what {{vars}} can't do (signatures, computed values, conditions). " +
        SCRIPT_GUIDE +
        " Here inpost.request is editable: method, url, headers.add/upsert/remove, body.raw (json/text bodies; form fields: use variables.set + {{var}}). " +
        "url, headers and body still contain {{vars}}; resolve with inpost.variables.replaceIn(text). An error stops the send. " +
        'Example: inpost.request.headers.upsert("X-Signature", inpost.crypto.hmacSha256(inpost.environment.get("secret"), inpost.variables.replaceIn(inpost.request.body.raw)));',
    ),
  postResponseScript: z
    .string()
    .optional()
    .describe(
      "JavaScript run after testsJson and extractorsJson. Prefer those for simple checks and for saving a JSON field. " +
        SCRIPT_GUIDE +
        " Also inpost.response: code, status (text), responseTime, headers.get(name), text(), json(), to.have.status(200). " +
        "inpost.test(name, fn) with inpost.expect(value) (chai style: to.equal, eql, include, property, above, below, match, oneOf, lengthOf, a, not …) adds rows to tests. " +
        "An error shows as a failed test; the response is kept.",
    ),
};

const collectionDescriptionParam = z
  .string()
  .describe(
    "Markdown documentation for this collection (OpenAPI info.description). " +
      DOC_FIELD_GUIDE,
  );

export function registerTools(server: McpServer) {
  server.tool(
    "list_workspaces",
    "List local workspaces",
    {},
    async () => toolText(await bridge("GET", "/v1/workspaces")),
  );

  server.tool(
    "create_workspace",
    "Create a workspace",
    { name: z.string().min(1).max(200) },
    async ({ name }) =>
      toolText(await bridge("POST", "/v1/workspaces", { name })),
  );

  server.tool(
    "list_collections",
    "List collections in a workspace (or all if workspaceId omitted). Each row includes description (Markdown / OpenAPI info.description).",
    { workspaceId: z.string().optional() },
    async ({ workspaceId }) =>
      toolText(
        await bridge(
          "GET",
          workspaceId
            ? `/v1/collections?workspaceId=${encodeURIComponent(workspaceId)}`
            : "/v1/collections",
        ),
      ),
  );

  server.tool(
    "create_collection",
    "Create a collection in a workspace. Optional description is collection-level documentation. " +
      DOC_FIELD_GUIDE,
    {
      name: z.string().min(1).max(200),
      workspaceId: z.string().min(1),
      description: collectionDescriptionParam.optional(),
    },
    async ({ name, workspaceId, description }) =>
      toolText(
        await bridge("POST", "/v1/collections", {
          name,
          workspaceId,
          description: description ?? "",
        }),
      ),
  );

  server.tool(
    "set_collection_description",
    "Set or clear a collection's documentation (shown in the app Docs tab; exports as OpenAPI info.description). " +
      DOC_FIELD_GUIDE,
    {
      collectionId: z.string().min(1),
      description: collectionDescriptionParam,
    },
    async ({ collectionId, description }) =>
      toolText(
        await bridge("PATCH", `/v1/collections/${collectionId}`, {
          description,
        }),
      ),
  );

  server.tool(
    "list_requests",
    "List requests in a collection (includes description Markdown when set)",
    { collectionId: z.string().min(1) },
    async ({ collectionId }) =>
      toolText(
        await bridge("GET", `/v1/collections/${collectionId}/requests`),
      ),
  );

  server.tool(
    "list_folders",
    "List folders in a collection",
    { collectionId: z.string().min(1) },
    async ({ collectionId }) =>
      toolText(
        await bridge("GET", `/v1/collections/${collectionId}/folders`),
      ),
  );

  server.tool(
    "create_folder",
    "Create a folder in a collection (unique sibling name auto-suffix)",
    {
      collectionId: z.string().min(1),
      name: z.string().min(1).max(200),
      parentId: z.string().optional(),
    },
    async ({ collectionId, name, parentId }) =>
      toolText(
        await bridge("POST", "/v1/folders", {
          collectionId,
          name,
          parentId: parentId ?? null,
        }),
      ),
  );

  server.tool(
    "delete_folder",
    "Delete a folder (contents move up to the parent)",
    { folderId: z.string().min(1) },
    async ({ folderId }) =>
      toolText(await bridge("DELETE", `/v1/folders/${folderId}`)),
  );

  server.tool(
    "rename_folder",
    "Rename a folder (unique sibling name auto-suffix)",
    {
      folderId: z.string().min(1),
      name: z.string().min(1).max(200),
    },
    async ({ folderId, name }) =>
      toolText(await bridge("PATCH", `/v1/folders/${folderId}`, { name })),
  );

  server.tool(
    "set_parent_auth",
    "Set auth on a collection or folder. Requests with authType \"inherit\" use the nearest folder up the tree with its own auth, else the collection. Folders default to inherit; collections to none.",
    {
      kind: z.enum(["collection", "folder"]),
      id: z.string().min(1).describe("collectionId or folderId"),
      authType: z
        .enum(["inherit", "none", "bearer", "basic", "apikey"])
        .describe("inherit is only meaningful on folders (a collection set to inherit = none)."),
      authJson: z
        .string()
        .optional()
        .describe(
          'bearer: {"token":"…"} · basic: {"username":"…","password":"…"} · apikey: {"key":"X-Api-Key","value":"…","in":"header"|"query"}. Supports {{envVar}}.',
        ),
    },
    async ({ kind, id, authType, authJson }) =>
      toolText(
        await bridge("PUT", "/v1/parent-auth", {
          kind,
          id,
          authType,
          authJson: authJson ?? "{}",
        }),
      ),
  );

  server.tool(
    "reorder_siblings",
    "Reorder/move folders and requests under a parent (null parent = collection root)",
    {
      collectionId: z.string().min(1),
      parentId: z.string().nullable().optional(),
      ordered: z.array(
        z.object({
          kind: z.enum(["folder", "request"]),
          id: z.string().min(1),
        }),
      ),
    },
    async ({ collectionId, parentId, ordered }) =>
      toolText(
        await bridge("POST", "/v1/reorder", {
          collectionId,
          parentId: parentId ?? null,
          ordered,
        }),
      ),
  );

  server.tool(
    "get_request",
    "Get a request by id (includes description Markdown / OpenAPI operation.description when set)",
    { requestId: z.string().min(1) },
    async ({ requestId }) =>
      toolText(await bridge("GET", `/v1/requests/${requestId}`)),
  );

  server.tool(
    "create_request",
    "Create an HTTP request. Optional description is request documentation shown in Overview. " +
      DOC_FIELD_GUIDE,
    {
      collectionId: z.string().min(1),
      name: z.string().min(1).max(200),
      description: descriptionParam,
      method: z.string().default("GET"),
      url: z.string().min(1),
      ...requestFields,
      folderId: z.string().optional(),
    },
    async (args) => {
      const row: RequestRow = {
        id: crypto.randomUUID(),
        collectionId: args.collectionId,
        folderId: args.folderId ?? null,
        name: args.name,
        description: args.description ?? "",
        method: args.method || "GET",
        url: args.url,
        headersJson: args.headersJson ?? "[]",
        body: args.body ?? "",
        bodyType: args.bodyType ?? (args.body ? "json" : "none"),
        bodyPairsJson: args.bodyPairsJson ?? "[]",
        authType: args.authType ?? "none",
        authJson: args.authJson ?? "{}",
        pathVarsJson: args.pathVarsJson ?? "[]",
        queryJson: args.queryJson ?? "[]",
        extractorsJson: args.extractorsJson ?? "[]",
        testsJson: args.testsJson ?? "[]",
        preRequestScript: args.preRequestScript ?? "",
        postResponseScript: args.postResponseScript ?? "",
      };
      return toolText(await bridge("POST", "/v1/requests", row));
    },
  );

  server.tool(
    "update_request",
    "Update an HTTP request. PATCH: only fields you pass change; omitted fields keep their saved values " +
      "(pass \"[]\" / \"\" to clear one). Changes apply to the next run_request immediately. " +
      DOC_FIELD_GUIDE,
    {
      requestId: z.string().min(1),
      collectionId: z.string().min(1).optional(),
      name: z.string().min(1).max(200).optional(),
      description: descriptionParam,
      method: z.string().optional(),
      url: z.string().min(1).optional(),
      ...requestFields,
    },
    async ({ requestId, ...args }) => {
      const existing = await bridge<RequestRow>("GET", `/v1/requests/${requestId}`);
      const patch = Object.fromEntries(
        Object.entries(args).filter(([, v]) => v !== undefined),
      );
      const row: RequestRow = { ...existing, ...patch, id: requestId };
      // A body sent to a bodyless request would otherwise be silently ignored.
      if (args.body && !args.bodyType && existing.bodyType === "none") row.bodyType = "json";
      return toolText(await bridge("PUT", `/v1/requests/${requestId}`, row));
    },
  );

  server.tool(
    "delete_request",
    "Delete a request",
    { requestId: z.string().min(1) },
    async ({ requestId }) =>
      toolText(await bridge("DELETE", `/v1/requests/${requestId}`)),
  );

  server.tool(
    "list_environments",
    "List environments in a workspace (including that workspace's Global)",
    { workspaceId: z.string().min(1) },
    async ({ workspaceId }) =>
      toolText(
        await bridge(
          "GET",
          `/v1/environments?workspaceId=${encodeURIComponent(workspaceId)}`,
        ),
      ),
  );

  server.tool(
    "get_active_environment",
    "Get the active (non-global) environment for a workspace",
    { workspaceId: z.string().min(1) },
    async ({ workspaceId }) =>
      toolText(
        await bridge(
          "GET",
          `/v1/environments/active?workspaceId=${encodeURIComponent(workspaceId)}`,
        ),
      ),
  );

  server.tool(
    "create_environment",
    "Create an environment in a workspace",
    {
      workspaceId: z.string().min(1),
      name: z.string().min(1).max(200),
      varsJson: z.string().optional(),
      isActive: z.boolean().optional(),
    },
    async (args) => {
      const env: EnvRow = {
        id: crypto.randomUUID(),
        name: args.name,
        workspaceId: args.workspaceId,
        isGlobal: false,
        isActive: args.isActive ?? true,
        varsJson: args.varsJson ?? "{}",
      };
      return toolText(await bridge("POST", "/v1/environments", env));
    },
  );

  server.tool(
    "update_environment",
    "Replace the whole environment (name/varsJson/active). Prefer set_environment_vars when you only need to change one or a few variables.",
    {
      environmentId: z.string().min(1),
      workspaceId: z.string().min(1),
      name: z.string().min(1).max(200),
      varsJson: z.string(),
      isGlobal: z.boolean().optional(),
      isActive: z.boolean().optional(),
    },
    async (args) => {
      const env: EnvRow = {
        id: args.environmentId,
        name: args.name,
        workspaceId: args.workspaceId,
        isGlobal: args.isGlobal ?? false,
        isActive: args.isActive ?? false,
        varsJson: args.varsJson,
      };
      return toolText(
        await bridge("PUT", `/v1/environments/${args.environmentId}`, env),
      );
    },
  );

  server.tool(
    "set_environment_vars",
    "Merge variables into an environment (add/replace keys only — other keys stay). Use this instead of update_environment when chaining request ids into {{bookingId}} etc.",
    {
      environmentId: z.string().min(1).describe("Id from list_environments (non-global)"),
      vars: z
        .record(z.string(), z.string())
        .describe('Variables to merge, e.g. { "bookingId": "1418", "token": "…" }'),
    },
    async ({ environmentId, vars }) =>
      toolText(
        await bridge("POST", `/v1/environments/${environmentId}/vars`, { vars }),
      ),
  );

  server.tool(
    "delete_environment",
    "Delete an environment. The workspace's Global environment cannot be deleted. If the deleted env was active, the first remaining non-global env (by name) becomes active.",
    { environmentId: z.string().min(1).describe("Id from list_environments") },
    async ({ environmentId }) =>
      toolText(await bridge("DELETE", `/v1/environments/${environmentId}`)),
  );

  server.tool(
    "set_active_environment",
    "Change the UI's active (non-global) environment. Prefer run_request({ environmentId }) when you only need one-off Local vs Prod runs — that does not flip the active env.",
    { environmentId: z.string().min(1) },
    async ({ environmentId }) =>
      toolText(
        await bridge("POST", `/v1/environments/${environmentId}/activate`),
      ),
  );

  server.tool(
    "run_request",
    [
      "Execute a saved HTTP request via the desktop app.",
      "Vars: Global env always merges in; the chosen non-global env supplies {{var}} / path values.",
      "Pass environmentId to run against that env for this call only (does NOT change the UI active env).",
      "Omit environmentId to use whatever is currently active.",
      "Optional vars: one-shot overrides for this call (not persisted); request extractorsJson still writes through to the saved env after a JSON response.",
      "Result includes extracted: { var: value } saved by extractors and scripts, tests: [{ name, passed, message }] from testsJson and scripts, and console: script output lines.",
      "Compare Local vs Prod: call run_request twice with the same requestId and different environmentIds",
      "(from list_environments); compare status, resolvedUrl, and body in the two results.",
      "Both runs appear in History.",
      "Raster image responses (Content-Type image/*, not SVG) return body base64-encoded; sizeBytes is the real byte count.",
      "For multi-step flows, prefer extractorsJson on each request + run_folder / run_collection.",
    ].join(" "),
    {
      requestId: z.string().min(1).describe("Id from list_requests / get_request"),
      environmentId: z
        .string()
        .optional()
        .describe(
          "Non-global environment id from list_environments. Omit = use active env. Pass Local id then Prod id on two calls to compare the same request.",
        ),
      vars: z
        .record(z.string(), z.string())
        .optional()
        .describe(
          "Optional one-shot {{var}} overrides for this run only (not persisted). Extractors still persist into the environment.",
        ),
    },
    async ({ requestId, environmentId, vars }) =>
      toolText(
        await bridge("POST", "/v1/run", {
          requestId,
          environmentId: environmentId ?? null,
          vars: vars ?? {},
        }),
      ),
  );

  server.tool(
    "run_folder",
    [
      "Run every request under a folder (and nested folders) in sidebar sortOrder.",
      "Between steps, each request's extractorsJson and scripts write into the chosen environment so later steps can use {{vars}}.",
      "Each step lands in History. A step fails (ok: false) on a network error, a script error or a failed test; a 4xx/5xx alone does not. stopOnError defaults true.",
      "Returns { steps: [...], extracted: {...}, stoppedEarly }.",
    ].join(" "),
    {
      folderId: z.string().min(1).describe("Folder id from list_folders"),
      environmentId: z
        .string()
        .optional()
        .describe("Non-global env id; omit = active. Does not flip UI active."),
      vars: z
        .record(z.string(), z.string())
        .optional()
        .describe("Optional one-shot overrides for the whole run (seed vars before step 1)."),
      stopOnError: z
        .boolean()
        .optional()
        .describe("Stop when a step fails (network error or failed test). Default true."),
    },
    async ({ folderId, environmentId, vars, stopOnError }) =>
      toolText(
        await bridge("POST", "/v1/run-folder", {
          folderId,
          environmentId: environmentId ?? null,
          vars: vars ?? {},
          stopOnError: stopOnError ?? true,
        }),
      ),
  );

  server.tool(
    "run_collection",
    [
      "Run every request in a collection in sidebar tree order (folders DFS by sortOrder).",
      "Same extractor chaining / History / stopOnError behavior as run_folder.",
    ].join(" "),
    {
      collectionId: z.string().min(1),
      environmentId: z.string().optional(),
      vars: z.record(z.string(), z.string()).optional(),
      stopOnError: z.boolean().optional(),
    },
    async ({ collectionId, environmentId, vars, stopOnError }) =>
      toolText(
        await bridge("POST", "/v1/run-collection", {
          collectionId,
          environmentId: environmentId ?? null,
          vars: vars ?? {},
          stopOnError: stopOnError ?? true,
        }),
      ),
  );

  server.tool(
    "get_history",
    "Fetch one history snapshot by id (from UI Copy ID or list_workspace_history / list_request_history). Returns request+response snapshot including requestJson.",
    { historyId: z.string().min(1) },
    async ({ historyId }) =>
      toolText(await bridge("GET", `/v1/history/${encodeURIComponent(historyId)}`)),
  );

  server.tool(
    "save_response_example",
    "Save a past run's response as a named example of its request (e.g. \"200 OK\", \"404 not found\"). Examples stay when history is cleared. Get historyId from list_request_history after run_request.",
    { historyId: z.string().min(1), name: z.string().min(1).max(200) },
    async ({ historyId, name }) => {
      const e = await bridge<{ id: string; exampleName: string }>("POST", "/v1/examples", {
        historyId,
        name,
      });
      return toolText({ id: e.id, name: e.exampleName });
    },
  );

  server.tool(
    "list_response_examples",
    "List a request's saved response examples: what the API returns, without sending anything. Includes status, headers and body (long bodies are cut to maxBodyChars; get_history with the example id returns everything).",
    {
      requestId: z.string().min(1),
      maxBodyChars: z.number().int().min(0).max(100_000).optional().describe("Default 4000"),
    },
    async ({ requestId, maxBodyChars }) => {
      const max = maxBodyChars ?? 4000;
      const rows = await bridge<ExampleRow[]>(
        "GET",
        `/v1/requests/${encodeURIComponent(requestId)}/examples`,
      );
      return toolText(
        // requestJson stays out: it holds the auth values that were sent.
        rows.map((e) => ({
          id: e.id,
          name: e.exampleName,
          method: e.method,
          url: e.url,
          status: e.status,
          statusText: e.statusText,
          headers: JSON.parse(e.headersJson || "[]"),
          body: (e.body ?? "").slice(0, max),
          bodyTruncated: (e.body ?? "").length > max,
        })),
      );
    },
  );

  server.tool(
    "delete_response_example",
    "Delete a saved response example (id from list_response_examples). History is not affected.",
    { exampleId: z.string().min(1) },
    async ({ exampleId }) =>
      toolText(await bridge("DELETE", `/v1/examples/${encodeURIComponent(exampleId)}`)),
  );

  server.tool(
    "list_workspace_history",
    "List recent request run history for a workspace (newest first). Use get_history with an entry id for the full snapshot.",
    {
      workspaceId: z.string().min(1),
      limit: z.number().int().min(1).max(200).optional(),
    },
    async ({ workspaceId, limit }) => {
      const q =
        limit != null
          ? `?limit=${encodeURIComponent(String(limit))}`
          : "";
      return toolText(
        await bridge(
          "GET",
          `/v1/workspaces/${encodeURIComponent(workspaceId)}/history${q}`,
        ),
      );
    },
  );

  server.tool(
    "list_request_history",
    "List recent run history for one saved request (newest first). Use get_history with an entry id for the full snapshot.",
    {
      requestId: z.string().min(1),
      limit: z.number().int().min(1).max(100).optional(),
    },
    async ({ requestId, limit }) => {
      const q =
        limit != null
          ? `?limit=${encodeURIComponent(String(limit))}`
          : "";
      return toolText(
        await bridge(
          "GET",
          `/v1/requests/${encodeURIComponent(requestId)}/history${q}`,
        ),
      );
    },
  );

  server.tool(
    "import_openapi",
    "Import an OpenAPI 3 JSON/YAML file into a new collection. Files that are not fully valid are imported too; `notes` in the result says what to check. Variables without a value (such as token) are added empty to the active environment and listed in `emptyVars`: set them with set_environment_vars. Maps info.description → collection docs and operation.description → each request's description (Markdown).",
    {
      spec: z.string().min(1),
      workspaceId: z.string().min(1),
    },
    async ({ spec, workspaceId }) =>
      toolText(
        await bridge("POST", "/v1/openapi/import", { spec, workspaceId }),
      ),
  );

  server.tool(
    "export_openapi",
    "Export a collection as valid OpenAPI 3.0.3 JSON. Auth types are included, auth values are not. Tests, extractors, scripts and repeated requests go in x-inpost, which other tools ignore (includes collection description as info.description and each request description as operation.description)",
    { collectionId: z.string().min(1) },
    async ({ collectionId }) =>
      toolText(
        await bridge("POST", "/v1/openapi/export", { collectionId }),
      ),
  );
}

/** What the script editor suggests: names under each path of `crates/inpost-core/src/script.js`. */
export function scriptApi(afterResponse: boolean): Map<string, string[]> {
  const scope = "get has set unset toObject";
  const headers = "get has all toObject";
  const names: Record<string, string> = {
    "": "inpost pm console",
    console: "log info debug warn error",
    inpost: "environment globals variables request test expect crypto base64",
    "inpost.environment": scope,
    "inpost.globals": scope,
    "inpost.variables": `${scope} replaceIn`,
    "inpost.request": "method url headers body",
    "inpost.request.headers": afterResponse ? headers : `${headers} add upsert set remove`,
    "inpost.request.body": "raw mode update toString",
    "inpost.crypto": "sha256 hmacSha256",
    "inpost.base64": "encode decode",
  };
  if (afterResponse) {
    names.inpost += " response";
    names["inpost.response"] = "code status responseTime responseSize headers text json to";
    names["inpost.response.headers"] = headers;
    names["inpost.response.to"] = "have be";
    names["inpost.response.to.have"] = "status header body jsonBody";
    names["inpost.response.to.be"] =
      "ok success clientError serverError notFound unauthorized forbidden badRequest";
  }
  return new Map(Object.entries(names).map(([path, list]) => [path, list.split(" ")]));
}

// Runnable self-check against the real API: `npx tsx src/scriptApi.ts`
declare const process:
  | { argv: string[]; exitCode?: number; getBuiltinModule(id: "fs"): { readFileSync(p: string, enc: "utf8"): string } }
  | undefined;
if (typeof process !== "undefined" && process.argv[1]?.includes("scriptApi")) {
  const source = process
    .getBuiltinModule("fs")
    .readFileSync("crates/inpost-core/src/script.js", "utf8");
  const realConsole = globalThis.console;
  const wrong: string[] = [];
  for (const afterResponse of [false, true]) {
    const response = { status: 200, statusText: "OK", headers: [], body: "{}", elapsedMs: 1, sizeBytes: 2 };
    (0, eval)(source)(
      JSON.stringify({
        active: {}, globals: {}, locals: {},
        request: { method: "GET", url: "", headers: [], body: "", bodyType: "none" },
        response: afterResponse ? response : null,
      }),
      {},
    );
    for (const [path, names] of scriptApi(afterResponse)) {
      if (!path) continue;
      const target = path.split(".").reduce((o, k) => o[k], globalThis as any);
      const real = Object.getOwnPropertyNames(target)
        // Before the request, `inpost.response` exists only to throw a clear error.
        .filter((n) => afterResponse || path !== "inpost" || n !== "response");
      if (real.sort().join() !== [...names].sort().join()) wrong.push(`${path}: script.js has ${real}`);
    }
  }
  globalThis.console = realConsole;
  if (wrong.length) {
    console.error(wrong.join("\n"));
    process.exitCode = 1;
  } else console.log("scriptApi self-check ok");
}

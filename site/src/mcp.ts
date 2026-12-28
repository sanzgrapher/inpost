import source from "../../mcp/src/tools.ts?raw";

/** What each tool does, in plain words. `needs` is what an agent must give it. */
export const groups: { name: string; about: string; tools: [name: string, does: string, needs: string][] }[] = [
  { name: "Look around", about: "An agent starts here to learn what you already have.", tools: [
    ["list_workspaces", "Lists your workspaces.", ""],
    ["list_collections", "Lists collections, with their documentation.", ""],
    ["list_folders", "Lists the folders in a collection.", "collectionId"],
    ["list_requests", "Lists the requests in a collection.", "collectionId"],
    ["get_request", "Reads one request in full: address, headers, body, auth, checks, scripts and notes.", "requestId"],
  ] },
  { name: "Write requests", about: "Everything you can set in a request, an agent can set too.", tools: [
    ["create_request", "Adds a request, with its body, auth, checks, saved values, scripts and notes.", "collectionId, name, url"],
    ["update_request", "Changes only the parts it is given. The rest stays as it was.", "requestId"],
    ["delete_request", "Deletes a request.", "requestId"],
    ["create_workspace", "Adds a workspace.", "name"],
    ["create_collection", "Adds a collection.", "name, workspaceId"],
    ["set_collection_description", "Writes a collection's documentation.", "collectionId, description"],
    ["create_folder", "Adds a folder, or a folder inside a folder.", "collectionId, name"],
    ["rename_folder", "Renames a folder.", "folderId, name"],
    ["delete_folder", "Deletes a folder. What was inside moves up one level.", "folderId"],
    ["reorder_siblings", "Moves requests and folders, or changes their order.", "collectionId, ordered"],
    ["set_parent_auth", "Sets the sign-in that requests in a collection or folder inherit.", "kind, id, authType"],
  ] },
  { name: "Send", about: "Requests go out from the app, the same way as when you press Send.", tools: [
    ["run_request", "Sends one request. It can use another environment, or values for this send only.", "requestId"],
    ["run_folder", "Sends a folder in order and carries saved values along. Stops at the first failure unless told not to.", "folderId"],
    ["run_collection", "Does the same for a whole collection.", "collectionId"],
  ] },
  { name: "Environments", about: "Values such as addresses and tokens. An agent sees them as they are.", tools: [
    ["list_environments", "Lists environments with all their values.", "workspaceId"],
    ["get_active_environment", "Reads the active environment.", "workspaceId"],
    ["set_environment_vars", "Adds or changes some values and leaves the others alone.", "environmentId, vars"],
    ["create_environment", "Adds an environment. It becomes the active one unless told otherwise.", "workspaceId, name"],
    ["update_environment", "Replaces an environment and all its values.", "environmentId, workspaceId, name, varsJson"],
    ["set_active_environment", "Switches the active environment in your window.", "environmentId"],
    ["delete_environment", "Deletes an environment. Global can't be deleted.", "environmentId"],
  ] },
  { name: "History and examples", about: "What was sent before, by you or by an agent.", tools: [
    ["list_workspace_history", "Lists recent sends in a workspace.", "workspaceId"],
    ["list_request_history", "Lists recent sends of one request.", "requestId"],
    ["get_history", "Reads one send in full: what went out and what came back.", "historyId"],
    ["save_response_example", "Saves a past answer under a name.", "historyId, name"],
    ["list_response_examples", "Reads a request's saved answers without sending anything.", "requestId"],
    ["delete_response_example", "Deletes a saved answer.", "exampleId"],
  ] },
  { name: "OpenAPI", about: "Move a whole API in or out.", tools: [
    ["import_openapi", "Makes a collection from an OpenAPI 3 file.", "spec, workspaceId"],
    ["export_openapi", "Writes a collection as OpenAPI.", "collectionId"],
  ] },
];

// Stop the build when this list and the app's tools differ.
const real = [...source.matchAll(/server\.tool\(\s*"([a-z_]+)"/g)].map((m) => m[1]);
const listed = groups.flatMap((g) => g.tools.map(([name]) => name));
const wrong = [...real.filter((t) => !listed.includes(t)), ...listed.filter((t) => !real.includes(t))];
if (wrong.length || !real.length) throw new Error(`site/src/mcp.ts and mcp/src/tools.ts differ: ${wrong.join(", ")}`);
export const count = real.length;

/** The tools shown on the home page. Replies are shortened. */
export const main: { tool: string; title: string; ask: string; call: string; reply: string }[] = [
  { tool: "create_request", title: "Write a request", ask: "Add a Create order request, and check that it returns 201.",
    call: `{
  "collectionId": "…",
  "name": "Create order",
  "method": "POST",
  "url": "{{baseUrl}}/orders",
  "body": "{ \\"customer\\": \\"cus_1042\\" }",
  "testsJson": "[{\\"key\\":\\"status\\",\\"value\\":\\"201\\"}]"
}`, reply: "The request appears in your list. Open it, change it or send it yourself." },
  { tool: "run_request", title: "Send it and read the answer", ask: "Send Create order to Staging.",
    call: `{
  "requestId": "…",
  "environmentId": "…"
}`, reply: "The agent gets the status, headers and body, plus which checks passed. Your active environment stays as it was, and the send is in your History." },
  { tool: "run_folder", title: "Run a whole folder", ask: "Run the Orders folder and tell me what fails.",
    call: `{
  "folderId": "…",
  "stopOnError": false
}`, reply: "Requests go out from top to bottom. An id saved from one answer is ready for the next request." },
  { tool: "get_history", title: "Look into a failure", ask: "Why did the last Get order fail? Find the cause in this code.",
    call: `{
  "historyId": "…"
}`, reply: "The agent reads exactly what was sent and what came back, even if you were the one who sent it." },
  { tool: "set_environment_vars", title: "Set up a server", ask: "Point Local at port 4000.",
    call: `{
  "environmentId": "…",
  "vars": { "baseUrl": "http://localhost:4000" }
}`, reply: "Only that value changes. Every request that uses {{baseUrl}} now goes there." },
  { tool: "import_openapi", title: "Bring in an API", ask: "Import openapi.yaml from this project.",
    call: `{
  "workspaceId": "…",
  "spec": "openapi: 3.0.3 …"
}`, reply: "You get a collection with folders, requests and their descriptions." },
];

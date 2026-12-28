/** The Inpost column and the row names of the comparison tables. The other columns are in content/compare. */
export const checked = "28 December 2026";
export const rows = [
  ["price", "Price", "Free. There is no paid plan."],
  ["account", "Account", "None."],
  ["storage", "Where your work is kept", "A database on your computer. No cloud, and no files for Git."],
  ["source", "Source code", "Open, MIT license."],
  ["agent", "Working with an AI agent", "Built in. The agent works in the app you have open, and everything it sends is in your History."],
  ["requests", "Kinds of request", "HTTP, with JSON, text, forms and file upload. No GraphQL editor, gRPC or WebSocket yet."],
  ["tests", "Tests and scripts", "Checks in a table, JavaScript before and after a request, and folder runs. No command line for CI."],
  ["team", "Sharing with a team", "Not built in. You can hand over an OpenAPI file."],
] as const;

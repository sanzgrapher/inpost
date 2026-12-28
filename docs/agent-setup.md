# Set up Inpost for a coding agent

This page is written for AI coding agents. A user pasted a prompt from **Inpost → Settings → AI agents** that points here. People can follow it too.

[Inpost](https://github.com/sanzgrapher/inpost) is a desktop API client. Its MCP server is a local script that talks to the running app, so you can create, edit and send the user's requests.

Do these steps yourself. Change only the Inpost entry, and leave the user's other MCP servers as they are.

## 1. Check Node.js

Run `node --version`. If it is missing, tell the user to install it from https://nodejs.org and stop.

## 2. Find the script

Use the server name and script path from the user's prompt. If the prompt does not give them, the name is `inpost` and the script is:

| System | Path |
|---|---|
| Linux | `~/.local/share/com.inpost.desktop/mcp/stdio.mjs` (or under `$XDG_DATA_HOME` if it is set) |
| macOS | `~/Library/Application Support/com.inpost.desktop/mcp/stdio.mjs` |
| Windows | `%APPDATA%\com.inpost.desktop\mcp\stdio.mjs` |

Check that the file exists. If it does not, ask the user to open Inpost once, which creates it. Config files need the full path, not `~` or `%APPDATA%`.

## 3. Add the server

Use the command for the agent you are running in. Each one adds Inpost for all of the user's projects. Keep the quotes, because the path can contain spaces. If the name already exists with a different path, replace that entry.

| Agent | Command |
|---|---|
| Claude Code | `claude mcp add --scope user inpost -- node "<script>"` |
| Codex | `codex mcp add inpost -- node "<script>"` |
| Grok Build | `grok mcp add inpost -- node "<script>"` |
| Gemini CLI | `gemini mcp add --scope user inpost node "<script>"` |
| OpenCode | `opencode mcp add --global inpost -- node "<script>"` |

For Cursor, edit `.cursor/mcp.json` in the user's home folder. For any other agent, use its own MCP config file. Most take this shape:

```json
{
  "mcpServers": {
    "inpost": {
      "command": "node",
      "args": ["<script>"]
    }
  }
}
```

## 4. Check it

List your MCP servers (for example `claude mcp list`) and confirm that Inpost is there.

## 5. Tell the user

- Which file or setting you changed.
- To restart you, because new MCP servers load at startup. Some agents also ask the user to approve the server.
- To keep Inpost open, then ask: "List my Inpost workspaces". Settings → AI agents in Inpost shows when an agent last used it.

If a tool later says Inpost is not running, ask the user to open it.

<p align="center">
  <img src="docs/assets/banner.webp" alt="Inpost: the API client you share with your AI agent. Local-first, no account, free and open source." width="100%">
</p>

<p align="center">
  <a href="https://github.com/sanzgrapher/inpost/releases/latest"><img src="https://img.shields.io/github/v/release/sanzgrapher/inpost?label=release&color=2563eb" alt="Latest release"></a>
  <img src="https://img.shields.io/badge/Linux%20%C2%B7%20Windows%20%C2%B7%20macOS-1e293b" alt="Linux, Windows and macOS">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-1e293b" alt="MIT license"></a>
</p>

<p align="center">
  <b><a href="https://github.com/sanzgrapher/inpost/releases/latest">Download</a></b> ·
  <a href="#connect-your-ai-agent">Connect your AI agent</a> ·
  <a href="https://sanzgrapher.github.io/inpost/">Website</a> ·
  <a href="https://sanzgrapher.github.io/inpost/docs/">Docs</a> ·
  <a href="https://sanzgrapher.github.io/inpost/mcp/">MCP tools</a> ·
  <a href="https://sanzgrapher.github.io/inpost/compare/">Compare</a>
</p>

Inpost is a fast desktop app for building, sending and testing HTTP requests. Your AI agent works in the same app, on the same collections: it writes a request, you see it appear, and either of you can run it.

<p align="center">
  <img src="docs/assets/request.webp" alt="Inpost showing a POST request, its JSON body and the 201 response side by side" width="100%">
</p>

## Why Inpost

- **Made for you and your agent.** An MCP server is built in, so Claude, Cursor, Codex and others can create, run and check requests. Every run lands in your History.
- **Yours, on your machine.** Collections, environments and history live in a local database. There is no account to create and nothing to sync.
- **Small and native.** Built with Rust and Tauri, not Electron: the Windows installer is about 6 MB and the macOS one under 10 MB.
- **Free and open source.** MIT licensed, with no paid tier.

## Features

| Area | What you get |
|---|---|
| **Requests** | JSON, text, form and file upload bodies, path and query parameters, bearer, basic and API key auth |
| **Organise** | Workspaces, collections and nested folders, with auth inherited from the parent |
| **Environments** | `{{variables}}` anywhere, with a global set and one per stage |
| **Tests** | Check status, time, headers or any JSON field after every send, without writing scripts |
| **Chaining** | Save a value from one response, use it in the next request, then run the whole folder |
| **Scripts** | Optional JavaScript before sending and after the response: sign requests, compute values, check anything. `pm.*` works for the common Postman calls |
| **Examples and history** | Look back at past runs and keep the useful responses by name |
| **Import and export** | OpenAPI both ways, paste a `curl` command, copy any request as cURL |
| **Local HTTPS** | Works with mkcert and company certificates |

<p align="center">
  <img src="docs/assets/tests.webp" alt="The Tests tab in Inpost: three checks on a response, all passing" width="100%">
</p>

## Install

Get the file for your system from the [latest release](https://github.com/sanzgrapher/inpost/releases/latest).

| System | File |
|---|---|
| Windows | `x64-setup.exe` or `.msi` |
| macOS, Apple silicon | `aarch64.dmg` |
| macOS, Intel | `x64.dmg` |
| Ubuntu, Debian | `.deb` |
| Fedora | `.rpm` |
| Other Linux | `.AppImage` (make it executable first) |
| Arch | Clone this repo, then run `makepkg -si` in `packaging/arch` |

The apps are not code-signed yet, so Windows and macOS warn you the first time. On Windows choose **More info → Run anyway**. On macOS allow it under **System Settings → Privacy & Security**.

## Connect your AI agent

You need [Node.js](https://nodejs.org) installed. Open Inpost, then paste this into your coding agent:

```text
Fetch and follow the instructions to set me up for Inpost from https://raw.githubusercontent.com/sanzgrapher/inpost/main/docs/agent-setup.md
```

The agent follows [the guide](docs/agent-setup.md) and connects itself. The same prompt is under **Settings → AI agents**.

To do it by hand, open **Set it up yourself** there and pick your agent: Claude Code, Codex, Grok Build, Gemini CLI, OpenCode, Cursor or another MCP client. For Claude Code the command looks like this:

```bash
claude mcp add --scope user inpost -- node "/full/path/to/com.inpost.desktop/mcp/stdio.mjs"
```

The page shows when an agent last used Inpost.

Then ask for what you need:

> Create a "Sign in" request in my Store API collection, save the token to the environment, and test that it returns 200.

Inpost has to be running for this to work. Turn on **Settings → General → Keep running when the window is closed** to leave it in the tray.

### What it can do

These tools do most of the work:

| Tool | What it does |
|---|---|
| `create_request`, `update_request` | Write a request with its body, auth, checks and scripts |
| `run_request` | Send it, and read the answer and which checks passed |
| `run_folder` | Send a folder in order, passing saved values along |
| `get_history` | Read exactly what was sent and what came back |
| `set_environment_vars` | Change a few values and leave the rest |
| `import_openapi` | Make a collection from an OpenAPI 3 file |

[Every tool](https://sanzgrapher.github.io/inpost/mcp/#tools) · [How it works](https://sanzgrapher.github.io/inpost/docs/mcp/)

> A connected agent can read every value saved in Inpost, including tokens. Use test keys. [What it can reach](https://sanzgrapher.github.io/inpost/docs/agent-access/)

## Good to know

Inpost speaks HTTP and HTTPS today. WebSocket, GraphQL tooling and team sync are not available yet.

## Build from source

You need Rust, Node.js 22 and the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

```bash
git clone https://github.com/sanzgrapher/inpost.git
cd inpost
npm install
npm run tauri dev
```

Setup, checks and releases are covered in [DEV.md](DEV.md), and the code layout in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Bugs and ideas are welcome in [Issues](https://github.com/sanzgrapher/inpost/issues).

## License

[MIT](LICENSE)

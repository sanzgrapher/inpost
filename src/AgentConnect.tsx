import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Check, Copy } from "lucide-react";
import { AgentIcon } from "./AgentIcon";
import { GITHUB_REPO } from "./appUpdate";
import { Button, Modal, useFeedback } from "./ui";

const Ism = { size: 14, strokeWidth: 1.75 } as const;

const MCP_NAME = import.meta.env.DEV ? "inpost-dev" : "inpost";

export const SETUP_GUIDE = "docs/agent-setup.md";

/**
 * `add` is the agent's own command for adding a server to every project; without it, JSON is
 * shown. Keep in step with SETUP_GUIDE.
 */
export const AGENTS: { id: string; label: string; add?: string; file?: string }[] = [
  { id: "claude", label: "Claude Code", add: `claude mcp add --scope user ${MCP_NAME} --` },
  { id: "codex", label: "Codex", add: `codex mcp add ${MCP_NAME} --` },
  { id: "grok", label: "Grok Build", add: `grok mcp add ${MCP_NAME} --` },
  { id: "gemini", label: "Gemini CLI", add: `gemini mcp add --scope user ${MCP_NAME}` },
  { id: "opencode", label: "OpenCode", add: `opencode mcp add --global ${MCP_NAME} --` },
  { id: "cursor", label: "Cursor", file: ".cursor/mcp.json" },
  { id: "other", label: "Other" },
];

/** Pasted into any agent, which then sets itself up. The guide knows the release's name and paths. */
function setupPrompt(stdioPath: string): string {
  const guide = `https://raw.githubusercontent.com/${GITHUB_REPO}/main/${SETUP_GUIDE}`;
  const dev = ` Use the server name ${MCP_NAME} and the script "${stdioPath}".`;
  return `Fetch and follow the instructions to set me up for Inpost from ${guide}${import.meta.env.DEV ? `.${dev}` : ""}`;
}

export function agentSetup(agent: (typeof AGENTS)[number], stdioPath: string): string {
  // Quoted: the path has a space on macOS and often on Windows.
  if (agent.add) return `${agent.add} node "${stdioPath}"`;
  return JSON.stringify(
    { mcpServers: { [MCP_NAME]: { command: "node", args: [stdioPath] } } },
    null,
    2,
  );
}

/** The prompt to paste, the agents it works with, and whether one has reached Inpost. */
export function AgentConnect({ onConnected }: { onConnected?: () => void }) {
  const [path, setPath] = useState<string | null>(null);
  const [lastCall, setLastCall] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, copy] = useFeedback(
    async () => path && navigator.clipboard.writeText(setupPrompt(path)),
    setError,
  );

  useEffect(() => {
    invoke<string>("mcp_stdio_path")
      .then(setPath)
      .catch((e) => setError(String(e)));
    const check = () =>
      invoke<{ at: number; method: string; status: number }[]>("mcp_logs")
        .then((l) => {
          // The app logs its own start as BOOT, and 401 is a caller without the token.
          const calls = l.filter((e) => e.method !== "BOOT" && e.status !== 401);
          setLastCall(calls.length ? Math.max(...calls.map((e) => e.at)) : null);
        })
        .catch(() => {});
    void check();
    const id = window.setInterval(check, 1500);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (lastCall) onConnected?.();
  }, [lastCall, onConnected]);

  return (
    <>
      <p className="pane-hint">Paste this into your coding agent. It connects itself to Inpost.</p>
      <div className="agent-prompt">
        <p>{path ? setupPrompt(path) : "Loading…"}</p>
        <Button className="agent-copy" variant="primary" disabled={!path} onClick={copy}>
          {copied === "done" ? <Check {...Ism} aria-hidden /> : <Copy {...Ism} aria-hidden />}
          {copied === "done" ? "Copied" : "Copy"}
        </Button>
      </div>
      {error && (
        <p className="settings-row-error" role="alert">
          {error}
        </p>
      )}
      <ul className="agent-list" aria-label="Works with">
        {AGENTS.filter((x) => x.id !== "other").map((x) => (
          <li key={x.id}>
            <AgentIcon id={x.id} />
            {x.label}
          </li>
        ))}
        <li>and others</li>
      </ul>
      <p className="agent-status" role="status">
        <span className={`mcp-dot ${lastCall ? "ok" : ""}`} aria-hidden />
        {lastCall
          ? `Connected. Last used by an agent at ${new Date(lastCall).toLocaleTimeString()}`
          : "Waiting for an agent to connect"}
      </p>
    </>
  );
}

/** Shown once, the first time Inpost opens. Settings → AI agents has the same prompt. */
export function Welcome({ onClose }: { onClose: () => void }) {
  const [connected, setConnected] = useState(false);
  const [onConnected] = useState(() => () => setConnected(true));
  return (
    <Modal
      open
      className="welcome-modal"
      title="Welcome to Inpost"
      onClose={onClose}
      footer={
        <>
          {!connected && <span className="welcome-later muted">Later: Settings → AI agents</span>}
          <Button variant={connected ? "primary" : "ghost"} onClick={onClose}>
            {connected ? "Done" : "Skip for now"}
          </Button>
        </>
      }
    >
      <AgentConnect onConnected={onConnected} />
    </Modal>
  );
}

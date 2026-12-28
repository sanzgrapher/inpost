import source from "../../src/AgentIcon.tsx?raw";
/** Agent logos, read from the app so there is one copy. LobeHub Icons, MIT. */
export const agents = [["claude", "Claude Code"], ["codex", "Codex"], ["grok", "Grok Build"], ["gemini", "Gemini CLI"], ["opencode", "OpenCode"], ["cursor", "Cursor"]].map(([id, name]) => {
  const path = source.match(new RegExp(`^  ${id}: "([^"]+)"`, "m"))?.[1];
  if (!path) throw new Error(`No logo for ${id} in src/AgentIcon.tsx`);
  return { id, name, path };
});

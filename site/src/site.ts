import app from "../../package.json";

export const version = app.version;
export const repo = "https://github.com/sanzgrapher/inpost";
export const releases = `${repo}/releases/latest`;
/** Internal link. The site lives under /inpost/. */
export const to = (path = "") => `${import.meta.env.BASE_URL.replace(/\/$/, "")}/${path}`;

const file = (name: string) => `${repo}/releases/download/v${version}/${name}`;
export const downloads = [
  { os: "windows", system: "Windows", kind: "Installer", href: file(`Inpost_${version}_x64-setup.exe`) },
  { os: "windows", system: "Windows", kind: "MSI", href: file(`Inpost_${version}_x64_en-US.msi`) },
  { os: "mac", system: "macOS", kind: "Apple silicon", href: file(`Inpost_${version}_aarch64.dmg`) },
  { os: "mac", system: "macOS", kind: "Intel", href: file(`Inpost_${version}_x64.dmg`) },
  { os: "linux", system: "Ubuntu, Debian", kind: ".deb", href: file(`Inpost_${version}_amd64.deb`) },
  { os: "linux", system: "Fedora", kind: ".rpm", href: file(`Inpost-${version}-1.x86_64.rpm`) },
  { os: "linux", system: "Other Linux", kind: "AppImage", href: file(`Inpost_${version}_amd64.AppImage`) },
];

/** Same text as setupPrompt in ../../src/AgentConnect.tsx. */
export const setupPrompt =
  "Fetch and follow the instructions to set me up for Inpost from https://raw.githubusercontent.com/sanzgrapher/inpost/main/docs/agent-setup.md";

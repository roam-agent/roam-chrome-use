/**
 * Persistent settings for roam-chrome-use.
 *
 * The config file lives at <agentDir>/chrome-use.json (default ~/.pi/agent),
 * sibling to settings.json, so it survives restarts and is shared between the
 * roam CLI and the roam desktop app (same agent dir).
 *
 * The module is intentionally host-independent (no import of the pi extension
 * API) so the CDP client and the smoke test can run under plain node. The
 * extension passes the real agent dir from `getAgentDir()`.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { ChromeConfig, EffectiveConfig } from "./types.ts";

export const CONFIG_FILENAME = "chrome-use.json";
export const DEFAULT_PORT = 9222;

/** ~/.pi/agent by default; honours PI_AGENT_DIR (matches the pi CLI --agent-dir). */
export function defaultAgentDir(): string {
  return resolve(process.env.PI_AGENT_DIR || join(homedir(), ".pi", "agent"));
}

export function configPath(agentDir: string = defaultAgentDir()): string {
  return join(agentDir, CONFIG_FILENAME);
}

export function defaultDataDir(): string {
  const home = homedir();
  switch (platform()) {
    case "win32": {
      const local = process.env.LOCALAPPDATA || join(home, "AppData", "Local");
      return join(local, "Google", "Chrome", "User Data");
    }
    case "darwin":
      return join(home, "Library", "Application Support", "Google", "Chrome");
    default: {
      const xdg = process.env.XDG_CONFIG_HOME || join(home, ".config");
      return join(xdg, "google-chrome");
    }
  }
}

/** Detect the Chrome (or Chromium) executable for the current platform. */
export function detectChromePath(): string | null {
  const p = platform();
  let candidates: string[];
  if (p === "win32") {
    const dirs = [
      process.env.LOCALAPPDATA,
      process.env["ProgramFiles"],
      process.env["ProgramFiles(x86)"],
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Chromium", "Application"),
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Microsoft", "Edge", "Application"),
    ].filter(Boolean) as string[];
    candidates = [];
    for (const dir of dirs) {
      candidates.push(join(dir, "Google", "Chrome", "Application", "chrome.exe"));
      candidates.push(join(dir, "Chromium", "Application", "chrome.exe"));
      candidates.push(join(dir, "Microsoft", "Edge", "Application", "msedge.exe"));
    }
  } else if (p === "darwin") {
    candidates = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ];
  } else {
    candidates = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];
  }
  for (const cand of candidates) {
    if (p === "linux") {
      // Bare command name: resolve through PATH.
      if (findOnPath(cand)) return cand;
    } else if (existsSync(cand)) {
      return cand;
    }
  }
  return null;
}

function findOnPath(name: string): boolean {
  const pathEnv = process.env.PATH || "";
  for (const dir of pathEnv.split(":")) {
    if (dir && existsSync(join(dir, name))) return true;
  }
  return false;
}

/** Defaults for a fresh config (everything empty → platform defaults). */
export function defaultConfig(): ChromeConfig {
  return { port: DEFAULT_PORT, dataDir: "", chromePath: "" };
}

/** Apply defaults and validate; returns safe effective values. */
export function effectiveConfig(cfg: Partial<ChromeConfig>): EffectiveConfig {
  const port = Number(cfg.port);
  const safePort = Number.isInteger(port) && port >= 0 && port <= 65535 ? port : DEFAULT_PORT;
  const dataDir = typeof cfg.dataDir === "string" && cfg.dataDir.trim() ? cfg.dataDir.trim() : defaultDataDir();
  const chromePath = typeof cfg.chromePath === "string" && cfg.chromePath.trim() ? cfg.chromePath.trim() : detectChromePath();
  return { port: safePort, dataDir, chromePath };
}

/** Load persisted config; missing/invalid file → defaults (never throws). */
export function loadConfig(agentDir: string = defaultAgentDir()): ChromeConfig {
  const file = configPath(agentDir);
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<ChromeConfig>;
    const eff = effectiveConfig(raw);
    return { port: eff.port, dataDir: raw.dataDir || "", chromePath: raw.chromePath || "" };
  } catch {
    return defaultConfig();
  }
}

/** Persist config atomically (tmp file + rename). Throws on IO failure. */
export function saveConfig(cfg: ChromeConfig, agentDir: string = defaultAgentDir()): void {
  mkdirSync(agentDir, { recursive: true });
  const file = configPath(agentDir);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  renameSync(tmp, file);
}

/** Existing files in the agent dir (used by settings smoke checks). */
export function agentDirExists(agentDir: string = defaultAgentDir()): boolean {
  return existsSync(agentDir);
}
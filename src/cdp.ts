/**
 * Minimal, dependency-free Chrome DevTools Protocol client.
 *
 * Uses the CDP HTTP endpoints (GET /json/version, GET /json/list, PUT /json/new)
 * for discovery/creation and a browser-level WebSocket session for
 * Target.closeTarget / Target.activateTarget. Every operation makes a fresh
 * connection (stateless), so concurrent tool calls never share mutable state.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import type { CdpTarget, CdpVersionInfo, ChromeConfig, EffectiveConfig, TabInfo } from "./types.ts";

const HTTP_TIMEOUT_MS = 4000;
const WS_CONNECT_TIMEOUT_MS = 5000;
const WS_CMD_TIMEOUT_MS = 5000;
const POLL_INTERVAL_MS = 250;
const LAUNCH_TIMEOUT_MS = 12000;

export class CdpError extends Error {
  override cause: unknown;

  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "CdpError";
    this.cause = cause;
  }
}

const networkErrorMessages = ["ECONNREFUSED", "ENOTFOUND", "ETIMEDOUT", "fetch failed", "UND_ERR_CONNECT_TIMEOUT", "AbortError"];

/** Human-readable guidance when the CDP endpoint is unreachable. */
export function unreachableMessage(port: number): string {
  return (
    `Chrome DevTools is not responding at http://127.0.0.1:${port} (GET /json/version failed). ` +
    `Run "/chrome-use start" to launch Chrome with --remote-debugging-port=${port}. ` +
    `If Chrome is already running with this user-data-dir, it silently ignores the debugging flag — ` +
    `close all Chrome windows using that profile (or set a dedicated dataDir via "/chrome-use config") and retry.`
  );
}

function baseUrl(port: number): string {
  return `http://127.0.0.1:${port}`;
}

async function httpJson(url: string, method: "GET" | "PUT" = "GET", timeoutMs: number = HTTP_TIMEOUT_MS): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { method, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    throw new CdpError(`Fetch ${method} ${url} failed: ${(err as Error).message}`, err);
  }
  if (!res.ok) throw new CdpError(`${method} ${url} -> HTTP ${res.status}`);
  return res.json();
}

/**
 * Check whether a CDP endpoint is alive. Never throws; returns version info or null.
 */
export async function isAlive(port: number): Promise<CdpVersionInfo | null> {
  try {
    const raw = (await httpJson(`${baseUrl(port)}/json/version`)) as Record<string, string>;
    if (!raw || typeof raw !== "object") return null;
    // Chrome uses capitalized keys ("Browser", "Protocol-Version"); normalize.
    return {
      browser: raw.Browser ?? raw.browser ?? "",
      protocolVersion: raw["Protocol-Version"] ?? raw.protocolVersion ?? "",
      webSocketDebuggerUrl: raw.webSocketDebuggerUrl ?? "",
      ...raw,
    };
  } catch {
    return null;
  }
}

/** GET /json/version, throwing a helpful CdpError if unreachable. */
export async function getVersion(port: number): Promise<CdpVersionInfo> {
  const v = await isAlive(port);
  if (!v) throw new CdpError(unreachableMessage(port));
  return v;
}

async function connectWs(wsUrl: string, timeoutMs: number = WS_CONNECT_TIMEOUT_MS): Promise<WebSocket> {
  return new Promise<WebSocket>((resolve, reject) => {
    let settled = false;
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch { /* noop */ }
      reject(new CdpError(`WebSocket connect timeout for ${wsUrl}`));
    }, timeoutMs);
    ws.addEventListener(
      "open",
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ws);
      },
      { once: true },
    );
    ws.addEventListener(
      "error",
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(new CdpError(`WebSocket connection error for ${wsUrl}`));
      },
      { once: true },
    );
  });
}

let wsCmdSeq = 0;

/** Send one CDP command over an existing WebSocket and await its result. */
function wsCommand(ws: WebSocket, method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const id = ++wsCmdSeq;
    let timer: NodeJS.Timeout | undefined;
    const onMessage = (ev: MessageEvent) => {
      let msg: { id?: number; error?: { message?: string }; result?: Record<string, unknown> };
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (msg.id !== id) return;
      ws.removeEventListener("message", onMessage);
      if (timer) clearTimeout(timer);
      if (msg.error) reject(new CdpError(`${method} failed: ${msg.error.message ?? JSON.stringify(msg.error)}`));
      else resolve(msg.result ?? {});
    };
    timer = setTimeout(() => {
      ws.removeEventListener("message", onMessage);
      reject(new CdpError(`${method} timed out after ${WS_CMD_TIMEOUT_MS}ms`));
    }, WS_CMD_TIMEOUT_MS);
    ws.addEventListener("message", onMessage);
    ws.send(JSON.stringify({ id, method, params }));
  });
}

/** Connect to the browser-level WebSocket endpoint and run a command. */
async function browserWsCommand(port: number, method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const version = await getVersion(port);
  if (!version.webSocketDebuggerUrl) throw new CdpError("Chrome did not expose a browser WebSocket endpoint (/json/version has no webSocketDebuggerUrl)");
  const ws = await connectWs(version.webSocketDebuggerUrl);
  try {
    return await wsCommand(ws, method, params);
  } finally {
    ws.close();
  }
}

/** Ask Chrome to shut down cleanly (CDP Browser.close). */
export async function closeBrowser(port: number): Promise<void> {
  const version = await getVersion(port);
  if (!version.webSocketDebuggerUrl) throw new CdpError("Chrome did not expose a browser WebSocket endpoint (/json/version has no webSocketDebuggerUrl)");
  const ws = await connectWs(version.webSocketDebuggerUrl);
  try {
    // Browser.close kills all browser processes; the ws drops right after.
    await wsCommand(ws, "Browser.close");
  } catch {
    // Connection drop during close is expected.
  } finally {
    try { ws.close(); } catch { /* noop */ }
  }
}

/** Wait until the CDP endpoint stops answering (or timeout). */
export async function waitForGone(port: number, timeoutMs: number = 8000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isAlive(port))) return true;
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
  return false;
}

function normalizeTab(t: CdpTarget, index: number): TabInfo {
  return {
    id: String(t.id ?? ""),
    index,
    title: String(t.title ?? ""),
    url: String(t.url ?? ""),
    active: Boolean(t.active),
  };
}

/** List page targets (tabs). */
export async function listTabs(port: number): Promise<TabInfo[]> {
  const targets = (await httpJson(`${baseUrl(port)}/json/list`)) as CdpTarget[];
  if (!Array.isArray(targets)) throw new CdpError(`Unexpected /json/list response: ${JSON.stringify(targets).slice(0, 200)}`);
  const pages = targets.filter((t) => t.type === "page");
  return pages.map((t, i) => normalizeTab(t, i));
}

/** Create a new tab. Empty/missing url -> new tab page. */
export async function openTab(port: number, url: string = ""): Promise<TabInfo> {
  const targetUrl = url && /\S/.test(url) ? url : "chrome://newtab/";
  const target = (await httpJson(`${baseUrl(port)}/json/new?${encodeURIComponent(targetUrl)}`, "PUT")) as CdpTarget;
  return normalizeTab(target, -1);
}

/**
 * Close a tab by target id. Resolves once the tab has left /json/list
 * (Chrome can briefly keep the closed target listed after Target.closeTarget).
 */
export async function closeTab(port: number, targetId: string): Promise<void> {
  await browserWsCommand(port, "Target.closeTarget", { targetId });
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const tabs = await listTabs(port).catch(() => []);
    if (!tabs.some((t) => t.id === targetId)) return;
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
}

/** Switch to (activate) a tab by target id; brings its Chrome window to front. */
export async function activateTab(port: number, targetId: string): Promise<void> {
  await browserWsCommand(port, "Target.activateTarget", { targetId });
}

/** Launch Chrome with remote debugging enabled. Returns the child process (detached). */
export function launchChrome(cfg: EffectiveConfig, extraArgs: string[] = []): ChildProcess {
  if (!cfg.chromePath) {
    throw new CdpError(
      "Chrome executable not found. Install Chrome or set " +
        `"chromePath" via "/chrome-use config" (detected dataDir: ${cfg.dataDir}).`,
    );
  }
  try {
    mkdirSync(cfg.dataDir, { recursive: true });
  } catch {
    /* Chrome creates its own profile dir if needed; never block launch on this. */
  }
  const args = [
    `--remote-debugging-port=${cfg.port}`,
    `--user-data-dir=${cfg.dataDir}`,
    "--remote-allow-origins=*",
    "--no-first-run",
    "--no-default-browser-check",
    "about:blank",
    ...extraArgs,
  ];
  const child = spawn(cfg.chromePath, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  return child;
}

export interface EnsureResult {
  /** True when this call launched Chrome; false when it attached to a running one. */
  spawned: boolean;
  version: CdpVersionInfo;
}

/** Poll /json/version until Chrome answers or timeout elapses. */
export async function pollForChrome(port: number, timeoutMs: number = LAUNCH_TIMEOUT_MS): Promise<EnsureResult> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const v = await isAlive(port);
    if (v) return { spawned: true, version: v };
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }
  throw new CdpError(unreachableMessage(port));
}

/**
 * Make sure a Chrome instance with remote debugging is reachable on the
 * configured port, launching one if needed.
 */
export async function ensureRunning(cfg: EffectiveConfig, timeoutMs: number = LAUNCH_TIMEOUT_MS): Promise<EnsureResult> {
  const alive = await isAlive(cfg.port);
  if (alive) return { spawned: false, version: alive };
  launchChrome(cfg);
  return pollForChrome(cfg.port, timeoutMs);
}
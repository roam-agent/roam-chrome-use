/**
 * roam-chrome-use extension: attach Chrome via CDP and control it from roam.
 *
 * Provides:
 *   - the `/chrome-use` command: status / config / start / list / new / close /
 *     switch subcommands (config settings persist in <agentDir>/chrome-use.json)
 *   - the `chrome_list_tabs`, `chrome_open_tab`, `chrome_close_tab` and
 *     `chrome_switch_tab` tools for the model.
 *
 * All CDP logic lives in ../src/cdp.ts (dependency-free, plain Node globals).
 */
import { defineTool, getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import * as cdp from "../src/cdp.ts";
import * as settings from "../src/settings.ts";
import type { ChromeConfig, EffectiveConfig, TabInfo } from "../src/types.ts";

const SUBCOMMANDS = ["status", "config", "start", "list", "new", "close", "switch"] as const;
const SUBCOMMAND_DESCRIPTIONS: Record<(typeof SUBCOMMANDS)[number], string> = {
  status: "Show settings and CDP connection status",
  config: "Configure data dir, CDP port and Chrome path (persists)",
  start: "Launch Chrome with remote debugging",
  list: "List open tabs",
  new: "Open a new tab",
  close: "Close a tab",
  switch: "Switch to a tab",
};

export default function chromeUseExtension(pi: ExtensionAPI): void {
  const agentDir = getAgentDir();

  const rawConfig = (): ChromeConfig => settings.loadConfig(agentDir);
  const effectiveConfig = (): EffectiveConfig => settings.effectiveConfig(rawConfig());

  // ---------------------------------------------------------------- helpers

  const fmtTab = (t: TabInfo): string =>
    `${t.active ? "*" : " "}[${t.index}] ${(t.title || "(untitled)").slice(0, 80)} — ${t.url.slice(0, 140)}`;

  function tabLabel(t: TabInfo): string {
    return `${t.index}. ${t.title || "(untitled)"} — ${t.url}`;
  }

  async function listOrThrow(cfg: EffectiveConfig): Promise<TabInfo[]> {
    const tabs = await cdp.listTabs(cfg.port);
    if (tabs.length === 0) throw new cdp.CdpError(`No tabs found on port ${cfg.port}.`);
    return tabs;
  }

  /** Resolve "[i]"/number -> index, else target id / title / url substring. */
  function findTab(tabs: TabInfo[], selector: string): TabInfo[] {
    const s = selector.trim();
    if (!s) return [];
    const m = s.match(/^\[?(\d+)\]?$/);
    if (m) {
      const idx = Number(m[1]);
      return tabs.filter((t) => t.index === idx);
    }
    return tabs.filter((t) => t.id === s || t.id.startsWith(s) || t.title.includes(s) || t.url.includes(s));
  }

  async function pickTabInteractive(ctx: CommandCtx, cfg: EffectiveConfig): Promise<TabInfo | undefined> {
    const tabs = await listOrThrow(cfg);
    const choice = await ctx.ui.select(`Pick a tab (${tabs.length} open)`, tabs.map(tabLabel));
    if (!choice) return undefined;
    const head = choice.split(".")[0];
    return tabs.find((t) => String(t.index) === head);
  }

  function tabError(err: unknown): string {
    if (err instanceof cdp.CdpError) return err.message;
    return `chrome-use error: ${(err as Error).message}`;
  }

  // ------------------------------------------------------------- subcommands

  async function runStatus(ctx: CommandCtx, eff: EffectiveConfig, raw: ChromeConfig): Promise<void> {
    const alive = await cdp.isAlive(eff.port);
    const lines = [
      `CDP port : ${eff.port}`,
      `data dir : ${raw.dataDir ? `${eff.dataDir} (explicit)` : `${eff.dataDir} (default)`}`,
      `chrome   : ${eff.chromePath ?? "(not found — install Chrome or set chromePath)"}`,
      `endpoint : http://127.0.0.1:${eff.port} — ${alive ? `alive (${alive.browser})` : "not reachable (run /chrome-use start)"}`,
    ];
    ctx.ui.notify(lines.join("\n"), alive ? "info" : "warning");
  }

  async function runConfig(ctx: CommandCtx, current: ChromeConfig): Promise<void> {
    const portInput = (await ctx.ui.input("CDP port (0–65535):", String(current.port))) ?? "";
    const port = Number.parseInt(portInput, 10);
    const newPort = Number.isInteger(port) && port >= 0 && port <= 65535 ? port : current.port;

    const dataDirInput = (await ctx.ui.input("Chrome data dir (empty = default profile dir):", current.dataDir || "")) ?? "";
    const newDataDir = dataDirInput.trim() || "";

    const chromePathInput = (await ctx.ui.input("Chrome executable path (empty = auto-detect):", current.chromePath || "")) ?? "";
    const newChromePath = chromePathInput.trim() || "";

    const next: ChromeConfig = { port: newPort, dataDir: newDataDir, chromePath: newChromePath };
    settings.saveConfig(next, agentDir);
    const eff = settings.effectiveConfig(next);
    ctx.ui.notify(
      `Saved to ${settings.configPath(agentDir)}:\n` +
        `port ${eff.port}\ndata dir ${eff.dataDir}\nchrome ${eff.chromePath ?? "(not found)"}`,
      "info",
    );
  }

  async function runStart(ctx: CommandCtx, eff: EffectiveConfig): Promise<void> {
    const { spawned, version } = await cdp.ensureRunning(eff);
    ctx.ui.notify(
      spawned
        ? `Chrome launched with remote debugging on port ${eff.port} (${version.browser}).`
        : `Chrome already reachable on port ${eff.port} (${version.browser}); attaching.`,
      "info",
    );
  }

  async function runList(ctx: CommandCtx, eff: EffectiveConfig): Promise<void> {
    const tabs = await cdp.listTabs(eff.port);
    if (tabs.length === 0) {
      ctx.ui.notify("No tabs open.", "info");
      return;
    }
    const MAX_LINES = 40;
    const lines = tabs.slice(0, MAX_LINES).map(fmtTab);
    if (tabs.length > MAX_LINES) lines.push(`… and ${tabs.length - MAX_LINES} more`);
    ctx.ui.notify(`${tabs.length} tab${tabs.length === 1 ? "" : "s"}:\n${lines.join("\n")}`, "info");
  }

  async function runNew(ctx: CommandCtx, eff: EffectiveConfig, urlArg: string): Promise<void> {
    const url = urlArg.trim() || "";
    const tab = await cdp.openTab(eff.port, url);
    ctx.ui.notify(`Opened tab [${tab.index}] ${tab.title || tab.url}`, "info");
  }

  async function resolveFor(ctx: CommandCtx, eff: EffectiveConfig, selector: string, verb: string): Promise<TabInfo | undefined> {
    const tabs = await listOrThrow(eff);
    if (selector.trim()) {
      const matches = findTab(tabs, selector);
      if (matches.length === 0) {
        ctx.ui.notify(`No tab matches "${selector}". Use /chrome-use list to see open tabs.`, "warning");
        return undefined;
      }
      if (matches.length > 1) {
        ctx.ui.notify(`Multiple tabs match "${selector}" (${matches.length}); using first.`, "warning");
      }
      return matches[0];
    }
    return pickTabInteractive(ctx, eff);
  }

  async function runClose(ctx: CommandCtx, eff: EffectiveConfig, selector: string): Promise<void> {
    const target = await resolveFor(ctx, eff, selector, "close");
    if (!target) return;
    await cdp.closeTab(eff.port, target.id);
    ctx.ui.notify(`Closed tab [${target.index}] ${target.title || target.url}`, "info");
  }

  async function runSwitch(ctx: CommandCtx, eff: EffectiveConfig, selector: string): Promise<void> {
    const target = await resolveFor(ctx, eff, selector, "switch");
    if (!target) return;
    await cdp.activateTab(eff.port, target.id);
    ctx.ui.notify(`Switched to tab [${target.index}] ${target.title || target.url} (Chrome window brought to front)`, "info");
  }

  // ------------------------------------------------------------- registration

  pi.registerCommand("chrome-use", {
    description: "Control Google Chrome via CDP: configure data dir / port / chrome path, and list, create, close or switch tabs.",
    getArgumentCompletions(prefix) {
      const head = prefix.trim().split(/\s+/)[0] ?? "";
      return SUBCOMMANDS.filter((s) => s.startsWith(head)).map((s) => ({
        value: s,
        label: s,
        description: SUBCOMMAND_DESCRIPTIONS[s],
      }));
    },
    async handler(args, ctx) {
      const parts = args.trim().split(/\s+/).filter(Boolean);
      const sub = (parts[0] || "status").toLowerCase() as (typeof SUBCOMMANDS)[number];
      const rest = parts.slice(1).join(" ");
      try {
        switch (sub) {
          case "config":
            return void (await runConfig(ctx, rawConfig()));
          case "start":
            return void (await runStart(ctx, effectiveConfig()));
          case "list":
            return void (await runList(ctx, effectiveConfig()));
          case "new":
            return void (await runNew(ctx, effectiveConfig(), rest));
          case "close":
            return void (await runClose(ctx, effectiveConfig(), rest));
          case "switch":
            return void (await runSwitch(ctx, effectiveConfig(), rest));
          case "status":
            return void (await runStatus(ctx, effectiveConfig(), rawConfig()));
          default:
            ctx.ui.notify(
              `Unknown subcommand "${sub}". Try: /chrome-use ${SUBCOMMANDS.join(" | ")}`,
              "warning",
            );
        }
      } catch (err) {
        ctx.ui.notify(tabError(err), "error");
      }
    },
  });

  pi.registerTool(
    defineTool({
      name: "chrome_list_tabs",      label: "List Chrome tabs",
      description: "List the tabs currently open in the Chrome instance attached via CDP (see /chrome-use). Returns index, title, URL and active state for each tab.",
      parameters: Type.Object({}),
      async execute() {
        try {
          const tabs = await cdp.listTabs(effectiveConfig().port);
          if (tabs.length === 0) return text(`No tabs open (port ${effectiveConfig().port}).`);
          const lines = tabs.map((t, i) => `${i}${t.active ? " [active]" : ""}  ${t.title || "(untitled)"}  <${t.url}>  (${t.id})`);
          return text(`${tabs.length} chrome tab${tabs.length === 1 ? "" : "s"} on port ${effectiveConfig().port}:\n${lines.join("\n")}\n\nUse the index, target id, or a title/url substring as the target for chrome_close_tab / chrome_switch_tab.`);
        } catch (err) {
          return text(tabError(err));
        }
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: "chrome_open_tab",
      label: "Open Chrome tab",
      description: "Open a new tab in the CDP-attached Chrome and navigate it to a URL. Pass an empty string to open a blank new tab.",
      parameters: Type.Object({
        url: Type.String({ description: "URL to open, e.g. https://example.com (empty string opens a blank tab)", default: "" }),
      }),
      async execute(toolCallId, params: { url?: string }) {
        try {
          const eff = effectiveConfig();
          const tab = await cdp.openTab(eff.port, params.url ?? "");
          return text(`Opened new tab [${tab.index}] ${tab.title || tab.url} (id ${tab.id}) on port ${eff.port}.`);
        } catch (err) {
          return text(tabError(err));
        }
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: "chrome_close_tab",
      label: "Close Chrome tab",
      description: "Close a Chrome tab identified by the target id, [index], or a title/url substring reported by chrome_list_tabs.",
      parameters: Type.Object({
        target: Type.String({ description: "target id, [index], or title/url substring of the tab to close" }),
      }),
      async execute(toolCallId, params: { target: string }) {
        try {
          const eff = effectiveConfig();
          const tabs = await cdp.listTabs(eff.port);
          const matches = findTab(tabs, params.target);
          if (matches.length === 0) {
            return text(`No Chrome tab matches "${params.target}". Current tabs:\n${tabs.map((t) => `  ${t.index}: ${t.title} <${t.url}> (${t.id})`).join("\n")}`);
          }
          if (matches.length > 1) {
            return text(`Ambiguous target "${params.target}" matches ${matches.length} tabs; nothing closed. Be more specific (use the target id).`);
          }
          const t = matches[0];
          await cdp.closeTab(eff.port, t.id);
          return text(`Closed tab [${t.index}] ${t.title || t.url} (id ${t.id}).`);
        } catch (err) {
          return text(tabError(err));
        }
      },
    }),
  );

  pi.registerTool(
    defineTool({
      name: "chrome_switch_tab",
      label: "Switch Chrome tab",
      description: "Switch the attached Chrome to a tab identified by target id, [index], or title/url substring. By default only verifies the tab without stealing focus; pass activate:true to bring the Chrome window to the front.",
      parameters: Type.Object({
        target: Type.String({ description: "target id, [index], or title/url substring of the tab to switch to" }),
        activate: Type.Optional(Type.Boolean({ description: "bring the tab's Chrome window to the foreground", default: false })),
      }),
      async execute(toolCallId, params: { target: string; activate?: boolean }) {
        try {
          const eff = effectiveConfig();
          const tabs = await cdp.listTabs(eff.port);
          const matches = findTab(tabs, params.target);
          if (matches.length === 0) {
            return text(`No Chrome tab matches "${params.target}". Current tabs:\n${tabs.map((t) => `  ${t.index}: ${t.title} <${t.url}> (${t.id})`).join("\n")}`);
          }
          if (matches.length > 1) {
            return text(`Ambiguous target "${params.target}" matches ${matches.length} tabs; nothing switched. Be more specific (use the target id).`);
          }
          const t = matches[0];
          if (params.activate) {
            await cdp.activateTab(eff.port, t.id);
            return text(`Switched to tab [${t.index}] ${t.title || t.url} (id ${t.id}) — Chrome brought to front.`);
          }
          return text(`Tab [${t.index}] ${t.title || t.url} (id ${t.id}) is selected; not activated (activate:true to bring it to front).`);
        } catch (err) {
          return text(tabError(err));
        }
      },
    }),
  );
}

/** Minimal structural type for the command ctx (dialogs used below). */
interface CommandCtx {
  ui: {
    notify(message: string, type?: "info" | "warning" | "error"): void;
    input(title: string, placeholder?: string): Promise<string | undefined>;
    select(title: string, options: string[]): Promise<string | undefined>;
  };
}

function text(body: string) {
  return { content: [{ type: "text" as const, text: body }], details: {} };
}
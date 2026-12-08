/**
 * End-to-end smoke test for the CDP client: launches real Chrome with a
 * temporary profile, then list -> open -> switch -> close -> shutdown.
 *
 * Usage:  node scripts/smoke.mjs        (or: npm run smoke)
 * Env:    SMOKE_PORT (default 9333), SMOKE_TIMEOUT_MS (default 15000)
 *
 * Runs on plain Node (>=22.19), no pi host needed. The temp profile is
 * deleted on exit; Chrome is asked to shut down via CDP Browser.close.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  isAlive,
  ensureRunning,
  listTabs,
  openTab,
  activateTab,
  closeTab,
  closeBrowser,
  waitForGone,
} from "../src/cdp.ts";
import { detectChromePath } from "../src/settings.ts";

const PORT = Number(process.env.SMOKE_PORT || 9333);
const LAUNCH_TIMEOUT_MS = Number(process.env.SMOKE_TIMEOUT_MS || 15000);

const profile = mkdtempSync(join(tmpdir(), "roam-chrome-use-smoke-"));
let cleaned = false;
function cleanup() {
  if (cleaned) return;
  cleaned = true;
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {
    /* best-effort */
  }
}
process.on("exit", cleanup);
process.on("SIGINT", () => process.exit(130));

const chromePath = detectChromePath();
assert.ok(chromePath, "Chrome executable not found — install Chrome or pass chromePath via /chrome-use config");
console.log(`[smoke] Chrome   : ${chromePath}`);
console.log(`[smoke] profile  : ${profile}`);
console.log(`[smoke] port     : ${PORT}`);

const cfg = { port: PORT, dataDir: profile, chromePath };

assert.equal(await isAlive(PORT), null, `port ${PORT} must be free before the test`);

const { spawned, version } = await ensureRunning(cfg, LAUNCH_TIMEOUT_MS);
assert.equal(spawned, true, "first ensureRunning should have launched Chrome");
console.log(`[smoke] launched : ${version.browser}`);

// Requirement: when CDP is already up on the port, attach instead of relaunching.
const again = await ensureRunning(cfg, LAUNCH_TIMEOUT_MS);
assert.equal(again.spawned, false, "second ensureRunning must attach to the running instance");
console.log(`[smoke] attached (no relaunch): ${again.version.browser}`);

const initial = await listTabs(PORT);
assert.ok(initial.length >= 1, "expected at least one initial about:blank tab");
console.log(`[smoke] initial tabs: ${initial.length}`);

const pageUrl = (title) => `data:text/html,<title>${title}</title><h1>${title}</h1>`;
const tabA = await openTab(PORT, pageUrl("roam-smoke-a"));
const tabB = await openTab(PORT, pageUrl("roam-smoke-b"));
console.log(`[smoke] opened tabs: ${tabA.id.slice(0, 8)}… ${tabB.id.slice(0, 8)}…`);

const all = await listTabs(PORT);
assert.ok(all.some((t) => t.id === tabA.id), "tab A must be listed");
assert.ok(all.some((t) => t.id === tabB.id), "tab B must be listed");
assert.ok(all.every((t) => typeof t.title === "string" && typeof t.url === "string"), "tabs must have title/url strings");

await activateTab(PORT, tabA.id);
console.log(`[smoke] activated : ${tabA.id.slice(0, 8)}…`);

await closeTab(PORT, tabB.id);
const after = await listTabs(PORT);
assert.ok(!after.some((t) => t.id === tabB.id), "tab B must be gone after close");
console.log(`[smoke] closed    : ${tabB.id.slice(0, 8)}…`);

await closeBrowser(PORT);
assert.ok(await waitForGone(PORT, 10000), "Chrome should have shut down after Browser.close");
console.log("[smoke] browser shut down cleanly");
console.log("[smoke] PASS: list → open → switch → close → shutdown");

cleanup();
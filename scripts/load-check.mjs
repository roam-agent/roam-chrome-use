/**
 * Load-check for the chrome-use extension outside the roam host.
 *
 * Replicates how the pi extension loader compiles extensions: jiti (from the
 * roam app tree) with the same package aliases the host uses for
 * "@earendil-works/pi-coding-agent" and "typebox". Then it calls the
 * extension's default-export factory with a stub ExtensionAPI and asserts the
 * /chrome-use command and the four chrome_* tools get registered.
 *
 * When the package is installed into personal settings (see README), it also
 * resolves the configured packages from ~/.pi/agent/settings.json and loads
 * every extension declared in their package.json "pi.extensions".
 *
 * Usage:  node scripts/load-check.mjs
 * Env:    ROAM_APP (default "C:/Program Files/Roam/resources/app")
 */
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROAM_APP = process.env.ROAM_APP || "C:/Program Files/Roam/resources/app";
const appRequire = createRequire(resolve(ROAM_APP, "package.json"));

const jitiPkg = appRequire("jiti");
assert.equal(typeof jitiPkg.createJiti, "function", "jiti.createJiti must exist in the roam app tree");
const { createJiti } = jitiPkg;

// Mirror of getAliases() in @earendil-works/pi-coding-agent/dist/core/extensions/loader.js
const piEntry = resolve(ROAM_APP, "node_modules/@earendil-works/pi-coding-agent/dist/index.js");
const typeboxEntry = appRequire.resolve("typebox");
console.log("pi entry :", piEntry);
console.log("typebox  :", typeboxEntry);

const extPath = fileURLToPath(new URL("../extensions/chrome-use.ts", import.meta.url));
const jiti = createJiti(import.meta.url, {
  alias: {
    "@earendil-works/pi-coding-agent": piEntry,
    typebox: typeboxEntry,
    "@sinclair/typebox": typeboxEntry,
  },
  interopDefault: true,
  esmResolve: true,
  requireCache: false,
  moduleCache: false,
});

/** Load an extension module through the same aliases the pi host uses. */
async function loadExtension(absPath) {
  return jiti.import(pathToFileURL(absPath).href, { default: true });
}

/** Minimal ExtensionAPI stub that records registrations. */
function makeFakePi(seen) {
  return {
    registerCommand(name, def) {
      seen.commands.push({ name, def });
    },
    registerTool(def) {
      seen.tools.push(def);
    },
  };
}

function assertChromeUseRegistrations(seen, label) {
  assert.equal(seen.commands.length, 1, `${label}: expected exactly one registered command`);
  assert.equal(seen.commands[0].name, "chrome-use");
  assert.equal(typeof seen.commands[0].def.handler, "function");
  assert.equal(typeof seen.commands[0].def.getArgumentCompletions, "function");

  const toolNames = seen.tools.map((t) => t.name).sort();
  assert.deepEqual(toolNames, ["chrome_close_tab", "chrome_list_tabs", "chrome_open_tab", "chrome_switch_tab"]);
  for (const t of seen.tools) {
    assert.equal(typeof t.execute, "function", `${t.name} must have an execute fn`);
    assert.ok(t.parameters, `${t.name} must declare TypeBox parameters`);
  }

  // Sanity: subcommand completions include the main verbs.
  const verbs = seen.commands[0].def.getArgumentCompletions("").map((c) => c.value);
  for (const v of ["status", "config", "start", "list", "new", "close", "switch"]) {
    assert.ok(verbs.includes(v), `${label}: completions must include "${v}"`);
  }
  return toolNames;
}

// 1) Load the extension file directly.
const seen = { commands: [], tools: [] };
const factory = await loadExtension(extPath);
assert.equal(typeof factory, "function", "extension default export must be a factory function");
await factory(makeFakePi(seen));
assertChromeUseRegistrations(seen, "direct");
console.log(`registered command : /chrome-use (handler + completions)`);
console.log(`registered tools   : ${seen.tools.map((t) => t.name).sort().join(", ")}`);

// 2) If installed in personal settings, re-verify through the configured package.
const agentDir = process.env.PI_AGENT_DIR || join(homedir(), ".pi", "agent");
const settingsPath = join(agentDir, "settings.json");
if (existsSync(settingsPath)) {
  const settings = JSON.parse(readFileSync(settingsPath, "utf8"));
  const packages = (settings.packages ?? []).filter((p) => typeof p === "string");
  for (const pkgSource of packages) {
    const pkgPath = isAbsolute(pkgSource) ? pkgSource : resolve(agentDir, pkgSource);
    const manifestPath = join(pkgPath, "package.json");
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const relExtensions = manifest.pi?.extensions ?? manifest.extensions ?? [];
    for (const rel of relExtensions) {
      const abs = isAbsolute(rel) ? rel : resolve(pkgPath, rel);
      if (!existsSync(abs)) continue;
      const seenPkg = { commands: [], tools: [] };
      const fact = await loadExtension(abs);
      assert.equal(typeof fact, "function");
      await fact(makeFakePi(seenPkg));
      const names = assertChromeUseRegistrations(seenPkg, `package ${manifest.name}`);
      console.log(`installed package \"${manifest.name}\" -> ${abs}`);
      console.log(`  tools: ${names.join(", ")}`);
    }
  }
}

console.log("[load-check] PASS — extension compiles and registers under the pi host loader");
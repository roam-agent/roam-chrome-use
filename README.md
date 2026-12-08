# roam-chrome-use

Control Chrome through the Chrome DevTools Protocol (CDP) from inside **roam** (CLI or desktop).

Adds one command and four tools:

| Surface | Name | Purpose |
| --- | --- | --- |
| Command | `/chrome-use` | Manage settings (data dir, port, chrome path) and drive tabs interactively |
| Tool | `chrome_list_tabs` | List open tabs with index, title, url, active flag |
| Tool | `chrome_open_tab` | Open a new tab (default: new tab page) |
| Tool | `chrome_close_tab` | Close a tab by index, target id, title, or url |
| Tool | `chrome_switch_tab` | Switch to (activate) a tab; `activate: false` only selects it |

No runtime npm dependencies — Node's built-in `fetch` and `WebSocket` do all the CDP work.

## Install (roam CLI / desktop)

Install the local package into your personal agent settings:

```bash
cd <this repo>
roam install .            # or: npm i -D typescript && node scripts/install.mjs
```

For a plain Node install of the current checkout:

```bash
node -e "const { installPackage } = require('@roam-agent/roam-sdk'); installPackage('C:/path/to/roam-chrome-use', { local: false })"
```

This adds the package to `~/.pi/agent/settings.json` (shared by roam CLI and desktop):

```json
{ "packages": ["./../../path/to/roam-chrome-use"] }
```

Restart roam. Verify the extension loaded:

```bash
node scripts/load-check.mjs      # loads the extension through the host's jiti alias map
```

You can also point `settings.json` straight at the extension file without a package.json:

```json
{ "extensions": ["C:/path/to/roam-chrome-use/extensions/chrome-use.ts"] }
```

## Behavior

`/chrome-use` never blindly relaunches Chrome:

- If a CDP endpoint is **already reachable on the configured port**, every operation **attaches** to the running instance. Launch is skipped entirely.
- Only when the port is **not** answering does it launch a debug-enabled Chrome:

  ```bash
  chrome --remote-debugging-port=<port> --user-data-dir=<dataDir> \
         --remote-allow-origins=* --no-first-run --no-default-browser-check
  ```

The launched process is detached; closing its last CDP-driven operation (or `Browser.close` from the smoke test) shuts it down, but you're free to just close the Chrome window.

## `/chrome-use` subcommands

| Subcommand | What it does |
| --- | --- |
| `/chrome-use status` | Show effective config: port, data dir, chrome path, and whether CDP is live |
| `/chrome-use config` | Interactively set port, data dir, chrome path (empty = platform default) |
| `/chrome-use start` | Ensure Chrome is running: attach if up, otherwise launch it |
| `/chrome-use list` | List open tabs |
| `/chrome-use new [url]` | Open a tab (default: new tab page) |
| `/chrome-use close <selector>` | Close a tab: `[index]`, id prefix, title, or url substring |
| `/chrome-use switch <selector>` | Switch to a tab (same selector rules) |

Settings persist to `~/.pi/agent/chrome-use.json` (atomic write).

## Tools

`chrome_list_tabs` (no args), `chrome_open_tab(url)`, `chrome_close_tab(target)`,
`chrome_switch_tab(target, { activate })`. The `target` selector is the same as the
command's: `[index]`, target id (full or prefix), title substring, or url substring.

## Caveats

- **Chrome ignores the debug port when the profile is in use.** If another Chrome process runs with the same `--user-data-dir`, `--remote-debugging-port` is silently dropped and CDP never opens. `status`/`start` surface a clear message when this happens — use a distinct data dir or fully quit the other Chrome first.
- The default Chrome path/data dir are detected per platform:

  | OS | Default data dir | 
  | --- | --- |
  | Windows | `%LOCALAPPDATA%\Google\Chrome\User Data` |
  | macOS | `~/Library/Application Support/Google/Chrome` |
  | Linux | `$XDG_CONFIG_HOME/google-chrome` or `~/.config/google-chrome` |

- CDP speaks to the browser-level WebSocket, so tab switches bring the real Chrome window to the front — handy for "show me this page" workflows.

## Development

```bash
npm install              # dev deps: typescript, @types/node
npm run typecheck        # tsc --noEmit
npm run smoke            # real Chrome: list → open → switch → close → shutdown (temp profile, port 9333)
node scripts/load-check.mjs  # compile + register the extension via the host loader (jiti alias map)
```

## Layout

```
extensions/chrome-use.ts   # extension entry: /chrome-use command + 4 tools
src/cdp.ts                 # CDP client (HTTP + browser WebSocket), zero deps
src/settings.ts            # persistent config, defaults, Chrome detection
src/types.ts               # shared types
scripts/smoke.mjs          # end-to-end smoke test vs real Chrome
scripts/load-check.mjs     # host-loader registration check
```

License: MIT
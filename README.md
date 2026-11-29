<p align="center">
  <img src="docs/logo.svg" width="112" height="112" alt="tessera logo: a mosaic of agent tiles joined by pipes">
</p>

<h1 align="center">tessera</h1>

<p align="center"><b>Every Claude Code agent, one stone in a live mosaic.</b></p>

<p align="center"><a href="https://www.buymeacoffee.com/trn84"><img src="https://img.shields.io/badge/Buy%20me%20a%20coffee-ffdd00?style=flat&logo=buy-me-a-coffee&logoColor=black" alt="Buy me a coffee"></a></p>

A local live dashboard for [Claude Code](https://code.claude.com). It shows every running session, every subagent and every agent of an ultracode workflow as a tile, grouped by project, along with your usage limits and accounts.

*Tessera* is Latin for a single stone of a mosaic. The project used to be called *agent-tiles*, and its folders, service and settings still use that name.

![tessera dashboard: three projects side by side, subagents at work and finishing with their results](docs/dashboard.gif)

> Unofficial community project, not affiliated with or endorsed by Anthropic.

## Features

- **One tab per project** (git repo), showing its branch and a status dot: green means working, yellow means a session is waiting for you.
- **All projects side by side**: the *All* tab shows one column per session, with the main agent on top and its subagents stacked below. Columns scroll sideways, and each column scrolls on its own.
- **One section per session**, showing its live state (*working*, *waiting for you · permission*, *ready*, *ended*), plus session name, model, context usage and cost.
- **One tile per agent**: the main agent, subagents and every agent of a dynamic workflow (`ultracode`). Each tile shows:
  - the agent's prompt
  - a live feed of its tool calls with terminal output, file contents and diffs
  - its response text
  - tokens, cost and errors
  - **what it is doing right now**, also between events: a running command with its elapsed time, a `sleep` with a progress bar, waiting for a background task, for its subagents or for you, or the model thinking
- **Finished subagents** shrink to their final result (the full text, read from the subagent's transcript). Remove a tile with ✕, or all finished ones of a session with **clear N finished**; **N removed** in the session header brings them back.
- **Tile layout**: a session's tiles share one grid. The main agent comes first and its subagents fill the row next to it before wrapping. Pipes run through the gaps from each subagent to its parent; they animate while the subagent works and turn red on errors.
  - **Collapse** a tile to its title bar (▾), or all tiles of a session at once (⊟ in the session header).
  - **Drag** a tile by its header to move it, and drag the corner to resize it. Tiles snap to the grid and to the edges of neighbouring tiles. Layout and collapsed state are remembered in the browser; *Settings → Reset layout* forgets them.
- **Usage limits** (top right): the 5-hour and weekly limit of the active account. Each bar has a pace marker showing how much of the window has already passed.
- **Multiple accounts**: switch the account used by newly started `claude` sessions with one click. You can also add accounts and see the limits of every account side by side.
- **Phone layout**: on a narrow screen the page shows only the tabs of projects with a running session and the 5-hour limit on top, and per session the main agent with its subagents stacked below. Add `?mobile=1` or `?mobile=0` to the URL to force it on or off. To open it on the go, see [Open it from your phone](#open-it-from-your-phone).
- Zero dependencies (Node ≥ 18). It runs on `127.0.0.1` and keeps everything in memory (except the last known usage limits).

## Quick start

```bash
git clone <this repo> && cd agent-tiles
node setup.js install
```

Then open **http://localhost:4318**.

`setup.js install`:
1. copies the app to `~/.claude-agent-tiles/app`
2. finds your Claude Code config dirs (`~/.claude` and every `~/.claude-*`) and configures each one. It adds the telemetry variables and a status line forwarder to its `settings.json`, after making a backup.
3. adds a small `claude` shell function to `~/.zshrc` / `~/.bashrc`, which makes account switching work
4. registers a background service with autostart (launchd on macOS, systemd on Linux, the Startup folder on Windows) and starts it

> Claude Code reads `settings.json` only at startup. Quit any running sessions once and continue them with `claude -c`. Open a new terminal so the shell function is loaded.

More commands:

```bash
node setup.js status       # what is set up, is the dashboard running, which accounts
node setup.js use pro1     # switch the active account from the CLI
node setup.js uninstall    # remove everything (only its own settings entries)
node setup.js install --no-autostart   # no background service; run `node server.js` yourself
node setup.js install --no-statusline  # leave the status line alone (no limits in the dashboard)
node setup.js install --no-shell       # no shell function (no account switching)
```

If a config dir already contains telemetry settings (for example because your company collects them centrally), that dir is skipped. Use `--force` to overwrite them, though you usually don't want that.

Try it without real sessions: run `node server.js`, then `npm run demo`. The demo replays three made-up projects: a 13-agent workflow, a main agent with three subagents, and a training run in the background.

## Multiple accounts

Claude Code keeps one login per config dir (`CLAUDE_CONFIG_DIR`). tessera gives every account its own dir, for example:
`~/.claude` (Max), `~/.claude-pro1`, `~/.claude-pro2`, `~/.claude-pro3`.

**Add an account:** open the account menu (top right), type a name and click **+ Add account**. The dashboard creates `~/.claude-<name>`, configures it and shows the login command:

```bash
CLAUDE_CONFIG_DIR="$HOME/.claude-pro-4" claude auth login
```

Run it once in a terminal and log in with that account in the browser. You can also create the dir by hand (`mkdir ~/.claude-pro1`, then the command above) and run `node setup.js install` again, which picks it up.

![A project tab with a subagent waiting for a background task, clearing finished tiles, then the account menu](docs/accounts.gif)

**Switch:** in the account menu, click **Activate** on an account. The choice is stored in `~/.claude-agent-tiles/active`, and the `claude` shell function reads it on every start. This means:
- Every **newly started** `claude` in any terminal uses that account.
- **Running sessions keep their account.** You can't switch the account of a running session.
- An explicitly set `CLAUDE_CONFIG_DIR` (for example from your own aliases) takes precedence.
- The **desktop app** and the IDE extensions always use the default `~/.claude`.

**Good to know:**
- A new config dir starts empty. It has none of the global `CLAUDE.md`, skills, commands, agents, plugins, MCP servers or settings from `~/.claude`, so copy over what you need. The history (`claude -c`, `/resume`) is also per dir.
- An `alias claude=…` in your shell rc takes precedence over the function. Setup warns you about it.
- fish and PowerShell are not set up automatically. Set `CLAUDE_CONFIG_DIR` yourself there; tiles and limits still work.
- Switching only happens when you click. Automatic rotation by remaining quota is deliberately not included. Check Anthropic's terms regarding multiple subscriptions.

## Usage limits and the status line

Claude Code exposes the 5-hour and weekly limits in one official place: the JSON it passes to the [status line](https://code.claude.com/docs/en/statusline) command (`rate_limits.five_hour` / `seven_day`). So setup installs a small forwarder (`statusline.js`) as the status line:

- **If you already had a status line**, it keeps working. The forwarder runs it with the same input and prints its output unchanged. `uninstall` restores it.
- **If you had none**, the status line now shows model, context and limits, for example `Opus 5.5 · ctx 31% · 5h 24% ↻14:30 · week 41% ↻Tue 09:00`. With a custom status line, Claude Code hides most footer key hints; use `--no-statusline` if you don't want that.

Limitations:
- **Terminal only:** limits (or the spend budget on Team/Enterprise) only arrive from terminal sessions. The desktop app and the VS Code extension don't run a status line.
- **Stale values:** an account's limits update only while one of its terminal sessions receives responses. Otherwise you see the last known value with its time, marked stale after 15 minutes. The last known values are kept in `~/.claude-agent-tiles/limits.json`, so they survive a restart or reboot.
- **Account fields unverified:** account details come from `claude auth status --json`, whose field names (email, organization, plan) aren't documented. If a field is missing, the dashboard shows less but keeps working.

## How it works

| What | Source |
|---|---|
| Tool calls, responses, cost, workflow membership | Claude Code [OpenTelemetry](https://code.claude.com/docs/en/monitoring-usage) events (`workflow.run_id`, `agent_id`) |
| Terminal output, file contents, diffs | OpenTelemetry traces (beta), `OTEL_LOG_TOOL_CONTENT=1` |
| A subagent's prompt | Start of its API request (`OTEL_LOG_RAW_API_BODIES=1`, inline, max 60 KB, nothing written to disk) |
| Running tools (before their result) | Tool calls in the API response body (`OTEL_LOG_RAW_API_BODIES=1`) and `tool_decision` events |
| A subagent's final result | Its transcript `<config dir>/projects/…/<session-id>/subagents/…/agent-<id>.jsonl` (internal format, read-only), since telemetry clips tool inputs |
| Project of a session | The session file `<config dir>/projects/…/<session-id>.jsonl` (field `cwd`, internal format), the status line data and `claude agents --json`. The git root of that folder becomes the project. |
| Live state (working / waiting / ready) | `claude agents --json`, polled every 6 s per active account |
| 5-hour / weekly limits | `rate_limits` in the status line input |
| Account (email, plan) | `claude auth status --json` per config dir, every minute |

Claude Code sends OTLP/HTTP JSON straight to the dashboard's server, so no collector is needed. The variables setup writes to each `settings.json`:

```
CLAUDE_CODE_ENABLE_TELEMETRY=1            CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1
OTEL_LOGS_EXPORTER=otlp                   OTEL_TRACES_EXPORTER=otlp      OTEL_METRICS_EXPORTER=none
OTEL_EXPORTER_OTLP_PROTOCOL=http/json     OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318
OTEL_LOGS_EXPORT_INTERVAL=1000            OTEL_TRACES_EXPORT_INTERVAL=1000
OTEL_LOG_USER_PROMPTS=1                   OTEL_LOG_ASSISTANT_RESPONSES=1
OTEL_LOG_TOOL_DETAILS=1                   OTEL_LOG_TOOL_CONTENT=1        OTEL_LOG_RAW_API_BODIES=1
```

Optionally, you can pin a session to a project with a custom resource attribute, for example via direnv: `export OTEL_RESOURCE_ATTRIBUTES=project.dir=$PWD`.

## Privacy and security

- With these settings, the prompts, file contents, commands and output of **all** sessions go to the dashboard, possibly including secrets. The server listens on `127.0.0.1` only and keeps data in memory. Sessions are forgotten after 12 quiet hours. If the dashboard isn't running, Claude Code simply drops the data.
- Never point these variables at a remote backend.
- Mutating API calls (switching accounts, adding accounts, clearing data) require a custom header and a localhost origin, so other websites open in your browser can't trigger them. Your machine's own Tailscale name and any origins in `ALLOWED_ORIGINS` are allowed too (see [Open it from your phone](#open-it-from-your-phone)).

## Open it from your phone

With [Tailscale](https://tailscale.com) on your PC and your phone, you can open the dashboard on the go without exposing it to the internet:

```bash
sudo tailscale serve --bg 4318      # once; survives reboots ('sudo tailscale set --operator=$USER' drops the sudo)
tailscale serve status              # shows the address, e.g. https://my-pc.tail1234.ts.net
```

The server stays on `127.0.0.1`; Tailscale forwards HTTPS from your tailnet only. The page switches to its phone layout by itself. On start the server asks `tailscale status` for this machine's name and accepts that origin for account switching and the other buttons (`TAILSCALE_ORIGIN=0` turns this off). Use `serve`, never `funnel`: funnel puts the page on the public internet, and the dashboard has no login. Turn it off with `sudo tailscale serve --https=443 off`.

## Limitations

- **"Active"** for an agent means data arrived in the last 12 seconds. Telemetry has no explicit "done" signal per workflow agent.
- **"Ended"** is only shown if `claude agents --json` demonstrably lists interactive sessions; otherwise a session counts as ended after 30 quiet minutes. Ended sessions are hidden by default.
- **Missing content:** agent thinking isn't included in telemetry. Output over 60 KB is truncated. Tool calls appear when they finish, about 1–2 s later.
- **Bandwidth:** `OTEL_LOG_RAW_API_BODIES=1` sends up to 60 KB extra per API request to localhost, which is negligible. Remove it if you don't need the subagent prompts.

## Development

```bash
node server.js            # dashboard on :4318 (PORT=4400 for another port)
npm run demo              # replay demo data (add --fast to speed it up)
```

| File | Purpose |
|---|---|
| `server.js` | OTLP receiver (`/v1/logs`, `/v1/traces`, `/v1/metrics`), session/project/account mapping, SSE stream (`/stream`), JSON API |
| `public/index.html` | the whole UI (no build step) |
| `setup.js` | install / uninstall / status / use / configure |
| `statusline.js` | status line forwarder (limits per account, your own status line keeps working) |
| `test/simulate.js` | demo data generator |

Server environment variables: `PORT`, `HOST`, `CLAUDE_BIN` (path to `claude`), `POLL_SESSIONS=0` (no `claude agents` / `auth status` polling), `ALLOWED_ORIGINS` (extra comma-separated origins for mutating calls), `TAILSCALE_ORIGIN=0` (don't allow this machine's tailnet origin).

## Tested

- Telemetry format, session files and project detection with Claude Code 2.1.332
- Demo with two projects in parallel, including truncated inline request bodies
- `setup.js` on Linux with four account dirs: install, status, use, uninstall, conflict detection, status line with and without an existing one, the shell function in bash, and adding and switching accounts from the dashboard

**Not tested yet:** a real ultracode run, the shell function in zsh, launchd (macOS) and Windows. If something is missing, `curl localhost:4318/api/state` helps to see what arrives.

## License

Not chosen yet. Add a `LICENSE` file before publishing.

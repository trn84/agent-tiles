<p align="center">
  <img src="docs/logo.svg" width="112" height="112" alt="tessera logo: a mosaic of agent tiles joined by pipes">
</p>

<h1 align="center">tessera</h1>

<p align="center"><b>Every coding agent, one stone in a live mosaic.</b></p>

<p align="center"><a href="https://www.buymeacoffee.com/trn84"><img src="https://img.shields.io/badge/Buy%20me%20a%20coffee-ffdd00?style=flat&logo=buy-me-a-coffee&logoColor=black" alt="Buy me a coffee"></a></p>

A local live dashboard for coding agents: [Claude Code](https://code.claude.com), Codex, opencode, pi and Antigravity. It shows every running session, every subagent and every agent of a Claude Code workflow (`ultracode`) as a tile, grouped by project, along with the usage limits and accounts of Claude Code and Codex. Claude Code is set up by default; the other agents are opt-in (see [Other agents](#other-agents-codex-opencode-pi-antigravity)).

*Tessera* is Latin for a single stone of a mosaic. The project used to be called *agent-tiles*; the repository still has that name.

![tessera dashboard: three projects side by side, subagents at work and finishing with their results](docs/dashboard.gif)

The same sessions in the office view, where every project is a floor and every agent sits at a desk:

![tessera office view: subagents come out of the elevator, work at their desks and bring their results to the main agent; on another floor two agents gossip at the coffee machine](docs/office.gif)

> Unofficial community project, not affiliated with or endorsed by Anthropic, OpenAI, Google or the makers of opencode and pi.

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
- **Office view** (*Tiles | Office* at the top): every project is a floor of a pixel-art office, seen from above. Every agent has a name. They come out of the elevator when they are spawned, sit down at a desk of their session's team and work there; a finished subagent takes its result to the main agent and leaves again. The screens show what an agent is doing (terminal, code, reading, web), a main agent that needs you stands up and raises its hand. Whoever has to wait, or runs a `sleep`, takes a nap, fetches a coffee or some water, and whoever thinks for a while gets up for one now and then, too, until the next tool call. Two who meet at the coffee machine gossip about the others: who made how many errors, who burned how much money, who sleeps at the desk. The board on the wall counts the floor's subagents: in progress and done. Switch floors in the panel on the left or with Page Up / Page Down, hover over someone for details, click for the full feed, scroll to zoom, drag to move, double-click to reset the view.
- **Phone layout**: on a narrow screen the page shows only the tabs of projects with a running session and the 5-hour limit on top, and per session the main agent with its subagents stacked below. Add `?mobile=1` or `?mobile=0` to the URL to force it on or off. To open it on the go, see [Open it from your phone](#open-it-from-your-phone).
- Zero dependencies (Node ≥ 18). It runs on `127.0.0.1` and keeps everything in memory (except the last known usage limits).

## Quick start

```bash
git clone <this repo> && cd agent-tiles
node setup.js install
```

Then open **http://localhost:4318**.

`setup.js install`:
1. copies the app to `~/.tessera/app`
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
node setup.js install --codex          # also connect Codex (likewise --opencode, --pi, --antigravity; --all-agents for all four)
node setup.js uninstall --codex        # disconnect only Codex; the dashboard and Claude Code stay set up
```

Other agents are opt-in: a plain `install` changes Claude Code's config dirs only and doesn't touch any Codex, opencode, pi or Antigravity file. With an agent option, install configures Claude Code as before plus the selected agents, and prints whether you need to restart them:

| Option | install changes | uninstall removes |
|---|---|---|
| `--codex` | appends a block marked `# >>> tessera: Codex telemetry >>>` with an `[otel]` table to `$CODEX_HOME/config.toml` (default `~/.codex/config.toml`) | only that block; the rest of the file stays byte for byte |
| `--opencode` | sets `env.OTEL_EXPORTER_OTLP_ENDPOINT` in opencode's service config `~/.config/opencode/service.json` (or `$XDG_CONFIG_HOME/opencode`, `$OPENCODE_CONFIG_DIR`); other keys, such as the service password, are kept, and `opencode.json`/`opencode.jsonc` are not touched | the original file (restored from the backup if you haven't changed it since, otherwise only that key is reset to its previous value) |
| `--pi` | nothing; it is recorded as enabled in `~/.tessera/installed.json` | that record |
| `--antigravity` | nothing; it is recorded as enabled in `~/.tessera/installed.json` | that record |

Every changed file is backed up first as `<file>.bak-tessera-<time>` (`.bak-agent-tiles-<time>` before the rename); backups are kept after uninstall. What was added is recorded per agent in `~/.tessera/installed.json`. `uninstall` without an agent option removes everything, for every agent. An agent that is not installed is reported as not found and skipped. If a file can't be read or parsed (for Codex, setup asks the installed `codex` to load it, via `codex features list` on a temporary copy), it is left unchanged and the other agents are still configured. `node setup.js status` lists every agent as not found, installed but not configured, or configured, and, when the dashboard is running, when it last saw a session of that agent.

If a config dir already contains telemetry settings (for example because your company collects them centrally), that dir is skipped. Use `--force` to overwrite them, though you usually don't want that. The same applies to other agents: an existing `[otel]` table in Codex's `config.toml`, or an existing `OTEL_EXPORTER_OTLP_ENDPOINT` in opencode's service config, is left alone with a warning. With `--force`, setup comments out the existing `[otel]` tables (lines prefixed with `# [tessera-disabled] `, restored on uninstall) or replaces the opencode value (restored on uninstall). Codex `otel` keys outside an `[otel]` table are never changed, even with `--force`; remove them by hand.

Try it without real sessions: run `npm run demo:server`, then `npm run demo`. The demo replays three made-up projects: a 13-agent Claude workflow, one with Claude Code, Codex, opencode, pi and Antigravity side by side, and a Claude training run in the background. `demo:server` points the Codex, pi and Antigravity session folders into the demo dir, so your real sessions are neither shown nor touched. (Plain `node server.js` works too, but then the demo's Codex, pi and Antigravity sessions don't appear.) If your installed dashboard already uses port 4318, set another port for both commands, e.g. `PORT=4400 npm run demo:server` and `PORT=4400 npm run demo`.

## Multiple accounts

Claude Code keeps one login per config dir (`CLAUDE_CONFIG_DIR`). tessera gives every account its own dir, for example:
`~/.claude` (Max), `~/.claude-pro1`, `~/.claude-pro2`, `~/.claude-pro3`.

**Add an account:** open the account menu (top right), type a name and click **+ Add account**. The dashboard creates `~/.claude-<name>`, configures it and shows the login command:

```bash
CLAUDE_CONFIG_DIR="$HOME/.claude-pro-4" claude auth login
```

Run it once in a terminal and log in with that account in the browser. You can also create the dir by hand (`mkdir ~/.claude-pro1`, then the command above) and run `node setup.js install` again, which picks it up.

![A project tab with a subagent waiting for a background task, clearing finished tiles, then the account menu](docs/accounts.gif)

**Switch:** in the account menu, click **Activate** on an account. The choice is stored in `~/.tessera/active`, and the `claude` shell function reads it on every start. This means:
- Every **newly started** `claude` in any terminal uses that account.
- **Running sessions keep their account.** You can't switch the account of a running session.
- An explicitly set `CLAUDE_CONFIG_DIR` (for example from your own aliases) takes precedence.
- The **desktop app** and the IDE extensions always use the default `~/.claude`.

**Good to know:**
- A new config dir starts empty. It has none of the global `CLAUDE.md`, skills, commands, agents, plugins, MCP servers or settings from `~/.claude`, so copy over what you need. The history (`claude -c`, `/resume`) is also per dir.
- An `alias claude=…` in your shell rc takes precedence over the function. Setup warns you about it.
- fish and PowerShell are not set up automatically. Set `CLAUDE_CONFIG_DIR` yourself there; tiles and limits still work.
- Switching only happens when you click. Automatic rotation by remaining quota is deliberately not included. Check Anthropic's terms regarding multiple subscriptions.

### Codex accounts

Codex keeps one login per home dir (`CODEX_HOME`, default `~/.codex`). tessera lists `~/.codex` and every `~/.codex-*` that contains `config.toml`, `auth.json` or `sessions/` as a Codex account, in its own group of the account menu.

- **Add:** choose *Codex* next to **+ Add account**. The dashboard creates `~/.codex-<name>`, adds the telemetry block to its `config.toml` and shows the login command, e.g. `CODEX_HOME="$HOME/.codex-work" codex login`. From the CLI: `node setup.js configure ~/.codex-work --codex`.
- **Switch:** **Activate** on a Codex account (or `node setup.js use work --codex`) writes `~/.tessera/active-codex`. The `codex` shell function, installed with `node setup.js install --codex`, reads it on every start; an explicitly set `CODEX_HOME` wins. Running sessions keep their account; the Codex desktop app and IDE extensions use `~/.codex`.
- **Limits per account:** each account shows its own 5-hour and weekly consumption, read from the `rate_limits` in its session files and kept in `~/.tessera/limits.json`. The header shows the active Codex account.
- **Identity:** the email comes from the account's telemetry (`user.email`) and the plan from its limit data, so a new account shows them after its first session. tessera never reads `auth.json`.
- A session belongs to the account whose home holds its session file. Sessions are shown with that account's name when there is more than one Codex account.
- Check OpenAI's terms regarding multiple subscriptions.

## Usage limits and the status line

Claude Code exposes the 5-hour and weekly limits in one official place: the JSON it passes to the [status line](https://code.claude.com/docs/en/statusline) command (`rate_limits.five_hour` / `seven_day`). So setup installs a small forwarder (`statusline.js`) as the status line:

- **If you already had a status line**, it keeps working. The forwarder runs it with the same input and prints its output unchanged. `uninstall` restores it.
- **If you had none**, the status line now shows model, context and limits, for example `Opus 5.5 · ctx 31% · 5h 24% ↻14:30 · week 41% ↻Tue 09:00`. With a custom status line, Claude Code hides most footer key hints; use `--no-statusline` if you don't want that.

Limitations:
- **Terminal only:** limits (or the spend budget on Team/Enterprise) only arrive from terminal sessions. The desktop app and the VS Code extension don't run a status line.
- **Stale values:** an account's limits update only while one of its terminal sessions receives responses. Otherwise you see the last known value with its time, marked stale after 15 minutes. The last known values are kept in `~/.tessera/limits.json`, so they survive a restart or reboot.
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

## Other agents (Codex, opencode, pi, Antigravity)

Besides Claude Code, tessera can show sessions of other coding agents in the same mosaic. Each agent is connected only when you ask for it; a plain `node setup.js install` keeps configuring Claude Code only.

### Codex

tessera reads Codex from two sources: the OpenTelemetry log export of Codex (live tool calls, prompts, responses, tokens) and the session files Codex writes anyway (project, model, branch, and the feed when no telemetry arrives). Checked with codex-cli 0.172.

- **Connect:** `node setup.js install --codex` adds a managed block to `~/.codex/config.toml` (or `$CODEX_HOME/config.toml`). It backs up the file first and skips with a warning if the file already has an `[otel]` table, unless you pass `--force`. `node setup.js uninstall` removes only that block. The block:

  ```toml
  [otel]
  exporter = { otlp-http = { endpoint = "http://127.0.0.1:4318/v1/logs", protocol = "json" } }
  log_user_prompt = true
  log_agent_responses = true
  ```

  Restart running Codex sessions afterwards. To try it for a single run without touching the config, pass the same settings as overrides: `codex exec -c 'otel.exporter={otlp-http={endpoint="http://127.0.0.1:4318/v1/logs",protocol="json"}}' -c otel.log_user_prompt=true -c otel.log_agent_responses=true "your prompt"` (the same `-c` options work for `codex`).
- **Without telemetry:** sessions still appear, from the session files in `~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl` (or `$CODEX_HOME/sessions`; set the variable for the dashboard's server too). Only files changed in the last 12 hours are read, new files are found within about 5 seconds.
- **What is shown:** your prompts, the assistant's messages (in-between messages only from the session files, telemetry has final answers only), shell commands with output and duration, file changes as diffs, MCP tool calls, web searches, failed commands (non-zero exit code), API errors, aborted turns, the model, branch and tokens. The project is the git root of the session's `cwd`. When a session is reported by both sources, entries are matched by their ids and shown once, and tokens are counted from one source only.
- **Redacted prompts:** with `log_user_prompt = false` (the Codex default), Codex sends `[REDACTED]` instead of the prompt. The tile is still shown without the prompt, and the session header says that prompt logging is off. Prompts still come from the local session files if tessera can read them.
- **Plan limits:** the header shows the Codex 5-hour and weekly consumption of the active Codex account (percent used, reset time, pace marker, account and plan in the tooltip) to the left of the Claude limits; see [Codex accounts](#codex-accounts). The values come from the `rate_limits` in the session files, so they update when a Codex session writes a response and are marked stale after 15 minutes. They are not available with OTLP only. Each agent's limits are only shown while that agent has a session that is not ended; the Claude limits follow the same rule.
- **Limitations:** Codex reports no cost, so cost shows as "–". There is no live working or waiting state, only when data last arrived. Codex's trace export only contains internal spans, so setup doesn't enable it and tessera ignores it. Subagents spawned by Codex are not grouped under their parent session. Reasoning is not shown (it is stored encrypted). The binary OTLP protocol (`protocol = "binary"`) is not supported. Telemetry contains your account email; tessera doesn't use it for Codex.

### opencode

opencode (2.x, checked with 2.4.2, the background service and `--standalone`) sends OpenTelemetry spans once an OTLP endpoint is set in the environment of its server process. tessera reads those spans.

- **Connect:** `node setup.js install --opencode`. This sets the environment variable for opencode's background service and is the same as running
  ```bash
  opencode service set env OTEL_EXPORTER_OTLP_ENDPOINT http://127.0.0.1:4318   # stored in ~/.config/opencode/service.json
  opencode service restart                                                     # the service only reads its env on start
  ```
  Check it with `opencode service get env`. For a one-off run with a private server, set the variable on the command line instead: `OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318 opencode run --standalone "…"`. opencode sends OTLP/HTTP JSON by default, so no protocol setting is needed. The `experimental.openTelemetry` option from older opencode versions is ignored by 2.x.
- **What is shown:** one session per opencode session with its tool calls (tool name, duration, success or the error message, and the command for shell calls), a note per finished model response, the model, tokens and the cost opencode computes (`$0` for free models). The project is the git root of the directory opencode runs in.
- **When telemetry is off:** if opencode's database (`~/.local/share/opencode/opencode.db`) changed in the last 10 minutes and no spans arrive, an "opencode (telemetry off)" entry tells you how to enable it; it disappears as soon as spans arrive. tessera only looks at the file's modification time and never reads it.
- **Project:** no opencode span carries both a session and a directory. tessera takes the directory from the same trace if there is one; otherwise the directory the opencode client asked for (`?location[directory]=`) right before the session first appeared; otherwise the only directory the process has seen. This also works with the background service serving several directories.
- **Limitations:** opencode doesn't export prompt text, response text, tool input or tool output, so tiles show tool names and outcomes only, without arguments or results. Subagent sessions show up as separate sessions, because their spans carry no link to the parent session. If two clients start sessions in different directories within a few seconds of each other, a session can end up in the other one's project. There is no live working or waiting state, only the time of the last span. Spans arrive in batches, so expect a delay of a few seconds. opencode's telemetry is new and undocumented and may change between versions. tessera doesn't read opencode's SQLite database: that would need `node:sqlite` (Node ≥ 22.5).

### pi

pi has no telemetry export, so tessera reads the session files pi writes anyway. No pi configuration is changed or needed. Start the dashboard and use pi as usual.

- **Source:** `~/.pi/agent/sessions/--<cwd>--/<timestamp>_<uuid>.jsonl`. If you set `PI_CODING_AGENT_DIR`, tessera reads `$PI_CODING_AGENT_DIR/sessions`. If you set `PI_CODING_AGENT_SESSION_DIR`, it reads that directory. The variable has to be set for the dashboard's server too.
- **What is shown:** your prompts, the assistant's text, tool calls (bash, read, edit, write and extension tools) with their arguments, output and duration, diffs from `edit`, failed tools, model errors, `!` commands run in the pi prompt, compactions, the session name (`/name`), the model, and tokens. The project is the git root of the session's `cwd`.
- **Timing:** tessera reads appended lines about once a second and picks up new session files within about 2 seconds. Only files changed in the last 12 hours are read.
- **Limitations:** tessera shows no live working or waiting state for pi sessions, only when entries were last written. pi writes an assistant message only after the model finishes, so a running reply shows up when it is complete. Cost is shown only when pi recorded a non-zero cost; otherwise it stays "–". Thinking blocks are not shown. Branches created with `/tree` show up in the order they were written, not as a tree. A `sessionDir` set in pi's `settings.json` or passed as `--session-dir` is not followed. Entry types tessera doesn't know are skipped and counted in the adapter stats.

### Antigravity

Google Antigravity (CLI `agy` and the Antigravity desktop app / IDE) has no built-in telemetry export, so tessera reads its local session transcripts directly. No Antigravity configuration (`settings.json` or `hooks.json`) is changed or needed. Start the dashboard and use Antigravity as usual.

- **Source:** `~/.gemini/antigravity-cli/brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl` and `~/.gemini/antigravity/brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl` (falling back to `transcript.jsonl` when `transcript_full.jsonl` is absent), plus `history.jsonl` in each root for workspace paths and titles. Set `ANTIGRAVITY_HOME` (one dir) or `ANTIGRAVITY_DIRS` (path-delimiter-separated dirs) on the dashboard server to override the default roots.
- **What is shown:** your prompts (with Antigravity's metadata wrapper stripped), assistant replies, tool calls (`run_command`, `read_file`, `edit_file`, `write_file`, `search_web`, `invoke_subagent`, etc.) with arguments, output, duration and errors, the model, and token usage. Subagents launched with `invoke_subagent` are linked as subagent tiles with pipes under their parent session. The project is the git root of the session's workspace from `history.jsonl`, or inferred from absolute file paths in tool arguments when `history.jsonl` has no entry.
- **Timing:** tessera reads appended lines about once a second and picks up new sessions within about 2 seconds. Only transcripts modified in the last 12 hours are read. Transcript rewrites during compaction are handled idempotently by step index without duplicating entries or double-counting tokens.
- **Limitations:** tessera shows no live working or waiting state for Antigravity sessions, only when entries were last written. Cost is not reported in transcripts and stays "–". Internal `thinking` text is not shown. Account switching and quota limits are not supported for Antigravity. Entry types tessera doesn't know are skipped and counted in the adapter stats.

## Privacy and security

- With these settings, the prompts, file contents, commands and output of **all** sessions go to the dashboard, possibly including secrets. The server listens on `127.0.0.1` only and keeps data in memory. Sessions are forgotten after 12 quiet hours. If the dashboard isn't running, Claude Code simply drops the data.
- **Codex** (`--codex`): your prompts (`log_user_prompt = true`), Codex's responses (`log_agent_responses = true`) and the start of every tool result (shell output, file contents; Codex truncates it to 2 KB by default) go to the dashboard. The export also contains your account email, which tessera keeps in `~/.tessera/accounts.json` to name the account. tessera never reads Codex's `auth.json` (tokens). If the dashboard isn't running, Codex drops the data.
- **opencode** (`--opencode`): tool names, durations, error messages, shell commands, models, tokens and cost go to the dashboard. opencode currently exports no prompt, response or tool output text. Every opencode session served by the background service is included.
- **pi** (`--pi` or not): tessera reads pi's local session files, which contain your prompts, responses and full tool output, as soon as the dashboard runs. Nothing is sent anywhere; the data stays in the dashboard's memory like everything else.
- **Antigravity** (`--antigravity` or not): tessera reads Antigravity's local `history.jsonl` and transcript files under `~/.gemini/antigravity-cli` and `~/.gemini/antigravity`, which contain prompts, responses and tool outputs, as soon as the dashboard runs. Nothing is modified on disk or sent anywhere; the data stays in the dashboard's memory.
- Never point these variables or settings at a remote backend.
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
npm run demo:server       # dashboard for the demo (Codex/pi session folders inside the demo dir)
npm run demo              # replay demo data (add --fast to speed it up)
npm test                  # Claude regression baseline + unit, adapter and setup tests
```

| File | Purpose |
|---|---|
| `server.js` | OTLP receiver (`/v1/logs`, `/v1/traces`, `/v1/metrics`), session/project/account mapping, SSE stream (`/stream`), JSON API |
| `public/index.html` | the whole UI (no build step) |
| `setup.js` | install / uninstall / status / use / configure |
| `statusline.js` | status line forwarder (limits per account, your own status line keeps working) |
| `adapters/*.js` | source adapters for Codex, opencode, pi and Antigravity (Claude Code is handled in `server.js`) |
| `lib/tail.js` | tailer for append-only session files |
| `test/simulate.js`, `test/demo-server.js` | demo data generator and demo server |
| `test/regression.js`, `test/*.test.js` | Claude regression baseline and tests |

Server environment variables: `PORT`, `HOST`, `CLAUDE_BIN` (path to `claude`), `POLL_SESSIONS=0` (no `claude agents` / `auth status` polling), `ALLOWED_ORIGINS` (extra comma-separated origins for mutating calls), `TAILSCALE_ORIGIN=0` (don't allow this machine's tailnet origin).

## Tested

- Telemetry format, session files and project detection with Claude Code 2.1.332
- Demo with two projects in parallel, including truncated inline request bodies
- Moving an install from `~/.claude-agent-tiles` to `~/.tessera` on a temporary `HOME` on Linux (`npm test`): data kept, link, status line, shell block, Codex block, second run, both dirs present, uninstall
- Moving a real install on Linux: three Claude accounts and a running systemd service
- opencode 2.4.2 on Linux, live through its background service and with `--standalone`: tool calls, usage, notes, project and branch of the session, the telemetry-off hint
- Codex: adapter, session files and limits against data captured from codex-cli 0.172; several Codex accounts only with those (anonymized) fixtures copied into two homes, not with real logins
- `setup.js` on Linux with four account dirs: install, status, use, uninstall, conflict detection, status line with and without an existing one, the shell function in bash, and adding and switching accounts from the dashboard

**Not tested yet:** a real ultracode run, the shell functions in zsh, launchd (macOS) and Windows (including the junction at the old path after the move), and several Codex accounts with real logins. If something is missing, `curl localhost:4318/api/state` helps to see what arrives.

## License

[MIT](LICENSE)

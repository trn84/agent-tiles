# Proposal

## Why

tessera only visualizes Claude Code. Its ingestion (`server.js`) is hard-wired to Claude Code's OpenTelemetry event names and to `claude agents --json`, and `setup.js` only configures `~/.claude*` dirs. People run several coding agents side by side (Codex, opencode, pi), and a single live mosaic across all of them is the point of the tool.

## What Changes

- Introduce an **agent-neutral internal event model** (session, agent, tool call, response, error, cost/tokens) that the existing Claude Code ingestion is refactored to produce. Claude behavior stays unchanged.
- Add **per-agent source adapters**, each using that agent's best available source:
  - **Codex**: OTLP logs exported via the `[otel]` table of `~/.codex/config.toml`, plus `~/.codex/sessions` files for project and fallback data.
  - **opencode**: OTLP spans, enabled by `OTEL_EXPORTER_OTLP_ENDPOINT` in the opencode service environment (opencode 2.x has no config key for it). opencode exports no prompt, response or tool content, so its tiles show tool calls, usage and response markers only.
  - **pi**: tailing of session JSONL files under `~/.pi/agent/sessions/` (no telemetry export exists).
- Tag every session and tile with its **agent kind**. The UI shows an agent badge/icon, the title and notification text become agent-neutral, and the model-name prefix handling is no longer Claude-only.
- Extend `setup.js` with **opt-in** configuration of the other agents (`--codex`, `--opencode`, `--pi` or equivalent), with backups and clean uninstall, mirroring what it does for Claude today.
- Accounts, usage limits and account switching remain **Claude-only** and are hidden or marked n/a for other agents.

## Capabilities

### New Capabilities
- `agent-source-adapters`: normalizing events from Claude Code, Codex, opencode and pi into one internal model, including per-agent discovery of sessions and projects.
- `multi-agent-dashboard`: how sessions and tiles from different agent kinds are identified, grouped and displayed together.
- `agent-setup`: opt-in installation, status and removal of telemetry configuration for each supported agent.

### Modified Capabilities
<!-- None: openspec/specs/ is empty, so existing behavior is not yet specified. -->

## Impact

- **Code:** `server.js` (ingestion refactor, new adapters, API fields), `public/index.html` (badge, titles, hints, empty state), `setup.js` (per-agent configure/unconfigure/status), `test/simulate.js` (demo data for other agents), `README.md`.
- **User config touched (opt-in only):** `~/.codex/config.toml`, opencode config, and possibly a pi extension or directory; always with a backup.
- **Dependencies:** none added; Node >= 18 stays the only requirement. TOML editing must be done without a library.
- **Risk:** the telemetry and session formats of Codex, opencode and pi are young and only partly documented, so adapters must tolerate missing or renamed fields. Exact event and field names are verified against real installs during implementation.
- **Out of scope:** other agents (Cursor, Gemini CLI, Aider, …), per-agent usage limits or accounts, and controlling agents from the dashboard.

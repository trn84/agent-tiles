# Proposal

## Why

The account menu only knows Claude Code. Codex has the same need: people run several ChatGPT plans side by side, Codex keeps one login per `CODEX_HOME`, and its 5-hour and weekly limits differ per account. Today tessera reads a single Codex home (`CODEX_HOME` or `~/.codex`), keeps one global Codex limit reading that the newest session of any account overwrites, and offers no way to see or switch Codex accounts. opencode has no plan of its own but runs on provider logins (Anthropic, OpenAI, Copilot, …), and the dashboard does not show which ones.

## What Changes

- The account registry (`~/.claude-agent-tiles/accounts.json`) gets an `agent` field. Accounts are keyed by agent and dir. Existing entries become Claude accounts; nothing is lost.
- **Codex accounts:** every `~/.codex` and `~/.codex-*` dir is an account. The Codex adapter reads the session files of all of them and attributes each session to its account.
- **Codex limits per account:** each limit reading is stored on the account it came from and is saved across restarts. The header shows the limits of the active Codex account.
- **Account menu grouped by agent:** Claude Code as today, then Codex with identity, limits, login command, *Set up*, *Rename* and *Activate*. *Add account* asks for the agent.
- **Codex account switching:** a `codex()` shell function, installed next to `claude()`, starts Codex with the `CODEX_HOME` of the active Codex account.
- **opencode providers:** a read-only row listing the providers opencode is logged in to.

## Capabilities

### New Capabilities
- `agent-accounts`: accounts of agents other than Claude Code: discovery, identity, attribution of sessions, adding, switching, and the read-only opencode provider list.

### Modified Capabilities
- `codex-usage-limits`: limits are kept per Codex account and persisted; the header shows the active Codex account.
- `multi-agent-dashboard`: the requirement that accounts and limits stay Claude-only is replaced by per-agent accounts and limits.

## Impact

- **Code:** `server.js` (registry, account summary, `/api/accounts/*`, `ingest.limits` with an account), `adapters/codex.js` (several homes), `setup.js` (`codex()` shell function, `use --codex`, `status`, `configure --codex <dir>`), `public/index.html` (account menu, header), `test/simulate.js`, `test/demo-server.js`, `README.md`.
- **Files:** `accounts.json` and `limits.json` get new keys (migrated on read); a new `~/.claude-agent-tiles/active-codex`.
- **Secrets:** Codex and opencode keep tokens in `auth.json`. tessera does not read these files for identity (see design).
- **Dependencies:** none.
- **Out of scope:** automatic switching by remaining quota, account switching for opencode or pi, limits for opencode providers, and the Codex desktop app and IDE extensions (they keep using `~/.codex`).

# Proposal

## Why

tessera now shows Claude Code, Codex, opencode and pi, but it still keeps its data and its service under Claude names: `~/.claude-agent-tiles`, `dev.claude-agent-tiles` (launchd), `claude-agent-tiles.service` (systemd) and `claude-agent-tiles.vbs` (Windows). Two problems follow from that besides the name:

- `~/.claude-agent-tiles` matches the `~/.claude-*` pattern that tessera uses to discover Claude accounts, so `discoverDirs()` in both `server.js` and `setup.js` has to exclude it explicitly.
- `add-codex-accounts` adds Codex files (`active-codex`, Codex limits) to this dir. If they land under the old name first, they have to be moved again later.

## What Changes

- The data dir becomes `~/.tessera` (app copy, `installed.json`, `accounts.json`, `active`, `limits.json`, `server.log`, `server.pid`, `bodies/`).
- The service becomes `dev.tessera` (launchd), `tessera.service` (systemd user) and `tessera.vbs` (Windows Startup folder).
- The managed shell block, the Codex config block and new backup files use `tessera` in their markers and names.
- `node setup.js install` migrates an existing install. It moves the dir, points every Claude status line it installed to the new path, replaces the service, rewrites the shell block and the Codex block, and leaves a compatibility link at the old path.
- `server.js`, `statusline.js` and `setup.js` read the new dir and fall back to the old one if only the old one exists.
- The README and the code comments use the new names.

## Capabilities

### New Capabilities
<!-- none -->

### Modified Capabilities
- `agent-setup`: adds requirements for the data dir and service names and for migrating an existing install.

## Impact

- **Code:** `setup.js` (paths, service names, markers, migration), `server.js` and `statusline.js` (data dir with fallback, Claude discovery), tests in `test/setup.test.js` and `test/helpers.js`, `README.md`.
- **User files touched by the migration:** the data dir, the `statusLine` entry in each Claude `settings.json` that tessera configured, the shell RC files with the tessera block, the tessera block in Codex `config.toml`, and the autostart entry. Each file is backed up before it is changed, except the data dir, which is moved, not copied.
- **Unchanged:** the repo name, the npm package name, the OTLP endpoint and port, the request header `x-agent-tiles`, browser-saved layouts, and existing `*.bak-agent-tiles-*` backups.
- **Order:** this change should land before `add-codex-accounts`, so the new Codex files go to `~/.tessera` from the start.

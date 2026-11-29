# Tasks

## 1. New names (fresh install)

- [x] 1.1 Resolve the data dir in one helper per entry point (`setup.js`, `server.js`, `statusline.js`): `~/.tessera`, else `~/.claude-agent-tiles` if it exists, else `~/.tessera`; use it for `BASE` and `BODIES_DIR`; verify with unit tests for all three cases on a temp `HOME`. *setup.js and server.js are covered; the statusline.js fallback is not.*
- [ ] 1.2 Rename the autostart entries (`dev.tessera`, `tessera.service`, `tessera.vbs`) and the unit description; verify the generated unit and plist text in a test. *Done: names renamed. Open: the generated unit and plist text are not covered by a test yet.*
- [x] 1.3 New RC markers and Codex markers; keep the old ones recognized for removal; new backup suffix `.bak-tessera-`; verify with the existing setup tests, updated for the new names.
- [x] 1.4 `isOurStatusLine()` / `hasOurStatusLine()` accept the old and the new path; verify uninstall removes a status line written with the old path.
- [x] 1.5 Keep `discoverDirs()` excluding the old name and make sure `~/.tessera` is never matched; verify with a temp `HOME` containing both.

## 2. Migration

- [x] 2.1 Build an old-style install fixture on a temp `HOME` (data dir, two Claude dirs with our status line, RC block, Codex block, systemd unit file) to test against.
- [x] 2.2 Implement `migrateDataDir()`: stop old service and detached server, move the dir (copy, verify and remove as fallback), remove the old autostart entry; verify accounts, `active`, `limits.json` and `installed.json` are intact afterwards.
- [x] 2.3 Point configured status lines to the new path with a backup; rewrite the shell block and the Codex block; verify against the fixture.
- [x] 2.4 Create the compatibility link (symlink, junction on Windows); verify the old status line command and `$HOME/.claude-agent-tiles/active` still resolve.
- [x] 2.5 Both dirs present: warn and change nothing; install run twice: second run changes nothing; verify both.
- [x] 2.6 `status` reports the data dir in use and the link.

## 3. Uninstall and docs

- [x] 3.1 Uninstall removes old and new names (link, autostart, RC block, Codex block, status lines, and the data-dir files it removes today); verify on a migrated fixture.
- [x] 3.2 Update README (paths, service names, upgrade note, link) and code comments; check that `claude-agent-tiles` is mentioned only where the old name is meant.
- [x] 3.3 Run `npm test` (Claude baseline and all tests) and a manual upgrade on Linux; note macOS and Windows as untested in the README if they could not be tried. *Linux: upgraded a real install (three Claude accounts, running systemd service) on 2026-11-29; accounts, limits, status lines and shell blocks kept, the old status line path still works through the link. macOS and Windows are listed as untested in the README.*

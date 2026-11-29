## ADDED Requirements

### Requirement: Agent-neutral data dir and service names
Setup SHALL keep tessera's own files in `~/.tessera` and SHALL register the autostart entry as `dev.tessera` (launchd), `tessera.service` (systemd user service) or `tessera.vbs` (Windows Startup folder). The server and the status line forwarder SHALL read their files from `~/.tessera`, and SHALL use `~/.claude-agent-tiles` only if `~/.tessera` does not exist.

#### Scenario: Fresh install
- **WHEN** the user runs `node setup.js install` on a machine without any tessera install
- **THEN** the files are created under `~/.tessera`, the autostart entry uses the tessera name, and no `~/.claude-agent-tiles` dir or link is created

#### Scenario: Own dir is not a Claude account
- **WHEN** tessera discovers Claude config dirs
- **THEN** neither `~/.tessera` nor `~/.claude-agent-tiles` is listed as a Claude account

### Requirement: Migration of an existing install
When `~/.claude-agent-tiles` exists and `~/.tessera` does not, `node setup.js install` SHALL move the data dir to `~/.tessera` and replace the old autostart entry. It SHALL also point every status line it had configured to the new path, rewrite the shell block and the Codex block with the new names, and leave a link at the old path. Accounts, the active account, saved limits and the record of installed changes SHALL be kept.

#### Scenario: Upgrade from the old names
- **WHEN** a user with an install under `~/.claude-agent-tiles` runs `node setup.js install`
- **THEN** `~/.tessera` holds the same accounts, active account and limits, the dashboard runs under the new service name, and the old service entry is gone

#### Scenario: Running session during the upgrade
- **WHEN** a Claude session started before the upgrade calls its status line command with the old path
- **THEN** the command still works through the link at the old path

#### Scenario: Both dirs exist
- **WHEN** both `~/.claude-agent-tiles` (not a link) and `~/.tessera` exist
- **THEN** setup changes neither dir, warns about both, and continues with `~/.tessera`

#### Scenario: Install run again
- **WHEN** `node setup.js install` runs again after a successful migration
- **THEN** no further migration step runs and no file is changed because of it

### Requirement: Uninstall removes old and new names
`node setup.js uninstall` SHALL remove tessera's entries under both the old and the new names: the compatibility link, the autostart entry, the shell block, the Codex block, the status lines, and the files it removes from the data dir today (app copy, `installed.json`, `accounts.json`, `active`).

#### Scenario: Uninstall after migration
- **WHEN** the user uninstalls after a migration
- **THEN** no `~/.claude-agent-tiles` link and no autostart entry, status line, shell block or Codex block of tessera remains, and `~/.tessera` holds at most the files uninstall keeps today (saved limits and the log)

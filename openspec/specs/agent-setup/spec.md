# agent-setup Specification

## Purpose
Defines how users connect, inspect and disconnect Codex, opencode and pi from tessera through setup, without modifying any agent's configuration unless they ask for it.

## Requirements
### Requirement: Opt-in configuration per agent
Setup SHALL change an agent's configuration only when the user selects that agent explicitly, and the default `install` SHALL keep configuring Claude Code only.

#### Scenario: Default install
- **WHEN** the user runs `node setup.js install` without agent options
- **THEN** no Codex, opencode or pi configuration file is read for writing or changed

#### Scenario: Selected agent
- **WHEN** the user runs install with the option for Codex
- **THEN** Codex is configured to send its telemetry to the dashboard, and Claude Code configuration is handled as before

### Requirement: Backup and reversibility
Before changing an agent's configuration file, setup SHALL write a timestamped backup, SHALL record exactly what it added, and `uninstall` SHALL remove only those additions.

#### Scenario: Uninstall restores the user's settings
- **WHEN** the user runs `uninstall` after configuring Codex
- **THEN** the entries setup added are removed, all other content of the Codex config is unchanged, and the backup is kept

### Requirement: Respect existing telemetry configuration
If an agent's configuration already defines its own telemetry export, setup SHALL skip that agent and report why, unless the user passes `--force`.

#### Scenario: Existing exporter
- **WHEN** the Codex config already exports telemetry to another endpoint
- **THEN** setup leaves it untouched, prints a warning naming the existing setting and suggests `--force`

### Requirement: Safe handling of unreadable configuration
Setup SHALL NOT overwrite a configuration file it cannot parse and SHALL report the file and the problem.

#### Scenario: Malformed config file
- **WHEN** an agent's config file is not valid
- **THEN** setup leaves the file unchanged, reports the error, and continues with the other selected agents

### Requirement: Status for every agent
`node setup.js status` SHALL show, for each supported agent, whether it is installed, whether it is configured for tessera and whether sessions were seen recently.

#### Scenario: Agent not installed
- **WHEN** status runs on a machine without opencode
- **THEN** opencode is listed as not found, not as an error

### Requirement: Restart hint
After configuring an agent, setup SHALL tell the user whether running sessions of that agent must be restarted for the change to apply.

#### Scenario: Configured while running
- **WHEN** setup configures an agent that reads its config only at startup
- **THEN** the output tells the user to restart that agent's running sessions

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

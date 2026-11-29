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

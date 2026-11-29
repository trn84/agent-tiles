# Spec Delta

## Purpose

Defines accounts for agents other than Claude Code: which Codex accounts tessera knows, how sessions and identities are attributed to them, how they are added and switched, and how opencode's provider logins are shown.

## ADDED Requirements

### Requirement: Codex account discovery
The system SHALL treat `~/.codex` and every `~/.codex-*` dir that contains `config.toml`, `auth.json` or a `sessions` dir as a Codex account, SHALL keep them in the shared account registry with the agent `codex`, and SHALL read the session files of every registered Codex account.

#### Scenario: Two Codex homes
- **WHEN** `~/.codex` and `~/.codex-work` both contain session files
- **THEN** both appear as Codex accounts, and sessions from both appear on the dashboard

#### Scenario: Registry from an older version
- **WHEN** `accounts.json` contains entries without an `agent` field
- **THEN** they are loaded as Claude accounts with their labels, and no account or saved limit is lost

### Requirement: Sessions are attributed to their Codex account
The system SHALL attribute each Codex session to the account whose home contains its session file, and SHALL match telemetry records to that session by their conversation id.

#### Scenario: Session from a second home
- **WHEN** a Codex session writes its session file under `~/.codex-work`
- **THEN** its session header shows the account chip of the `~/.codex-work` account

#### Scenario: Session file not yet read
- **WHEN** telemetry for a Codex session arrives before its session file has been read
- **THEN** the session is shown without an account until the file is read, and is not attributed to another account in the meantime

### Requirement: Codex account identity without token files
The system SHALL show a Codex account's email and plan when they are known from its telemetry or limit data, and SHALL NOT read tokens or other secrets from `auth.json`.

#### Scenario: Identity from telemetry
- **WHEN** a Codex session of an account sends telemetry with `user.email`
- **THEN** the account menu shows that email for the account, also after a restart

#### Scenario: New account without sessions
- **WHEN** a Codex account has no session yet
- **THEN** the account menu shows its label and dir without an email, and offers the login command

### Requirement: Add a Codex account
The dashboard SHALL let the user add a Codex account by name, SHALL create and register a new Codex home for it, configure it for tessera, and show the command to log in to it.

#### Scenario: Adding an account
- **WHEN** the user adds a Codex account named "Work"
- **THEN** `~/.codex-work` is created and registered, its config gets the tessera telemetry block, and the menu shows `CODEX_HOME="<dir>" codex login` to copy

### Requirement: Switch the active Codex account
The system SHALL let the user choose the active Codex account in the dashboard or with `setup.js use`, and every newly started `codex` in a shell set up by tessera SHALL use that account's home, unless `CODEX_HOME` is set explicitly.

#### Scenario: Activate in the dashboard
- **WHEN** the user activates the Codex account "Work" and starts `codex` in a new terminal
- **THEN** that Codex process uses `~/.codex-work`

#### Scenario: Running sessions keep their account
- **WHEN** the active Codex account changes while a Codex session runs
- **THEN** the running session keeps its account

#### Scenario: Explicit CODEX_HOME
- **WHEN** the user starts `codex` with `CODEX_HOME` set
- **THEN** that home is used, regardless of the active account

### Requirement: Account menu grouped by agent
The account menu SHALL group accounts by agent with the agent's badge, show Claude Code first and unchanged, and show for each Codex account its label, identity, limits, the login command and its actions.

#### Scenario: Claude and Codex accounts
- **WHEN** two Claude accounts and two Codex accounts are registered
- **THEN** the menu shows a Claude Code group and a Codex group, each with its own active account

### Requirement: opencode provider logins
When opencode is installed, the account menu SHALL show the providers opencode is logged in to, read-only, and SHALL NOT show tokens, offer switching or attribute limits to them.

#### Scenario: opencode logged in to two providers
- **WHEN** opencode is logged in to Anthropic and OpenAI
- **THEN** the menu shows an opencode row listing both providers and the hint `opencode auth login`

#### Scenario: opencode not installed
- **WHEN** opencode is not installed
- **THEN** the menu shows no opencode row

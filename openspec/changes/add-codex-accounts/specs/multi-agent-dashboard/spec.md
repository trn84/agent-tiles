## RENAMED Requirements

- FROM: `### Requirement: Accounts and limits stay Claude-only`
- TO: `### Requirement: Accounts and limits per agent`

## MODIFIED Requirements

### Requirement: Accounts and limits per agent
Accounts, account switching and usage limits SHALL apply per agent: Claude accounts and limits only to Claude Code sessions, Codex accounts and limits only to Codex sessions. Sessions of agents without accounts (opencode, pi) SHALL NOT be attributed to any account and SHALL NOT have limit bars attributed to them.

#### Scenario: Non-Claude session in the account menu
- **WHEN** only Codex sessions are active
- **THEN** no Claude account is shown as owning them, and no Claude limit bars are attributed to them

#### Scenario: Codex session with a known account
- **WHEN** a Codex session belongs to a registered Codex account
- **THEN** its session header shows that Codex account, and only Codex limit bars relate to it

#### Scenario: Agent without accounts
- **WHEN** an opencode or pi session is active
- **THEN** it shows no account chip and no limit bars are attributed to it

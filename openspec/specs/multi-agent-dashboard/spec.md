# multi-agent-dashboard Specification

## Purpose
Defines how the dashboard identifies and presents sessions and tiles from different agent kinds side by side, while keeping Claude-only features (accounts, usage limits) scoped to Claude Code.

## Requirements
### Requirement: Agent kind on sessions and tiles
Every session and tile SHALL show which agent it belongs to (Claude Code, Codex, opencode or pi) with a visible badge or icon.

#### Scenario: Mixed project
- **WHEN** a project has a Claude Code session and a Codex session
- **THEN** each session header and its tiles show their own agent badge

### Requirement: Shared layout across agents
Tile layout, collapsing, dragging, resizing, pipes between parent and subagent tiles and the waiting indicator SHALL work the same for every agent kind.

#### Scenario: Subagent of a non-Claude agent
- **WHEN** an agent reports a child agent of a session
- **THEN** the child tile is placed next to its parent and joined by a pipe, as for Claude subagents

#### Scenario: Agent without subagents
- **WHEN** a session of an agent that has no subagent concept is shown
- **THEN** it has a single main tile and no empty subagent area

### Requirement: Agent-neutral wording
The page title, empty state, notifications and hints SHALL name the agent they refer to and SHALL NOT assume Claude Code.

#### Scenario: Waiting notification for Codex
- **WHEN** a Codex session is waiting for the user and notifications are enabled
- **THEN** the notification names Codex, not Claude

#### Scenario: Empty state
- **WHEN** no session from any agent has been seen
- **THEN** the empty state lists how to connect each supported agent

### Requirement: Filter by agent
The dashboard SHALL let the user show or hide sessions per agent kind, and SHALL remember the choice in the browser.

#### Scenario: Hide an agent kind
- **WHEN** the user turns off Codex in the agent filter
- **THEN** all Codex sessions and tiles disappear, project tabs with only Codex sessions are hidden, and the choice persists after reload

### Requirement: Accounts and limits stay Claude-only
Account switching and the 5-hour and weekly usage limits SHALL apply to Claude Code only and SHALL NOT be shown for, or assigned to, other agents' sessions.

#### Scenario: Non-Claude session in the account menu
- **WHEN** only Codex sessions are active
- **THEN** no Claude account is shown as owning them, and no limit bars are attributed to them

### Requirement: Cost and tokens when available
A tile SHALL show tokens and cost only when the source agent provides them, and SHALL show an unknown marker otherwise.

#### Scenario: Agent without cost data
- **WHEN** an agent's data contains token counts but no cost
- **THEN** the tile shows tokens and an unknown cost marker, and the session total does not add a made-up cost

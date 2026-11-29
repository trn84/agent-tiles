# agent-source-adapters Specification

## Purpose
Defines how tessera turns the activity of different coding agents (Claude Code, Codex, opencode, pi) into one common model of sessions, agents and tool calls, so the dashboard does not depend on any single agent's data format.

## Requirements
### Requirement: Common activity model
The system SHALL represent activity from every supported agent as sessions, agents, feed entries (user prompt, tool call, response text, error, note), tokens and cost, independent of the source agent's format.

#### Scenario: Claude Code behavior is preserved
- **WHEN** a Claude Code session sends telemetry as before this change
- **THEN** its tiles, feed, cost, workflow grouping, project and live state appear exactly as they did before

#### Scenario: Missing fields do not drop a session
- **WHEN** an agent's data lacks cost, model or token fields
- **THEN** the session and its tiles still appear, and the missing values are shown as unknown instead of zero

### Requirement: Codex adapter
The system SHALL ingest Codex activity from its OTLP export and its local session files and show each Codex session with its prompts, tool calls and responses.

#### Scenario: Codex session with telemetry
- **WHEN** Codex is configured for tessera and a session runs
- **THEN** a Codex session appears with a tile whose feed shows the tool calls and response text as they arrive

#### Scenario: Codex prompt text is redacted by the source
- **WHEN** Codex sends events with the prompt marked as redacted
- **THEN** the tile is still shown, without prompt text, and the UI notes that prompt logging is disabled

### Requirement: opencode adapter
The system SHALL ingest opencode activity from its OpenTelemetry spans and show each opencode session as a tile with tool calls (name, duration, outcome), model usage (model, tokens, cost) and a marker per model response. Because opencode does not export prompt, response or tool content, the tile SHALL NOT show placeholder or invented text.

#### Scenario: opencode session with spans
- **WHEN** opencode exports its telemetry to tessera
- **THEN** an opencode session appears with tool-call entries, usage and response markers derived from its spans

#### Scenario: No content in opencode telemetry
- **WHEN** an opencode tool call or model response arrives
- **THEN** the tile shows its name, duration and outcome, but no prompt, response or tool output text

#### Scenario: opencode without telemetry
- **WHEN** opencode is in use (its local data changes) but no telemetry arrives
- **THEN** tessera shows a hint explaining how to enable opencode telemetry, instead of an empty or broken tile, and removes the hint once telemetry arrives

### Requirement: pi adapter
The system SHALL ingest pi activity by reading its session files and SHALL show new entries within a few seconds of being written.

#### Scenario: pi session appended to
- **WHEN** pi appends entries to its session file for a project
- **THEN** the matching pi session's tile gains those entries within 5 seconds

#### Scenario: Unrecognized pi entry type
- **WHEN** a pi session file contains an entry type tessera does not know
- **THEN** that entry is skipped and the remaining entries are still processed

### Requirement: Project detection for all agents
The system SHALL assign every session to a project using the session's working directory and the git root of that directory, for every supported agent.

#### Scenario: Two agents in the same repository
- **WHEN** a Claude Code session and a Codex session run in the same git repository
- **THEN** both appear under the same project tab, each in its own session section

### Requirement: Local-only handling of agent data
The system SHALL keep data from all agents in memory and listen on localhost only, and SHALL NOT write prompt, tool output or file content from any agent to disk.

#### Scenario: Restart forgets agent content
- **WHEN** the server restarts
- **THEN** no prompt or tool output from any agent is available from disk, and only previously saved Claude usage limits are restored

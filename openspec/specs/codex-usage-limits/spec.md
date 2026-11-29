# codex-usage-limits Specification

## Purpose
TBD - created by archiving change add-codex-consumption-overview. Update Purpose after archive.

## Requirements
### Requirement: Read Codex limits from session files
The system SHALL read the plan limit windows from the `rate_limits` field of Codex session-file `token_count` events and keep the reading with the newest event time. It SHALL map `primary` to the 5-hour window and `secondary` to the weekly window using each window's `window_minutes`, and SHALL also record `plan_type` and `rate_limit_reached_type`.

#### Scenario: Newest reading wins
- **WHEN** several Codex sessions report `rate_limits` with different event times
- **THEN** the system keeps the values from the newest event, regardless of the order the files are read

#### Scenario: No rate limit data
- **WHEN** a `token_count` event has no `rate_limits`, or no Codex session file has been read
- **THEN** no Codex limits exist and the dashboard shows no Codex consumption overview

#### Scenario: Windows with unexpected lengths
- **WHEN** a window's `window_minutes` is neither 300 nor 10080
- **THEN** the window is shown with its actual length as label instead of being dropped or mislabeled

### Requirement: Codex consumption overview in the header
The dashboard SHALL show the Codex 5-hour and weekly consumption as bars in the header, next to the Claude limits, with the percent used, the reset time and a pace marker showing how much of the window has passed. The overview SHALL show the plan name when known.

#### Scenario: Codex data present
- **WHEN** Codex limits exist and a Codex session is started
- **THEN** the header shows a labeled Codex 5 h bar and Week bar with percent used and reset time, to the left of the Claude limits

#### Scenario: Window already reset
- **WHEN** a window's reset time is in the past
- **THEN** the bar shows 0% and "new window" until a newer reading arrives

#### Scenario: Stale data
- **WHEN** the newest reading is older than 15 minutes
- **THEN** the bars are marked stale with a tooltip saying no Codex session has reported recently

#### Scenario: Limit reached
- **WHEN** `rate_limit_reached_type` is set
- **THEN** the overview shows that the limit is reached and which one

### Requirement: Consumption shown only for started agents
The header SHALL show an agent's consumption overview only while that agent is started, meaning at least one of its sessions has a status other than ended. This applies to Codex and to Claude Code.

#### Scenario: Codex not started
- **WHEN** Codex limits exist but every Codex session is ended or none exists
- **THEN** the Codex bars are not shown

#### Scenario: Claude not started
- **WHEN** Claude limits exist but no Claude session is started
- **THEN** the Claude bars are not shown

#### Scenario: Agent starts
- **WHEN** a session of an agent becomes started
- **THEN** that agent's bars appear without a reload

### Requirement: Claude limits and accounts are otherwise unaffected
Adding Codex limits SHALL NOT change how Claude limits are computed, or how accounts and account switching work, and Codex limits SHALL NOT be attached to any Claude account.

#### Scenario: Both agents present
- **WHEN** Claude and Codex limits both exist
- **THEN** the Claude bars follow the active Claude account as before and the Codex bars are shown separately, to their left

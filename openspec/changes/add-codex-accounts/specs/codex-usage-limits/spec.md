## MODIFIED Requirements

### Requirement: Read Codex limits from session files
The system SHALL read the plan limit windows from the `rate_limits` field of Codex session-file `token_count` events, SHALL attribute each reading to the Codex account whose home contains the session file, and SHALL keep, per account, the reading with the newest event time. It SHALL map `primary` to the 5-hour window and `secondary` to the weekly window using each window's `window_minutes`, and SHALL also record `plan_type` and `rate_limit_reached_type`.

#### Scenario: Newest reading wins
- **WHEN** several sessions of the same Codex account report `rate_limits` with different event times
- **THEN** the system keeps the values from the newest event for that account, regardless of the order the files are read

#### Scenario: Accounts keep their own readings
- **WHEN** a session of the account "Work" reports a newer reading than the last one of the account "Plus"
- **THEN** "Work" gets the new values and the values of "Plus" are unchanged

#### Scenario: No rate limit data
- **WHEN** a `token_count` event has no `rate_limits`, or no Codex session file has been read
- **THEN** no Codex limits exist for that account and the dashboard shows no Codex consumption overview for it

#### Scenario: Windows with unexpected lengths
- **WHEN** a window's `window_minutes` is neither 300 nor 10080
- **THEN** the window is shown with its actual length as label instead of being dropped or mislabeled

### Requirement: Codex consumption overview in the header
The dashboard SHALL show the 5-hour and weekly consumption of the active Codex account as bars in the header, next to the Claude limits, with the percent used, the reset time and a pace marker showing how much of the window has passed. The overview SHALL show the account label and the plan name when known.

#### Scenario: Codex data present
- **WHEN** the active Codex account has limits and a Codex session is started
- **THEN** the header shows a labeled Codex 5 h bar and Week bar with percent used and reset time, to the left of the Claude limits, and the tooltip names the account

#### Scenario: Window already reset
- **WHEN** a window's reset time is in the past
- **THEN** the bar shows 0% and "new window" until a newer reading arrives

#### Scenario: Stale data
- **WHEN** the newest reading of the active Codex account is older than 15 minutes
- **THEN** the bars are marked stale with a tooltip saying no session of that account has reported recently

#### Scenario: Limit reached
- **WHEN** `rate_limit_reached_type` is set
- **THEN** the overview shows that the limit is reached and which one

## ADDED Requirements

### Requirement: Codex limits survive a restart
The system SHALL save the last known limits of every Codex account to disk, together with the Claude limits, and SHALL restore them on start.

#### Scenario: Restart without a Codex session
- **WHEN** the server restarts and no Codex session has reported since
- **THEN** the account menu shows each Codex account's last known limits with their time, marked stale when older than 15 minutes

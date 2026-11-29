# Proposal

## Why

The dashboard shows the 5-hour and weekly usage limits for Claude Code only. Codex users cannot see how much of their plan they have consumed. Codex already writes this data into its session files: every `token_count` event carries `rate_limits` with a primary (300 min) and a secondary (10080 min) window, `used_percent`, `resets_at` and `plan_type`. tessera already tails these files, so the data is available without new setup.

## What Changes

- The Codex adapter reads `rate_limits` from `token_count` events in session files and reports the newest reading to the server.
- The server keeps the latest Codex limits (by event time) and includes them in the state sent to the UI.
- The header shows a Codex consumption overview next to the Claude limits: a 5 h bar and a Week bar, each with the same pace marker, reset time and staleness hint, plus the plan name (e.g. Plus) and a note when the limit has been reached.
- The Codex bars are placed to the left of the Claude limits.
- Each agent's consumption is shown only while that agent is started, meaning it has at least one session that is not ended (the dashboard's existing session status). This applies to Claude too: its 5 h and weekly bars are hidden when no Claude session is started. Accounts and account switching are unchanged.

Assumptions: "started" reuses the existing session status (not `ended`), so an agent's bars disappear about 30 minutes after its last activity. Hiding the Claude bars when no Claude session is started is a change to current behavior; it follows from "only show the consumption if the respective agent is started".

Assumption: "consumption overview" means plan limit consumption (the Codex equivalent of the Claude 5 h / weekly bars), not a per-session token or cost report. Tokens per tile already exist, and Codex reports no cost. Say so if a token or usage-history overview is wanted instead.

## Capabilities

### New Capabilities
- `codex-usage-limits`: Reading Codex plan limit consumption from session files and showing it in the dashboard header.

### Modified Capabilities
<!-- None in openspec/specs/ (it is empty). The unarchived change add-multi-agent-support has a requirement "Account switching and the 5-hour and weekly usage limits SHALL apply to Claude Code only". This change narrows that to account switching and Claude accounts: usage limits are now also shown for Codex, as a separate overview that is not tied to an account. Reconcile when archiving. -->

## Impact

- `adapters/codex.js`: parse `rate_limits` in `onLine` (before the `usageRecords` early return).
- `server.js`: new ingest function for agent limits and a `agentLimits` field in the state.
- `public/index.html`: render Codex bars to the left of the Claude bars in the header, reusing `limParts`, and show each group only while its agent has a non-ended session.
- `test/codex.test.js`, `test/fixtures/codex/session.jsonl`, demo data: cover the new field.
- `README.md`: Codex section (what is shown, limitation: updates only when a Codex session writes a response; OTLP-only setups show nothing).

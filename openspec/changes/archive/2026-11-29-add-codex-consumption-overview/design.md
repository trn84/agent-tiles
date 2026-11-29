## Context

Codex session files are already tailed by `adapters/codex.js` (`onLine`). Real files (codex-cli, checked on this machine) contain, in each `event_msg` / `token_count` line:

```
"rate_limits":{"limit_id":"codex","primary":{"used_percent":2.0,"window_minutes":300,"resets_at":1795912262},
"secondary":{"used_percent":9.0,"window_minutes":10080,"resets_at":1796021145},
"credits":{"has_credits":false,"unlimited":false,"balance":"0"},"plan_type":"plus","rate_limit_reached_type":null}
```

`resets_at` is in epoch seconds. Claude limits live per account on `accounts` in `server.js` and are rendered by `renderLimits` / `limParts` in `public/index.html`. OTLP telemetry from Codex contains no limit data.

## Goals / Non-Goals

**Goals:** show Codex 5 h and weekly consumption in the header with the existing bar look; work with no new Codex setup.

**Non-Goals:** per-session or historical consumption reports, cost for Codex, credits balance display, multiple Codex accounts, limits for opencode or pi, persisting Codex limits across restarts.

## Decisions

### 1. Source: session files only
`rate_limits` only exists in the session files. With OTLP-only setups nothing is shown, and the README says so.

### 2. Server API: `ingest.limits(agent, limits, ts)`
A new function next to `ingest.usage`. It stores `agentLimits[agent] = { fiveHour, sevenDay, plan, reached, at }` only if `ts` is newer than the stored `at`. Windows use the same shape as Claude's (`{ pct, resetsAt }`) so `limParts` is reused. `resetsAt` is converted to ms in the adapter. State exposes `agentLimits` next to `accounts`.

Alternative considered: put Codex limits on a pseudo-account. Rejected: accounts are Claude config dirs with login, switching and status line setup, which do not apply.

### 3. Adapter: read before the early return
In `onLine`, the `token_count` case returns early for newer files (`f.usageRecords`) and for repeated totals. The `rate_limits` extraction runs first so it is read for every `token_count` line. The window is classified by `window_minutes` (300 → fiveHour, 10080 → sevenDay), not by the primary/secondary name, because Codex plans may change which is which. A window with another length is kept as an extra labeled window.

### 4. Startup replay
The tailer reads recent files in arbitrary order. The newest-by-timestamp rule makes this safe, and the line timestamp (`o.timestamp`) is used as `ts`.

### 5. UI
`renderLimits` gains a second group rendered from `S.agentLimits.codex`: label "Codex 5 h" / "Codex Week", reusing `limHtml`. The Codex group sits to the left of the Claude group in the header (new elements before `lim5` in the markup).

Visibility: a group is shown only if its agent is started, computed on the client as "some session with `s.agent` equal to the agent and `sessStatus(s).cls !== 'ended'`". The Claude group follows the same rule, so it is hidden when no Claude session is started (today it is always visible). Both groups also need data; a started agent without data keeps the existing "–" placeholder for Claude and shows nothing for Codex. `renderLimits` must re-run when sessions change, not just when limits change, so groups appear and disappear live. `sessStatus` flips to ended by time (30 min of quiet), so the render also needs to run on the existing periodic tick. The plan name and "limit reached" go into the tooltip and a small badge. Layout of the header at narrow widths needs a check.

## Risks / Trade-offs

- Codex file format may change → parse defensively, ignore non-numeric values, covered by a fixture test.
- Data only updates when Codex writes a response, so values can be stale → reuse the existing 15 minute stale hint.
- Header gets crowded → a group is shown only while its agent is started.
- Hiding Claude bars when no Claude session is running removes a glanceable value that is visible today → accepted because it was requested; the account menu still shows per-account limits.

## Open Questions

- Should "started" be stricter than "not ended" (e.g. only working or waiting)? Not ended is assumed because Codex has no live working state.
- Should the overview also list credits when `has_credits` is true? Out of scope now.

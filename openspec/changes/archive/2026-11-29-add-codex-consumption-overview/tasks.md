## 1. Server ingest

- [x] 1.1 Add `ingestLimits(agent, limits, ts)` to `server.js`, keep the newest reading per agent, expose it on the ingest API and as `agentLimits` in the state; verify with a unit test in `test/ingest.test.js` (newer wins, older ignored)

## 2. Codex adapter

- [x] 2.1 In `adapters/codex.js` `onLine`, read `rate_limits` from `token_count` before the early returns; map windows by `window_minutes`, convert `resets_at` to ms, pass `plan_type` and `rate_limit_reached_type`; verify with a fixture test in `test/codex.test.js`
- [x] 2.2 Add a `token_count` line with `rate_limits` (including a file with `token_usage_record` lines) to `test/fixtures/codex/session.jsonl`; verify older lines do not override newer readings and missing or malformed `rate_limits` yields no limits

## 3. Dashboard

- [x] 3.1 Render the Codex 5 h and Week bars to the left of the Claude bars in the header in `public/index.html` using `limParts`, with plan name, reset, stale and limit reached states; verify with a Codex-only demo
- [x] 3.1a Show each group only while its agent has a non-ended session (Claude included), re-rendering on session changes and on the periodic tick; verify that ending the last session of an agent hides its bars and a new session shows them
- [x] 3.2 Check Claude-only, Codex-only, both together and neither, and a narrow window width; verify the account menu behaves as before and update the `test/regression.js` baseline only for the intended change (Claude bars hidden without a started Claude session)
- [x] 3.3 Add Codex limits to the demo data in `test/demo-server.js` / `test/simulate.js` so the overview is visible in the demo

## 4. Docs

- [x] 4.1 Update the Codex section of `README.md`: what the overview shows, that it needs session files, and that it only updates when Codex writes a response

## 5. Validation

- [x] 5.1 Run the full test suite and `openspec validate add-codex-consumption-overview`

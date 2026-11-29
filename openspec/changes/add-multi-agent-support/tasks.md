# Tasks

## 1. Common ingestion API (Claude unchanged)

- [x] 1.1 Capture a baseline: deterministic Claude fixture replayed by `test/regression.js` (`npm test`), normalized `/api/state` saved in `test/baseline/claude-state.json`; verified identical across repeated runs
- [x] 1.2 Add an `agent` field to sessions (default `claude`) and make `cost` nullable; verify the demo state still matches the baseline except for the new field
- [x] 1.3 Extract the session/agent/feed/tool mutations into an `ingest` API used by the existing Claude handlers; verify the demo `/api/state` output equals the baseline
- [x] 1.4 Add namespaced ids for non-Claude adapters and an OTLP router that dispatches by `service.name`/event name with Claude as fallback; verify a Claude payload still routes to the Claude handler and an unknown payload is ignored without errors
- [x] 1.5 Add per-adapter `stats` counters (seen/skipped) to `/api/state`; verify they appear and stay zero for unused adapters

## 2. Shared file tailer

- [x] 2.1 Implement the bounded tailer (offset per file, complete lines only, recent files only, 1–2 s poll) and verify with a unit test that partial lines, truncated files and malformed JSON are handled
- [x] 2.2 Add project detection reuse (`cwd` → git root) for adapter sessions and verify two sessions in one repo group under one project

## 3. Codex adapter

- [x] 3.1 Capture real Codex output on this machine (OTLP JSON with a local listener, and `~/.codex/sessions` files) and record the observed event and field names in design.md Open Questions, resolved
- [x] 3.2 Implement the Codex OTLP mapping to the ingest API and verify with a captured-payload fixture test that prompts, tool calls, responses and errors become feed entries
- [x] 3.3 Implement Codex session-file reading for `cwd`/project and as fallback; verify a session without telemetry still gets a project
- [x] 3.4 Handle redacted prompts (UI note) and missing cost; verify via fixture test
- [x] 3.5 Document Codex setup and limits in README.md and verify the commands run as written

## 4. pi adapter

- [x] 4.1 Read the pi session format from its docs and a real `~/.pi/agent/sessions` file (if available), and write a fixture covering message, tool and unknown entry types
- [x] 4.2 Implement the pi adapter on the tailer and verify via fixture test that entries map to feed entries and unknown types are skipped
- [x] 4.3 Verify live behavior: append to a fixture session file while the server runs and confirm the tile updates within 5 seconds
- [x] 4.4 Document pi support in README.md and verify the described paths exist

## 5. opencode adapter

- [x] 5.1 Enable opencode's OpenTelemetry option against a local listener, capture real spans, and record the span names and attributes; resolve the SQLite question from design.md
- [x] 5.2 Implement the span mapping and verify with a captured-payload fixture test that tool calls and responses appear
- [x] 5.3 Show an enable-hint when opencode sessions are known but no spans arrive; verify the hint text in the UI
- [x] 5.4 Document opencode setup in README.md and verify the commands run as written

## 6. Dashboard UI

- [x] 6.1 Add the agent badge to session headers and tiles and verify visually (screenshot via the demo) for all four kinds
- [x] 6.2 Make title, empty state, hints and notification text agent-neutral and verify no Claude-only wording remains for non-Claude sessions
- [x] 6.3 Add the agent filter with localStorage persistence and verify hide/show and reload persistence in the browser
- [x] 6.4 Hide account and limit attribution for non-Claude sessions and show "–" for unknown cost; verify with a Codex-only demo
- [x] 6.5 Extend `test/simulate.js` with demo sessions for Codex, opencode and pi (including one mixed project) and verify `npm run demo` renders them

## 7. Setup

- [x] 7.1 Refactor `setup.js` into per-agent configure/unconfigure/status entry points with Claude behavior unchanged; verify `install`, `status` and `uninstall` on a temp `HOME` match the previous output
- [x] 7.2 Implement Codex configure/unconfigure with the managed block, backup, existing-`[otel]` skip and `--force`; verify on a temp `HOME` including malformed and pre-existing configs
- [x] 7.3 Implement opencode configure/unconfigure via JSON with recorded previous value; verify install then uninstall restores the original file content
- [x] 7.4 Add pi status reporting and the agent selection options (`--codex`, `--opencode`, `--pi`, `--all-agents`); verify the default install touches no non-Claude file
- [x] 7.5 Extend `status` to list every agent as not found / not configured / configured / seen recently, and print restart hints; verify on a machine state with and without each agent
- [x] 7.6 Document the new options and the per-agent privacy notes in README.md and verify the documented commands run as written

## 8. Integration

- [x] 8.1 Run all agents (real or fixture) in one project at once and verify tabs, sessions, badges, filter and layout persistence behave as the specs describe
- [x] 8.2 Re-run the Claude baseline from 1.1 and verify no regressions in `/api/state` or the UI

# Design

## Context

See proposal.md for motivation. Current state (observed):

- `server.js` is a single file. `handleEvent` / `ingestToolSpan` read Claude Code OTLP attribute names (`session.id`, `agent_id`, `parent_agent_id`, `workflow.run_id`, `tool_use_id`, …) and write directly into the `sessions`, `runs` and `agents` maps.
- Session metadata comes from Claude-specific sources: `<config dir>/projects/*/<id>.jsonl`, `claude agents --json`, the status line forwarder and `claude auth status`.
- `setup.js` is built around Claude config dirs and `settings.json` with `env` and `statusLine`.
- `public/index.html` renders from the `/stream` snapshot and is largely agent-neutral; Claude-specific bits are the title, the empty state, the "claude -c" hint, the notification text and the `claude-` model prefix strip.
- The server has zero dependencies and keeps everything in memory. This must not change.
- Codex and opencode can export OTLP; pi cannot and writes session JSONL. Format details are only partly documented (third-party docs disagree in places), so they must be checked against real installs while implementing.

## Goals / Non-Goals

**Goals:**
- One internal event path that every adapter feeds, with Claude behavior unchanged.
- Adapters that degrade gracefully when fields are missing or renamed.
- Opt-in, reversible setup for the three new agents.

**Non-Goals:**
- A plugin API for third-party adapters.
- Usage limits, accounts or switching for non-Claude agents.
- Persisting any agent content to disk.
- Adding npm dependencies (including a TOML or protobuf library).

## Decisions

### 1. Adapters call a small `ingest` API instead of writing into the maps
Extract the state mutations (`getSession`, `getAgent`, `pushFeed`, `upsertTool`, cost/token accounting) behind functions such as `ingest.session(...)`, `ingest.agent(...)`, `ingest.tool(...)`, `ingest.text(...)`, `ingest.error(...)`. The existing Claude handlers become the first adapter and call the same API.
*Why:* it keeps the diff reviewable, lets Claude be regression-tested before new adapters exist, and avoids a speculative abstract "event bus".
*Update (implementation):* the Claude handlers stay in `server.js`, but each new adapter lives in its own file `adapters/<agent>.js`, a factory `(ctx) => ({ name, matchResource, logRecord, span, start })` that receives the ingest API through `ctx` and never requires `server.js`. This lets the three adapters be built and tested independently (in parallel). Shared helpers live in `lib/`. `setup.js install` copies both folders.
*Alternatives:* translating other agents into fake Claude OTLP (brittle, and loses agent-specific data).

### 2. Agent kind is a field on sessions; keys are namespaced
Add `agent` (`claude` | `codex` | `opencode` | `pi`) to sessions. Session ids and agent keys from non-Claude adapters are prefixed (`codex:<id>`) so ids from different tools cannot collide. Claude ids stay unprefixed so existing browser-saved layouts keep working.
*Alternative:* prefix everything including Claude, which would reset every user's saved tile layout.

### 3. OTLP routing by resource attributes, not by URL
Codex and opencode both post to the same server on `/v1/logs` and `/v1/traces`. The receiver inspects `service.name` and event or span names to choose an adapter and falls back to the Claude handler. Codex's exporter supports a JSON protocol; if a source only sends protobuf, the existing 415 path stays and a warning names the setting to change (no protobuf decoder is added).
*Alternative:* separate ports or paths per agent. This needs more setup and per-agent endpoint config, with no benefit since sources are distinguishable by content.

### 4. File-based sources use a shared, bounded tailer
Codex session files and pi session files are read by one tailer: it keeps a byte offset per file, reads only appended complete lines, ignores unparsable lines, and only watches files modified recently (for example in the last 12 hours, matching session forgetting). Polling every 1–2 s, not `fs.watch`, because recursive watch is unreliable across the platforms the project targets.
opencode's local storage is read the same way for project and session metadata, but its live tool calls come from spans. Whether the SQLite store may be read without a dependency is open (see Open Questions); the fallback is spans plus `cwd` hints from resource attributes.
*Alternative:* reading files only at startup, which gives no live view.

### 5. Setup uses per-agent configurators with a managed block
Each agent gets `configure` / `unconfigure` / `status` functions in `setup.js`.
- Codex: append a clearly delimited block to `config.toml`, in the style of the existing shell-function markers, and remove only that block on uninstall. The block holds `[otel]` with an `otlp-http` exporter (full `/v1/logs` URL, `protocol = "json"`), `log_user_prompt` and `log_agent_responses`; no trace exporter (Codex traces are internal spans only). No TOML parser: setup checks for an existing `[otel]` table or `otel.*` keys with a conservative text scan and skips with a warning, unless `--force` (which comments out the foreign `[otel…]` tables with a removable prefix, never deletes them). When `codex` is available, the old and new file are validated with `codex features list` against a temporary `CODEX_HOME`.
- opencode (implemented differently from the first draft): opencode 2.x has no config key for telemetry; export is enabled by `OTEL_EXPORTER_OTLP_ENDPOINT` in the environment of its background service. Setup merges only `env.OTEL_EXPORTER_OTLP_ENDPOINT` into `service.json` in the opencode config dir (same format `opencode service set env` writes; other keys such as the service password are kept), records the previous value, and prints `opencode service restart` as the restart hint. `opencode.jsonc` is never touched.
- pi: nothing to write if file tailing suffices; setup only reports status.
Installed state in `installed.json` records what was added per agent.
*Alternative:* ask users to edit configs by hand, documented in the README only. This is simpler but breaks the "one command" promise.

### 6. UI changes stay inside `index.html`
Add an agent badge (inline SVG or letter mark, no assets), a filter chip row, agent-neutral title and wording, and hints per agent in place of the single "claude -c" hint. Filter state uses the existing localStorage pattern. Model-name display strips known vendor prefixes only when present.

### 7. Cost is nullable
`cost` becomes `null` when no source provided it, rather than 0. The UI shows "–" and session totals sum only known values.

## Risks / Trade-offs

- [Undocumented or changing formats for Codex, opencode and pi] → Defensive parsing, unknown entries skipped, adapter-level `stats` counters (events seen / skipped) exposed in `/api/state` and in the UI footer for debugging; verify against real installs on this machine before relying on any field.
- [Refactor regresses Claude behavior] → Refactor first and run `test/simulate.js` before and after; compare `/api/state` output for the demo.
- [Editing a user's `config.toml` without a TOML parser] → Managed block only, backup first, skip when an `[otel]` table already exists, never rewrite existing content.
- [Prompt and tool content from more tools reaches the dashboard] → Same localhost-only, memory-only guarantees; Privacy section of the README extended per agent; each agent is opt-in.
- [Polling file tailers cost CPU with many sessions] → Only recently modified files, offset-based reads, 1–2 s interval.
- [Semantics differ: "active", "waiting", "ended"] → Agents without a live-state source show state derived from recent activity only, and the UI does not claim "waiting for you" for them.

## Migration Plan

No data migration. Existing installs keep working because Claude ids, endpoints and settings are untouched. After upgrade, `node setup.js install` (re-run) copies the new files into `~/.claude-agent-tiles/app`; other agents are connected only by passing their option. Rollback: `node setup.js uninstall` removes everything setup added, per agent.

## Open Questions

- ~~Can opencode's `opencode.db` be read without a dependency?~~ **Resolved (opencode 2.4.2, captured on this machine):** the database is not read. `node:sqlite` needs Node ≥ 22.5, above the project minimum, and opencode 2.x keeps sessions only in `opencode.db`: `storage/` holds just legacy `session_diff/*.json` files and the text log has no session ids. Observed telemetry facts:
  - Enabling: `experimental.openTelemetry` is gone in 2.x. opencode reports it as an "unsupported legacy setting" and ignores it. Export starts as soon as `OTEL_EXPORTER_OTLP_ENDPOINT` (with optional `OTEL_EXPORTER_OTLP_HEADERS`) is set in the environment of the opencode **server** process. That process is the background service, configured with `opencode service set env OTEL_EXPORTER_OTLP_ENDPOINT http://127.0.0.1:4318`, which writes `~/.config/opencode/service.json` `{"env":{…}}`, followed by `opencode service restart`. With `--standalone`, the CLI process's own environment is used instead. `OPENCODE_CONFIG_CONTENT` does not help.
  - Protocol: OTLP/HTTP JSON to `<endpoint>/v1/traces` and `/v1/logs` by default, so the 415 path is not hit. No protocol setting is needed.
  - Resource: `service.name=opencode`, `service.version`, `service.instance.id`=`opencode.run` (one per process), `opencode.client`, `deployment.environment.name`. Scope `effect`. The spans come from the Effect tracer, not the Vercel AI SDK, and carry no `ai.*` attributes.
  - Spans used: `Tool.execute` (`session.id`, `gen_ai.tool.name`, `gen_ai.tool.call.id`, `gen_ai.agent.name`, status code 2 plus `exception` event on failure) and `SessionStep.attempt` (`gen_ai.request.model`, `gen_ai.usage.input_tokens` including cached tokens, `…output_tokens`, `…cache_read.input_tokens`, `…cache_creation.input_tokens`, `opencode.usage.cost_usd`, `gen_ai.response.finish_reasons`, `error.type`). Shell internals carry `opencode.shell.command`. The directory comes only from `LocationWatcher.*` (`directory`) and server spans (`?location[directory]=`), with no session id on them, so the adapter takes the process's single directory or one from the same trace.
  - Not exported: prompt text, response text, tool input and tool output. Logs hold only lifecycle and bus events. Subagent sessions get their own trace with no link to the parent, so they appear as separate sessions.
  - Enable-hint: without spans there is no session source, so the adapter only stats the `opencode.db`/`-wal` modification time. If it is recent and no spans arrive, a placeholder session `opencode:telemetry-off` carries the hint.
- Exact Codex and opencode event and span names, and whether Codex's JSON protocol includes tool output. These are determined from real captures in the first task of each adapter group and do not change the spec.
  - **Codex: resolved** (codex-cli 0.172.0, two `codex exec` runs against a local listener via `-c otel.*` overrides, plus read-only inspection of `~/.codex/sessions`). OTLP/HTTP with `protocol = "json"` works for logs (`binary` is the other accepted value). `service.name` is the originator (`codex_exec`; sessions also show `codex-tui`, `codex_vscode`, `Codex Desktop`), scope `codex_otel.log_only`. `timeUnixNano` is `0`; the time is in `event.timestamp`. Every record has `event.name`, `conversation.id` (equals the session file id), `model`, `app.version`, `user.email`, `user.account_id`. Events used: `codex.conversation_starts`, `codex.user_prompt` (`prompt` is `"[REDACTED]"` unless `otel.log_user_prompt = true`; `prompt_length`), `codex.agent_response` (`response`, `item.id`; only with `otel.log_agent_responses = true`, final answers only), `codex.tool_decision` (`call_id`, `tool_name`, `decision`, `source`), `codex.tool_result` (`call_id`, `tool_name`, `arguments`, `output`, `success`, `duration_ms`, `mcp_server`; tool output is included; a failing shell command still has `success = true`, the exit code is in the output text; code mode reports an extra `exec` wrapper call after its inner calls), `codex.sse_event` with `event.kind = response.completed` (`input_token_count` incl. `cached_token_count`, `output_token_count`), `codex.api_request` (`success`, `http.response.status_code`). Ignored: `startup_phase`, `websocket_*`, `turn_ttft`, debug records without attributes. No `cwd` and no cost in telemetry. The trace export holds only internal spans (`fs.read_file`, `mcp.request`, …, about 1 MB per batch) and is not used, so setup should not configure `trace_exporter`. Session files (`$CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`, `CODEX_HOME` defaults to `~/.codex`) carry `session_meta` (`id`, `cwd`, `git.branch`), `turn_context` (`model`, `cwd`), `event_msg` `item_completed` items (`UserMessage`, `AgentMessage`, `CommandExecution`, `FileChange`, `McpToolCall`, `WebSearch`, …) and `token_usage_record`; their ids match the OTLP `call_id` / `item.id`, which the adapter uses to de-duplicate. Error event attribute names (`error.message`) were not observed and are read defensively.

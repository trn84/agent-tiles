# Design

## Context

State after `add-multi-agent-support` and `add-codex-consumption-overview` (both archived):

- Accounts live in `server.js` as a map `dir -> { dir, label, auth, limits, configured, statusLine, exists, lastUsed }`, discovered from `~/.claude` and `~/.claude-*`, registered in `accounts.json` and keyed by dir. `limits.json` stores the last Claude limits, keyed by dir. The active Claude account is the path in `~/.tessera/active`, read by the `claude()` shell function.
- `adapters/codex.js` reads one home (`codexHome()`: `CODEX_HOME` or `~/.codex`) and tails `<home>/sessions`. It reports limits with `ingest.limits('codex', lim, ts)`. `server.js` keeps them in `agentLimits.codex` (in memory only), and `renderCodexLimits()` shows them.
- Codex OTLP records carry `conversation.id` (equal to the session file id), `user.email` and `user.account_id`, but no `CODEX_HOME` or `cwd`. Session files carry `rate_limits` with `plan_type`.
- Sessions have an `agent` field and namespaced ids (`codex:<id>`).

## Goals / Non-Goals

**Goals:**
- Several Codex accounts, each with its own identity and limits, in the same account menu as Claude.
- Switching the Codex account for newly started `codex` processes, the same way as for Claude.
- Claude accounts, limits and switching behave exactly as before.

**Non-Goals:**
- Reading tokens or any secret from `auth.json`.
- Switching or limits for opencode or pi.
- Attributing the Codex desktop app or IDE extensions to any account other than `~/.codex`.

## Decisions

### 1. One registry with an `agent` field, keyed by agent and dir
`accounts.json` entries become `{ agent, dir, label }`. The in-memory key is `agent + ':' + dir`. On read, an entry without `agent` is `claude`. In `limits.json`, Claude keys stay plain paths as today and Codex keys are `codex:<dir>`, so the Claude part of the file stays readable by older versions.
Account functions dispatch per agent through a small table in `server.js` (`ACCOUNT_KINDS.claude`, `ACCOUNT_KINDS.codex`) with `discover`, `envFor`, `pollIdentity`, `loginCommand` and `isConfigured`. The Claude entries are the existing functions, moved, not rewritten.
*Why:* the session model already uses `agent`; one registry keeps the menu, the API and the persistence code shared.
*Alternative:* a separate Codex registry file. Less migration, but every API and UI path would be duplicated.

### 2. The Codex adapter reads all Codex homes
`codexHome()` becomes `codexHomes()`: the dirs of all registered Codex accounts, plus `CODEX_HOME` and `~/.codex` if they exist. The server passes the list through `ctx` (for example `ctx.accountDirs('codex')`) so the adapter still never requires `server.js`. `roots()` returns one `sessions` dir per home. The file state remembers which home a file belongs to.
Discovery takes `~/.codex` and every `~/.codex-*` dir that contains `config.toml`, `auth.json` or `sessions/`.

### 3. Limits are stored per account
`ingest.limits(agent, lim, ts, { accountDir })` stores the reading on that account (`account.limits`, same shape as Claude's plus `plan`, `reached` and `extra`). The newest reading wins per account, not globally. `agentLimits.codex` stays in the state as the limits of the active Codex account, so `renderCodexLimits()` keeps working unchanged. Codex limits are saved in `limits.json` under their account key.
A reading without a known account (no home matched) is ignored for accounts and only used for `agentLimits.codex` if no account exists at all, so a setup with a single home behaves as it does today.

### 4. Sessions are attributed through their session file
A Codex session's account is the home its session file was found in. OTLP records are matched to the session by `conversation.id`. Until the file is read (about 1–2 s), the session has no account. `user.email` from OTLP is used as a second hint when the file is not found, by matching it against known identities.

### 5. Identity without `auth.json`
Identity comes from data tessera already sees: `user.email` and `user.account_id` from Codex OTLP records, and `plan_type` from `rate_limits`. It is stored on the account and kept across restarts in the registry entry, next to the label. If `codex login status` prints a usable account line (to be checked), it is polled per home like `claude auth status`. `auth.json` is not read.
*Trade-off:* a new account shows no email until its first session with telemetry. That is accepted in exchange for never touching token files.

### 6. Switching with a `codex()` shell function
The existing managed RC block gets a second function, `codex()`, which reads `~/.tessera/active-codex` and sets `CODEX_HOME` for the call, unless `CODEX_HOME` is already set. Setup warns about an existing `alias codex=`. `/api/accounts/activate` with `agent: 'codex'` writes `active-codex`; `setup.js use --codex <name>` does the same from the CLI. Uninstall removes both.

### 7. Adding a Codex account
*Add account* takes an agent. For Codex it creates `~/.codex-<slug>`, registers it, runs `setup.js configure --codex <dir>` (the managed `[otel]` block from `add-multi-agent-support`, now for a given home) and shows `CODEX_HOME="<dir>" codex login`.

### 8. opencode providers, read-only
If `opencode` is installed, the server polls its provider list once a minute and keeps only provider names and auth types. The exact command and output format are checked first (see Open Questions). The menu shows one opencode row with the providers and the hint `opencode auth login`, without buttons.

### 9. Account menu
`renderAccountMenu()` renders one group per agent, with the badge from `AGENT_KINDS`. Claude comes first and looks as it does today. A Codex row shows label, email and plan, `limInline` bars, *Activate*, *Rename*, *Set up* when not configured, and the login command. The avatar at the top right still shows the active Claude account; its tooltip also names the active Codex account.

## Risks / Trade-offs

- [Migration loses data] → Read old and new forms, write only the new form, and test with real old `accounts.json` and `limits.json` files.
- [Session not yet attributed] → It shows without an account chip for a moment; no limits are attributed to a wrong account because limits come from the session file itself.
- [The shell function shadows the real `codex`] → The same pattern as `claude()`: it only sets `CODEX_HOME` and calls `command codex "$@"`.
- [Codex desktop app and IDE extensions] → They always use `~/.codex`; the README says so, as it does for Claude.
- [Terms of use] → Same note as for several Claude subscriptions.

## Migration Plan

`accounts.json` and `limits.json` are migrated on read. The first write uses the new form. `node setup.js install` adds `codex()` to the RC block only when Codex is selected (`--codex` or `--all-agents`), so a plain reinstall changes nothing for users who don't use Codex. Rollback: uninstall removes `codex()` and `active-codex`. An older tessera would list registered Codex dirs as Claude accounts, because it ignores the `agent` field; remove those entries from `accounts.json` by hand after a downgrade. The README notes this.

## Open Questions

- Does `codex login status` print a machine-readable account line, and does it honor `CODEX_HOME`?
- What does opencode 2.x offer to list provider logins (`opencode auth list` or similar), and what does its output look like?

## Implementation notes

- Decision 1 was implemented with two maps in `server.js` (`accounts` for Claude, `codexAccounts` for Codex) instead of one table with per-agent functions. The registry file is shared. This keeps every existing Claude code path unchanged; `setup.js` reads the Claude part of the registry only (`registry()`), so it never writes Claude settings into a Codex home.
- `CODEX_HOME` of the server process is read by the adapter but not registered as an account, because the demo server points it into a temp dir and would otherwise add that dir to the real registry.
- Readings and sessions from a home that is not a registered account keep the previous behavior: limits go to the per-agent reading shown in the header, sessions have no account.
- `setup.js configure <dir> --codex` configures an additional home; each one is recorded in `installed.json` under `codexHomes`, and uninstall removes the block from every one of them.

# Tasks

## 0. Verify sources

- [ ] 0.1 Check `codex login status` with two `CODEX_HOME` dirs: is there a machine-readable account line, and is `CODEX_HOME` honored? Record the result in design.md Open Questions.
- [ ] 0.2 Check how opencode 2.x lists provider logins (`opencode auth list` or similar) and record the output format; store an anonymized fixture in `test/fixtures/opencode/`.
- [ ] 0.3 Confirm that `user.email` and `user.account_id` in Codex OTLP records differ between two logged-in accounts (fixture in `test/fixtures/codex/`).

## 1. Registry with an agent field (Claude unchanged)

- [ ] 1.1 Add `agent` to registry entries and key accounts by agent and dir; load entries without `agent` as Claude; verify with old `accounts.json` and `limits.json` files that nothing is lost.
- [ ] 1.2 Keep Claude keys in `limits.json` as plain paths and write Codex keys as `codex:<dir>`; verify an older file round-trips unchanged for Claude.
- [ ] 1.3 Move the Claude account functions (`discoverDirs`, `envFor`, `pollAuth`, `loginCommand`, `isConfigured`) into `ACCOUNT_KINDS.claude` without changing them; verify `npm test` (Claude baseline) passes unchanged.
- [ ] 1.4 Accept `{ agent, dir }` in `/api/accounts/*`, defaulting to `claude`, and add `agent` to `accountSummary`; verify the existing UI still works without changes.

## 2. Several Codex homes and limits per account

- [ ] 2.1 Add `ACCOUNT_KINDS.codex.discover` (`~/.codex`, `~/.codex-*` with `config.toml`, `auth.json` or `sessions/`) and pass the Codex account dirs to the adapter through `ctx`; verify with a temp `HOME` with two homes.
- [ ] 2.2 Replace `codexHome()` with `codexHomes()` in `adapters/codex.js`, return one `sessions` root per home and remember each file's home; verify with a fixture with two homes that sessions from both appear.
- [ ] 2.3 Set `accountDir` on Codex sessions from their file's home and match OTLP records by `conversation.id`; verify via fixture test.
- [ ] 2.4 Extend `ingest.limits` with `{ accountDir }`, keep the newest reading per account, derive `agentLimits.codex` from the active Codex account; verify in `test/ingest.test.js` that two accounts keep separate readings.
- [ ] 2.5 Store identity (`user.email`, `user.account_id`, `plan_type`) on the Codex account and persist it in the registry; verify it survives a restart.
- [ ] 2.6 Save and restore Codex limits in `limits.json`; verify after a restart.

## 3. Codex in the account menu

- [ ] 3.1 Extend `accountSummary` for Codex (label, identity, limits, live sessions, login command, configured); verify in `/api/state`.
- [ ] 3.2 Group `renderAccountMenu()` by agent with badges; Codex rows with `limInline`, *Activate*, *Rename*, *Set up* and the login command; verify Claude rows look as before.
- [ ] 3.3 *Add account* with an agent choice; for Codex create `~/.codex-<slug>`, register it, run `setup.js configure --codex <dir>` and show `CODEX_HOME="<dir>" codex login`; verify on a temp `HOME`.
- [ ] 3.4 Name the account in the Codex header bar tooltip and the active Codex account in the avatar tooltip.
- [ ] 3.5 Add two Codex accounts to `test/simulate.js` / `test/demo-server.js` and verify the menu in the demo.

## 4. Codex account switching

- [ ] 4.1 Add `codex()` to the managed RC block (sets `CODEX_HOME` from `active-codex` unless already set), only when Codex is selected; warn about `alias codex=`; verify in bash and zsh on a temp `HOME`.
- [ ] 4.2 `/api/accounts/activate` with `agent: 'codex'` writes `active-codex`; `setup.js use --codex <name>`; verify a new `codex` picks up the home.
- [ ] 4.3 `setup.js configure --codex <dir>` for additional homes and `status` listing Codex accounts; verify output.
- [ ] 4.4 Uninstall removes `codex()` and `active-codex`; verify the RC file is restored otherwise byte for byte.

## 5. opencode providers

- [ ] 5.1 Poll the provider list once a minute when `opencode` is installed, keeping provider names and auth types only; verify with the fixture from 0.2.
- [ ] 5.2 Show a read-only opencode row in the account menu with the providers and the hint `opencode auth login`; verify it is absent without opencode.

## 6. Docs

- [ ] 6.1 Extend "Multiple accounts" in README.md with Codex (homes, login, switching, desktop app and IDE note, downgrade note) and the opencode provider row; verify the commands run as written.
- [ ] 6.2 Add to the privacy section that `auth.json` of Codex and opencode is never read.
- [ ] 6.3 Re-run the Claude baseline and the full test suite and verify no regressions.

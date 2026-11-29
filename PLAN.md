# Plan: Accounts für Codex und OpenCode

Ziel: Im **Account-Menü** erscheinen neben Claude Code auch Codex und OpenCode, mit mehreren Codex-Accounts, deren Limits und Account-Wechsel.

Stand: 2026-11-29. Der Plan baut auf dem Branch `feat/multi-agent-support` auf (Stand `e90bf3a`) und setzt ihn voraus.

## Was `feat/multi-agent-support` schon liefert

Diese Punkte sind dort fertig und gehören **nicht** zu diesem Plan:

- Adapter `adapters/codex.js`, `adapters/opencode.js`, `adapters/pi.js` über eine `ingest`-API und einen OTLP-Router nach `service.name`.
- Sessions und Tiles für alle vier Agents mit Badge (`AGENT_KINDS`), Filter und agent-neutralen Texten.
- `setup.js install --codex | --opencode | --pi | --all-agents` mit verwaltetem Block, Backup und Uninstall pro Agent.
- Codex-Limits im Header: `ingest.limits('codex', …)` → `agentLimits.codex`, gelesen aus `token_count.rate_limits` der Session-Dateien, angezeigt über `renderCodexLimits()`.
- Verifizierte Formate (codex-cli 0.172.0, opencode 2.4.2) in `openspec/changes/add-multi-agent-support/design.md`.

Dort bewusst ausgeklammert: *"Accounts, usage limits and account switching remain Claude-only"*. Genau das schließt dieser Plan.

## Lücken

1. **Codex kennt nur ein `CODEX_HOME`.** `codexHome()` liest `ctx.env.CODEX_HOME` oder `~/.codex`. Ein zweiter Account (`~/.codex-work`) wird nicht gesehen.
2. **Codex-Limits sind global.** `agentLimits.codex` wird nicht nach Account getrennt. Bei zwei Accounts überschreibt die neueste Session die andere.
3. **Kein Codex im Account-Menü.** Weder die E-Mail noch der Plan noch der Login-Befehl werden angezeigt, und es gibt kein "Activate".
4. **Kein Codex-Account-Wechsel.** Es gibt keine Shell-Funktion `codex()` und keine `active-codex`-Datei.
5. **OpenCode zeigt keine Provider.** Man sieht nicht, mit welchen Providern (Anthropic, OpenAI, Copilot …) OpenCode eingeloggt ist.

## Zielbild

### Datenmodell

Die Account-Registry bekommt ein Feld `agent`, passend zum Session-Feld `agent` aus dem Branch. Der Schlüssel wird `agent:dir`.

```js
// ~/.claude-agent-tiles/accounts.json
[
  { "agent": "claude", "dir": "/home/bt/.claude",       "label": "Max" },
  { "agent": "codex",  "dir": "/home/bt/.codex",        "label": "Plus" },
  { "agent": "codex",  "dir": "/home/bt/.codex-work",   "label": "Work" }
]
```

- Migration: Einträge ohne `agent` gelten als `claude`. Bestehende `limits.json`-Schlüssel (reiner Pfad) gelten als `claude:<dir>`.
- Codex-Limits wandern von `agentLimits.codex` an den jeweiligen Codex-Account (`account.limits`, gleiche Form wie bei Claude). `agentLimits.codex` bleibt als "Limits des aktiven Codex-Accounts" erhalten, damit `renderCodexLimits()` ohne Umbau weiterläuft.
- Codex-Sessions bekommen `accountDir` = das `CODEX_HOME`, aus dem ihre Session-Datei stammt. Bei OTLP gilt: über `conversation.id` ↔ Session-Datei, sonst über `user.account_id` / `user.email` aus den Telemetrie-Attributen.
- Aktiver Account pro Agent: `active` (Claude, unverändert) und `active-codex`.

### Account-Quellen pro Agent

| | Claude (heute) | Codex | OpenCode |
|---|---|---|---|
| Entdecken | `~/.claude`, `~/.claude-*` | `~/.codex`, `~/.codex-*` (mit `config.toml`, `auth.json` oder `sessions/`) | ein Eintrag für das Datenverzeichnis |
| Identität | `claude auth status --json` | `user.email` / `user.account_id` aus OTLP (schon beobachtet), sonst `plan_type` aus `rate_limits`. `auth.json` nur, wenn nötig, und dann **nur** Metadatenfelder | `opencode auth list` (Provider-Namen, keine Tokens) |
| Limits | Status-Line | `token_count.rate_limits` je `CODEX_HOME` | keine eigenen |
| Login-Befehl | `CLAUDE_CONFIG_DIR=… claude auth login` | `CODEX_HOME=… codex login` | `opencode auth login` |
| Wechsel | Shell-Funktion `claude()` | Shell-Funktion `codex()` | – |

### UI

- **Account-Menü:** Gruppen pro Agent mit Badge aus `AGENT_KINDS`, ganz oben Claude Code wie heute. Jede Codex-Zeile zeigt Label, E-Mail/Plan, 5h/Woche (`limInline`), "Activate", "Rename" und "Login-Befehl kopieren". OpenCode steht als read-only Zeile mit der Provider-Liste da.
- **"+ Add account"** bekommt eine Auswahl Claude / Codex.
- **Avatar oben rechts:** zeigt weiterhin den aktiven Claude-Account. Der Tooltip nennt zusätzlich den aktiven Codex-Account.
- **Session-Header:** Der vorhandene Account-Chip (`achip`) funktioniert dann auch für Codex-Sessions, sobald `accountDir` gesetzt ist.

## Phasen

### Phase 1: Registry mit `agent` (nur Claude, keine sichtbare Änderung)

- [ ] `accounts`-Map und `accounts.json` um `agent` erweitern und den Schlüssel `agent:dir` einführen. Migration für `accounts.json` und `limits.json`.
- [ ] `discoverDirs`, `envFor`, `pollAuth`, `loginCommand` und `isConfigured` pro Agent aufrufbar machen. Claude bleibt im Verhalten gleich.
- [ ] `/api/accounts/*` nimmt `{ agent, dir }`. Fehlt `agent`, gilt `claude`.
- [ ] Prüfen: `npm test` (Claude-Baseline in `test/baseline/claude-state.json`) unverändert, und eine alte `accounts.json` / `limits.json` lädt ohne Verlust.

### Phase 2: Mehrere Codex-Homes und Limits pro Account

- [ ] `adapters/codex.js`: statt einem `codexHome()` alle Codex-Account-Dirs aus der Registry tailen (`roots()` gibt mehrere `sessions/`-Pfade zurück).
- [ ] Jede Session und jede Limit-Messung trägt ihr Home. `ingest.limits('codex', lim, ts, { accountDir })` legt die Werte am Account ab. `agentLimits.codex` = die Limits des aktiven Codex-Accounts.
- [ ] Identität: `user.email` / `user.account_id` aus OTLP am Account speichern. `plan_type` aus `rate_limits` als Plan.
- [ ] `limits.json` speichert die Codex-Limits mit, damit sie einen Neustart überleben.
- [ ] Tests: Fixture mit zwei Codex-Homes. Jede Seite behält ihre eigenen Limits, und eine neuere Messung im einen Home ändert das andere nicht.

### Phase 3: Codex im Account-Menü

- [ ] `accountSummary()` für Codex-Accounts: Label, Identität, Limits, Anzahl laufender Sessions, Login-Befehl, `configured` (ob der Telemetrie-Block in `config.toml` steht).
- [ ] `renderAccountMenu()` nach Agent gruppieren, mit Badge, `limInline` pro Codex-Zeile und "Set up" (ruft `setup.js configure --codex <dir>`).
- [ ] "+ Add account" mit Agent-Auswahl. Für Codex wird `~/.codex-<name>` angelegt, der Account registriert und der Login-Befehl gezeigt.
- [ ] Demo: zwei Codex-Accounts in `test/simulate.js` / `test/demo-server.js`.

### Phase 4: Codex-Account-Wechsel

- [ ] `setup.js`: Shell-Funktion `codex()` im selben RC-Block wie `claude()`. Sie setzt `CODEX_HOME` aus `~/.claude-agent-tiles/active-codex`. Ein explizit gesetztes `CODEX_HOME` hat Vorrang. Warnung bei `alias codex=…`.
- [ ] `setup.js configure --codex <dir>` für weitere Homes (der verwaltete `[otel]`-Block pro `config.toml`).
- [ ] `/api/accounts/activate` mit `agent: 'codex'` schreibt `active-codex`.
- [ ] `setup.js use --codex <name>` und `status` mit Codex-Accounts.
- [ ] Uninstall entfernt `codex()` und `active-codex`.
- [ ] Test auf temporärem `HOME`: Nach "Activate" startet ein neues `codex` mit dem gewählten Home (bash und zsh).

### Phase 5: OpenCode-Provider anzeigen (read-only)

- [ ] Die Ausgabe von `opencode auth list` auf einer echten Installation ansehen (opencode 2.4.2). Nur die Provider-Namen und den Typ (OAuth/API-Key) übernehmen.
- [ ] Alle 60 s pollen, wie `pollAuth`. Fehlt `opencode`, entfällt die Gruppe.
- [ ] Menü: Zeile "opencode" mit Provider-Chips und dem Hinweis `opencode auth login`. Kein "Activate".
- [ ] Optional: Ein Provider `anthropic` oder `openai` mit OAuth wird als Hinweis auf "nutzt Claude- / ChatGPT-Abo" angezeigt. Die Limits werden nicht zugeordnet, weil OpenCode keine Limits exportiert.

### Phase 6: Doku

- [ ] README: Abschnitt "Multiple accounts" um Codex erweitern (Homes, Login, Wechsel, Grenzen). Dazu die OpenCode-Provider-Anzeige.
- [ ] Privacy: `auth.json` wird nie gelesen (bzw. nur die genannten Metadatenfelder).
- [ ] Ein openspec-Change `add-codex-accounts` anlegen, passend zur Konvention des Branches (proposal / design / tasks / specs).

## Risiken und offene Fragen

- **Session ↔ Home bei OTLP:** Codex-OTLP enthält kein `CODEX_HOME`. Die Zuordnung läuft über `conversation.id` = Datei-ID im Home. Bis die Datei gelesen ist (ein bis zwei Sekunden), ist die Session noch keinem Account zugeordnet. Das ist akzeptabel.
- **Identität ohne `auth.json`:** Die E-Mail gibt es erst nach der ersten Codex-Session mit Telemetrie. Vorher zeigt die Zeile nur Label und Pfad.
- **Desktop-App und VS-Code-Extension von Codex** nutzen vermutlich immer `~/.codex`. Darauf wird wie bei Claude hingewiesen.
- **Nutzungsbedingungen:** Für mehrere ChatGPT-Abos gilt derselbe Hinweis wie für Claude.
- **Abstimmung:** Der Branch gehört einem anderen Mitwirkenden. Vor der Umsetzung klären, ob das auf `feat/multi-agent-support` aufsetzt oder erst nach dessen Merge auf `main` kommt.

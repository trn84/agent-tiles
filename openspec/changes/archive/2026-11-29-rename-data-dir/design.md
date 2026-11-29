# Design

## Context

Where the old names live today:

| What | Where |
|---|---|
| Data dir `~/.claude-agent-tiles` | `BASE` in `setup.js`, `server.js`, `statusline.js`; `BODIES_DIR` in `server.js` |
| Status line command `"<node>" "~/.claude-agent-tiles/app/statusline.js"` | written to each configured Claude `settings.json`; recognized by `isOurStatusLine()` / `hasOurStatusLine()` through the substring `.claude-agent-tiles` |
| Shell function `claude()` | managed RC block (`# >>> agent-tiles: account switching >>>`), reads `$HOME/.claude-agent-tiles/active` |
| Codex block | markers `# >>> tessera (agent-tiles): Codex telemetry >>>`, comment with the uninstall path |
| Autostart | `dev.claude-agent-tiles.plist`, `claude-agent-tiles.service`, `claude-agent-tiles.vbs` |
| Claude discovery | `discoverDirs()` skips names matching `agent-tiles` |
| Backups | suffix `.bak-agent-tiles-<time>` |

## Goals / Non-Goals

**Goals:**
- One command (`node setup.js install`) moves an existing install to the new names without losing accounts, limits or settings.
- Running Claude sessions keep a working status line until they restart.
- Uninstall cleans up both old and new names, and keeps what it keeps today (saved limits, the log).

**Non-Goals:**
- Renaming the GitHub repo or the npm package.
- Renaming the internal request header `x-agent-tiles` or browser storage keys.
- Renaming existing backup files.

## Decisions

### 1. `~/.tessera` on every platform
A single dot dir in the home dir, like today. XDG dirs (`~/.config`, `~/.local/state`) would split app, config and state into three places and need a separate rule for macOS and Windows, with no benefit for a local tool.
*Alternative:* XDG layout. Cleaner on Linux, but more paths to migrate and document.

### 2. Migration in `setup.js install`, idempotent
`install` runs `migrateDataDir()` first:
1. If `~/.claude-agent-tiles` exists (and is not a link) and `~/.tessera` does not: stop the old service and the detached server, then rename the dir. If rename fails (another file system), copy, verify and only then remove the old dir.
2. If both exist: change nothing, print a warning naming both dirs, and continue the install with `~/.tessera`.
3. Remove the old autostart entry (old label, unit name or `.vbs`).
4. In every Claude `settings.json` listed in `installed.json`, if the status line is ours (old or new path), point it to the new `statusline.js`. Back up first.
5. The shell block is written fresh by the normal install. `stripBlock()` already removes blocks with older markers, so the old marker joins `RC_STARTS`.
6. The Codex block is rewritten with the new markers if the old one is present. Uninstall recognizes both.
7. Create the compatibility link (decision 4).

Running install again after a successful migration finds no old dir and does nothing extra.
`setup.js` may itself run from `~/.claude-agent-tiles/app`. Node has already loaded the script, so moving the dir under it is safe on Linux and macOS. On Windows the move can fail while files are open, in which case the copy path from step 1 applies.

### 3. Fallback when reading
`server.js` and `statusline.js` resolve the data dir as: `~/.tessera` if it exists, else `~/.claude-agent-tiles` if it exists, else `~/.tessera`. This covers a dashboard started from a repo checkout before setup has run again, and any process still running from the old copy.

### 4. Compatibility link at the old path
After a move, `~/.claude-agent-tiles` becomes a link to `~/.tessera` (a symlink on Linux and macOS, a junction on Windows). It keeps two things working without a restart:
- status line commands of running Claude sessions, which still call the old path;
- `claude()` in already open shells, which still reads `$HOME/.claude-agent-tiles/active`.

The link is created only by the migration. `uninstall` removes it, and `status` mentions it. A later version can drop the link.
`discoverDirs()` keeps skipping the old name, so the link is never mistaken for a Claude account.

### 5. Recognizing our status line
`isOurStatusLine()` / `hasOurStatusLine()` accept both `.claude-agent-tiles` and `.tessera` in the command path. Otherwise uninstall would leave a status line it wrote under the old name.

### 6. New names for new files
- Backups: `.bak-tessera-<time>`. Existing `.bak-agent-tiles-*` files stay as they are.
- RC markers: `# >>> tessera: account switching >>>` / `# <<< tessera <<<`. The old markers stay in `RC_STARTS` (with their own end marker) for removal.
- Codex markers: `# >>> tessera: Codex telemetry >>>` / `# <<< tessera: Codex telemetry <<<`. The old pair is recognized for removal and migration.

## Risks / Trade-offs

- [Running sessions lose their status line] → The compatibility link keeps the old path working; the README asks users to restart sessions at some point.
- [Both dirs exist, e.g. after a manual copy] → No automatic merge; a warning tells the user which dir is used.
- [The move fails halfway on Windows] → Copy, verify, then remove; on error the old dir stays and install stops with a message.
- [A user's own scripts reference `~/.claude-agent-tiles`] → The link keeps them working; the README names the new path.
- [Tests use a temp `HOME`] → All paths derive from `HOME`, so the migration can be tested end to end on a temp `HOME` with an old-style install.

## Migration Plan

Users run `node setup.js install` once from an updated checkout. Rollback: an older version still finds its files through the compatibility link, as long as the link exists; after `uninstall` both names are gone.

## Open Questions

- Is `~/.tessera` the name everyone agrees on (repo owner and co-maintainer)?
- Should the compatibility link be removed automatically after some time, or stay until uninstall?

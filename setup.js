#!/usr/bin/env node
// Setup for tessera (formerly agent-tiles) across all Claude Code accounts (one config dir per account).
//
//   node setup.js install            install the dashboard, configure every account dir found,
//                                    add the "claude" shell function for account switching, autostart
//   node setup.js uninstall          remove everything again (for every agent)
//   node setup.js status             show what is set up, for Claude Code and every other agent
//   node setup.js use <name|dir>     switch the active account (same as the button in the dashboard)
//   node setup.js configure <dir>    configure a single account dir (used by the dashboard)
//
// Options: --no-autostart, --no-statusline (no limit display), --no-shell (no shell function),
//          --force (overwrite existing third-party OTEL settings)
// Other agents (opt-in, install and uninstall): --codex, --opencode, --pi, --antigravity, --all-agents
//   install --codex        also send Codex telemetry to the dashboard ([otel] block in $CODEX_HOME/config.toml)
//   install --opencode     also send opencode telemetry (env entry in the opencode service config service.json)
//   install --pi           mark pi as enabled (nothing is written; tessera reads ~/.pi/agent/sessions)
//   install --antigravity  mark Antigravity as enabled (nothing is written; tessera reads ~/.gemini/antigravity*/brain)
//   uninstall --codex      remove only what setup added for Codex (no agent option: remove everything)
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawn } = require('child_process');

const HOME = os.homedir();
// Data dir. Before the rename it was ~/.claude-agent-tiles; install moves it and leaves a link at the old path,
// so running Claude sessions (status line command) and open shells (claude() reads "active") keep working.
const NEW_BASE = path.join(HOME, '.tessera');
const OLD_BASE = path.join(HOME, '.claude-agent-tiles');
const lexists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };
const notMigrated = () => !lexists(NEW_BASE) && lexists(OLD_BASE) && !isLink(OLD_BASE); // old install, not moved yet
let BASE, APP, STATE, ACCOUNTS, ACTIVE, ACTIVE_CODEX, LOG;
function setBase(b) {
  BASE = b; APP = path.join(b, 'app'); STATE = path.join(b, 'installed.json');
  ACCOUNTS = path.join(b, 'accounts.json'); ACTIVE = path.join(b, 'active'); ACTIVE_CODEX = path.join(b, 'active-codex'); LOG = path.join(b, 'server.log');
}
setBase(notMigrated() ? OLD_BASE : NEW_BASE); // until install migrates, every other command keeps using the old dir
const DEFAULT_DIR = path.join(HOME, '.claude');
const LABEL = 'dev.tessera';
const OLD_LABEL = 'dev.claude-agent-tiles';
const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const cmd = positional[0] || 'help';
const FORCE = args.includes('--force');
const AUTOSTART = !args.includes('--no-autostart');
const NO_STATUSLINE = args.includes('--no-statusline');
const NO_SHELL = args.includes('--no-shell');
const OTHER_AGENTS = ['codex', 'opencode', 'pi', 'antigravity'];
const SELECTED = OTHER_AGENTS.filter((a) => args.includes('--all-agents') || args.includes('--' + a));

const say = (...m) => console.log(...m);
const die = (m) => { console.error('✗ ' + m); process.exit(1); };
const sameDir = (a, b) => path.resolve(a) === path.resolve(b);
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJson = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(o, null, 2) + '\n'); };
const sh = (file, a, opt = {}) => { try { return execFileSync(file, a, { stdio: 'pipe', ...opt }).toString(); } catch { return null; } };

// ---------------------------------------------------------------- State
function loadState() {
  const st = readJson(STATE, null) || {};
  if (!st.dirs) { // older version: everything was top-level, for ~/.claude
    st.dirs = {};
    if (st.keys) st.dirs[DEFAULT_DIR] = { keys: st.keys, origStatusLine: st.origStatusLine ?? null, statusLine: !!st.statusLine };
    delete st.keys; delete st.origStatusLine; delete st.statusLine;
  }
  if (!st.agents) st.agents = {};
  return st;
}
const PORT = process.env.PORT || loadState().port || '4318';
const saveState = (st) => writeJson(STATE, { ...st, port: PORT });

const ENV = {
  CLAUDE_CODE_ENABLE_TELEMETRY: '1',
  CLAUDE_CODE_ENHANCED_TELEMETRY_BETA: '1',
  OTEL_LOGS_EXPORTER: 'otlp',
  OTEL_TRACES_EXPORTER: 'otlp',
  OTEL_METRICS_EXPORTER: 'none',
  OTEL_EXPORTER_OTLP_PROTOCOL: 'http/json',
  OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${PORT}`,
  OTEL_LOGS_EXPORT_INTERVAL: '1000',
  OTEL_TRACES_EXPORT_INTERVAL: '1000',
  OTEL_LOG_USER_PROMPTS: '1',
  OTEL_LOG_ASSISTANT_RESPONSES: '1',
  OTEL_LOG_TOOL_DETAILS: '1',
  OTEL_LOG_TOOL_CONTENT: '1',
  OTEL_LOG_RAW_API_BODIES: '1', // inline (max 60 KB) – no files on disk
};
const isOurStatusLine = (sl) => !!(sl && typeof sl.command === 'string' && sl.command.includes('statusline.js') && /\.(tessera|claude-agent-tiles)[\\/]/.test(sl.command));
const isTelemetryKey = (k) => k.startsWith('OTEL_') || k === 'CLAUDE_CODE_ENABLE_TELEMETRY' || k === 'CLAUDE_CODE_ENHANCED_TELEMETRY_BETA';

// ---------------------------------------------------------------- Account dirs
function discoverDirs() {
  const out = [DEFAULT_DIR];
  for (const name of fs.readdirSync(HOME)) {
    if (!/^\.claude[-_.]/i.test(name) || /agent-tiles/.test(name)) continue;
    const d = path.join(HOME, name);
    try {
      if (fs.statSync(d).isDirectory() && ['settings.json', '.claude.json', 'projects', '.credentials.json'].some((x) => fs.existsSync(path.join(d, x)))) out.push(d);
    } catch { /* ignore */ }
  }
  return out;
}
function labelFor(dir) {
  if (sameDir(dir, DEFAULT_DIR)) return 'Default';
  return path.basename(dir).replace(/^\.?claude[-_.]?/i, '') || path.basename(dir);
}
// accounts.json holds Claude accounts ({ dir, label }) and Codex accounts ({ agent: 'codex', dir, label, identity }).
// registry() is the Claude part only: every Claude code path below must never see a Codex home.
function registryAll() { const r = readJson(ACCOUNTS, []); return Array.isArray(r) ? r : []; }
const isCodexEntry = (r) => r && r.agent === 'codex';
function registry() { return registryAll().filter((r) => !isCodexEntry(r)); }
function codexRegistry() { return registryAll().filter(isCodexEntry); }
function addToRegistry(dirs) {
  const reg = registryAll();
  for (const d of dirs) if (!reg.some((r) => !isCodexEntry(r) && sameDir(r.dir, d))) reg.push({ dir: path.resolve(d), label: labelFor(d) });
  writeJson(ACCOUNTS, reg);
  return reg.filter((r) => !isCodexEntry(r));
}
function addCodexToRegistry(dir, label) {
  const reg = registryAll();
  if (!reg.some((r) => isCodexEntry(r) && sameDir(r.dir, dir))) reg.push({ agent: 'codex', dir: path.resolve(dir), label: label || path.basename(dir).replace(/^\.?codex[-_.]?/i, '') || path.basename(dir) });
  writeJson(ACCOUNTS, reg);
}

function readSettings(dir) {
  const f = path.join(dir, 'settings.json');
  if (!fs.existsSync(f)) return {};
  const raw = fs.readFileSync(f, 'utf8');
  if (!raw.trim()) return {};
  try { return JSON.parse(raw); } catch (e) { throw new Error(`${f} is not valid JSON (${e.message})`); }
}
function writeSettings(dir, obj) {
  const f = path.join(dir, 'settings.json');
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(f)) fs.copyFileSync(f, `${f}.bak-tessera-${new Date().toISOString().replace(/[:.]/g, '-')}`);
  fs.writeFileSync(f, JSON.stringify(obj, null, 2) + '\n');
}

// Configures one account dir: telemetry variables + status line forwarder. Returns a message.
function configureDir(dir, st, { statusline = !NO_STATUSLINE } = {}) {
  dir = path.resolve(dir);
  const settings = readSettings(dir);
  const env = settings.env || {};
  const prev = st.dirs[dir] || {};
  const ours = new Set(prev.keys || []);
  const foreign = Object.keys(env).filter((k) => isTelemetryKey(k) && !ours.has(k) && env[k] !== ENV[k]);
  if (foreign.length && !FORCE) return { ok: false, msg: `skipped – telemetry is already configured there (${foreign.join(', ')}). Use --force to overwrite.` };

  const added = [...new Set([...ours, ...Object.keys(ENV).filter((k) => env[k] !== ENV[k])])];
  settings.env = { ...env, ...ENV };
  let origStatusLine = prev.origStatusLine ?? null; let slMsg = '';
  let statusLineInstalled = !!prev.statusLine;
  if (statusline) {
    const cur = settings.statusLine;
    if (cur && !isOurStatusLine(cur) && cur.type && cur.type !== 'command') slMsg = ` (status line of type "${cur.type}" not supported – no limits)`;
    else {
      if (cur && !isOurStatusLine(cur)) origStatusLine = cur;
      settings.statusLine = { ...(origStatusLine || {}), type: 'command', command: `"${process.execPath}" "${path.join(APP, 'statusline.js')}"` };
      statusLineInstalled = true;
      slMsg = origStatusLine ? ' (your status line keeps working)' : ' (new status line)';
    }
  }
  writeSettings(dir, settings);
  st.dirs[dir] = { keys: added, origStatusLine, statusLine: statusLineInstalled };
  return { ok: true, msg: 'configured' + slMsg };
}
function unconfigureDir(dir, st) {
  dir = path.resolve(dir);
  const info = st.dirs[dir] || { keys: Object.keys(ENV) };
  let settings;
  try { settings = readSettings(dir); } catch (e) { return e.message; }
  let n = 0, changed = false;
  if (settings.env) {
    for (const k of info.keys || []) if (k in settings.env && settings.env[k] === ENV[k]) { delete settings.env[k]; n++; }
    if (!Object.keys(settings.env).length) delete settings.env;
    changed = n > 0;
  }
  let sl = '';
  if (isOurStatusLine(settings.statusLine)) {
    if (info.origStatusLine) { settings.statusLine = info.origStatusLine; sl = ', status line restored'; } else { delete settings.statusLine; sl = ', status line removed'; }
    changed = true;
  }
  if (changed) writeSettings(dir, settings);
  delete st.dirs[dir];
  return `${n} entries removed${sl}`;
}

// ---------------------------------------------------------------- Shell function for account switching
const RC_START = '# >>> tessera: account switching >>>';
const RC_END = '# <<< tessera <<<';
const RC_BLOCK = `${RC_START}
# Starts "claude" with the account selected in the dashboard (CLAUDE_CONFIG_DIR).
# An explicitly set CLAUDE_CONFIG_DIR wins. Remove: node ~/.tessera/app/setup.js uninstall
function claude {
  local _bin=claude
  [ -x "$HOME/.claude/local/claude" ] && _bin="$HOME/.claude/local/claude"
  if [ -z "\${CLAUDE_CONFIG_DIR:-}" ] && [ -s "$HOME/.tessera/active" ]; then
    local _d; _d="$(head -n1 "$HOME/.tessera/active")"
    if [ -n "$_d" ] && [ "$_d" != "$HOME/.claude" ] && [ -d "$_d" ]; then
      CLAUDE_CONFIG_DIR="$_d" command "$_bin" "$@"; return
    fi
  fi
  command "$_bin" "$@"
}
${RC_END}
`;
// With Codex accounts: codex() starts Codex with the Codex account selected in the dashboard (CODEX_HOME)
const RC_CODEX = `# Starts "codex" with the Codex account selected in the dashboard (CODEX_HOME). An explicitly set CODEX_HOME wins.
function codex {
  if [ -z "\${CODEX_HOME:-}" ] && [ -s "$HOME/.tessera/active-codex" ]; then
    local _d; _d="$(head -n1 "$HOME/.tessera/active-codex")"
    if [ -n "$_d" ] && [ "$_d" != "$HOME/.codex" ] && [ -d "$_d" ]; then
      CODEX_HOME="$_d" command codex "$@"; return
    fi
  fi
  command codex "$@"
}
`;
const rcBlock = (withCodex) => (withCodex ? RC_BLOCK.replace(`${RC_END}\n`, RC_CODEX + `${RC_END}\n`) : RC_BLOCK);
function rcFiles() {
  const cands = ['.zshrc', '.bashrc'].map((f) => path.join(HOME, f)).filter((f) => fs.existsSync(f));
  if (cands.length) return cands;
  return [path.join(HOME, process.platform === 'darwin' ? '.zshrc' : '.bashrc')];
}
// Current markers first, then the ones from before the rename (incl. the earlier German version)
const RC_MARKERS = [[RC_START, RC_END], ['# >>> agent-tiles: account switching >>>', '# <<< agent-tiles <<<'], ['# >>> agent-tiles: Konto-Wechsel >>>', '# <<< agent-tiles <<<']];
const hasOldRcBlock = (txt) => RC_MARKERS.slice(1).some(([start]) => txt.includes(start));
function stripBlock(txt) {
  for (const [start, end] of RC_MARKERS) {
    const i = txt.indexOf(start); if (i < 0) continue;
    const j = txt.indexOf(end, i); if (j < 0) continue;
    txt = (txt.slice(0, i) + txt.slice(j + end.length)).replace(/\n{3,}/g, '\n\n');
  }
  return txt;
}
const writeRcBlock = (f, txt, withCodex) => fs.writeFileSync(f, stripBlock(txt).replace(/\s*$/, '\n') + '\n' + rcBlock(withCodex));
function installShell(withCodex) {
  if (process.platform === 'win32') { say('  Shell function: not set up automatically on Windows – see README'); return []; }
  const files = rcFiles();
  for (const f of files) {
    const txt = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    for (const bin of withCodex ? ['claude', 'codex'] : ['claude']) {
      const alias = stripBlock(txt).split('\n').find((l) => new RegExp(`^\\s*alias\\s+${bin}=`).test(l));
      if (alias) say(`  ⚠ ${f} contains "${alias.trim()}". An alias takes precedence over the function – remove it, otherwise account switching won't work.`);
    }
    writeRcBlock(f, txt, withCodex);
    say(`  Shell function${withCodex ? 's "claude" and "codex"' : ' "claude"'} in ${f}`);
  }
  return files;
}
function removeShell(files) {
  for (const f of files || rcFiles()) {
    if (!fs.existsSync(f)) continue;
    const txt = fs.readFileSync(f, 'utf8'); const out = stripBlock(txt);
    if (out !== txt) { fs.writeFileSync(f, out); say(`  Shell function removed from ${f}`); }
  }
}

// Claude Code as an agent entry: every account dir (unchanged behavior, used by install / uninstall / status)
const claude = {
  configure(st) {
    addToRegistry(discoverDirs());
    if (process.env.CLAUDE_CONFIG_DIR) addToRegistry([process.env.CLAUDE_CONFIG_DIR]);
    for (const r of registry()) {
      let res; try { res = configureDir(r.dir, st); } catch (e) { res = { ok: false, msg: e.message }; }
      say(`  ${res.ok ? '✓' : '⚠'} ${r.label.padEnd(14)} ${r.dir} – ${res.msg}`);
    }
    if (!fs.existsSync(ACTIVE)) fs.writeFileSync(ACTIVE, DEFAULT_DIR + '\n');
  },
  unconfigure(st) {
    const dirs = new Set([...Object.keys(st.dirs || {}), ...registry().map((r) => path.resolve(r.dir))]);
    for (const d of dirs) say(`  ${d}: ${unconfigureDir(d, st)}`);
  },
  status() { // prints the account lines, returns whether any account is configured
    const active = fs.existsSync(ACTIVE) ? fs.readFileSync(ACTIVE, 'utf8').trim() : DEFAULT_DIR;
    let any = false;
    for (const r of registry()) {
      let s = {}; try { s = readSettings(r.dir); } catch { /* broken */ }
      const ok = s.env?.OTEL_EXPORTER_OTLP_ENDPOINT === ENV.OTEL_EXPORTER_OTLP_ENDPOINT; any = any || ok;
      say(`  ${sameDir(r.dir, active) ? '●' : ' '} ${r.label.padEnd(14)} ${r.dir}  ${ok ? 'configured' : 'not configured'}${isOurStatusLine(s.statusLine) ? ', limits' : ''}`);
    }
    return any;
  },
};

// ---------------------------------------------------------------- Other agents (opt-in)
// Each agent: { label, found(), configure(st) → { ok, msg, hint? }, unconfigure(st) → msg|null, status(st) → string }.
// What was added is recorded in st.agents[<name>], so uninstall removes exactly that.
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');
const backup = (f) => { const b = `${f}.bak-tessera-${stamp()}`; fs.copyFileSync(f, b); return b; };
function onPath(bin) {
  for (const d of (process.env.PATH || '').split(path.delimiter)) {
    const f = path.join(d || '.', bin);
    try { fs.accessSync(f, fs.constants.X_OK); if (fs.statSync(f).isFile()) return f; } catch { /* next */ }
  }
  return null;
}
const isDir = (d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } };
const readUtf8 = (f) => new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(f)); // throws on unreadable or binary content

// Codex: managed block at the end of $CODEX_HOME/config.toml (no TOML parser; foreign [otel] → skip unless --force).
const codexHome = () => process.env.CODEX_HOME || path.join(HOME, '.codex');
const CX_START = '# >>> tessera: Codex telemetry >>>';
const CX_END = '# <<< tessera: Codex telemetry <<<';
const CX_MARKERS = [[CX_START, CX_END], ['# >>> tessera (agent-tiles): Codex telemetry >>>', '# <<< tessera (agent-tiles): Codex telemetry <<<']]; // current, before the rename
const CX_OFF = '# [tessera-disabled] '; // prefix for foreign [otel] lines commented out with --force (restored on uninstall)
const codexBlock = () => `${CX_START}
# Sends Codex logs (including prompts, tool results and responses) to the local tessera dashboard.
# Remove with: node ~/.tessera/app/setup.js uninstall --codex
[otel]
exporter = { otlp-http = { endpoint = "http://127.0.0.1:${PORT}/v1/logs", protocol = "json" } }
log_user_prompt = true
log_agent_responses = true
${CX_END}
`;
function findCodexBlock(txt) { // → { i, end } of our block (current or old markers), end after its newline; null if none
  for (const [start, stop] of CX_MARKERS) {
    const i = txt.indexOf(start); if (i < 0) continue;
    const j = txt.indexOf(stop, i); if (j < 0) continue;
    let end = j + stop.length; if (txt[end] === '\n') end++;
    return { i, end, old: start !== CX_START };
  }
  return null;
}
function stripCodexBlock(txt, sep) { // → text without our block (and the separator we added before it)
  const b = findCodexBlock(txt); if (!b) return txt;
  const { i, end } = b;
  let start = i;
  if (sep != null) { if (txt.slice(0, i).endsWith(sep)) start = i - sep.length; } else if (txt.slice(0, i).endsWith('\n\n')) start = i - 1;
  return txt.slice(0, start) + txt.slice(end);
}
const OTEL_TABLE = /^\s*\[\[?\s*["']?otel["']?\s*[\].]/; // [otel], [otel.x], ["otel"], [[otel...]]
const OTEL_KEY = /^\s*["']?otel["']?\s*[.=]/;            // otel = {...} / otel.x = ...
function foreignOtel(txt) { return txt.split('\n').filter((l) => OTEL_TABLE.test(l) || OTEL_KEY.test(l)); }
function disableOtelTables(txt) { // comments out every [otel...] table (header up to the next table header)
  let inOtel = false;
  return txt.split('\n').map((l) => {
    if (/^\s*\[/.test(l)) inOtel = OTEL_TABLE.test(l);
    return inOtel && l.trim() ? CX_OFF + l : l;
  }).join('\n');
}
const enableOtelTables = (txt) => txt.split('\n').map((l) => (l.startsWith(CX_OFF) ? l.slice(CX_OFF.length) : l)).join('\n');
function codexValidate(content) { // asks the installed codex to load the config (no session, no network); null = ok or no codex
  const bin = onPath('codex'); if (!bin) return null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tessera-codex-check-'));
  try {
    fs.writeFileSync(path.join(tmp, 'config.toml'), content, { mode: 0o600 });
    execFileSync(bin, ['features', 'list'], { env: { ...process.env, CODEX_HOME: tmp }, stdio: 'pipe', timeout: 20000 });
    return null;
  } catch (e) {
    return ((e.stderr || '').toString().trim().split('\n').filter(Boolean).slice(0, 4).join(' / ') || e.message).replace(/\s+/g, ' ');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
const codex = {
  label: 'Codex',
  file: () => path.join(codexHome(), 'config.toml'),
  found: () => !!onPath('codex') || isDir(codexHome()),
  configured() { try { return readUtf8(this.file()).includes(codexBlock()); } catch { return false; } },
  configure(st) {
    const f = this.file(); const prev = st.agents.codex || {};
    let txt = '';
    if (fs.existsSync(f)) { try { txt = readUtf8(f); } catch (e) { return { ok: false, msg: `${f} cannot be read as text (${e.message}) – left unchanged` }; } }
    const base = stripCodexBlock(txt, prev.sep);
    if (fs.existsSync(f)) { const err = codexValidate(base); if (err) return { ok: false, msg: `${f} is not valid for codex (${err}) – left unchanged` }; }
    const foreign = foreignOtel(base);
    let body = base; let disabled = !!prev.disabled;
    if (foreign.length) {
      const setting = foreign[0].trim();
      if (!FORCE) return { ok: false, msg: `skipped – ${f} already configures telemetry (${setting}). Use --force to replace it.` };
      if (foreign.some((l) => OTEL_KEY.test(l))) return { ok: false, msg: `skipped – ${f} sets "${setting}" outside an [otel] table, which setup cannot disable safely, even with --force. Remove it by hand and run install --codex again.` };
      body = disableOtelTables(base); disabled = true;
    }
    const sep = !body ? '' : body.endsWith('\n') ? '\n' : '\n\n';
    const out = body + sep + codexBlock();
    const err = codexValidate(out); if (err) return { ok: false, msg: `codex rejects the new config (${err}) – ${f} left unchanged` };
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const bak = fs.existsSync(f) ? backup(f) : null;
    fs.writeFileSync(f, out);
    st.agents.codex = { file: f, sep, disabled, created: prev.created ?? !bak, backup: bak || prev.backup || null };
    return { ok: true, msg: `[otel] block written to ${f}` + (body !== base ? ` (your own [otel] settings were commented out with "${CX_OFF.trim()}"; uninstall restores them)` : ''),
             hint: 'Codex reads config.toml only at startup: restart running Codex sessions (codex resume --last).' };
  },
  unconfigure(st) {
    const info = st.agents.codex || {}; const f = info.file || this.file();
    if (!fs.existsSync(f)) return st.agents.codex ? `${f} no longer exists` : null;
    let txt; try { txt = readUtf8(f); } catch (e) { return `${f} cannot be read (${e.message}) – left unchanged`; }
    let out = stripCodexBlock(txt, info.sep);
    if (info.disabled) out = enableOtelTables(out);
    if (out === txt) return st.agents.codex ? `nothing to remove in ${f}` : null;
    if (!out && info.created) { fs.rmSync(f); return `${f} removed (setup had created it)`; }
    backup(f); fs.writeFileSync(f, out);
    return `[otel] block removed from ${f}` + (info.disabled ? ', your own [otel] settings re-enabled' : '');
  },
  status() { return !this.found() ? null : this.configured() ? `configured for tessera (${this.file()})` : 'installed, not configured (node setup.js install --codex)'; },
};

// opencode: telemetry is switched on by OTEL_EXPORTER_OTLP_ENDPOINT in the environment of its background service.
// The documented place for that is the "env" map of the service config (what `opencode service set env` writes).
// The regular opencode.json/.jsonc is not touched.
const opencodeDir = () => process.env.OPENCODE_CONFIG_DIR || path.join(process.env.XDG_CONFIG_HOME || path.join(HOME, '.config'), 'opencode');
const OC_KEY = 'OTEL_EXPORTER_OTLP_ENDPOINT';
const opencode = {
  label: 'opencode',
  file: () => path.join(opencodeDir(), 'service.json'),
  found: () => !!onPath('opencode') || isDir(opencodeDir()),
  configured() { const o = readJson(this.file(), null); return o?.env?.[OC_KEY] === `http://127.0.0.1:${PORT}`; },
  configure(st) {
    const f = this.file(); const prev = st.agents.opencode; const ours = `http://127.0.0.1:${PORT}`;
    const existed = fs.existsSync(f);
    let raw = '', obj = {};
    if (existed) {
      try { raw = readUtf8(f); obj = raw.trim() ? JSON.parse(raw) : {}; } catch (e) { return { ok: false, msg: `${f} is not valid JSON (${e.message}) – left unchanged` }; }
      if (!obj || typeof obj !== 'object' || Array.isArray(obj) || (obj.env != null && (typeof obj.env !== 'object' || Array.isArray(obj.env)))) return { ok: false, msg: `${f} has an unexpected structure – left unchanged` };
    }
    const cur = obj.env?.[OC_KEY]; const hadEnv = obj.env != null;
    const wasOurs = prev && cur === prev.value;
    if (cur != null && cur !== ours && !wasOurs && !FORCE) return { ok: false, msg: `skipped – ${f} already sets ${OC_KEY}=${cur}. Use --force to replace it.` };
    const hint = 'opencode reads this when its background service starts: run  opencode service restart  (sessions started with --standalone need ' + OC_KEY + '=' + ours + ' in their own environment).';
    if (cur === ours && prev) { st.agents.opencode = { ...prev, value: ours }; return { ok: true, msg: `already configured (${f})`, hint }; }
    obj.env = { ...(obj.env || {}), [OC_KEY]: ours };
    const out = JSON.stringify(obj, null, 2) + '\n';
    const bak = existed ? backup(f) : null;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, out, { mode: 0o600 });
    // the very first state wins: it describes the file as it was before setup touched it
    st.agents.opencode = prev ? { ...prev, value: ours, written: out } : { file: f, existed, hadEnv, prevValue: cur ?? null, value: ours, backup: bak, written: out };
    return { ok: true, msg: `${OC_KEY} added to the service env in ${f}` + (cur != null && cur !== ours && !wasOurs ? ` (replaced ${cur}; uninstall restores it)` : ''), hint };
  },
  unconfigure(st) {
    const info = st.agents.opencode; const f = info?.file || this.file();
    if (!fs.existsSync(f)) return info ? `${f} no longer exists` : null;
    let raw; try { raw = readUtf8(f); } catch (e) { return `${f} cannot be read (${e.message}) – left unchanged`; }
    if (info && raw === info.written) { // untouched since we wrote it → restore the original bytes
      if (!info.existed) { fs.rmSync(f); return `${f} removed (setup had created it)`; }
      if (info.backup && fs.existsSync(info.backup)) { fs.copyFileSync(info.backup, f); return `${f} restored from ${info.backup}`; }
    }
    let obj; try { obj = JSON.parse(raw); } catch (e) { return `${f} is not valid JSON (${e.message}) – left unchanged`; }
    const ours = info?.value || `http://127.0.0.1:${PORT}`;
    if (obj?.env?.[OC_KEY] !== ours) return info ? `${OC_KEY} in ${f} was changed since install – left unchanged` : null;
    backup(f);
    if (info?.prevValue != null) obj.env[OC_KEY] = info.prevValue; else delete obj.env[OC_KEY];
    if (!Object.keys(obj.env).length && !info?.hadEnv) delete obj.env;
    fs.writeFileSync(f, JSON.stringify(obj, null, 2) + '\n');
    return `${OC_KEY} ${info?.prevValue != null ? 'restored' : 'removed'} in ${f}`;
  },
  status() { return !this.found() ? null : this.configured() ? `configured for tessera (${this.file()})` : 'installed, not configured (node setup.js install --opencode)'; },
};

// pi: nothing to write – tessera reads its session files. --pi only records that pi is enabled.
const piDir = () => process.env.PI_CODING_AGENT_DIR || path.join(HOME, '.pi', 'agent');
const piSessions = () => process.env.PI_CODING_AGENT_SESSION_DIR || path.join(piDir(), 'sessions');
const pi = {
  label: 'pi',
  found: () => !!onPath('pi') || isDir(piDir()),
  configure(st) {
    st.agents.pi = { enabled: true };
    return { ok: true, msg: `enabled – sessions are read from ${piSessions()}${isDir(piSessions()) ? '' : ' (does not exist yet)'}`, hint: 'pi needs no restart: new session entries appear within seconds.' };
  },
  unconfigure(st) { if (!st.agents.pi) return null; delete st.agents.pi; return 'disabled (nothing was written)'; },
  status(st) { return !this.found() ? null : st.agents.pi ? `enabled (reads ${piSessions()})` : 'installed, not enabled (node setup.js install --pi)'; },
};

// Antigravity: nothing to write – tessera reads its local session transcripts. --antigravity only records that it is enabled.
const expandHome = (p) => (p.startsWith('~') ? path.join(HOME, p.slice(1)) : p);
function antigravityDirs() {
  if (process.env.ANTIGRAVITY_DIRS) return process.env.ANTIGRAVITY_DIRS.split(path.delimiter).map((p) => p.trim()).filter(Boolean).map((p) => path.resolve(expandHome(p)));
  if (process.env.ANTIGRAVITY_HOME) return [path.resolve(expandHome(process.env.ANTIGRAVITY_HOME))];
  return [path.join(HOME, '.gemini', 'antigravity-cli'), path.join(HOME, '.gemini', 'antigravity')];
}
function antigravityBrains() {
  const dirs = antigravityDirs();
  const existing = dirs.filter(isDir);
  return (existing.length ? existing : dirs).map((d) => path.join(d, 'brain'));
}
const antigravity = {
  label: 'Antigravity',
  bin: 'agy',
  found: () => !!onPath('agy') || !!onPath('antigravity') || antigravityDirs().some(isDir),
  configure(st) {
    st.agents.antigravity = { enabled: true };
    const brains = antigravityBrains();
    const list = brains.map((b) => b + (isDir(b) ? '' : ' (does not exist yet)')).join(', ');
    return { ok: true, msg: `enabled – sessions are read from ${list}`, hint: 'Antigravity needs no restart: new session entries appear within seconds.' };
  },
  unconfigure(st) { if (!st.agents.antigravity) return null; delete st.agents.antigravity; return 'disabled (nothing was written)'; },
  status(st) { return !this.found() ? null : st.agents.antigravity ? `enabled (reads ${antigravityBrains().join(', ')})` : 'installed, not enabled (node setup.js install --antigravity)'; },
};
const AGENTS = { codex, opencode, pi, antigravity };

// Additional Codex accounts: the Codex block in another home. The same functions run with CODEX_HOME and the
// state record swapped; each extra home is recorded in st.codexHomes[dir], so uninstall removes exactly that.
function withCodexHome(st, dir, fn) {
  dir = path.resolve(dir);
  if (sameDir(dir, codexHome())) return fn(); // the main home: st.agents.codex as for install --codex
  const prevEnv = process.env.CODEX_HOME, prevRec = st.agents.codex;
  st.codexHomes = st.codexHomes || {};
  process.env.CODEX_HOME = dir;
  if (st.codexHomes[dir]) st.agents.codex = st.codexHomes[dir]; else delete st.agents.codex;
  try { return fn(); } finally {
    if (st.agents.codex) st.codexHomes[dir] = st.agents.codex; else delete st.codexHomes[dir];
    if (prevRec) st.agents.codex = prevRec; else delete st.agents.codex;
    if (prevEnv == null) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = prevEnv;
  }
}
function unconfigureCodexHomes(st) {
  for (const dir of Object.keys(st.codexHomes || {})) {
    const msg = withCodexHome(st, dir, () => { let m; try { m = codex.unconfigure(st); } catch (e) { m = e.message; } delete st.agents.codex; return m; });
    if (msg) say(`  Codex (${dir}): ${msg}`);
  }
  delete st.codexHomes;
}

function configureAgents(st) { // → restart hints
  const hints = [];
  for (const name of SELECTED) {
    const a = AGENTS[name];
    if (!a.found()) { say(`  ⚠ ${a.label.padEnd(11)} not found (no "${a.bin || name}" on PATH and no config dir) – skipped`); continue; }
    let res; try { res = a.configure(st); } catch (e) { res = { ok: false, msg: e.message }; }
    say(`  ${res.ok ? '✓' : '⚠'} ${a.label.padEnd(11)} ${res.msg}`);
    if (res.ok && res.hint) hints.push(`${a.label}: ${res.hint}`);
  }
  return hints;
}
function unconfigureAgents(st, names) {
  for (const name of names) {
    let msg; try { msg = AGENTS[name].unconfigure(st); } catch (e) { msg = e.message; }
    delete st.agents[name];
    if (msg) say(`  ${AGENTS[name].label}: ${msg}`);
  }
}
async function sessionsSeen() { // { agent: lastSeen } from the running dashboard, or null if it isn't running
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/api/state`, { signal: AbortSignal.timeout(1500) });
    if (!r.ok) return null;
    const out = {};
    for (const s of (await r.json()).sessions || []) { const a = s.agent || 'claude'; out[a] = Math.max(out[a] || 0, s.lastSeen || 0); }
    return out;
  } catch { return null; }
}
const ago = (ms) => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? 'just now' : m < 120 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };

// ---------------------------------------------------------------- Autostart per OS
const UNIT = 'tessera.service';
const plistPath = path.join(HOME, 'Library', 'LaunchAgents', LABEL + '.plist');
const unitPath = path.join(HOME, '.config', 'systemd', 'user', UNIT);
const winStartup = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'tessera.vbs');
// Autostart entries before the rename (removed by install and uninstall)
const OLD_UNIT = 'claude-agent-tiles.service';
const oldPlistPath = path.join(HOME, 'Library', 'LaunchAgents', OLD_LABEL + '.plist');
const oldUnitPath = path.join(HOME, '.config', 'systemd', 'user', OLD_UNIT);
const oldWinStartup = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'claude-agent-tiles.vbs');
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// Autostart file contents (pure, so tests can check them without touching launchctl or systemctl)
const plistText = (node, server) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${xml(node)}</string><string>${xml(server)}</string></array>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>${xml(process.env.PATH || '')}</string><key>PORT</key><string>${PORT}</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(LOG)}</string>
  <key>StandardErrorPath</key><string>${xml(LOG)}</string>
</dict></plist>
`;
const unitText = (node, server) => `[Unit]
Description=tessera dashboard for coding agents

[Service]
ExecStart="${node}" "${server}"
Environment="PATH=${process.env.PATH || ''}"
Environment=PORT=${PORT}
Restart=on-failure
StandardOutput=append:${LOG}
StandardError=append:${LOG}

[Install]
WantedBy=default.target
`;
const vbsText = (node, server) => `CreateObject("WScript.Shell").Run """${node}"" ""${server}""", 0, False\r\n`;

function installAutostart() {
  const node = process.execPath; const server = path.join(APP, 'server.js');
  if (process.platform === 'darwin') {
    fs.mkdirSync(path.dirname(plistPath), { recursive: true });
    fs.writeFileSync(plistPath, plistText(node, server));
    const uid = process.getuid();
    sh('launchctl', ['bootout', `gui/${uid}/${LABEL}`]);
    if (sh('launchctl', ['bootstrap', `gui/${uid}`, plistPath]) === null) sh('launchctl', ['load', '-w', plistPath]);
    say(`  Autostart: launchd (${plistPath})`);
    return true;
  }
  if (process.platform === 'linux' && sh('systemctl', ['--user', '--version']) !== null) {
    fs.mkdirSync(path.dirname(unitPath), { recursive: true });
    fs.writeFileSync(unitPath, unitText(node, server));
    sh('systemctl', ['--user', 'daemon-reload']);
    if (sh('systemctl', ['--user', 'enable', '--now', UNIT]) !== null) {
      sh('systemctl', ['--user', 'restart', UNIT]);
      say(`  Autostart: systemd --user (${unitPath})`);
      return true;
    }
    fs.rmSync(unitPath, { force: true }); sh('systemctl', ['--user', 'daemon-reload']);
    say(`  systemd --user not usable – no autostart. After a reboot start it yourself: node ${server}`);
    return false;
  }
  if (process.platform === 'linux') say(`  No systemd found – no autostart. After a reboot start it yourself: node ${server}`);
  if (process.platform === 'win32' && process.env.APPDATA) {
    fs.writeFileSync(winStartup, vbsText(node, server));
    say(`  Autostart: Startup folder (${winStartup})`);
  }
  return false;
}
function removeAutostartEntry(label, plist, unitName, unit, vbs) {
  if (process.platform === 'darwin' && fs.existsSync(plist)) {
    sh('launchctl', ['bootout', `gui/${process.getuid()}/${label}`]) ?? sh('launchctl', ['unload', '-w', plist]);
    fs.rmSync(plist, { force: true }); say(`  launchd entry ${label} removed`);
  }
  if (process.platform === 'linux' && fs.existsSync(unit)) {
    sh('systemctl', ['--user', 'disable', '--now', unitName]);
    fs.rmSync(unit, { force: true }); sh('systemctl', ['--user', 'daemon-reload']); say(`  systemd service ${unitName} removed`);
  }
  if (process.platform === 'win32' && fs.existsSync(vbs)) { fs.rmSync(vbs, { force: true }); say(`  Startup entry ${path.basename(vbs)} removed`); }
}
const removeOldAutostart = () => removeAutostartEntry(OLD_LABEL, oldPlistPath, OLD_UNIT, oldUnitPath, oldWinStartup);
function removeAutostart() {
  removeAutostartEntry(LABEL, plistPath, UNIT, unitPath, winStartup);
  removeOldAutostart();
}
function startDetached() {
  fs.mkdirSync(BASE, { recursive: true });
  const out = fs.openSync(LOG, 'a');
  const p = spawn(process.execPath, [path.join(APP, 'server.js')], { detached: true, stdio: ['ignore', out, out], windowsHide: true, env: { ...process.env, PORT } });
  p.unref();
  fs.writeFileSync(path.join(BASE, 'server.pid'), String(p.pid));
}
function stopDetached() {
  const f = path.join(BASE, 'server.pid');
  if (!fs.existsSync(f)) return;
  try { process.kill(Number(fs.readFileSync(f, 'utf8'))); } catch { /* not running */ }
  fs.rmSync(f, { force: true });
}
async function healthy() {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/health`, { signal: AbortSignal.timeout(1500) }); return r.ok; } catch { return false; }
}

// ---------------------------------------------------------------- Move from ~/.claude-agent-tiles to ~/.tessera
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function listTree(d, rel = '') { // relative paths of all files below d (for verifying a copy)
  const out = [];
  for (const e of fs.readdirSync(path.join(d, rel), { withFileTypes: true })) {
    const r = path.join(rel, e.name);
    if (e.isDirectory()) out.push(...listTree(d, r)); else out.push(r);
  }
  return out.sort();
}
function moveDir(from, to) { // rename; across file systems (or on Windows with open files) copy, verify, then remove
  try { fs.renameSync(from, to); return; } catch { /* fall back to copying */ }
  try {
    fs.cpSync(from, to, { recursive: true, preserveTimestamps: true });
    const a = listTree(from), b = listTree(to);
    if (a.length !== b.length || a.some((f, i) => f !== b[i])) throw new Error('copy is incomplete');
  } catch (e) {
    fs.rmSync(to, { recursive: true, force: true });
    throw new Error(`could not move ${from} to ${to} (${e.message}) – nothing was changed`);
  }
  fs.rmSync(from, { recursive: true, force: true });
}
// Idempotent: moves the data dir once, and on every run replaces whatever still uses the old names
// (autostart entry, status lines, shell block, Codex block).
async function migrateDataDir() {
  const both = lexists(NEW_BASE) && lexists(OLD_BASE) && !isLink(OLD_BASE);
  if (both) say(`⚠ Both ${OLD_BASE} and ${NEW_BASE} exist. Nothing is moved; tessera uses ${NEW_BASE}. Remove the old dir by hand once you no longer need it.`);
  if (notMigrated()) {
    say(`0. Move ${OLD_BASE} to ${NEW_BASE}`);
    removeOldAutostart(); stopDetached();
    for (let i = 0; i < 12 && (await healthy()); i++) await sleep(250); // let the old server save its limits first
    moveDir(OLD_BASE, NEW_BASE);
    setBase(NEW_BASE);
    try {
      fs.symlinkSync(NEW_BASE, OLD_BASE, process.platform === 'win32' ? 'junction' : 'dir');
      say(`  ${OLD_BASE} now links to ${NEW_BASE}, so running sessions and open shells keep working`);
    } catch (e) { say(`  ⚠ Could not create the link ${OLD_BASE} (${e.message}). Restart running Claude sessions and open a new terminal.`); }
  } else removeOldAutostart();
  const st = loadState();
  // Status lines that still call the old path
  const dirs = new Set([...Object.keys(st.dirs || {}), ...registry().map((r) => path.resolve(r.dir))]);
  for (const d of dirs) {
    let settings; try { settings = readSettings(d); } catch { continue; }
    const sl = settings.statusLine;
    if (!isOurStatusLine(sl) || !sl.command.includes(OLD_BASE)) continue;
    settings.statusLine = { ...sl, command: sl.command.split(OLD_BASE).join(NEW_BASE) };
    writeSettings(d, settings);
    say(`  Status line in ${d} points to ${NEW_BASE}`);
  }
  // Shell block with the old markers or path
  for (const f of new Set([...(st.rcFiles || []), ...rcFiles()])) {
    if (!fs.existsSync(f)) continue;
    const txt = fs.readFileSync(f, 'utf8');
    if (hasOldRcBlock(txt)) { writeRcBlock(f, txt, !!st.codexShell); say(`  Shell function in ${f} updated`); }
  }
  // Codex block with the old markers
  const cf = st.agents?.codex?.file || codex.file();
  if (fs.existsSync(cf)) {
    let txt; try { txt = readUtf8(cf); } catch { txt = null; }
    const b = txt && findCodexBlock(txt);
    if (b && b.old) { backup(cf); fs.writeFileSync(cf, txt.slice(0, b.i) + codexBlock() + txt.slice(b.end)); say(`  Codex block in ${cf} updated`); }
  }
}

// ---------------------------------------------------------------- Commands
async function install() {
  if (Number(process.versions.node.split('.')[0]) < 18) die(`Node ${process.versions.node} is too old – version 18 or newer is required.`);
  const shellVars = Object.keys(process.env).filter((k) => k.startsWith('OTEL_EXPORTER_OTLP') || k === 'CLAUDE_CODE_ENABLE_TELEMETRY');
  if (shellVars.length) say(`⚠ Your shell sets: ${shellVars.join(', ')} – these may override the values in settings.json.`);
  const managed = ['/Library/Application Support/ClaudeCode/managed-settings.json', '/etc/claude-code/managed-settings.json', 'C:\\Program Files\\ClaudeCode\\managed-settings.json'].find((p) => fs.existsSync(p));
  if (managed) say(`⚠ Managed settings exist (${managed}). If they configure telemetry, they take precedence.`);
  await migrateDataDir();
  const st = loadState();

  say('1. Dashboard to ' + APP);
  fs.mkdirSync(path.join(APP, 'public'), { recursive: true });
  // Compare real paths: setup may run from the old app dir, which after the move is reached through the link
  const same = (a, b) => { try { return fs.realpathSync(a) === fs.realpathSync(b); } catch { return sameDir(a, b); } };
  for (const f of ['server.js', 'statusline.js', 'setup.js', 'public/index.html', 'public/office.js']) {
    const src = path.join(__dirname, f), dst = path.join(APP, f);
    if (!same(src, dst)) fs.copyFileSync(src, dst);
  }
  for (const d of ['adapters', 'lib']) { // source adapters and their helpers (whole folders, replaced on every install)
    const src = path.join(__dirname, d), dst = path.join(APP, d);
    if (same(src, dst)) continue;
    fs.rmSync(dst, { recursive: true, force: true });
    if (fs.existsSync(src)) fs.cpSync(src, dst, { recursive: true });
  }

  say('2. Configure accounts (config dirs)');
  claude.configure(st);

  let n = 3; const hints = [];
  if (SELECTED.length) { say(`${n++}. Other agents`); hints.push(...configureAgents(st)); }

  say(`${n++}. Account switching`);
  if (SELECTED.includes('codex')) st.codexShell = true; // codex() for switching Codex accounts, kept on later installs
  if (!NO_SHELL) st.rcFiles = installShell(!!st.codexShell);

  saveState(st);

  say(`${n++}. Start dashboard`);
  if (await healthy()) { stopDetached(); await new Promise((r) => setTimeout(r, 500)); }
  let managedSvc = false;
  if (AUTOSTART) managedSvc = installAutostart();
  if (!managedSvc && !(await healthy())) startDetached();
  for (let i = 0; i < 20 && !(await healthy()); i++) await new Promise((r) => setTimeout(r, 250));
  if (!(await healthy())) say(`⚠ Dashboard does not respond. Log: ${LOG}`);

  say(`
✓ Done. Dashboard: http://localhost:${PORT}

  • Quit running Claude Code sessions once and continue them with  claude -c
    (settings are only read at startup).
  • Open a new terminal (or  source ~/.zshrc ) so account switching takes effect.
  • Add more accounts in the dashboard (account menu, top right).
${hints.map((h) => `  • ${h}\n`).join('')}  • Codex, opencode, pi and Antigravity are optional: node setup.js install --codex | --opencode | --pi | --antigravity | --all-agents
`);
}

async function uninstall() {
  const st = loadState();
  if (SELECTED.length) { // only the selected agents; dashboard and Claude Code stay
    say('Remove the dashboard configuration of: ' + SELECTED.map((a) => AGENTS[a].label).join(', '));
    unconfigureAgents(st, SELECTED);
    if (SELECTED.includes('codex')) unconfigureCodexHomes(st);
    saveState(st);
    say('\n✓ Done. Restart running sessions of these agents so they stop sending data.');
    return;
  }
  say('1. Stop autostart and dashboard');
  removeAutostart(); stopDetached();
  say('2. Restore account dirs');
  claude.unconfigure(st);
  say('3. Remove shell function');
  removeShell(st.rcFiles);
  const others = OTHER_AGENTS.filter((a) => st.agents[a] || (a === 'codex' && codex.configured()) || (a === 'opencode' && opencode.configured()));
  if (others.length || st.codexHomes) { say('4. Other agents'); unconfigureAgents(st, others); unconfigureCodexHomes(st); }
  fs.rmSync(APP, { recursive: true, force: true });
  for (const f of [STATE, ACCOUNTS, ACTIVE, ACTIVE_CODEX]) fs.rmSync(f, { force: true });
  if (isLink(OLD_BASE)) { fs.rmSync(OLD_BASE, { force: true }); say(`  Link ${OLD_BASE} removed`); }
  say('\n✓ Removed. The account dirs themselves (with their logins) are kept. Open a new terminal so "claude" starts normally again.');
}

async function status() {
  const st = loadState();
  say(`Dashboard:   ${(await healthy()) ? 'running – http://localhost:' + PORT : 'not running'}`);
  say(`Data dir:    ${BASE}${BASE === OLD_BASE ? ' (old name – node setup.js install moves it to ' + NEW_BASE + ')' : isLink(OLD_BASE) ? ' (' + OLD_BASE + ' links here)' : ''}`);
  say(`Autostart:   ${fs.existsSync(plistPath) ? 'launchd' : fs.existsSync(unitPath) ? 'systemd --user' : fs.existsSync(winStartup) ? 'Windows Startup' : fs.existsSync(oldPlistPath) || fs.existsSync(oldUnitPath) || fs.existsSync(oldWinStartup) ? 'old entry (claude-agent-tiles) – run install again' : 'none'}`);
  say(`Shell:       ${(st.rcFiles || []).filter((f) => fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes(RC_START)).join(', ') || 'no function installed'}`);
  say('Accounts:');
  const claudeOk = claude.status();
  const cx = codexRegistry();
  if (cx.length) {
    const activeCx = fs.existsSync(ACTIVE_CODEX) ? fs.readFileSync(ACTIVE_CODEX, 'utf8').trim() : path.join(HOME, '.codex');
    say('Codex accounts:');
    for (const r of cx) {
      let ok = false; try { ok = readUtf8(path.join(r.dir, 'config.toml')).includes(codexBlock()); } catch { /* none */ }
      say(`  ${sameDir(r.dir, activeCx) ? '●' : ' '} ${String(r.label).padEnd(14)} ${r.dir}  ${ok ? 'configured' : 'not configured'}${r.identity?.email ? ' · ' + r.identity.email : ''}`);
    }
  }
  const seen = await sessionsSeen();
  const seenText = (a) => (!seen ? 'dashboard not running' : seen[a] ? `sessions seen, last ${ago(seen[a])}` : 'no sessions seen');
  say('Agents:');
  say(`  ${'Claude Code'.padEnd(12)} ${claudeOk ? 'configured for tessera (see Accounts)' : 'not configured'} · ${seenText('claude')}`);
  for (const [name, a] of Object.entries(AGENTS)) {
    const s = a.status(st);
    say(`  ${a.label.padEnd(12)} ${s ? `${s} · ${seenText(name)}` : `not found (no "${a.bin || name}" on PATH, no config dir)`}`);
  }
  say(`Log:         ${LOG}`);
}

function use() {
  const isCodex = args.includes('--codex');
  const q = positional[1]; if (!q) die('Usage: node setup.js use <name|dir> [--codex]');
  const reg = isCodex ? codexRegistry() : registry();
  const r = reg.find((x) => String(x.label).toLowerCase() === q.toLowerCase() || sameDir(x.dir, q.replace(/^~/, HOME)));
  if (!r) die(`${isCodex ? 'Codex account' : 'Account'} "${q}" not found. Known: ${reg.map((x) => x.label).join(', ') || 'none'}`);
  fs.mkdirSync(BASE, { recursive: true });
  fs.writeFileSync(isCodex ? ACTIVE_CODEX : ACTIVE, path.resolve(r.dir) + '\n');
  say(`✓ Active ${isCodex ? 'Codex account' : 'account'}: ${r.label} (${r.dir}) – applies to every newly started "${isCodex ? 'codex' : 'claude'}".`);
}

function configure() {
  const d = positional[1]; if (!d) die('Usage: node setup.js configure <dir> [--codex]');
  const st = loadState();
  if (args.includes('--codex')) { // a Codex home (Codex account), e.g. one added in the dashboard
    const dir = path.resolve(d.replace(/^~/, HOME));
    fs.mkdirSync(dir, { recursive: true });
    let res; try { res = withCodexHome(st, dir, () => codex.configure(st)); } catch (e) { res = { ok: false, msg: e.message }; }
    addCodexToRegistry(dir);
    saveState(st);
    say(`${res.ok ? '✓' : '⚠'} ${dir}: ${res.msg}`);
    if (res.ok && !st.codexShell) say('  Switching Codex accounts needs the codex shell function: node setup.js install --codex');
    if (!res.ok) process.exit(2);
    return;
  }
  addToRegistry([d]);
  const res = configureDir(d, st);
  saveState(st);
  say(`${res.ok ? '✓' : '⚠'} ${d}: ${res.msg}`);
  if (!res.ok) process.exit(2);
}

const cmds = { install, uninstall, status, use, configure };
// "print-autostart" (used by the tests): the autostart files install would write, as JSON, without writing them
cmds['print-autostart'] = () => {
  const node = process.execPath, server = path.join(APP, 'server.js');
  say(JSON.stringify({ label: LABEL, unit: UNIT, plistPath, unitPath, winStartup, plist: plistText(node, server), unitFile: unitText(node, server), vbs: vbsText(node, server) }));
};
Promise.resolve()
  .then(cmds[cmd] || (() => say('Usage: node setup.js install | uninstall | status | use <account> | configure <dir>\n        [--no-autostart] [--no-statusline] [--no-shell] [--force]\n        [--codex] [--opencode] [--pi] [--antigravity] [--all-agents]   (install and uninstall; other agents are opt-in)')))
  .catch((e) => die(e.stack || e.message));

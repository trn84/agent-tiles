#!/usr/bin/env node
// Setup for agent-tiles across all Claude Code accounts (one config dir per account).
//
//   node setup.js install            install the dashboard, configure every account dir found,
//                                    add the "claude" shell function for account switching, autostart
//   node setup.js uninstall          remove everything again
//   node setup.js status             show what is set up
//   node setup.js use <name|dir>     switch the active account (same as the button in the dashboard)
//   node setup.js configure <dir>    configure a single account dir (used by the dashboard)
//
// Options: --no-autostart, --no-statusline (no limit display), --no-shell (no shell function),
//          --force (overwrite existing third-party OTEL settings)
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync, spawn } = require('child_process');

const HOME = os.homedir();
const BASE = path.join(HOME, '.claude-agent-tiles');
const APP = path.join(BASE, 'app');
const STATE = path.join(BASE, 'installed.json');
const ACCOUNTS = path.join(BASE, 'accounts.json');
const ACTIVE = path.join(BASE, 'active');
const LOG = path.join(BASE, 'server.log');
const DEFAULT_DIR = path.join(HOME, '.claude');
const LABEL = 'dev.claude-agent-tiles';
const args = process.argv.slice(2);
const positional = args.filter((a) => !a.startsWith('--'));
const cmd = positional[0] || 'help';
const FORCE = args.includes('--force');
const AUTOSTART = !args.includes('--no-autostart');
const NO_STATUSLINE = args.includes('--no-statusline');
const NO_SHELL = args.includes('--no-shell');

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
const isOurStatusLine = (sl) => !!(sl && typeof sl.command === 'string' && sl.command.includes('statusline.js') && sl.command.includes('.claude-agent-tiles'));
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
function registry() { const r = readJson(ACCOUNTS, []); return Array.isArray(r) ? r : []; }
function addToRegistry(dirs) {
  const reg = registry();
  for (const d of dirs) if (!reg.some((r) => sameDir(r.dir, d))) reg.push({ dir: path.resolve(d), label: labelFor(d) });
  writeJson(ACCOUNTS, reg);
  return reg;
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
  if (fs.existsSync(f)) fs.copyFileSync(f, `${f}.bak-agent-tiles-${new Date().toISOString().replace(/[:.]/g, '-')}`);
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
const RC_START = '# >>> agent-tiles: account switching >>>';
const RC_END = '# <<< agent-tiles <<<';
const RC_BLOCK = `${RC_START}
# Starts "claude" with the account selected in the dashboard (CLAUDE_CONFIG_DIR).
# An explicitly set CLAUDE_CONFIG_DIR wins. Remove: node ~/.claude-agent-tiles/app/setup.js uninstall
function claude {
  local _bin=claude
  [ -x "$HOME/.claude/local/claude" ] && _bin="$HOME/.claude/local/claude"
  if [ -z "\${CLAUDE_CONFIG_DIR:-}" ] && [ -s "$HOME/.claude-agent-tiles/active" ]; then
    local _d; _d="$(head -n1 "$HOME/.claude-agent-tiles/active")"
    if [ -n "$_d" ] && [ "$_d" != "$HOME/.claude" ] && [ -d "$_d" ]; then
      CLAUDE_CONFIG_DIR="$_d" command "$_bin" "$@"; return
    fi
  fi
  command "$_bin" "$@"
}
${RC_END}
`;
function rcFiles() {
  const cands = ['.zshrc', '.bashrc'].map((f) => path.join(HOME, f)).filter((f) => fs.existsSync(f));
  if (cands.length) return cands;
  return [path.join(HOME, process.platform === 'darwin' ? '.zshrc' : '.bashrc')];
}
const RC_STARTS = [RC_START, '# >>> agent-tiles: Konto-Wechsel >>>']; // incl. marker of the earlier German version
function stripBlock(txt) {
  for (const start of RC_STARTS) {
    const i = txt.indexOf(start); if (i < 0) continue;
    const j = txt.indexOf(RC_END, i); if (j < 0) continue;
    txt = (txt.slice(0, i) + txt.slice(j + RC_END.length)).replace(/\n{3,}/g, '\n\n');
  }
  return txt;
}
function installShell() {
  if (process.platform === 'win32') { say('  Shell function: not set up automatically on Windows – see README'); return []; }
  const files = rcFiles();
  for (const f of files) {
    const txt = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : '';
    const alias = stripBlock(txt).split('\n').find((l) => /^\s*alias\s+claude=/.test(l));
    if (alias) say(`  ⚠ ${f} contains "${alias.trim()}". An alias takes precedence over the function – remove it, otherwise account switching won't work.`);
    fs.writeFileSync(f, stripBlock(txt).replace(/\s*$/, '\n') + '\n' + RC_BLOCK);
    say(`  Shell function "claude" in ${f}`);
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

// ---------------------------------------------------------------- Autostart per OS
const plistPath = path.join(HOME, 'Library', 'LaunchAgents', LABEL + '.plist');
const unitPath = path.join(HOME, '.config', 'systemd', 'user', 'claude-agent-tiles.service');
const winStartup = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'claude-agent-tiles.vbs');
const xml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function installAutostart() {
  const node = process.execPath; const server = path.join(APP, 'server.js');
  if (process.platform === 'darwin') {
    fs.mkdirSync(path.dirname(plistPath), { recursive: true });
    fs.writeFileSync(plistPath, `<?xml version="1.0" encoding="UTF-8"?>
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
`);
    const uid = process.getuid();
    sh('launchctl', ['bootout', `gui/${uid}/${LABEL}`]);
    if (sh('launchctl', ['bootstrap', `gui/${uid}`, plistPath]) === null) sh('launchctl', ['load', '-w', plistPath]);
    say(`  Autostart: launchd (${plistPath})`);
    return true;
  }
  if (process.platform === 'linux' && sh('systemctl', ['--user', '--version']) !== null) {
    fs.mkdirSync(path.dirname(unitPath), { recursive: true });
    fs.writeFileSync(unitPath, `[Unit]
Description=tessera dashboard for Claude Code (agent-tiles)

[Service]
ExecStart="${node}" "${server}"
Environment="PATH=${process.env.PATH || ''}"
Environment=PORT=${PORT}
Restart=on-failure
StandardOutput=append:${LOG}
StandardError=append:${LOG}

[Install]
WantedBy=default.target
`);
    sh('systemctl', ['--user', 'daemon-reload']);
    if (sh('systemctl', ['--user', 'enable', '--now', 'claude-agent-tiles.service']) !== null) {
      sh('systemctl', ['--user', 'restart', 'claude-agent-tiles.service']);
      say(`  Autostart: systemd --user (${unitPath})`);
      return true;
    }
    fs.rmSync(unitPath, { force: true }); sh('systemctl', ['--user', 'daemon-reload']);
    say(`  systemd --user not usable – no autostart. After a reboot start it yourself: node ${server}`);
    return false;
  }
  if (process.platform === 'linux') say(`  No systemd found – no autostart. After a reboot start it yourself: node ${server}`);
  if (process.platform === 'win32' && process.env.APPDATA) {
    fs.writeFileSync(winStartup, `CreateObject("WScript.Shell").Run """${node}"" ""${server}""", 0, False\r\n`);
    say(`  Autostart: Startup folder (${winStartup})`);
  }
  return false;
}
function removeAutostart() {
  if (process.platform === 'darwin' && fs.existsSync(plistPath)) {
    sh('launchctl', ['bootout', `gui/${process.getuid()}/${LABEL}`]) ?? sh('launchctl', ['unload', '-w', plistPath]);
    fs.rmSync(plistPath, { force: true }); say('  launchd entry removed');
  }
  if (process.platform === 'linux' && fs.existsSync(unitPath)) {
    sh('systemctl', ['--user', 'disable', '--now', 'claude-agent-tiles.service']);
    fs.rmSync(unitPath, { force: true }); sh('systemctl', ['--user', 'daemon-reload']); say('  systemd service removed');
  }
  if (process.platform === 'win32' && fs.existsSync(winStartup)) { fs.rmSync(winStartup, { force: true }); say('  Startup entry removed'); }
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

// ---------------------------------------------------------------- Commands
async function install() {
  if (Number(process.versions.node.split('.')[0]) < 18) die(`Node ${process.versions.node} is too old – version 18 or newer is required.`);
  const st = loadState();
  const shellVars = Object.keys(process.env).filter((k) => k.startsWith('OTEL_EXPORTER_OTLP') || k === 'CLAUDE_CODE_ENABLE_TELEMETRY');
  if (shellVars.length) say(`⚠ Your shell sets: ${shellVars.join(', ')} – these may override the values in settings.json.`);
  const managed = ['/Library/Application Support/ClaudeCode/managed-settings.json', '/etc/claude-code/managed-settings.json', 'C:\\Program Files\\ClaudeCode\\managed-settings.json'].find((p) => fs.existsSync(p));
  if (managed) say(`⚠ Managed settings exist (${managed}). If they configure telemetry, they take precedence.`);

  say('1. Dashboard to ' + APP);
  fs.mkdirSync(path.join(APP, 'public'), { recursive: true });
  for (const f of ['server.js', 'statusline.js', 'setup.js', 'public/index.html']) {
    const src = path.join(__dirname, f), dst = path.join(APP, f);
    if (!sameDir(src, dst)) fs.copyFileSync(src, dst);
  }

  say('2. Configure accounts (config dirs)');
  addToRegistry(discoverDirs());
  if (process.env.CLAUDE_CONFIG_DIR) addToRegistry([process.env.CLAUDE_CONFIG_DIR]);
  for (const r of registry()) {
    let res; try { res = configureDir(r.dir, st); } catch (e) { res = { ok: false, msg: e.message }; }
    say(`  ${res.ok ? '✓' : '⚠'} ${r.label.padEnd(14)} ${r.dir} – ${res.msg}`);
  }
  if (!fs.existsSync(ACTIVE)) fs.writeFileSync(ACTIVE, DEFAULT_DIR + '\n');

  say('3. Account switching');
  if (!NO_SHELL) st.rcFiles = installShell();

  saveState(st);

  say('4. Start dashboard');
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
`);
}

async function uninstall() {
  const st = loadState();
  say('1. Stop autostart and dashboard');
  removeAutostart(); stopDetached();
  say('2. Restore account dirs');
  const dirs = new Set([...Object.keys(st.dirs || {}), ...registry().map((r) => path.resolve(r.dir))]);
  for (const d of dirs) say(`  ${d}: ${unconfigureDir(d, st)}`);
  say('3. Remove shell function');
  removeShell(st.rcFiles);
  fs.rmSync(APP, { recursive: true, force: true });
  for (const f of [STATE, ACCOUNTS, ACTIVE]) fs.rmSync(f, { force: true });
  say('\n✓ Removed. The account dirs themselves (with their logins) are kept. Open a new terminal so "claude" starts normally again.');
}

async function status() {
  const st = loadState();
  say(`Dashboard:   ${(await healthy()) ? 'running – http://localhost:' + PORT : 'not running'}`);
  say(`Autostart:   ${fs.existsSync(plistPath) ? 'launchd' : fs.existsSync(unitPath) ? 'systemd --user' : fs.existsSync(winStartup) ? 'Windows Startup' : 'none'}`);
  say(`Shell:       ${(st.rcFiles || []).filter((f) => fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes(RC_START)).join(', ') || 'no function installed'}`);
  const active = fs.existsSync(ACTIVE) ? fs.readFileSync(ACTIVE, 'utf8').trim() : DEFAULT_DIR;
  say('Accounts:');
  for (const r of registry()) {
    let s = {}; try { s = readSettings(r.dir); } catch { /* broken */ }
    const ok = s.env?.OTEL_EXPORTER_OTLP_ENDPOINT === ENV.OTEL_EXPORTER_OTLP_ENDPOINT;
    say(`  ${sameDir(r.dir, active) ? '●' : ' '} ${r.label.padEnd(14)} ${r.dir}  ${ok ? 'configured' : 'not configured'}${isOurStatusLine(s.statusLine) ? ', limits' : ''}`);
  }
  say(`Log:         ${LOG}`);
}

function use() {
  const q = positional[1]; if (!q) die('Usage: node setup.js use <name|dir>');
  const r = registry().find((x) => x.label.toLowerCase() === q.toLowerCase() || sameDir(x.dir, q.replace(/^~/, HOME)));
  if (!r) die(`Account "${q}" not found. Known: ${registry().map((x) => x.label).join(', ')}`);
  fs.mkdirSync(BASE, { recursive: true });
  fs.writeFileSync(ACTIVE, path.resolve(r.dir) + '\n');
  say(`✓ Active account: ${r.label} (${r.dir}) – applies to every newly started "claude".`);
}

function configure() {
  const d = positional[1]; if (!d) die('Usage: node setup.js configure <dir>');
  const st = loadState();
  addToRegistry([d]);
  const res = configureDir(d, st);
  saveState(st);
  say(`${res.ok ? '✓' : '⚠'} ${d}: ${res.msg}`);
  if (!res.ok) process.exit(2);
}

const cmds = { install, uninstall, status, use, configure };
Promise.resolve()
  .then(cmds[cmd] || (() => say('Usage: node setup.js install | uninstall | status | use <account> | configure <dir>\n        [--no-autostart] [--no-statusline] [--no-shell] [--force]')))
  .catch((e) => die(e.stack || e.message));

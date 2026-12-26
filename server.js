#!/usr/bin/env node
// tessera (formerly agent-tiles) – local live dashboard for coding agents: sessions, subagents and workflows.
// Receives OpenTelemetry (OTLP/HTTP, JSON) directly from Claude Code and shows every agent as a tile:
// prompt, tool calls, terminal output, response text – grouped by project (git repo) and session.
// No dependencies, Node >= 18 only.

'use strict';
const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const zlib = require('zlib');
const { execFile } = require('child_process');

const PORT = parseInt(process.env.PORT || '4318', 10);
const HOST = process.env.HOST || '127.0.0.1';
const HOME = os.homedir();
const DEFAULT_DIR = path.join(HOME, '.claude');               // default config dir (no CLAUDE_CONFIG_DIR)
// Data dir ~/.tessera; an install from before the rename that setup has not moved yet still uses ~/.claude-agent-tiles
const BASE = (() => {
  const nu = path.join(HOME, '.tessera'), old = path.join(HOME, '.claude-agent-tiles');
  return !fs.existsSync(nu) && fs.existsSync(old) ? old : nu;
})();
const ACCOUNTS_FILE = path.join(BASE, 'accounts.json');
const ACTIVE_FILE = path.join(BASE, 'active');
const ACTIVE_CODEX_FILE = path.join(BASE, 'active-codex'); // active Codex account (CODEX_HOME), read by the codex() shell function
const DEFAULT_CODEX_DIR = path.join(HOME, '.codex');
const LIMITS_FILE = path.join(BASE, 'limits.json'); // last known usage limits per account, survives restarts
const BODIES_DIR = path.resolve(process.env.BODIES_DIR || path.join(BASE, 'bodies'));
const KEEP_BODIES = process.env.KEEP_BODIES === '1';
const CLAUDE_BIN = process.env.CLAUDE_BIN || 'claude';
const POLL_SESSIONS = process.env.POLL_SESSIONS !== '0';   // "claude agents --json" for live status
// Extra origins allowed to make mutating API calls (comma-separated, e.g. https://pc.example.ts.net)
const allowedOrigins = new Set((process.env.ALLOWED_ORIGINS || '').split(',').map(o => o.trim().replace(/\/+$/, '')).filter(Boolean));
const MAX_FEED = 300;            // entries kept per agent
const MAX_OUTPUT = 16 * 1024;    // stored output per tool call
const TILE_FEED = 80;            // default entries per tile in the live stream (client may ask for 10..MAX_FEED)
const TILE_OUTPUT = 1600;        // output chars per entry in the live stream
const MAX_AGENTS = 2000;
const FORGET_AFTER_MS = 12 * 3600 * 1000; // forget quiet sessions after 12 h

// ---------------------------------------------------------------- State
const sessions = new Map(); // sessionId -> session
const runs = new Map();     // runKey -> run
const agents = new Map();   // agentKey -> agent
const byAgentId = new Map();// agent_id -> agentKey (for spans without session.id)
const removedSessions = new Map(); // sessionId -> time removed by the user; polling/status line don't bring it back, telemetry does
const dirty = new Set();
let dirtyMeta = false;
const stats = { logs: 0, spans: 0, lastIngest: 0, protobufWarned: false, poll: 'off', adapters: {} };
const adapterStats = (name) => stats.adapters[name] || (stats.adapters[name] = { seen: 0, skipped: 0 });

const now = () => Date.now();
const STARTED_AT = now();

function attrsToObj(list) {
  const o = {};
  if (!Array.isArray(list)) return o;
  for (const a of list) o[a.key] = anyValue(a.value);
  return o;
}
function anyValue(v) {
  if (!v || typeof v !== 'object') return v;
  if ('stringValue' in v) return v.stringValue;
  if ('intValue' in v) return Number(v.intValue);
  if ('doubleValue' in v) return v.doubleValue;
  if ('boolValue' in v) return v.boolValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(anyValue);
  if ('kvlistValue' in v) return attrsToObj(v.kvlistValue.values);
  if ('bytesValue' in v) return v.bytesValue;
  return undefined;
}
const nanoToMs = (n) => { try { return n ? Number(BigInt(String(n)) / 1000000n) : 0; } catch { return 0; } };

// ---------------------------------------------------------------- Sessions & projects
function getSession(id, ts, agent = 'claude') {
  if (!id) id = 'unknown';
  let s = sessions.get(id);
  if (!s) {
    s = { id, agent, cwd: null, gitRoot: null, branch: null, projectKey: null, projectName: null,
          firstSeen: ts, lastSeen: ts, telemetry: false, live: null, liveAt: 0, lastResolve: 0, firstPrompt: null,
          name: null, email: null, model: null, ctxPct: null, accountDir: null };
    sessions.set(id, s);
    dirtyMeta = true;
  }
  if (ts > s.lastSeen) s.lastSeen = ts;
  if (!s.cwd && s.agent === 'claude') resolveSession(s);
  return s;
}

function setCwd(s, cwd, branch) {
  if (!cwd || s.cwd === cwd) { if (branch && !s.branch) { s.branch = branch; dirtyMeta = true; } return; }
  s.cwd = cwd;
  s.gitRoot = findGitRoot(cwd);
  const root = s.gitRoot || cwd;
  s.projectKey = root;
  s.projectName = path.basename(root) || root;
  s.branch = readBranch(s.gitRoot) || branch || s.branch;
  dirtyMeta = true;
}

function findGitRoot(dir) {
  try {
    let d = path.resolve(dir);
    for (let i = 0; i < 40; i++) {
      if (fs.existsSync(path.join(d, '.git'))) return d;
      const up = path.dirname(d);
      if (up === d) return null;
      d = up;
    }
  } catch { /* unreachable */ }
  return null;
}
function readBranch(root) {
  if (!root) return null;
  try {
    const head = fs.readFileSync(path.join(root, '.git', 'HEAD'), 'utf8').trim();
    const m = head.match(/^ref: refs\/heads\/(.+)$/);
    return m ? m[1] : head.slice(0, 8);
  } catch { return null; }
}

// ---------------------------------------------------------------- Accounts (one config dir per account)
// Registry: ~/.tessera/accounts.json  [{ dir, label }] for Claude Code, [{ agent: 'codex', dir, label, identity }] for Codex.
// Active account: ~/.tessera/active (a path) – the shell function claude() reads it on start; ~/.tessera/active-codex for codex().
// Claude and Codex accounts share the registry file but live in separate maps, so every Claude code path stays Claude-only.
const accounts = new Map(); // dir -> { dir, label, auth, limits, configured, lastUsed }  (Claude Code)
const codexAccounts = new Map(); // dir -> { agent: 'codex', dir, label, auth: { email, accountId, plan }, limits, configured, exists, lastUsed }
const sameDir = (a, b) => path.resolve(a) === path.resolve(b);
function envFor(dir) {
  const e = { ...process.env };
  if (sameDir(dir, DEFAULT_DIR)) delete e.CLAUDE_CONFIG_DIR; else e.CLAUDE_CONFIG_DIR = dir;
  return e;
}
function readJson(f, d) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } }
function writeJsonAtomic(f, obj) { fs.mkdirSync(path.dirname(f), { recursive: true }); const tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(obj, null, 2)); fs.renameSync(tmp, f); }
function labelFor(dir) {
  if (sameDir(dir, DEFAULT_DIR)) return 'Default';
  const b = path.basename(dir).replace(/^\.?claude[-_.]?/i, '');
  return b || path.basename(dir);
}
function discoverDirs() {
  const out = [DEFAULT_DIR];
  try {
    for (const name of fs.readdirSync(HOME)) {
      if (!/^\.claude[-_.]/i.test(name) || /agent-tiles/.test(name)) continue; // ~/.claude-agent-tiles: tessera's old data dir (or its link)
      const d = path.join(HOME, name);
      try {
        if (!fs.statSync(d).isDirectory()) continue;
        if (['settings.json', '.claude.json', 'projects', '.credentials.json'].some((x) => fs.existsSync(path.join(d, x)))) out.push(d);
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return out;
}
// Codex homes: ~/.codex and ~/.codex-* that look like a Codex home. CODEX_HOME of the server process is not
// registered (the demo server points it into a temp dir); the adapter still reads it, without an account.
const isCodexHome = (d) => { try { return fs.statSync(d).isDirectory() && ['config.toml', 'auth.json', 'sessions'].some((x) => fs.existsSync(path.join(d, x))); } catch { return false; } };
function discoverCodexDirs() {
  const out = [];
  const add = (d) => { if (d && isCodexHome(d) && !out.some((x) => sameDir(x, d))) out.push(path.resolve(d)); };
  add(DEFAULT_CODEX_DIR);
  try { for (const name of fs.readdirSync(HOME)) if (/^\.codex[-_.]/i.test(name)) add(path.join(HOME, name)); } catch { /* ignore */ }
  return out;
}
function codexLabelFor(dir) {
  if (sameDir(dir, DEFAULT_CODEX_DIR)) return 'Codex';
  return path.basename(dir).replace(/^\.?codex[-_.]?/i, '') || path.basename(dir);
}
function isCodexConfigured(dir) {
  try { const t = fs.readFileSync(path.join(dir, 'config.toml'), 'utf8'); return /# >>> tessera(?: \(agent-tiles\))?: Codex telemetry >>>/.test(t) && t.includes(`127.0.0.1:${PORT}/v1/logs`); } catch { return false; }
}
const isCodexEntry = (r) => r && r.agent === 'codex';
function isConfigured(dir) {
  const st = readJson(path.join(dir, 'settings.json'), {});
  return st?.env?.OTEL_EXPORTER_OTLP_ENDPOINT === `http://127.0.0.1:${PORT}`;
}
function hasOurStatusLine(dir) {
  const sl = readJson(path.join(dir, 'settings.json'), {})?.statusLine;
  return !!(sl && typeof sl.command === 'string' && sl.command.includes('statusline.js') && /\.(tessera|claude-agent-tiles)[\\/]/.test(sl.command));
}
// Limits only arrive via the status line (terminal sessions), so keep the last known values on disk.
const savedLimits = (() => { const o = readJson(LIMITS_FILE, {}); return o && typeof o === 'object' && !Array.isArray(o) ? o : {}; })();
let limitsTimer = null;
function saveLimits() {
  if (limitsTimer) { clearTimeout(limitsTimer); limitsTimer = null; }
  const out = {};
  for (const a of accounts.values()) if (a.limits) out[a.dir] = a.limits;
  for (const a of codexAccounts.values()) if (a.limits) out['codex:' + a.dir] = a.limits; // Claude keys stay plain paths
  try { writeJsonAtomic(LIMITS_FILE, out); } catch { /* read-only */ }
}
function scheduleSaveLimits() { if (!limitsTimer) limitsTimer = setTimeout(saveLimits, 5000); }
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { if (limitsTimer) saveLimits(); process.exit(0); });
function loadAccounts() {
  let reg = readJson(ACCOUNTS_FILE, []);
  if (!Array.isArray(reg)) reg = [];
  let changed = false;
  for (const d of discoverDirs()) if (!reg.some((r) => !isCodexEntry(r) && sameDir(r.dir, d))) { reg.push({ dir: d, label: labelFor(d) }); changed = true; }
  for (const d of discoverCodexDirs()) if (!reg.some((r) => isCodexEntry(r) && sameDir(r.dir, d))) { reg.push({ agent: 'codex', dir: d, label: codexLabelFor(d) }); changed = true; }
  if (changed) { try { writeJsonAtomic(ACCOUNTS_FILE, reg); } catch { /* read-only */ } }
  const seen = new Set(), seenCodex = new Set();
  for (const r of reg.filter(isCodexEntry)) {
    const dir = path.resolve(r.dir); seenCodex.add(dir);
    const a = codexAccounts.get(dir) || { agent: 'codex', dir, auth: r.identity && typeof r.identity === 'object' ? { ...r.identity } : null, limits: savedLimits['codex:' + dir] || null, lastUsed: 0 };
    a.label = r.label || codexLabelFor(dir);
    a.configured = isCodexConfigured(dir); a.exists = fs.existsSync(dir);
    codexAccounts.set(dir, a);
  }
  for (const d of [...codexAccounts.keys()]) if (!seenCodex.has(d)) codexAccounts.delete(d);
  for (const r of reg) {
    if (isCodexEntry(r)) continue;
    const dir = path.resolve(r.dir); seen.add(dir);
    const a = accounts.get(dir) || { dir, auth: null, limits: savedLimits[dir] || null, lastUsed: 0 };
    a.label = r.label || labelFor(dir);
    a.configured = isConfigured(dir); a.statusLine = hasOurStatusLine(dir);
    a.exists = fs.existsSync(dir);
    accounts.set(dir, a);
  }
  for (const d of [...accounts.keys()]) if (!seen.has(d)) accounts.delete(d);
  dirtyMeta = true;
}
function saveRegistry() {
  writeJsonAtomic(ACCOUNTS_FILE, [...accounts.values()].map((a) => ({ dir: a.dir, label: a.label }))
    .concat([...codexAccounts.values()].map((a) => ({ agent: 'codex', dir: a.dir, label: a.label, ...(a.auth ? { identity: a.auth } : {}) }))));
}
function activeCodexDir() {
  try { const d = fs.readFileSync(ACTIVE_CODEX_FILE, 'utf8').trim(); if (d) return path.resolve(d); } catch { /* none */ }
  return DEFAULT_CODEX_DIR;
}
const codexAccountFor = (dir) => (dir ? codexAccounts.get(path.resolve(dir)) || null : null);
const accountOf = (agent, dir) => (agent === 'codex' ? codexAccountFor(dir) : accountFor(dir));
// Identity of a Codex account, from telemetry (user.email, user.account_id) and limit data (plan_type). Kept in the registry.
function setCodexIdentity(a, f) {
  if (!a || !f) return;
  const next = { ...(a.auth || {}) };
  for (const k of ['email', 'accountId', 'plan']) if (f[k]) next[k] = String(f[k]);
  if (JSON.stringify(next) === JSON.stringify(a.auth || {})) return;
  a.auth = next; dirtyMeta = true;
  try { saveRegistry(); } catch { /* read-only */ }
}
function activeDir() {
  try { const d = fs.readFileSync(ACTIVE_FILE, 'utf8').trim(); if (d) return path.resolve(d); } catch { /* none */ }
  return DEFAULT_DIR;
}
function accountFor(dir) { return dir ? accounts.get(path.resolve(dir)) || null : null; }
function accountByEmail(email) { for (const a of accounts.values()) if (a.auth?.email && a.auth.email === email) return a; return null; }

function pollAuth(a) {
  execFile(CLAUDE_BIN, ['auth', 'status', '--json'], { env: envFor(a.dir), timeout: 15000, windowsHide: true, shell: process.platform === 'win32' }, (err, stdout) => {
    if (!stdout || !stdout.trim()) return; // a non-zero exit code means e.g. "not logged in" – the JSON still arrives
    try {
      const d = JSON.parse(stdout);
      const next = { loggedIn: !!d.loggedIn, method: d.authMethod || null, email: d.email || d.account?.email || null,
        org: d.orgName || d.organizationName || d.organization?.name || null,
        plan: d.subscriptionType || d.subscription || d.plan || null, provider: d.apiProvider || null };
      if (JSON.stringify(next) !== JSON.stringify(a.auth)) { a.auth = next; dirtyMeta = true; }
    } catch { /* unknown format */ }
  });
}
function pollAllAuth() { for (const a of accounts.values()) if (a.exists) pollAuth(a); }
loadAccounts();
setInterval(loadAccounts, 30000);
if (POLL_SESSIONS) { setInterval(pollAllAuth, 60000); setTimeout(pollAllAuth, 300); }
let lastActive = activeDir(), lastActiveCodex = activeCodexDir();
setInterval(() => {
  const d = activeDir(), c = activeCodexDir();
  if (d !== lastActive || c !== lastActiveCodex) { lastActive = d; lastActiveCodex = c; dirtyMeta = true; }
}, 2000);

// Claude Code writes <config-dir>/projects/<folder>/<session-id>.jsonl per session, each line with "cwd".
// (Internal format – so it is only used to find the working directory, with fallbacks.)
const projectDirsCache = new Map(); // configDir -> { at, list }
async function resolveSession(s) {
  if ((s.cwd && s.accountDir) || s.id === 'unknown' || now() - s.lastResolve < 4000) return;
  s.lastResolve = now();
  try {
    for (const acc of accounts.values()) {
      const pdir = path.join(acc.dir, 'projects');
      let c = projectDirsCache.get(acc.dir);
      if (!c || now() - c.at > 10000) { c = { at: now(), list: await fsp.readdir(pdir).catch(() => []) }; projectDirsCache.set(acc.dir, c); }
      for (const dir of c.list) {
        const f = path.join(pdir, dir, s.id + '.jsonl');
        let fh;
        try { fh = await fsp.open(f, 'r'); } catch { continue; }
        try {
          if (!s.accountDir) { s.accountDir = acc.dir; dirtyMeta = true; }
          if (s.cwd) return;
          const buf = Buffer.alloc(256 * 1024);
          const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
          for (const line of buf.slice(0, bytesRead).toString('utf8').split('\n')) {
            const m = line.match(/"cwd":"((?:[^"\\]|\\.)*)"/);
            if (m) {
              const b = line.match(/"gitBranch":"((?:[^"\\]|\\.)*)"/);
              setCwd(s, JSON.parse('"' + m[1] + '"'), b ? JSON.parse('"' + b[1] + '"') : null);
              return;
            }
          }
        } finally { await fh.close(); }
      }
    }
  } catch { /* retry later */ }
}
setInterval(() => {
  for (const s of sessions.values()) {
    if (s.agent !== 'claude') continue;
    if (!s.cwd || !s.accountDir) resolveSession(s);
    // Only sessions that were already running when the dashboard started: newer ones are fully covered by telemetry
    if (s.live && !backfillTried.has(s.id) && (s.live.startedAt || s.firstSeen) < STARTED_AT) backfillMain(s);
  }
}, 5000);

// After a dashboard (re)start, a live session's main agent only comes back with its next telemetry event, which can take
// long (e.g. while it waits for subagents). Until then its tile is rebuilt from the tail of the session transcript
// <config dir>/projects/<folder>/<session-id>.jsonl (internal format, best effort). Doesn't count as telemetry.
const backfillTried = new Set();
async function findSessionTranscript(s) {
  const dirs = [...accounts.keys()].sort((a, b) => (s.accountDir && sameDir(b, s.accountDir)) - (s.accountDir && sameDir(a, s.accountDir)));
  for (const d of dirs) {
    const pdir = path.join(d, 'projects');
    for (const folder of await fsp.readdir(pdir).catch(() => [])) {
      const f = path.join(pdir, folder, s.id + '.jsonl');
      if (await fsp.access(f).then(() => true, () => false)) return f;
    }
  }
  return null;
}
const blockText = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '');
async function backfillMain(s) {
  if (backfillTried.has(s.id)) return;
  backfillTried.add(s.id);
  try {
    const f = await findSessionTranscript(s); if (!f) return;
    let text;
    const fh = await fsp.open(f, 'r');
    try {
      const { size } = await fh.stat(); const len = Math.min(size, 4 * 1024 * 1024); const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, size - len); text = buf.toString('utf8');
    } finally { await fh.close(); }
    const items = []; const results = new Map(); let model = null;
    for (const line of text.split('\n')) {
      let o; try { o = JSON.parse(line); } catch { continue; } // the first line of the tail may be cut off
      if ((o.type !== 'user' && o.type !== 'assistant') || o.isSidechain || o.isMeta || !o.message) continue;
      const ts = Date.parse(o.timestamp) || 0; const c = o.message.content;
      if (o.type === 'user') {
        if (Array.isArray(c)) for (const b of c) if (b?.type === 'tool_result') results.set(b.tool_use_id, { output: blockText(b.content), ok: !b.is_error });
        const u = blockText(c).trim();
        if (u && !u.startsWith('<')) items.push({ t: 'user', ts, text: u }); // skips command / hook / system wrappers
      } else {
        if (o.message.model && o.message.model !== '<synthetic>') model = o.message.model;
        for (const b of Array.isArray(c) ? c : []) {
          if (b.type === 'text' && b.text?.trim()) items.push({ t: 'text', ts, text: b.text });
          else if (b.type === 'tool_use') items.push({ t: 'tool', ts, id: b.id, name: b.name, input: b.input });
        }
      }
    }
    if (!items.length || !sessions.has(s.id) || removedSessions.has(s.id)) return;
    const existing = agents.get('main|' + s.id); // telemetry may have arrived already: only add what came before it
    const cutoff = existing ? existing.firstSeen : Infinity;
    const keep = items.filter((e) => e.ts < cutoff).slice(-MAX_FEED);
    if (!keep.length) return;
    const ag = existing || ingestAgent({ agent: 'claude', sessionId: s.id, backfill: true }, keep[0].ts);
    if (!ag.model && model) ag.model = model;
    keep.forEach((e, i) => {
      if (e.t === 'tool') { const r = results.get(e.id); ingestTool(ag, { id: e.id, ts: e.ts, seq: i, name: e.name, input: e.input, output: r?.output || null, ok: r ? r.ok : null }); }
      else pushFeed(ag, { t: e.t, ts: e.ts, seq: i, text: clip(e.text, MAX_OUTPUT) });
    });
    if (!ag.prompt) ag.prompt = [...keep].reverse().find((e) => e.t === 'user')?.text || null;
    if (keep.at(-1).ts > ag.lastSeen) ag.lastSeen = keep.at(-1).ts;
    dirty.add(ag.key); dirtyMeta = true;
  } catch (e) { console.error('Transcript backfill', s.id, e.message); }
}

// Live status via "claude agents --json" (documented interface) – per config dir.
// Polled: the default account, the active account and accounts with sessions in the last hour.
const pollBusy = new Set();
const liveSeen = new Map(); // dir -> time of the last successful poll
function pollLiveFor(dir) {
  if (pollBusy.has(dir)) return;
  pollBusy.add(dir);
  execFile(CLAUDE_BIN, ['agents', '--json'], { env: envFor(dir), timeout: 15000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, shell: process.platform === 'win32' }, (err, stdout) => {
    pollBusy.delete(dir);
    if (err) { if (sameDir(dir, DEFAULT_DIR)) stats.poll = err.code === 'ENOENT' ? 'claude not found' : 'error'; return; }
    let list;
    try { list = JSON.parse(stdout); } catch { return; }
    stats.poll = 'on';
    if ((Array.isArray(list) ? list : []).some((e) => e.kind === 'interactive')) stats.pollInteractive = true;
    const t = now(); liveSeen.set(dir, t);
    for (const e of Array.isArray(list) ? list : []) {
      if (!e.sessionId || removedSessions.has(e.sessionId)) continue;
      const s = getSession(e.sessionId, Math.min(t, e.startedAt || t));
      s.lastSeen = Math.max(s.lastSeen, e.startedAt || 0);
      s.live = { status: e.status || null, state: e.state || null, waitingFor: e.waitingFor || null,
                 kind: e.kind || null, name: e.name || null, pid: e.pid || null, startedAt: e.startedAt || null };
      s.liveAt = t; s.liveDir = dir;
      if (!s.accountDir) s.accountDir = dir;
      if (e.cwd) setCwd(s, e.cwd, null);
      dirtyMeta = true;
    }
    for (const s of sessions.values()) if (s.live && s.liveDir === dir && s.liveAt !== t) { s.live = null; dirtyMeta = true; }
  });
}
function pollLive() {
  if (!POLL_SESSIONS) return;
  const dirs = new Set([DEFAULT_DIR, activeDir()]);
  for (const s of sessions.values()) if (s.accountDir && now() - s.lastSeen < 3600000) dirs.add(path.resolve(s.accountDir));
  let i = 0;
  for (const d of dirs) if (accounts.has(d) || sameDir(d, DEFAULT_DIR)) setTimeout(() => pollLiveFor(d), 400 * i++);
}
if (POLL_SESSIONS) { setInterval(pollLive, 6000); setTimeout(pollLive, 500); }

// Data from the status line (statusline.js): limits per account, session name, context, project dir
function ingestStatusline(d, configDir) {
  const t = now();
  const dir = path.resolve(configDir || DEFAULT_DIR);
  if (d.session_id && !removedSessions.has(d.session_id)) {
    const s = getSession(d.session_id, t);
    s.accountDir = dir;
    const wd = d.workspace?.project_dir || d.workspace?.current_dir || d.cwd;
    if (wd) setCwd(s, wd, null);
    if (d.session_name) s.name = d.session_name;
    if (d.model?.display_name) s.model = d.model.display_name;
    if (d.context_window?.used_percentage != null) s.ctxPct = d.context_window.used_percentage;
  }
  const a = accountFor(dir);
  if (a) a.lastUsed = t;
  const rl = d.rate_limits;
  if (a && rl && (rl.five_hour || rl.seven_day || rl.spend_limit)) {
    const w = (x) => (x && x.used_percentage != null ? { pct: Number(x.used_percentage), resetsAt: x.resets_at ? x.resets_at * 1000 : null,
      usedUsd: x.used_usd ?? null, limitUsd: x.limit_usd ?? null, period: x.period ?? null } : null);
    a.limits = { fiveHour: w(rl.five_hour), sevenDay: w(rl.seven_day), spend: w(rl.spend_limit), at: t, sessionId: d.session_id || null };
    scheduleSaveLimits();
  }
  dirtyMeta = true;
}

// Account actions from the UI
function setupScript() { return path.join(__dirname, 'setup.js'); }
function runSetup(args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [setupScript(), ...args], { env: { ...process.env, PORT: String(PORT) }, timeout: 30000 }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: String(stdout || '') + String(stderr || '') }));
  });
}
function slug(s) { return String(s).toLowerCase().normalize('NFKD').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'account'; }
function loginCommand(dir) {
  if (process.platform === 'win32') return sameDir(dir, DEFAULT_DIR) ? 'claude auth login' : `$env:CLAUDE_CONFIG_DIR="${dir}"; claude auth login`;
  return sameDir(dir, DEFAULT_DIR) ? 'claude auth login' : `CLAUDE_CONFIG_DIR="${dir}" claude auth login`;
}
function codexLoginCommand(dir) {
  if (sameDir(dir, DEFAULT_CODEX_DIR)) return 'codex login';
  return process.platform === 'win32' ? `$env:CODEX_HOME="${dir}"; codex login` : `CODEX_HOME="${dir}" codex login`;
}
function codexAccountSummary(a) {
  const sess = [...sessions.values()].filter((s) => s.agent === 'codex' && s.accountDir && sameDir(s.accountDir, a.dir));
  return { agent: 'codex', dir: a.dir, label: a.label, auth: a.auth, limits: a.limits, configured: a.configured, exists: a.exists,
           isDefault: sameDir(a.dir, DEFAULT_CODEX_DIR), active: sameDir(a.dir, activeCodexDir()),
           sessionsLive: sess.filter((s) => now() - s.lastSeen < 120000).length, loginCommand: codexLoginCommand(a.dir) };
}
function accountSummary(a) {
  const sess = [...sessions.values()].filter((s) => s.agent === 'claude' && s.accountDir && sameDir(s.accountDir, a.dir));
  return { agent: 'claude', dir: a.dir, label: a.label, auth: a.auth, limits: a.limits, configured: a.configured, statusLine: a.statusLine,
           exists: a.exists, isDefault: sameDir(a.dir, DEFAULT_DIR), active: sameDir(a.dir, activeDir()),
           sessionsLive: sess.filter((s) => s.live || now() - s.lastSeen < 120000).length, loginCommand: loginCommand(a.dir) };
}

// ---------------------------------------------------------------- Runs & agents (agent-neutral ingest API)
// Every source reports activity through ingestAgent / ingestFeed / ingestUsage / ingestTool / ingestSession:
// the Claude Code handlers below and the adapters in adapters/*.js. Ids from other agents are namespaced
// ("codex:<id>") so they cannot collide; Claude ids stay as they are (saved tile layouts keep working).
const AGENT_KINDS = ['claude', 'codex', 'opencode', 'pi', 'antigravity'];
const nsId = (kind, id) => (!id || kind === 'claude' ? id || null : kind + ':' + id);

function runKeyFor(runId, sessionId, isMain) {
  if (runId) return 'wf:' + runId;
  return (isMain ? 'main:' : 'sub:') + (sessionId || 'unknown');
}
function getRun(key, runId, runName, ts, sessionId) {
  let r = runs.get(key);
  if (!r) {
    const kind = key.startsWith('wf:') ? 'workflow' : key.startsWith('main:') ? 'main' : 'subagents';
    r = { key, kind, runId: runId || null, name: runName || null,
          sessionId, firstSeen: ts, lastSeen: ts, agents: [] };
    runs.set(key, r);
  }
  if (!r.name && runName) r.name = runName;
  if (!r.sessionId && sessionId) r.sessionId = sessionId;
  r.lastSeen = Math.max(r.lastSeen, ts);
  dirtyMeta = true;
  return r;
}

// o = { agent, sessionId, agentId, parentAgentId, runId, runName, email, cwd, branch, type, prompt } – all optional except agent.
// No agentId means the session's main agent.
function ingestAgent(o, ts) {
  const kind = AGENT_KINDS.includes(o.agent) ? o.agent : 'claude';
  const agentId = nsId(kind, o.agentId);
  const runId = nsId(kind, o.runId);
  let session = nsId(kind, o.sessionId);
  if (agentId && !session && byAgentId.has(agentId)) session = agents.get(byAgentId.get(agentId))?.sessionId || null;
  const key = agentId ? (session || '?') + '|' + agentId : 'main|' + (session || 'unknown');

  if (session && !o.backfill) removedSessions.delete(session); // real telemetry: the session is alive after all
  const s = getSession(session, ts, kind);
  if (!o.backfill) s.telemetry = true;
  if (!s.email && o.email) { s.email = o.email; dirtyMeta = true; }
  if (!s.cwd && o.cwd) setCwd(s, o.cwd, o.branch || null);

  let ag = agents.get(key);
  if (!ag) {
    const isMain = !agentId;
    const rk = runKeyFor(runId, s.id, isMain);
    const run = getRun(rk, runId, o.runName, ts, s.id);
    ag = { key, agentId, parentAgentId: nsId(kind, o.parentAgentId), sessionId: s.id,
           runKey: rk, isMain, type: !isMain && o.type ? String(o.type) : null, model: null, prompt: o.prompt ? String(o.prompt) : null, firstSeen: ts, lastSeen: ts,
           cost: null, tokIn: 0, tokOut: 0, tokCache: 0, tools: 0, errors: 0, requests: 0,
           feed: [], toolIdx: new Map() };
    agents.set(key, ag);
    run.agents.push(key);
    if (agentId) byAgentId.set(agentId, key);
    prune();
  } else if (runId && !ag.runKey.startsWith('wf:')) {
    const old = runs.get(ag.runKey);
    if (old) old.agents = old.agents.filter((k) => k !== key);
    ag.runKey = runKeyFor(runId, ag.sessionId, ag.isMain);
    getRun(ag.runKey, runId, o.runName, ts, ag.sessionId).agents.push(key);
  }
  if (!ag.parentAgentId && o.parentAgentId) ag.parentAgentId = nsId(kind, o.parentAgentId);
  if (!ag.type && !ag.isMain && o.type) ag.type = String(o.type);
  if (!ag.prompt && o.prompt) ag.prompt = String(o.prompt);
  if (ts > ag.lastSeen) ag.lastSeen = ts;
  const run = runs.get(ag.runKey);
  if (run && ts > run.lastSeen) { run.lastSeen = ts; dirtyMeta = true; }
  dirty.add(key);
  return ag;
}

// Session metadata from a source (name, model, cwd, branch, firstPrompt, hint, live state). Returns the session.
// hint: a short text shown in the session header, e.g. how to enable missing telemetry (null clears it).
function ingestSession(kind, sessionId, ts, f = {}) {
  const s = getSession(nsId(kind, sessionId), ts, kind);
  if (f.cwd) setCwd(s, f.cwd, f.branch || null);
  for (const k of ['name', 'model', 'firstPrompt']) if (f[k] && s[k] !== f[k]) { s[k] = k === 'firstPrompt' ? String(f[k]).slice(0, 300) : f[k]; dirtyMeta = true; }
  if ('hint' in f && s.hint !== f.hint) { s.hint = f.hint || null; dirtyMeta = true; }
  if ('live' in f) { s.live = f.live; s.liveAt = now(); dirtyMeta = true; }
  if (f.email && s.email !== f.email) { s.email = String(f.email); dirtyMeta = true; }
  if (kind === 'codex') attributeCodex(s, f);
  return s;
}
// A Codex session belongs to the account whose home holds its session file (f.accountDir, from the adapter).
// Telemetry only carries user.email: it is passed on to the account once the session is attributed,
// and used to find the account while the session file has not been read yet.
function attributeCodex(s, f) {
  if (f.accountDir && !(s.accountDir && sameDir(s.accountDir, f.accountDir))) {
    const a = codexAccountFor(f.accountDir);
    if (a) { s.accountDir = a.dir; dirtyMeta = true; }
  }
  if (!s.accountDir && s.email) {
    for (const a of codexAccounts.values()) if (a.auth?.email === s.email) { s.accountDir = a.dir; dirtyMeta = true; break; }
  }
  const a = codexAccountFor(s.accountDir);
  if (a) { a.lastUsed = now(); if (s.email || f.accountId) setCodexIdentity(a, { email: s.email, accountId: f.accountId }); }
}

// Removes a session with its runs and agents, e.g. a placeholder that is no longer needed.
function dropSession(kind, sessionId) {
  const id = nsId(kind, sessionId);
  if (!sessions.has(id)) return;
  for (const r of [...runs.values()]) if (r.sessionId === id) dropRun(r);
  sessions.delete(id); dirtyMeta = true;
}

// Feed entry of type user | text | error | note. A main agent's first user prompt becomes its prompt.
function ingestFeed(ag, t, text, ts, seq) {
  if (text == null || text === '') return;
  if (t === 'user' && ag.isMain) {
    ag.prompt = text;
    const s = sessions.get(ag.sessionId);
    if (s && !s.firstPrompt) { s.firstPrompt = String(text).slice(0, 300); dirtyMeta = true; }
  }
  if (t === 'error') ag.errors++;
  pushFeed(ag, { t, ts, seq, text: t === 'user' || t === 'text' ? clip(String(text), MAX_OUTPUT) : String(text) });
  dirty.add(ag.key);
}

// One model request: u = { cost, tokIn, tokOut, tokCache, model, type }. cost stays null until a source reports one.
function ingestUsage(ag, u = {}) {
  ag.requests++;
  if (u.cost != null && Number.isFinite(Number(u.cost))) ag.cost = (ag.cost || 0) + Number(u.cost);
  ag.tokIn += Number(u.tokIn) || 0;
  ag.tokOut += Number(u.tokOut) || 0;
  ag.tokCache += Number(u.tokCache) || 0;
  if (u.model) ag.model = u.model;
  if (u.type && !ag.isMain) ag.type = u.type;
  dirty.add(ag.key);
}

// Plan limits of a non-Claude agent: l = { fiveHour, sevenDay, extra, plan, reached }, windows { pct, resetsAt (ms), minutes }.
// The reading with the newest ts wins, so replaying old files in any order is safe.
// With opts.accountDir (Codex: the home the session file came from) the reading belongs to that account, newest per
// account, and is saved with the Claude limits. Readings without a known account are kept per agent as before.
const agentLimits = {}; // agent -> { ...l, at }
function ingestLimits(agent, l, ts, opts = {}) {
  const at = Number(ts) || now();
  if (!agent || !l || typeof l !== 'object') return;
  const val = { fiveHour: l.fiveHour || null, sevenDay: l.sevenDay || null, extra: l.extra || [], plan: l.plan || null, reached: l.reached || null, at };
  const acc = agent === 'codex' ? codexAccountFor(opts.accountDir) : null;
  if (acc) {
    if (acc.limits && acc.limits.at > at) return;
    acc.limits = val;
    if (val.plan) setCodexIdentity(acc, { plan: val.plan });
    scheduleSaveLimits(); dirtyMeta = true;
    return;
  }
  if (agentLimits[agent] && agentLimits[agent].at > at) return;
  agentLimits[agent] = val;
  dirtyMeta = true;
}
// Limits shown in the header per agent: for Codex those of the active Codex account, else the newest unattributed reading
function headerLimits() {
  const out = { ...agentLimits };
  const active = codexAccountFor(activeCodexDir());
  if (active?.limits) out.codex = { ...active.limits, account: active.label };
  return out;
}

// Tool call, created or merged by id: t = { id, ts, seq, name, input, summary, ok, ms, error, output, outputKind, srcTrunc }
function ingestTool(ag, t) {
  const e = upsertTool(ag, t.id || null, t.ts || now());
  if (e.seq == null && t.seq != null) e.seq = t.seq;
  if (t.name) e.name = e.name || t.name;
  if (t.input && typeof t.input === 'object') e.input = t.input;
  if (t.ms != null && Number(t.ms)) e.ms = Number(t.ms);
  if (t.output != null && !isRedacted(t.output)) {
    e.output = clip(String(t.output), MAX_OUTPUT);
    e.outputKind = t.outputKind || 'output';
    if (t.srcTrunc) e.outputTruncatedAtSource = true;
  }
  e.summary = t.summary || e.summary || toolSummary(e.name, e.input, {});
  if (t.ok != null) {
    e.ok = !!t.ok;
    if (!e.ok && !e.errCounted) { e.errCounted = true; e.error = t.error || 'error'; ag.errors++; }
    if (!e.counted) { e.counted = true; ag.tools++; }
  }
  dirty.add(ag.key);
  return e;
}

// Claude Code: telemetry attributes -> ingest API
function getAgent(a, ts) {
  const hp = a['workspace.host_paths']; // optional hints: custom resource attribute project.dir, or the folder from the desktop app
  const ag = ingestAgent({ agent: 'claude', sessionId: a['session.id'], agentId: a['agent_id'], parentAgentId: a['parent_agent_id'],
    runId: a['workflow.run_id'], runName: a['workflow.name'], email: a['user.email'],
    cwd: a['project.dir'] || (Array.isArray(hp) && hp.length ? hp[0] : null) }, ts);
  const s = sessions.get(ag.sessionId);
  if (s && s.agent === 'claude' && !s.accountDir && s.email) { const acc = accountByEmail(s.email); if (acc) { s.accountDir = acc.dir; dirtyMeta = true; } }
  return ag;
}

function dropRun(r) {
  for (const k of r.agents) { const ag = agents.get(k); if (ag?.agentId) byAgentId.delete(ag.agentId); agents.delete(k); }
  runs.delete(r.key);
}
function prune() {
  if (agents.size <= MAX_AGENTS) return;
  const ordered = [...runs.values()].sort((x, y) => x.lastSeen - y.lastSeen);
  while (agents.size > MAX_AGENTS * 0.9 && ordered.length) dropRun(ordered.shift());
  dirtyMeta = true;
}
setInterval(() => { // forget old, quiet sessions
  const t = now();
  for (const [id, at] of removedSessions) if (t - at > FORGET_AFTER_MS) removedSessions.delete(id);
  for (const s of [...sessions.values()]) {
    if (s.live || t - s.lastSeen < FORGET_AFTER_MS) continue;
    for (const r of [...runs.values()]) if (r.sessionId === s.id) dropRun(r);
    sessions.delete(s.id); dirtyMeta = true;
  }
}, 10 * 60 * 1000);

function pushFeed(ag, entry) {
  ag.feed.push(entry);
  if (entry.t === 'tool' && entry.id) ag.toolIdx.set(entry.id, entry);
  if (ag.feed.length > MAX_FEED) {
    const drop = ag.feed.splice(0, ag.feed.length - MAX_FEED);
    for (const d of drop) if (d.id) ag.toolIdx.delete(d.id);
    ag.truncatedFeed = true;
  }
}
function upsertTool(ag, id, ts) {
  let e = id ? ag.toolIdx.get(id) : null;
  if (!e) { e = { t: 'tool', id, ts, name: null, summary: null, ok: null, ms: null, output: null }; pushFeed(ag, e); }
  else if (ts && ts < e.ts) e.ts = ts;
  return e;
}

const clip = (s, n) => (s == null ? s : (s.length > n ? s.slice(0, n) + `\n… [${s.length - n} chars truncated]` : s));
const isRedacted = (s) => !s || s === '<REDACTED>';
function safeJson(s) { if (typeof s !== 'string') return s || null; try { return JSON.parse(s); } catch { return null; } }

function toolSummary(name, input, params) {
  const i = input || {}; const p = params || {};
  const one = (s) => String(s).replace(/\s+/g, ' ').trim();
  switch (name) {
    case 'Bash': case 'PowerShell': case 'Monitor': return '$ ' + one(i.command || p.full_command || p.bash_command || '');
    case 'Read': case 'Write': case 'Edit': case 'NotebookEdit': case 'MultiEdit': return i.file_path || i.notebook_path || p.file_path || '';
    case 'Grep': return `/${i.pattern || ''}/ ${i.path || i.glob || ''}`.trim();
    case 'Glob': return `${i.pattern || ''} ${i.path || ''}`.trim();
    case 'WebFetch': return i.url || '';
    case 'WebSearch': return i.query || '';
    case 'Agent': case 'Task': return `${i.subagent_type || p.subagent_type || ''} ${i.description || ''}`.trim();
    case 'Skill': return i.skill || p.skill_name || '';
    default: {
      if (p.mcp_tool_name) return `${p.mcp_server_name || 'mcp'}:${p.mcp_tool_name}`;
      const keys = Object.keys(i);
      if (!keys.length) return '';
      return one(keys.slice(0, 3).map((k) => `${k}=${typeof i[k] === 'string' ? i[k] : JSON.stringify(i[k])}`).join(' ')).slice(0, 200);
    }
  }
}

// ---------------------------------------------------------------- Prompt from the raw request body
const stripReminders = (t) => t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();

// Full JSON (file mode) – the first consecutive user messages
function promptFromBody(body) {
  const out = [];
  for (const m of Array.isArray(body?.messages) ? body.messages : []) {
    if (m.role !== 'user') break;
    if (typeof m.content === 'string') out.push(m.content);
    else for (const c of m.content || []) if (c.type === 'text') out.push(c.text);
  }
  return stripReminders(out.join('\n')) || null;
}
// Truncated JSON (inline mode, max 60 KB): "messages" comes first in the body, so cut it out tolerantly
function promptFromPartial(str) {
  const i = str.indexOf('"messages":');
  if (i < 0) return null;
  const seg = str.slice(i);
  const parts = seg.split(/\{"role":"/).slice(1);
  const out = [];
  for (const p of parts) {
    if (!p.startsWith('user"')) break;
    const re = /"(?:text|content)":"((?:[^"\\]|\\.)*)"/g; let m;
    while ((m = re.exec(p))) { try { out.push(JSON.parse('"' + m[1] + '"')); } catch { /* truncated */ } }
  }
  return stripReminders(out.join('\n')) || null;
}
function inBodiesDir(p) { try { return path.resolve(p).startsWith(BODIES_DIR + path.sep); } catch { return false; } }

// Tool calls the model just asked for, from an API response body (final JSON message, a stream of SSE
// "data:" lines, or a body cut off at the inline limit). They show up as running before their result arrives.
function toolUsesFromBody(str) {
  if (typeof str !== 'string' || !str.includes('tool_use')) return [];
  const full = safeJson(str);
  const blocks = full?.content || full?.message?.content;
  if (Array.isArray(blocks)) return blocks.filter((b) => b?.type === 'tool_use' && b.id).map((b) => ({ id: b.id, name: b.name, input: b.input || null }));
  const out = []; const byIdx = new Map();
  for (const line of str.split('\n')) { // streamed: content_block_start + input_json_delta per index
    const m = line.match(/^data:\s*(\{.*\})\s*$/); const ev = m && safeJson(m[1]); if (!ev) continue;
    if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
      const t = { id: ev.content_block.id, name: ev.content_block.name, input: null, json: '' }; byIdx.set(ev.index, t); out.push(t);
    } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'input_json_delta' && byIdx.has(ev.index)) byIdx.get(ev.index).json += ev.delta.partial_json || '';
  }
  if (out.length) { for (const t of out) { t.input = safeJson(t.json); delete t.json; } return out; }
  // cut off: at least id and name (key order varies)
  for (const m of str.matchAll(/"type"\s*:\s*"tool_use"/g)) {
    const seg = str.slice(Math.max(0, m.index - 200), m.index + 300);
    const id = seg.match(/"id"\s*:\s*"(toolu_[^"]+)"/)?.[1]; const name = seg.match(/"name"\s*:\s*"([^"]+)"/)?.[1];
    if (id && !out.some((t) => t.id === id)) out.push({ id, name: name || null, input: null });
  }
  return out;
}
function noteToolUses(ag, uses, ts) {
  for (const u of uses) {
    const e = upsertTool(ag, u.id, ts);
    e.name = e.name || u.name;
    // tool_decision often arrives first and without input: fill in input and summary once the response body has them
    if (u.input && !e.input) { e.input = u.input; if (e.ok == null || !e.summary) e.summary = toolSummary(e.name, e.input, {}) || e.summary; }
  }
  if (uses.length) dirty.add(ag.key);
}

async function handleBody(a, ag, isRequest, ts) {
  const ref = a['body_ref'];
  try {
    if (!isRequest && ag) {
      const str = ref && inBodiesDir(ref) ? await fsp.readFile(ref, 'utf8') : a['body'];
      noteToolUses(ag, toolUsesFromBody(str), ts);
    }
    if (isRequest && ag && !ag.isMain && !ag.prompt) {
      let p = null;
      if (ref && inBodiesDir(ref)) p = promptFromBody(safeJson(await fsp.readFile(ref, 'utf8')));
      else if (typeof a['body'] === 'string') {
        const full = safeJson(a['body']);
        p = full ? promptFromBody(full) : promptFromPartial(a['body']);
      }
      if (p) { ag.prompt = p; dirty.add(ag.key); }
    }
  } catch { /* file may be gone already */ }
  if (!KEEP_BODIES && ref && inBodiesDir(ref)) fsp.unlink(ref).catch(() => {});
}

// ---------------------------------------------------------------- Logs
// OTLP routing: an adapter that claims the resource (by service.name etc.) gets it; Claude Code is the
// fallback for its own service/scope names or a missing service.name; anything else is counted and dropped.
function otlpRoute(res, scopeName) {
  for (const ad of ADAPTERS) { try { if (ad.matchResource?.(res, scopeName)) return ad; } catch { /* broken adapter */ } }
  const svc = res['service.name'];
  if (!svc || /claude/i.test(String(svc)) || /claude_code/.test(scopeName || '')) return CLAUDE;
  return null;
}
const CLAUDE = { name: 'claude' };

function ingestLogs(payload) {
  for (const rl of payload.resourceLogs || []) {
    const res = attrsToObj(rl.resource?.attributes);
    for (const sl of rl.scopeLogs || []) {
      const ad = otlpRoute(res, sl.scope?.name);
      const st = adapterStats(ad ? ad.name : 'unknown');
      for (const lr of sl.logRecords || []) {
        stats.logs++; st.seen++;
        if (!ad) { st.skipped++; continue; }
        if (ad !== CLAUDE) {
          try { if (ad.logRecord(lr, res, sl.scope) === false) st.skipped++; } catch (e) { st.skipped++; console.error(`[${ad.name}] log`, e.message); }
          continue;
        }
        const a = Object.assign({}, res, attrsToObj(lr.attributes));
        let ev = a['event.name'] || (lr.body && anyValue(lr.body)) || '';
        ev = String(ev).replace(/^claude_code\./, '');
        const ts = Date.parse(a['event.timestamp']) || nanoToMs(lr.timeUnixNano) || now();
        try { if (handleEvent(ev, a, ts) === false) st.skipped++; } catch (e) { st.skipped++; console.error('Event', ev, e.message); }
      }
    }
  }
}

const IGNORE_EVENTS = new Set(['plugin_loaded', 'managed_settings_resolved', 'hook_registered', 'skill_activated',
  'mcp_server_connection', 'auth', 'retention_sweep', 'feedback_survey', 'hook_plugin_metrics', 'at_mention',
  'system_prompt', 'internal_error', 'permission_mode_changed', 'plugin_installed', 'hook_execution_start',
  'hook_execution_complete', 'safety_event']);
// Side requests of the main session (titles, summaries …) that don't deserve feed entries
const SIDE_QUERIES = /title|compact|summar|suggest|classifier|hook|quota|topic|away/i;

// Returns false when the event is deliberately not used (counted as skipped in stats.adapters.claude).
function handleEvent(ev, a, ts) {
  if (IGNORE_EVENTS.has(ev)) return false;
  const side = !a['agent_id'] && SIDE_QUERIES.test(a['query_source'] || '');
  if (ev === 'api_request_body' || ev === 'api_response_body') {
    if (side) { handleBody(a, null, false, ts); return; }
    handleBody(a, getAgent(a, ts), ev === 'api_request_body', ts);
    return;
  }
  if (side && /^api_/.test(ev)) return false;

  const ag = getAgent(a, ts);
  switch (ev) {
    case 'user_prompt': {
      const p = a['prompt_text'] || a['prompt'];
      if (!isRedacted(p)) ingestFeed(ag, 'user', p, ts, a['event.sequence']);
      break;
    }
    case 'api_request': {
      ingestUsage(ag, { cost: a['cost_usd'] != null ? Number(a['cost_usd']) || 0 : null,
        tokIn: a['input_tokens'], tokOut: a['output_tokens'],
        tokCache: (Number(a['cache_read_tokens']) || 0) + (Number(a['cache_creation_tokens']) || 0),
        model: a['model'], type: a['agent.name'] });
      break;
    }
    case 'api_error': case 'api_refusal': case 'api_retries_exhausted': {
      ingestFeed(ag, 'error', `${ev}: ${a['error'] || a['status_code'] || ''}`.trim(), ts, a['event.sequence']);
      break;
    }
    case 'assistant_response': {
      const r = a['response'];
      if (!isRedacted(r)) ingestFeed(ag, 'text', r, ts, a['event.sequence']);
      break;
    }
    case 'tool_result': {
      const e = upsertTool(ag, a['tool_use_id'], ts);
      e.seq = e.seq ?? a['event.sequence'];
      e.name = e.name || a['tool_name'];
      e.ok = a['success'] === true || a['success'] === 'true';
      e.ms = Number(a['duration_ms']) || e.ms;
      const input = safeJson(a['tool_input']);
      const params = safeJson(a['tool_parameters']);
      if (input) e.input = input;
      e.summary = toolSummary(e.name, input || e.input, params) || e.summary;
      if (!e.ok) { e.error = a['error'] || a['error_type'] || 'error'; ag.errors++; }
      if (!e.counted) { e.counted = true; ag.tools++; }
      break;
    }
    case 'tool_decision': {
      if (a['decision'] === 'reject') {
        pushFeed(ag, { t: 'error', ts, seq: a['event.sequence'], text: `rejected: ${a['tool_name'] || ''} (${a['source'] || ''})` });
        const e = a['tool_use_id'] && ag.toolIdx.get(a['tool_use_id']); if (e && e.ok == null) { e.ok = false; e.error = 'rejected'; }
      } else if (a['tool_use_id']) noteToolUses(ag, [{ id: a['tool_use_id'], name: a['tool_name'] || null, input: safeJson(a['tool_input']) }], ts); // about to run
      break;
    }
    case 'subagent_completed': {
      ingestFeed(ag, 'note', `Subagent finished: ${a['agent_type'] || ''} · ${a['total_tool_uses'] ?? '?'} Tools · ${fmtMs(a['duration_ms'])}`, ts, a['event.sequence']);
      break;
    }
    case 'compaction': ingestFeed(ag, 'note', 'Context compacted', ts, a['event.sequence']); break;
    default: return false;
  }
}
function fmtMs(ms) { ms = Number(ms) || 0; return ms > 60000 ? `${Math.round(ms / 60000)} min` : `${Math.round(ms / 1000)} s`; }

// ---------------------------------------------------------------- Traces
function ingestTraces(payload) {
  for (const rs of payload.resourceSpans || []) {
    const res = attrsToObj(rs.resource?.attributes);
    for (const ss of rs.scopeSpans || []) {
      const ad = otlpRoute(res, ss.scope?.name);
      const st = adapterStats(ad ? ad.name : 'unknown');
      for (const sp of ss.spans || []) {
        stats.spans++; st.seen++;
        if (!ad) { st.skipped++; continue; }
        if (ad !== CLAUDE) {
          try { if (ad.span(sp, res, ss.scope) === false) st.skipped++; } catch (e) { st.skipped++; console.error(`[${ad.name}] span`, e.message); }
          continue;
        }
        if (sp.name !== 'claude_code.tool') { st.skipped++; continue; }
        try { ingestToolSpan(sp, res); } catch (e) { st.skipped++; console.error('Span', e.message); }
      }
    }
  }
}
function ingestToolSpan(sp, res) {
  const a = Object.assign({}, res, attrsToObj(sp.attributes));
  const ts = nanoToMs(sp.startTimeUnixNano) || now();
  const end = nanoToMs(sp.endTimeUnixNano) || ts;
  const ag = getAgent(a, end);
  const id = a['tool_use_id'] || a['gen_ai.tool.call.id'];
  const e = upsertTool(ag, id, ts);
  e.name = e.name || a['tool_name'];
  if (e.ms == null && a['duration_ms']) e.ms = Number(a['duration_ms']);
  const spanInput = safeJson(a['tool_input']);
  if (spanInput && !e.input) e.input = spanInput;
  if (!e.summary) e.summary = toolSummary(e.name, e.input || { command: a['bash_command'], file_path: a['file_path'] }, {});
  for (const evt of sp.events || []) {
    if (evt.name !== 'tool.output') continue;
    const ea = attrsToObj(evt.attributes);
    const out = ea['output'] ?? ea['content'] ?? ea['diff'];
    if (out != null && !isRedacted(out)) {
      e.output = clip(String(out), MAX_OUTPUT);
      e.outputKind = ea['diff'] != null ? 'diff' : ea['content'] != null ? 'content' : 'output';
      const tr = ea['output_truncated'] || ea['content_truncated'] || ea['diff_truncated'];
      if (tr === true || tr === 'true') e.outputTruncatedAtSource = true;
    }
    if (!e.summary && ea['bash_command']) e.summary = '$ ' + ea['bash_command'];
    if (!e.summary && ea['file_path']) e.summary = ea['file_path'];
  }
}

// ---------------------------------------------------------------- Final result of a subagent
// Telemetry clips tool inputs to a short preview, so the full result comes from the subagent's transcript
// <config dir>/projects/<folder>/<session-id>/subagents/[workflows/<run>/]agent-<id>.jsonl (internal format,
// read-only): the input of its last SubagentHandback/StructuredOutput call, else its last text reply.
const RESULT_TOOLS = /^(SubagentHandback|StructuredOutput)$/;
async function findFile(dir, name, depth) {
  const ents = await fsp.readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!ents) return null;
  if (ents.some((e) => e.isFile() && e.name === name)) return path.join(dir, name);
  if (depth > 0) for (const e of ents) if (e.isDirectory()) { const f = await findFile(path.join(dir, e.name), name, depth - 1); if (f) return f; }
  return null;
}
async function findAgentTranscript(ag) {
  const s = sessions.get(ag.sessionId);
  const dirs = s?.accountDir ? [s.accountDir] : [...accounts.keys()];
  for (const d of dirs) {
    const pdir = path.join(d, 'projects');
    for (const folder of await fsp.readdir(pdir).catch(() => [])) {
      const f = await findFile(path.join(pdir, folder, ag.sessionId, 'subagents'), `agent-${ag.agentId}.jsonl`, 3);
      if (f) return f;
    }
  }
  return null;
}
async function agentResult(ag) {
  if (ag.isMain || !ag.agentId || !ag.sessionId) return null;
  if (!ag.transcript) ag.transcript = await findAgentTranscript(ag);
  if (!ag.transcript) return null;
  let text;
  const fh = await fsp.open(ag.transcript, 'r');
  try {
    const { size } = await fh.stat(); const len = Math.min(size, 8 * 1024 * 1024); const buf = Buffer.alloc(len);
    await fh.read(buf, 0, len, size - len); text = buf.toString('utf8');
  } finally { await fh.close(); }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    let o; try { o = JSON.parse(lines[i]); } catch { continue; } // the first line of the tail may be cut off
    const c = o?.message?.role === 'assistant' && Array.isArray(o.message.content) ? o.message.content : null;
    if (!c) continue;
    for (let j = c.length - 1; j >= 0; j--) {
      const b = c[j];
      if (b.type === 'tool_use' && RESULT_TOOLS.test(b.name || '')) {
        const m = b.input?.message ?? b.input?.result ?? b.input;
        return clip(typeof m === 'string' ? m : JSON.stringify(m, null, 2), 200000);
      }
      if (b.type === 'text' && b.text) return clip(b.text, 200000);
    }
  }
  return null;
}

// ---------------------------------------------------------------- Serialization
function sortedFeed(ag) { return ag.feed.slice().sort((x, y) => (x.ts - y.ts) || ((x.seq ?? 0) - (y.seq ?? 0))); }
function entryOut(e, limit) {
  const o = { t: e.t, ts: e.ts };
  if (e.t === 'tool') {
    Object.assign(o, { id: e.id, name: e.name || '…', summary: e.summary || '', ok: e.ok, ms: e.ms, error: e.error || null,
      outputKind: e.outputKind || null, srcTrunc: !!e.outputTruncatedAtSource, bg: e.input?.run_in_background === true || undefined });
    if (e.output != null) { o.output = limit ? e.output.slice(0, limit) : e.output; o.outLen = e.output.length; }
    if (!limit && e.input) o.input = e.input;
  } else o.text = limit ? (e.text || '').slice(0, limit * 2) : e.text;
  return o;
}
function agentSummary(ag, full, tileFeed = TILE_FEED) {
  const feed = sortedFeed(ag);
  return {
    key: ag.key, agentId: ag.agentId, parentAgentId: ag.parentAgentId, runKey: ag.runKey, sessionId: ag.sessionId, isMain: ag.isMain,
    type: ag.type, model: ag.model, prompt: full ? ag.prompt : (ag.prompt ? ag.prompt.slice(0, 2000) : null),
    firstSeen: ag.firstSeen, lastSeen: ag.lastSeen, cost: ag.cost, tokIn: ag.tokIn, tokOut: ag.tokOut, tokCache: ag.tokCache,
    tools: ag.tools, errors: ag.errors, requests: ag.requests, feedLen: feed.length, truncatedFeed: !!ag.truncatedFeed,
    feed: (full ? feed : feed.slice(-tileFeed)).map((e) => entryOut(e, full ? 0 : TILE_OUTPUT)),
  };
}
function runSummary(r) {
  let cost = null, tools = 0, last = 0; // cost stays null when no agent of the run reported one
  for (const k of r.agents) { const ag = agents.get(k); if (!ag) continue; if (ag.cost != null) cost = (cost || 0) + ag.cost; tools += ag.tools; last = Math.max(last, ag.lastSeen); }
  return { key: r.key, kind: r.kind, runId: r.runId, name: r.name, sessionId: r.sessionId, firstSeen: r.firstSeen,
           lastSeen: Math.max(r.lastSeen, last), agentCount: r.agents.length, cost, tools };
}
function sessionSummary(s) {
  return { id: s.id, agent: s.agent, cwd: s.cwd, gitRoot: s.gitRoot, branch: s.branch, projectKey: s.projectKey, projectName: s.projectName,
           firstSeen: s.firstSeen, lastSeen: s.lastSeen, telemetry: s.telemetry, live: s.live, firstPrompt: s.firstPrompt,
           name: s.name, email: s.email, model: s.model, ctxPct: s.ctxPct, accountDir: s.accountDir, hint: s.hint || null };
}
function meta() {
  return { sessions: [...sessions.values()].map(sessionSummary), runs: [...runs.values()].map(runSummary),
           accounts: [...accounts.values()].map(accountSummary).concat([...codexAccounts.values()].map(codexAccountSummary)),
           activeDir: activeDir(), activeCodexDir: activeCodexDir(), agentLimits: headerLimits(),
           stats: { ...stats, polling: POLL_SESSIONS, platform: process.platform, startedAt: STARTED_AT } };
}
function snapshot(tileFeed = TILE_FEED) { return { now: now(), ...meta(), agents: [...agents.values()].map((a) => agentSummary(a, false, tileFeed)) }; }

// ---------------------------------------------------------------- SSE
const clients = new Map(); // res -> entries per tile this client asked for
function tileFeedParam(v) { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(10, Math.min(MAX_FEED, n)) : TILE_FEED; }
function send(res, event, data) { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); }
setInterval(() => {
  if (!dirty.size && !dirtyMeta) return;
  const list = [...dirty].map((k) => agents.get(k)).filter(Boolean);
  dirty.clear();
  const m = dirtyMeta ? meta() : {};
  dirtyMeta = false;
  const byFeed = new Map(); // serialize once per distinct tile-feed length
  for (const [c, n] of clients) {
    if (!byFeed.has(n)) byFeed.set(n, { now: now(), agents: list.map((a) => agentSummary(a, false, n)), ...m });
    send(c, 'update', byFeed.get(n));
  }
}, 400);
setInterval(() => { for (const c of clients.keys()) c.write(': ping\n\n'); }, 15000);

// ---------------------------------------------------------------- Source adapters (adapters/*.js)
// Each file exports a factory  (ctx) => ({ name, label, matchResource?(res, scopeName), logRecord?(lr, res, scope),
// span?(sp, res, scope), start?() }). name is one of AGENT_KINDS. logRecord/span return false for records they skip.
// Adapters never require server.js; everything they need is in ctx.
const ADAPTERS = (() => {
  const dir = path.join(__dirname, 'adapters');
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith('.js')).sort(); } catch { return []; }
  const out = [];
  for (const f of files) {
    try {
      const factory = require(path.join(dir, f));
      if (typeof factory !== 'function') continue;
      let name = path.basename(f, '.js');
      const ctx = {
        ingest: { agent: ingestAgent, session: ingestSession, feed: ingestFeed, usage: ingestUsage, tool: ingestTool, limits: ingestLimits, dropSession },
        util: { attrsToObj, anyValue, nanoToMs, clip, safeJson, isRedacted, toolSummary, findGitRoot, now },
        get stats() { return adapterStats(name); },
        HOME, MAX_OUTPUT, env: process.env,
        accountDirs: (agent) => (agent === 'codex' ? [...codexAccounts.keys()] : []), // registered account dirs of an agent
        log: (...m) => console.log(`[${name}]`, ...m),
      };
      const ad = factory(ctx);
      if (!ad || !AGENT_KINDS.includes(ad.name) || ad.name === 'claude') { console.error(`Adapter ${f}: invalid name`); continue; }
      name = ad.name;
      adapterStats(name);
      out.push(ad);
    } catch (e) { console.error(`Adapter ${f} failed to load:`, e.message); }
  }
  return out;
})();
adapterStats('claude');
for (const ad of ADAPTERS) { try { ad.start?.(); } catch (e) { console.error(`[${ad.name}] start failed:`, e.message); } }

// ---------------------------------------------------------------- HTTP
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (d) => { size += d.length; if (size > 64 * 1024 * 1024) { reject(new Error('too large')); req.destroy(); } else chunks.push(d); });
    req.on('end', () => {
      let buf = Buffer.concat(chunks);
      const enc = (req.headers['content-encoding'] || '').toLowerCase();
      try {
        if (enc === 'gzip') buf = zlib.gunzipSync(buf);
        else if (enc === 'deflate') buf = zlib.inflateSync(buf);
        else if (enc === 'br') buf = zlib.brotliDecompressSync(buf);
        resolve(buf);
      } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}

const INDEX = path.join(__dirname, 'public', 'index.html');
const OFFICE = path.join(__dirname, 'public', 'office.js');

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'POST' && url.pathname.startsWith('/v1/')) {
      const ct = (req.headers['content-type'] || '').toLowerCase();
      const buf = await readBody(req);
      if (ct.includes('protobuf')) {
        if (!stats.protobufWarned) { stats.protobufWarned = true; console.warn('[!] Received protobuf – please set OTEL_EXPORTER_OTLP_PROTOCOL=http/json.'); }
        res.writeHead(415, { 'content-type': 'application/json' }); return res.end('{"error":"use http/json"}');
      }
      const payload = buf.length ? JSON.parse(buf.toString('utf8')) : {};
      stats.lastIngest = now();
      if (url.pathname === '/v1/logs') ingestLogs(payload);
      else if (url.pathname === '/v1/traces') ingestTraces(payload);
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{}');
    }
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return fs.createReadStream(INDEX).pipe(res);
    }
    if (req.method === 'GET' && url.pathname === '/office.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
      return fs.createReadStream(OFFICE).pipe(res);
    }
    if (req.method === 'GET' && url.pathname === '/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
      const n = tileFeedParam(url.searchParams.get('feed'));
      send(res, 'snapshot', snapshot(n));
      clients.set(res, n); req.on('close', () => clients.delete(res));
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/state') {
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(snapshot()));
    }
    if (req.method === 'GET' && url.pathname === '/api/agent') {
      const ag = agents.get(url.searchParams.get('key') || '');
      if (!ag) { res.writeHead(404); return res.end('{}'); }
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(agentSummary(ag, true)));
    }
    if (req.method === 'GET' && url.pathname === '/api/result') {
      const ag = agents.get(url.searchParams.get('key') || '');
      if (!ag) { res.writeHead(404); return res.end('{}'); }
      const feedLen = ag.feed.length; // the client refetches when this changes
      const result = await agentResult(ag).catch(() => null);
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ result, feedLen }));
    }
    // Protection against other websites calling localhost: mutating calls need a custom header + matching origin
    if (req.method === 'POST' && url.pathname.startsWith('/api/') && url.pathname !== '/api/statusline') {
      const origin = req.headers.origin;
      const okOrigin = !origin || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) || allowedOrigins.has(origin);
      if (req.headers['x-agent-tiles'] !== '1' || !okOrigin) { res.writeHead(403); return res.end('{"error":"forbidden"}'); }
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/accounts/')) {
      const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      const agent = body.agent === 'codex' ? 'codex' : 'claude';
      const acc = body.dir ? accountOf(agent, body.dir) : null;
      const reply = (code, obj) => { dirtyMeta = true; res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (url.pathname === '/api/accounts/activate') {
        if (!acc) return reply(404, { error: 'unknown account' });
        fs.mkdirSync(BASE, { recursive: true });
        if (agent === 'codex') { fs.writeFileSync(ACTIVE_CODEX_FILE, acc.dir + '\n'); lastActiveCodex = acc.dir; }
        else { fs.writeFileSync(ACTIVE_FILE, acc.dir + '\n'); lastActive = acc.dir; }
        return reply(200, { ok: true });
      }
      if (url.pathname === '/api/accounts/rename') {
        if (!acc || !String(body.label || '').trim()) return reply(400, { error: 'name missing' });
        acc.label = String(body.label).trim().slice(0, 40); saveRegistry();
        return reply(200, { ok: true });
      }
      if (url.pathname === '/api/accounts/setup') {
        if (!acc) return reply(404, { error: 'unknown account' });
        const r = await runSetup(agent === 'codex' ? ['configure', '--codex', acc.dir] : ['configure', acc.dir]); loadAccounts();
        if (agent === 'claude') pollAuth(acc);
        return reply(r.ok ? 200 : 500, { ok: r.ok, out: r.out });
      }
      if (url.pathname === '/api/accounts/add') {
        const label = String(body.label || '').trim().slice(0, 40);
        if (!label) return reply(400, { error: 'name missing' });
        const prefix = agent === 'codex' ? '.codex-' : '.claude-';
        let dir = path.join(HOME, prefix + slug(label)); let n = 2;
        while (fs.existsSync(dir) || accounts.has(dir) || codexAccounts.has(dir)) dir = path.join(HOME, prefix + slug(label) + '-' + n++);
        fs.mkdirSync(dir, { recursive: true });
        const reg = readJson(ACCOUNTS_FILE, []); reg.push(agent === 'codex' ? { agent, dir, label } : { dir, label }); writeJsonAtomic(ACCOUNTS_FILE, reg);
        loadAccounts();
        const r = await runSetup(agent === 'codex' ? ['configure', '--codex', dir] : ['configure', dir]); loadAccounts();
        return reply(200, { ok: true, dir, agent, setup: r.ok, out: r.out, loginCommand: agent === 'codex' ? codexLoginCommand(dir) : loginCommand(dir) });
      }
      if (url.pathname === '/api/accounts/refresh') { loadAccounts(); pollAllAuth(); return reply(200, { ok: true }); }
      return reply(404, { error: 'unknown' });
    }
    if (req.method === 'POST' && url.pathname === '/api/clear') {
      runs.clear(); agents.clear(); byAgentId.clear(); dirty.clear();
      for (const [id, s] of sessions) if (!s.live) sessions.delete(id); else s.telemetry = false;
      for (const [c, n] of clients) send(c, 'snapshot', snapshot(n));
      res.writeHead(200); return res.end('{}');
    }
    if (req.method === 'POST' && url.pathname === '/api/sessions/remove') {
      const id = String(JSON.parse((await readBody(req)).toString('utf8') || '{}').id || '');
      const s = sessions.get(id);
      if (!s) { res.writeHead(404, { 'content-type': 'application/json' }); return res.end('{"error":"unknown session"}'); }
      for (const r of [...runs.values()]) if (r.sessionId === id) dropRun(r);
      for (const [k, ag] of agents) if (ag.sessionId === id) { if (ag.agentId) byAgentId.delete(ag.agentId); agents.delete(k); }
      sessions.delete(id); removedSessions.set(id, now());
      for (const [c, n] of clients) send(c, 'snapshot', snapshot(n));
      res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"ok":true}');
    }
    if (req.method === 'POST' && url.pathname === '/api/statusline') {
      const buf = await readBody(req);
      const cd = req.headers['x-claude-config-dir'] ? decodeURIComponent(String(req.headers['x-claude-config-dir'])) : null;
      ingestStatusline(JSON.parse(buf.toString('utf8') || '{}'), cd);
      res.writeHead(204); return res.end();
    }
    if (req.method === 'GET' && url.pathname === '/health') { res.writeHead(200); return res.end('ok'); }
    res.writeHead(404); res.end('not found');
  } catch (e) {
    console.error('Error in', req.method, url.pathname, e.message);
    if (!res.headersSent) res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: e.message }));
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') { console.error(`Port ${PORT} is in use – is the dashboard already running? (other port: PORT=4400 node server.js)`); process.exit(1); }
  throw e;
});
// Opened through "tailscale serve" (https://<machine>.<tailnet>.ts.net), the page has that origin.
// Only this machine's own tailnet name is allowed; ts.net names can't be pointed at localhost from outside.
function allowTailnetOrigin() {
  if (process.env.TAILSCALE_ORIGIN === '0') return;
  execFile('tailscale', ['status', '--json'], { timeout: 10000, windowsHide: true }, (err, stdout) => {
    if (err) return;
    try {
      const name = String(JSON.parse(stdout)?.Self?.DNSName || '').replace(/\.$/, '');
      if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/i.test(name)) return;
      allowedOrigins.add(`https://${name.toLowerCase()}`);
      console.log(`Tailnet origin:         https://${name.toLowerCase()}  (via "tailscale serve --bg ${PORT}")`);
    } catch {}
  });
}

server.listen(PORT, HOST, () => {
  console.log(`tessera running:        http://localhost:${PORT}/`);
  console.log(`OTLP endpoint:          http://localhost:${PORT}  (protocol http/json)`);
  console.log(`Session status:         ${POLL_SESSIONS ? `"${CLAUDE_BIN} agents --json" every 6 s` : 'off'}`);
  allowTailnetOrigin();
});

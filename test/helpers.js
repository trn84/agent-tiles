// Test harness: starts an isolated tessera server (temp HOME, own port, no polling) from a temp copy of the app,
// so tests can choose which adapters are loaded and never touch the real ~/.claude-agent-tiles.
//
//   const srv = await startServer({ adapters: ['codex'] });              // real adapters from adapters/
//   const srv = await startServer({ adapterSources: { 'x.js': code } }); // inline test adapters
//   await srv.post('/v1/logs', payload); const state = await srv.state(); await srv.stop();
//   srv.home  – the temp HOME (create ~/.codex/sessions etc. there BEFORE start via opts.prepare(home))
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const { spawn } = require('child_process');
const ROOT = path.join(__dirname, '..');

async function startServer(opts = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'tessera-test-'));
  const app = path.join(base, 'app'), home = path.join(base, 'home');
  fs.mkdirSync(path.join(app, 'adapters'), { recursive: true }); fs.mkdirSync(home);
  fs.copyFileSync(path.join(ROOT, 'server.js'), path.join(app, 'server.js'));
  fs.cpSync(path.join(ROOT, 'public'), path.join(app, 'public'), { recursive: true });
  if (fs.existsSync(path.join(ROOT, 'lib'))) fs.cpSync(path.join(ROOT, 'lib'), path.join(app, 'lib'), { recursive: true });
  for (const name of opts.adapters || []) fs.copyFileSync(path.join(ROOT, 'adapters', name + '.js'), path.join(app, 'adapters', name + '.js'));
  for (const [f, src] of Object.entries(opts.adapterSources || {})) fs.writeFileSync(path.join(app, 'adapters', f), src);
  if (opts.prepare) await opts.prepare(home);

  const port = 4400 + Math.floor(Math.random() * 500);
  const proc = spawn(process.execPath, [path.join(app, 'server.js')], { env: { ...process.env, ...(opts.env || {}), HOME: home, PORT: String(port), POLL_SESSIONS: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; proc.stdout.on('data', (d) => { out += d; }); proc.stderr.on('data', (d) => { out += d; });
  const url = (p) => `http://127.0.0.1:${port}${p}`;
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(url('/health'))).ok) break; } catch { /* not yet */ }
    if (proc.exitCode != null) throw new Error('server exited: ' + out);
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    home, port, url,
    get output() { return out; },
    post: (p, body, headers = {}) => fetch(url(p), { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) }),
    state: async () => (await fetch(url('/api/state'))).json(),
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    // polls /api/state until fn(state) is truthy (or timeout) and returns the last state
    async until(fn, timeoutMs = 6000) { const end = Date.now() + timeoutMs; let s; do { s = await this.state(); if (fn(s)) return s; await this.wait(150); } while (Date.now() < end); return s; },
    async stop() { proc.kill(); await new Promise((r) => (proc.exitCode != null ? r() : proc.once('exit', r))); fs.rmSync(base, { recursive: true, force: true }); },
  };
}

// OTLP attribute helpers for building payloads
const kv = (o) => Object.entries(o).filter(([, v]) => v != null).map(([key, v]) => ({ key, value: typeof v === 'number' ? (Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v }) : typeof v === 'boolean' ? { boolValue: v } : { stringValue: String(v) } }));
const nano = (ms) => String(BigInt(ms) * 1000000n);
function makeRepo(dir, branch = 'main') {
  fs.mkdirSync(path.join(dir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.git', 'HEAD'), `ref: refs/heads/${branch}\n`);
  return dir;
}

module.exports = { startServer, kv, nano, makeRepo };

#!/usr/bin/env node
// Status line forwarder for tessera.
// Claude Code runs this as its statusLine command and passes session data as JSON on stdin –
// including the official usage limits (rate_limits.five_hour / seven_day). This script
//   1. sends the JSON to the local dashboard (without waiting if it isn't running),
//   2. runs your previous status line with the same data and prints its output unchanged,
//      or – if you had none – prints a short line with the limits.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const { spawn } = require('child_process');

// ~/.tessera; an install from before the rename that setup has not moved yet still uses ~/.claude-agent-tiles
const BASE = [path.join(os.homedir(), '.tessera'), path.join(os.homedir(), '.claude-agent-tiles')].find((d) => fs.existsSync(d)) || path.join(os.homedir(), '.tessera');
let cfg = {};
try { cfg = JSON.parse(fs.readFileSync(path.join(BASE, 'installed.json'), 'utf8')); } catch { /* defaults */ }
const PORT = Number(cfg.port || process.env.AGENT_TILES_PORT || 4318);
// Which account? Claude Code passes CLAUDE_CONFIG_DIR on to the status line; otherwise it's the default dir.
const CONFIG_DIR = path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'));
const dirCfg = (cfg.dirs && (cfg.dirs[CONFIG_DIR] || Object.entries(cfg.dirs).find(([d]) => path.resolve(d) === CONFIG_DIR)?.[1])) || {};

let pending = 1; let exitCode = 0;
const done = (code) => { if (code != null) exitCode = code; if (--pending <= 0) process.exit(exitCode); };
setTimeout(() => process.exit(exitCode), 1500).unref(); // never block longer than necessary

const chunks = [];
process.stdin.on('data', (d) => chunks.push(d));
process.stdin.on('end', () => {
  const input = Buffer.concat(chunks);
  pending++; forward(input);
  const orig = dirCfg.origStatusLine && dirCfg.origStatusLine.command;
  if (orig) runOriginal(orig, input);
  else printDefault(input);
});

function forward(input) {
  try {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/statusline', method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': input.length, 'x-claude-config-dir': encodeURIComponent(CONFIG_DIR) }, timeout: 400 });
    let fin = false; const f = () => { if (!fin) { fin = true; done(); } };
    req.on('response', (res) => { res.resume(); res.on('end', f); });
    req.on('error', f); req.on('timeout', () => { req.destroy(); f(); });
    req.end(input);
  } catch { done(); }
}

function runOriginal(command, input) {
  const child = spawn(command, { shell: true, stdio: ['pipe', 'inherit', 'inherit'], env: process.env });
  child.on('error', () => done(0));
  child.on('exit', (code) => done(code ?? 0));
  child.stdin.on('error', () => {});
  child.stdin.end(input);
}

function printDefault(input) {
  let d = {};
  try { d = JSON.parse(input.toString('utf8')); } catch { /* empty */ }
  const parts = [];
  if (d.model?.display_name) parts.push(d.model.display_name);
  if (d.context_window?.used_percentage != null) parts.push(`ctx ${Math.round(d.context_window.used_percentage)}%`);
  const rl = d.rate_limits || {};
  const fmt = (w, label) => {
    if (!w || w.used_percentage == null) return;
    const t = w.resets_at ? new Date(w.resets_at * 1000) : null;
    const hm = t ? t.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '';
    const when = t ? (t - Date.now() < 86400000 ? hm : t.toLocaleDateString(undefined, { weekday: 'short' }) + ' ' + hm) : '';
    parts.push(`${label} ${Math.round(w.used_percentage)}%${when ? ' ↻' + when : ''}`);
  };
  fmt(rl.five_hour, '5h'); fmt(rl.seven_day, 'week');
  process.stdout.write(parts.join(' · ') + '\n', () => done(0));
}

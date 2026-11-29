#!/usr/bin/env node
// Claude Code regression check: replays fixed telemetry into a fresh server (temp HOME, own port)
// and compares the normalized /api/state with test/baseline/claude-state.json.
//   node test/regression.js            compare (exit 1 on difference)
//   node test/regression.js --update   write a new baseline
'use strict';
const fs = require('fs'), path = require('path'), os = require('os');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const BASELINE = path.join(__dirname, 'baseline', 'claude-state.json');
const UPDATE = process.argv.includes('--update');
const net = require('net');
// A port the OS reports as free (a fixed range could hit a real dashboard, e.g. on 4318, and post the fixture into it)
const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
let PORT;
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'tessera-reg-'));
const T0 = Date.UTC(2026, 0, 1, 9, 0, 0);

const kv = (o) => Object.entries(o).filter(([, v]) => v != null).map(([key, v]) => ({ key, value: typeof v === 'number' ? (Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v }) : typeof v === 'boolean' ? { boolValue: v } : { stringValue: String(v) } }));
const nano = (ms) => String(BigInt(ms) * 1000000n);

function fixture(repo) {
  const sid = '11111111-1111-4111-8111-111111111111';
  const res = { attributes: kv({ 'service.name': 'claude-code', 'service.version': '2.1.332', 'project.dir': repo }) };
  let seq = 0;
  const log = (t, name, attrs) => ({ timeUnixNano: nano(T0 + t), body: { stringValue: 'claude_code.' + name },
    attributes: kv({ 'session.id': sid, 'user.email': 'dev@example.test', 'event.name': name, 'event.timestamp': new Date(T0 + t).toISOString(), 'event.sequence': seq++, ...attrs }) });
  const SUB = { agent_id: 'asub0001', parent_agent_id: null };
  const WF = { agent_id: 'awf00001', 'workflow.run_id': 'wf_fixed', 'workflow.name': 'audit' };
  const body = JSON.stringify({ messages: [{ role: 'user', content: [{ type: 'text', text: '<system-reminder>x</system-reminder>' }, { type: 'text', text: 'Explore the search index' }] }] });
  const logs = [
    log(0, 'user_prompt', { prompt: 'Fix the search', prompt_text: 'Fix the search' }),
    log(100, 'api_request', { model: 'claude-opus-5-5', cost_usd: 0.0125, input_tokens: 1200, output_tokens: 300, cache_read_tokens: 9000, cache_creation_tokens: 100, query_source: 'repl_main_thread' }),
    log(150, 'api_request', { model: 'claude-haiku-5-5', cost_usd: 0.5, query_source: 'generate_session_title' }), // side query: ignored
    log(200, 'assistant_response', { response: 'Looking at it.' }),
    log(300, 'tool_result', { tool_name: 'Bash', tool_use_id: 'toolu_1', success: 'true', duration_ms: 42, tool_input: JSON.stringify({ command: 'npm test' }), tool_parameters: '{}' }),
    log(400, 'tool_result', { tool_name: 'Read', tool_use_id: 'toolu_2', success: 'false', duration_ms: 5, tool_input: JSON.stringify({ file_path: '/x/missing.ts' }), error: 'ENOENT' }),
    log(500, 'tool_decision', { decision: 'reject', tool_name: 'Write', source: 'user' }),
    log(600, 'api_request_body', { ...SUB, body, query_source: 'agent:custom' }),
    log(700, 'api_request', { ...SUB, 'agent.name': 'Explore', model: 'claude-haiku-5-5', cost_usd: 0.002, input_tokens: 100, output_tokens: 50, query_source: 'agent:custom' }),
    log(800, 'tool_result', { ...SUB, tool_name: 'Grep', tool_use_id: 'toolu_3', success: 'true', tool_input: JSON.stringify({ pattern: 'normalize', path: 'src' }) }),
    log(900, 'assistant_response', { ...SUB, response: 'Found it.' }),
    log(1000, 'subagent_completed', { agent_type: 'Explore', total_tool_uses: 1, duration_ms: 4000 }),
    log(1100, 'api_request', { ...WF, model: 'claude-sonnet-5-5', cost_usd: 0.01, query_source: 'agent:custom' }),
    log(1200, 'api_error', { ...WF, error: 'overloaded', status_code: 529 }),
    log(1300, 'compaction', {}),
    log(1400, 'plugin_loaded', {}),
  ];
  const span = { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), name: 'claude_code.tool', kind: 1, startTimeUnixNano: nano(T0 + 250), endTimeUnixNano: nano(T0 + 292),
    attributes: kv({ 'session.id': sid, tool_name: 'Bash', tool_use_id: 'toolu_1', duration_ms: 42 }),
    events: [{ name: 'tool.output', timeUnixNano: nano(T0 + 292), attributes: kv({ output: 'Tests: 2 passed', bash_command: 'npm' }) }] };
  return {
    logs: { resourceLogs: [{ resource: res, scopeLogs: [{ scope: { name: 'com.anthropic.claude_code.events' }, logRecords: logs }] }] },
    traces: { resourceSpans: [{ resource: res, scopeSpans: [{ scope: { name: 'com.anthropic.claude_code.tracing' }, spans: [span] }] }] },
    statusline: { session_id: sid, session_name: 'fix-search', model: { display_name: 'Opus 5.5' }, workspace: { project_dir: repo }, context_window: { used_percentage: 12 } },
  };
}

// Drop values that legitimately differ between runs
function normalize(state) {
  const since = Date.now() - 10 * 60 * 1000; // wall-clock timestamps (e.g. from the status line) vary per run
  const s = JSON.parse(JSON.stringify(state).split(HOME).join('<HOME>'), (k, v) => (typeof v === 'number' && v > since && v < 4e12 ? '<now>' : v));
  delete s.now;
  const ad = s.stats.adapters || {};
  s.stats = { logs: s.stats.logs, spans: s.stats.spans, adapters: { claude: ad.claude, unknown: ad.unknown } }; // other adapters have their own tests
  for (const a of s.accounts || []) { delete a.limits; delete a.lastUsed; }
  s.sessions.sort((x, y) => x.id.localeCompare(y.id));
  s.runs.sort((x, y) => x.key.localeCompare(y.key));
  s.agents.sort((x, y) => x.key.localeCompare(y.key));
  return s;
}

async function main() {
  const repo = path.join(HOME, 'repo');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  PORT = await freePort();
  const srv = spawn(process.execPath, [path.join(ROOT, 'server.js')], { env: { ...process.env, HOME, PORT: String(PORT), POLL_SESSIONS: '0' }, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '', out = ''; srv.stderr.on('data', (d) => { err += d; }); srv.stdout.on('data', (d) => { out += d; });
  const url = (p) => `http://127.0.0.1:${PORT}${p}`;
  try {
    // wait for this server's own "running" line, so nothing is ever posted to another server on the same port
    for (let i = 0; i < 100 && srv.exitCode == null && !out.includes('tessera running'); i++) await new Promise((r) => setTimeout(r, 50));
    if (!out.includes('tessera running')) throw new Error('server did not start: ' + err + out);
    const f = fixture(repo);
    const post = (p, b) => fetch(url(p), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
    await post('/v1/logs', f.logs); await post('/v1/traces', f.traces); await post('/api/statusline', f.statusline);
    // a service no adapter claims: must be counted as skipped and create no session
    const other = { attributes: kv({ 'service.name': 'some-other-service' }) };
    await post('/v1/logs', { resourceLogs: [{ resource: other, scopeLogs: [{ scope: { name: 'x' }, logRecords: [{ timeUnixNano: nano(T0), body: { stringValue: 'hello' }, attributes: kv({ 'session.id': 'zzz' }) }] }] }] });
    await post('/v1/traces', { resourceSpans: [{ resource: other, scopeSpans: [{ scope: { name: 'x' }, spans: [{ name: 'op', startTimeUnixNano: nano(T0), endTimeUnixNano: nano(T0) }] }] }] });
    await new Promise((r) => setTimeout(r, 300));
    const got = normalize(await (await fetch(url('/api/state'))).json());
    if (err.trim()) throw new Error('server stderr: ' + err);
    if (UPDATE || !fs.existsSync(BASELINE)) {
      fs.mkdirSync(path.dirname(BASELINE), { recursive: true });
      fs.writeFileSync(BASELINE, JSON.stringify(got, null, 2) + '\n');
      console.log('baseline written:', path.relative(ROOT, BASELINE));
      return 0;
    }
    const want = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
    const diff = [];
    const walk = (x, y, p) => {
      if (diff.length >= 40) return;
      if (x && y && typeof x === 'object' && typeof y === 'object') {
        for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) walk(x[k], y[k], `${p}${Array.isArray(x) ? `[${k}]` : '.' + k}`);
      } else if (JSON.stringify(x) !== JSON.stringify(y)) diff.push(`  ${p}: ${JSON.stringify(x)} -> ${JSON.stringify(y)}`);
    };
    walk(want, got, '');
    if (!diff.length) { console.log('✓ Claude regression: state matches baseline'); return 0; }
    console.error('✗ Claude regression: state differs from baseline (baseline -> now)\n' + diff.join('\n'));
    return 1;
  } finally { srv.kill(); fs.rmSync(HOME, { recursive: true, force: true }); }
}
main().then((c) => process.exit(c), (e) => { console.error(e); process.exit(1); });

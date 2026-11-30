#!/usr/bin/env node
// Replays made-up coding-agent sessions into the dashboard:
//   project "shop-backend": Claude Code with an ultracode workflow (13 agents)
//   project "docs-site":    all five agents – Claude Code whose main agent starts three Explore subagents, Codex, pi, opencode, Antigravity (with subagent)
//   project "ml-pipeline":  a Claude Code training run in the background, a subagent that sleeps until the checkpoint exists
// Claude Code and opencode arrive as OTLP (formats as in Claude Code 2.1.332 / opencode 2.4.2); Codex, pi and Antigravity are
// written as session files into the demo dir – start the server with `npm run demo:server` so it reads them.
// Claude Code tools first show up as running (API response body), their result follows later; subagents hand back a result.
// The demo repos are created in the temp dir. Usage: node test/simulate.js [--fast]
'use strict';
const fs = require('fs'), path = require('path'), os = require('os'), crypto = require('crypto');
const PORT = process.env.PORT || 4318;
const FAST = process.argv.includes('--fast');
const DEMO = path.join(os.tmpdir(), 'agent-tiles-demo');

function makeRepo(name, branch) {
  const d = path.join(DEMO, name);
  fs.mkdirSync(path.join(d, '.git'), { recursive: true });
  fs.writeFileSync(path.join(d, '.git', 'HEAD'), `ref: refs/heads/${branch}\n`);
  return d;
}
const val = (v) => (Array.isArray(v) ? { arrayValue: { values: v.map(val) } } : typeof v === 'number' ? (Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v }) : typeof v === 'boolean' ? { boolValue: v } : { stringValue: String(v) });
const kv = (o) => Object.entries(o).filter(([, v]) => v != null).map(([key, v]) => ({ key, value: val(v) }));
const sleep = (ms) => new Promise((r) => setTimeout(r, FAST ? ms / 8 : ms));
const rnd = (a, b) => a + Math.random() * (b - a);
const hex = (n) => crypto.randomBytes(n).toString('hex');
async function post(p, body, headers = {}) {
  const r = await fetch(`http://127.0.0.1:${PORT}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(p + ' ' + r.status + ' ' + await r.text());
}
const clean = (A) => { const c = { ...A }; delete c._type; return c; };
const src = (A) => (A.agent_id ? { 'agent.name': A._type || 'general-purpose', query_source: 'agent:custom' } : { query_source: 'repl_main_thread' });

// Usage limits of an account without a session (as if one of its terminal sessions had reported them earlier)
function limits(acc, five, week) {
  const t = Math.floor(Date.now() / 1000);
  return post('/api/statusline', { rate_limits: { five_hour: { used_percentage: five, resets_at: t + 3 * 3600 }, seven_day: { used_percentage: week, resets_at: t + 4 * 86400 } } },
    { 'x-claude-config-dir': encodeURIComponent(acc.configDir) });
}

// One simulated Claude Code session
// acc = { configDir, email } – the account the session belongs to (optional)
function Session(dir, acc = {}) {
  const id = crypto.randomUUID(); let seq = 0;
  // project.dir is an optional resource attribute (see README). Real sessions are matched via ~/.claude/projects.
  const resource = { attributes: kv({ 'service.name': 'claude-code', 'service.version': '2.1.332', 'project.dir': dir }) };
  const std = () => ({ 'session.id': id, 'user.id': 'sim', 'terminal.type': 'xterm', 'user.email': acc.email });
  const S = {
    id,
    log(name, attrs) {
      const t = Date.now();
      return post('/v1/logs', { resourceLogs: [{ resource, scopeLogs: [{ scope: { name: 'com.anthropic.claude_code.events' }, logRecords: [{
        timeUnixNano: String(BigInt(t) * 1000000n), body: { stringValue: 'claude_code.' + name },
        attributes: kv({ ...std(), 'event.name': name, 'event.timestamp': new Date(t).toISOString(), 'event.sequence': seq++, ...attrs }) }] }] }] });
    },
    span(attrs, start, end, events) {
      return post('/v1/traces', { resourceSpans: [{ resource, scopeSpans: [{ scope: { name: 'com.anthropic.claude_code.tracing' }, spans: [{
        traceId: hex(16), spanId: hex(8), name: 'claude_code.tool', kind: 1,
        startTimeUnixNano: String(BigInt(start) * 1000000n), endTimeUnixNano: String(BigInt(end) * 1000000n), attributes: kv({ ...std(), ...attrs }),
        events: (events || []).map((e) => ({ name: 'tool.output', timeUnixNano: String(BigInt(end) * 1000000n), attributes: kv(e) })) }] }] }] });
    },
    async request(A, prompt, model = 'claude-sonnet-5-5') {
      // inline body as with OTEL_LOG_RAW_API_BODIES=1: "messages" first, then a huge system prompt, cut at 60 KB
      if (prompt && A.agent_id) {
        const body = JSON.stringify({ model, messages: [{ role: 'user', content: [{ type: 'text', text: '<system-reminder>\nContext …\n</system-reminder>' }, { type: 'text', text: prompt }] }, { role: 'system', content: [{ type: 'text', text: '# Environment …' }] }], system: 'x'.repeat(90000) }).slice(0, 61440);
        await S.log('api_request_body', { ...clean(A), body, body_truncated: 'true', model, query_source: 'agent:custom' });
      }
      await sleep(rnd(300, 900));
      await S.log('api_request', { ...clean(A), model, cost_usd: +rnd(0.004, 0.03).toFixed(4), input_tokens: Math.round(rnd(200, 2000)),
        output_tokens: Math.round(rnd(80, 900)), cache_read_tokens: Math.round(rnd(8000, 30000)), duration_ms: Math.round(rnd(800, 4000)), ...src(A) });
    },
    // The model asks for one or more tools: they show up as running until their result arrives
    async start(A, calls) {
      const ts = calls.map(([name, input]) => ({ tid: 'toolu_' + hex(10), name, input, start: Date.now() }));
      const body = JSON.stringify({ model: 'claude-sonnet-5-5', id: 'msg_' + hex(10), type: 'message', role: 'assistant',
        content: ts.map((t) => ({ type: 'tool_use', id: t.tid, name: t.name, input: t.input })) });
      await S.log('api_response_body', { ...clean(A), body, ...src(A) });
      return ts;
    },
    async finish(A, t, output, ok = true) {
      const end = Date.now(); const { tid, name, input, start } = t;
      const params = name === 'Bash' ? { bash_command: input.command.split(' ')[0], full_command: input.command } : {};
      const ev = name === 'Edit' ? { diff: output, file_path: input.file_path } : name === 'Read' ? { content: output, file_path: input.file_path } : { output, bash_command: input.command };
      const s = () => S.span({ ...clean(A), tool_name: name, tool_use_id: tid, duration_ms: end - start }, start, end, output ? [ev] : []);
      const l = () => S.log('tool_result', { ...clean(A), tool_name: name, tool_use_id: tid, success: ok ? 'true' : 'false', duration_ms: end - start,
        tool_input: JSON.stringify(input), tool_parameters: JSON.stringify(params), ...(ok ? {} : { error: 'Exit code 1', error_type: 'ShellError' }) });
      if (Math.random() < 0.5) { await s(); await l(); } else { await l(); await s(); }
    },
    async tool(A, name, input, output, ok = true, ms = rnd(200, 1500)) {
      const [t] = await S.start(A, [[name, input]]); await sleep(ms); await S.finish(A, t, output, ok);
    },
    handback(A, message) { return S.tool(A, 'SubagentHandback', { message }, '', true, 120); },
    say(A, text) { return S.log('assistant_response', { ...clean(A), response: text }); },
    user(text) { return S.log('user_prompt', { prompt: text, prompt_text: text, 'prompt.id': crypto.randomUUID() }); },
    // like statusline.js: data Claude Code passes to the status line (incl. official limits)
    statusline(name, ctx, five, week) {
      const t = Math.floor(Date.now() / 1000);
      return post('/api/statusline', { session_id: id, session_name: name, model: { display_name: 'Opus 5.5' },
        workspace: { project_dir: dir, current_dir: dir }, context_window: { used_percentage: ctx },
        rate_limits: { five_hour: { used_percentage: five, resets_at: t + 2 * 3600 + 1240 }, seven_day: { used_percentage: week, resets_at: t + 3 * 86400 + 7000 } } },
        acc.configDir ? { 'x-claude-config-dir': encodeURIComponent(acc.configDir) } : {});
    },
  };
  return S;
}

// ---------------------------------------------------------------- Project 1: workflow
async function shopWorkflow(S) {
  const run = 'wf_' + hex(6);
  const W = () => ({ agent_id: 'a' + hex(8), 'workflow.run_id': run, 'workflow.name': 'audit-routes', _type: 'general-purpose' });
  const files = ['users', 'orders', 'admin', 'payments', 'auth', 'reports', 'webhooks', 'search'].map((f) => `src/routes/${f}.ts`);
  await S.user('ultracode: audit every API endpoint under src/routes/ for missing auth checks');
  await S.request({}, null, 'claude-opus-5-5');
  await S.say({}, 'I\'ll write a workflow: phase 1 finds the route files, phase 2 audits each file, phase 3 has every finding independently refuted.');
  await S.tool({}, 'Workflow', { name: 'audit-routes' }, '', true, 300);
  const D = W();
  await S.request(D, 'List every .ts file under src/routes/. Return JSON {files: string[]}.');
  await S.tool(D, 'Glob', { pattern: 'src/routes/**/*.ts' }, files.join('\n'));
  await S.handback(D, JSON.stringify({ files }));
  await Promise.all(files.map(async (file, i) => {
    const A = W(); const name = path.basename(file, '.ts');
    const prompt = `Audit ${file} for missing authentication checks. List every route with method, path and whether an auth middleware call precedes it. Return JSON.`;
    await sleep(i * 900);
    await S.request(A, prompt);
    await S.tool(A, 'Read', { file_path: '/repo/' + file }, `import { Router } from 'express';\nimport { requireAuth } from '../middleware/auth';\n\nconst r = Router();\nr.get('/', requireAuth, list);\nr.post('/', create);   // <- no requireAuth\nr.delete('/:id', requireAuth, remove);\nexport default r;`);
    await S.request(A, null);
    await S.tool(A, 'Grep', { pattern: 'requireAuth', path: file }, `5:r.get('/', requireAuth, list);\n7:r.delete('/:id', requireAuth, remove);`);
    if (i === 5) await S.tool(A, 'Bash', { command: `npx ts-node scripts/check-route.ts ${file}` }, "Error: Cannot find module 'scripts/check-route.ts'", false);
    await S.tool(A, 'Bash', { command: `npx vitest run test/routes/${name}.test.ts` }, ` ✓ test/routes/${name}.test.ts (3 tests) 412ms\n\n Test Files  1 passed (1)\n      Tests  3 passed (3)`, true, rnd(3500, 9000));
    await sleep(rnd(1200, 3000)); // thinking
    await S.handback(A, `${file}: 1 of 3 routes without an auth check.\n\n| method | path | auth |\n|---|---|---|\n| GET | / | requireAuth |\n| POST | / | **missing** |\n| DELETE | /:id | requireAuth |`);
  }));
  await Promise.all(files.slice(0, 4).map(async (file, i) => {
    const A = W(); const prompt = `Try to refute the finding: ${file} has no auth check on POST /. Also check global middleware in src/app.ts.`;
    await sleep(i * 500);
    await S.request(A, prompt);
    await S.tool(A, 'Read', { file_path: '/repo/src/app.ts' }, "app.use(express.json());\napp.use('/api', apiRouter);   // no global auth");
    await S.tool(A, 'Bash', { command: `curl -s -X POST localhost:3000/api/${path.basename(file, '.ts')} -o /dev/null -w '%{http_code}'` }, '201', true, rnd(2000, 4000));
    await S.handback(A, `Finding confirmed: POST /api/${path.basename(file, '.ts')} without a token returns 201. There is no global auth middleware in src/app.ts.`);
  }));
  await S.request({}, null, 'claude-opus-5-5');
  await S.say({}, '4 confirmed findings: POST routes in users, orders, admin and payments have no auth check.');
}

// ---------------------------------------------------------------- Project 2: main agent with subagents
async function docsSession(S) {
  await S.user('Find out why search on the docs site finds nothing for accented words like “café”, and propose a fix.');
  await S.request({}, null, 'claude-opus-5-5');
  await S.say({}, 'I\'ll look at this from three angles in parallel: index building, query normalization and the tests.');
  const sub = (prompt) => ({ A: { agent_id: 'a' + hex(8), _type: 'Explore' }, prompt });
  const jobs = [
    sub('Investigate how the search index is built in scripts/build-index.ts. Are words normalized (NFC/NFD, lowercase)?'),
    sub('Check src/search/query.ts: how is user input normalized before searching?'),
    sub('Find existing tests for search and run them.'),
  ];
  const calls = await S.start({}, jobs.map((j) => ['Agent', { subagent_type: 'Explore', description: j.prompt.slice(0, 40), prompt: j.prompt }]));
  await Promise.all(jobs.map(async ({ A, prompt }, i) => {
    await sleep(i * 300);
    await S.request(A, prompt, 'claude-haiku-5-5');
    if (i === 0) {
      await S.tool(A, 'Read', { file_path: 'scripts/build-index.ts' }, "const words = text.toLowerCase().split(/\\W+/);\n// \\W splits on é, ï, ü!\nindex.add(words);", true, 600);
      await sleep(3500);
      await S.handback(A, 'Found it: `split(/\\W+/)` treats accented letters as separators, so “café” is indexed as “caf”.');
    } else if (i === 1) {
      await S.tool(A, 'Grep', { pattern: 'normalize', path: 'src/search' }, 'src/search/query.ts:12:  return q.normalize("NFD").toLowerCase();', true, 500);
      await sleep(5000);
      await S.handback(A, 'The query is normalized to NFD, the index not at all. The two never match for accented words.');
    } else {
      await S.tool(A, 'Bash', { command: 'npm test -- search' }, ' PASS  test/search.test.ts\n  ✓ finds exact title (4 ms)\n  ✓ ranks headings higher (2 ms)\n\nTests: 2 passed, 2 total', true, 8000);
      await sleep(1500);
      await S.handback(A, 'Both search tests pass, but there is no test with accented characters.');
    }
    await S.finish({}, calls[i], '');
  }));
  await S.request({}, null, 'claude-opus-5-5');
  await S.tool({}, 'Edit', { file_path: 'scripts/build-index.ts' }, '- const words = text.toLowerCase().split(/\\W+/);\n+ const words = text.normalize("NFC").toLowerCase().split(/[^\\p{L}\\p{N}]+/u);');
  await S.tool({}, 'Bash', { command: 'npm test' }, ' PASS  test/search.test.ts\n  ✓ finds exact title\n  ✓ ranks headings higher\n  ✓ finds “café” (new)\n\nTests: 3 passed, 3 total', true, 6000);
  await S.say({}, 'Fix applied: index and query now use the same normalization, splitting by Unicode classes. Added a test for “café”.');
}

// ---------------------------------------------------------------- Project 3: background work
async function mlSession(S) {
  await S.user('Train the baseline and evaluate it on the holdout set.');
  await S.request({}, null, 'claude-opus-5-5');
  await S.say({}, 'Training runs in the background. Meanwhile one subagent prepares the holdout split, another waits for the checkpoint and evaluates it.');
  await S.tool({}, 'Bash', { command: 'python train.py --config baseline.yaml --epochs 30', run_in_background: true }, 'Command running in background (id b7k2p9)', true, 60);
  const prep = { agent_id: 'a' + hex(8), _type: 'general-purpose' }, ev = { agent_id: 'a' + hex(8), _type: 'general-purpose' };
  const calls = await S.start({}, [['Agent', { description: 'Prepare the holdout split' }], ['Agent', { description: 'Evaluate the checkpoint' }]]);
  await Promise.all([
    (async () => {
      await S.request(prep, 'Prepare a stratified 10 % holdout split of data/clean.parquet and write it to data/holdout.parquet.');
      await S.tool(prep, 'Bash', { command: 'python scripts/split.py --holdout 0.1 --stratify label' }, 'train: 45 000 rows\nholdout: 5 000 rows\nwrote data/holdout.parquet', true, 9000);
      await sleep(1500);
      await S.handback(prep, 'Holdout split written: 5 000 of 50 000 rows (10 %), stratified by label.');
      await S.finish({}, calls[0], '');
    })(),
    (async () => {
      await sleep(400);
      await S.request(ev, 'Wait until runs/baseline/last.pt exists, then evaluate it on data/holdout.parquet.');
      await S.tool(ev, 'Bash', { command: 'sleep 24 && python eval.py --ckpt runs/baseline/last.pt --data data/holdout.parquet', run_in_background: true }, 'Command running in background (id c4m8x1)', true, 40);
      await S.say(ev, 'The checkpoint is written in about 20 s. I started the evaluation in the background and wait for it.');
      await sleep(24000);
      await S.request(ev, null);
      await S.tool(ev, 'Read', { file_path: 'runs/baseline/eval.json' }, '{ "accuracy": 0.913, "f1": 0.897, "auc": 0.958 }', true, 300);
      await S.handback(ev, 'Holdout results of the baseline: accuracy 0.913, F1 0.897, AUC 0.958.');
      await S.finish({}, calls[1], '');
    })(),
  ]);
  await S.request({}, null, 'claude-opus-5-5');
  await S.say({}, 'Baseline on the holdout set: accuracy 0.913, F1 0.897. Training keeps running in the background for the remaining epochs.');
}

// ---------------------------------------------------------------- Other agents
const CODEX_HOME = path.join(DEMO, 'codex-home'), PI_DIR = path.join(DEMO, 'pi-agent'), AG_HOME = path.join(DEMO, 'antigravity-home'); // same paths as test/demo-server.js
const nano = (ms) => String(BigInt(ms) * 1000000n);
const append = (file, obj) => fs.appendFileSync(file, JSON.stringify(obj) + '\n');

// Codex: rollout file as written by codex-cli 0.172 ($CODEX_HOME/sessions/YYYY/MM/DD/rollout-…-<id>.jsonl)
function CodexSession(dir, branch) {
  const id = crypto.randomUUID(); const d = new Date(); let ord = 0;
  const day = path.join(CODEX_HOME, 'sessions', String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
  fs.mkdirSync(day, { recursive: true });
  const file = path.join(day, `rollout-${d.toISOString().slice(0, 19).replace(/:/g, '-')}-${id}.jsonl`);
  const w = (type, payload) => append(file, { timestamp: new Date().toISOString(), ordinal: ord++, type, payload });
  const item = (it, started = Date.now()) => w('event_msg', { type: 'item_completed', thread_id: id, turn_id: 'turn-1', item: it, started_at_ms: started, completed_at_ms: Date.now() });
  return {
    start() {
      w('session_meta', { session_id: id, id, timestamp: new Date().toISOString(), cwd: dir, originator: 'codex-tui', cli_version: '0.172.0', source: 'cli', model_provider: 'openai', git: { branch } });
      w('turn_context', { turn_id: 'turn-1', cwd: dir, approval_policy: 'on-request', model: 'gpt-5.5-codex', effort: 'medium' });
    },
    user: (text) => item({ type: 'UserMessage', id: 'u-' + hex(4), content: [{ type: 'text', text, text_elements: [] }] }),
    say: (text, final) => item({ type: 'AgentMessage', id: 'msg_' + hex(12), content: [{ type: 'Text', text }], phase: final ? 'final_answer' : 'commentary' }),
    async cmd(command, output, code = 0) {
      const s = Date.now(); await sleep(rnd(300, 1200));
      item({ type: 'CommandExecution', id: 'exec-' + crypto.randomUUID(), process_id: '1', command: ['/bin/zsh', '-lc', command], cwd: 'file://' + dir,
        source: 'unified_exec_startup', status: 'completed', aggregated_output: output, exit_code: code, duration: { secs: 0, nanos: (Date.now() - s) * 1000000 } }, s);
    },
    patch: (f, diff) => item({ type: 'FileChange', id: 'call_' + hex(12), changes: { [path.join(dir, f)]: { type: 'update', unified_diff: diff, move_path: null } }, status: 'completed', stdout: 'Success.' }),
    tokens: (input, cached, output) => w('token_usage_record', { thread_id: id, turn_id: 'turn-1', session_id: id, response_id: 'resp_' + hex(4),
      usage: { input_tokens: input, cached_input_tokens: cached, cache_write_input_tokens: 0, output_tokens: output, reasoning_output_tokens: 0, total_tokens: input + output } }),
    // plan limits as in codex token_count events (5 h and weekly window)
    limits: (p5, pw) => w('event_msg', { type: 'token_count', info: null, rate_limits: { limit_id: 'codex', limit_name: null,
      primary: { used_percent: p5, window_minutes: 300, resets_at: Math.floor(Date.now() / 1000) + 2 * 3600 },
      secondary: { used_percent: pw, window_minutes: 10080, resets_at: Math.floor(Date.now() / 1000) + 3 * 86400 },
      credits: { has_credits: false, unlimited: false, balance: '0' }, plan_type: 'plus', rate_limit_reached_type: null } }),
  };
}
async function codexFlow(C) {
  C.start();
  C.user('Add a unit test for the slugify helper with umlauts and make it pass.');
  C.tokens(5200, 4100, 60); await sleep(800);
  C.say('I\'ll look at the helper and run its tests first.');
  await C.cmd('rg -n "export function slugify" src', 'src/util/slug.ts:3:export function slugify(s: string) {');
  await C.cmd('npm test -- slug', ' FAIL  test/slug.test.ts\n  ✕ keeps umlauts (4 ms)\n    Expected: "uber-uns"\n    Received: "ber-uns"', 1);
  C.tokens(6900, 5200, 240); await sleep(900);
  C.patch('src/util/slug.ts', '@@ -3,3 +3,3 @@\n-  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-");\n+  return s.normalize("NFKD").replace(/\\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "-");');
  await C.cmd('npm test -- slug', ' PASS  test/slug.test.ts\n  ✓ keeps umlauts (3 ms)\n  ✓ trims dashes (1 ms)');
  C.tokens(7400, 6800, 120);
  C.limits(37, 18);
  C.say('slugify now strips diacritics before lowercasing; the new test passes.', true);
}

// pi: session file as written by pi 0.82 (<agentDir>/sessions/--<cwd>--/<ts>_<uuid>.jsonl), entries form a tree
function PiSession(dir) {
  const id = crypto.randomUUID(); let last = null;
  const sdir = path.join(PI_DIR, 'sessions', '--' + dir.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-') + '--');
  fs.mkdirSync(sdir, { recursive: true });
  const file = path.join(sdir, `${new Date().toISOString().replace(/[:.]/g, '-')}_${id}.jsonl`);
  append(file, { type: 'session', version: 3, id, timestamp: new Date().toISOString(), cwd: dir });
  const w = (o) => { const e = { id: hex(4), parentId: last, timestamp: new Date().toISOString(), ...o }; last = e.id; append(file, e); };
  const usage = (input, output, cost) => ({ input, output, cacheRead: Math.round(input * 0.7), cacheWrite: 0, totalTokens: input + output, cost: { total: cost } });
  return {
    model: () => w({ type: 'model_change', provider: 'anthropic', modelId: 'claude-sonnet-4-5' }),
    name: (n) => w({ type: 'session_info', name: n }),
    user: (text) => w({ type: 'message', message: { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() } }),
    assistant(text, calls = [], u = usage(1500, 120, 0.006)) {
      const content = [...(text ? [{ type: 'text', text }] : []), ...calls.map((c) => ({ type: 'toolCall', id: c.id, name: c.name, arguments: c.args }))];
      w({ type: 'message', message: { role: 'assistant', content, api: 'anthropic-messages', provider: 'anthropic', model: 'claude-sonnet-4-5', usage: u, stopReason: calls.length ? 'toolUse' : 'stop', timestamp: Date.now() } });
    },
    result: (c, text, isError = false, details) => w({ type: 'message', message: { role: 'toolResult', toolCallId: c.id, toolName: c.name, content: [{ type: 'text', text }], ...(details ? { details } : {}), isError, timestamp: Date.now() } }),
    usage,
  };
}
async function piFlow(P) {
  P.model(); P.name('changelog-0.9');
  P.user('Write the CHANGELOG entry for 0.9 from the commits since v0.8.');
  await sleep(900);
  const log = { id: 'call_' + hex(6), name: 'bash', args: { command: 'git log --oneline v0.8..HEAD' } };
  const rd = { id: 'call_' + hex(6), name: 'read', args: { path: 'CHANGELOG.md' } };
  P.assistant('Let me collect the commits and read the current changelog.', [log, rd]);
  await sleep(700); P.result(log, 'f3a91c2 Add order export\n7be0d14 Fix rounding in invoices\n2c4410a Bump express to 5.1');
  await sleep(300); P.result(rd, '# Changelog\n\n## 0.8.0\n- Webhooks for orders');
  await sleep(1200);
  const ed = { id: 'call_' + hex(6), name: 'edit', args: { path: 'CHANGELOG.md', edits: [{ oldText: '# Changelog\n', newText: '# Changelog\n\n## 0.9.0\n…' }] } };
  P.assistant(null, [ed], P.usage(2100, 300, 0.009));
  await sleep(600); P.result(ed, 'Successfully replaced 1 block in CHANGELOG.md.', false, { diff: '+3 ## 0.9.0\n+4 - Order export (CSV)\n+5 - Fix rounding in invoices\n+6 - express 5.1' });
  await sleep(900);
  P.assistant('Added the 0.9.0 entry with three items.', [], P.usage(2400, 60, 0.004));
}

// opencode: OTLP traces from the Effect tracer (scope "effect"); no prompt/response/tool content is exported
function OpencodeSession(dir) {
  const sid = 'ses_' + hex(12), inst = hex(4), trace = hex(16);
  const resource = { attributes: kv({ 'service.name': 'opencode', 'service.version': '2.4.2', 'service.instance.id': inst, 'opencode.run': inst, 'opencode.client': 'cli' }) };
  const send = (spans) => post('/v1/traces', { resourceSpans: [{ resource, scopeSpans: [{ scope: { name: 'effect' }, spans }] }] });
  const span = (name, attrs, start, end, extra = {}) => ({ traceId: trace, spanId: hex(8), name, kind: 1, startTimeUnixNano: nano(start), endTimeUnixNano: nano(end), attributes: kv(attrs), status: { code: 1 }, ...extra });
  return {
    hello: () => send([span('LocationWatcher.target', { directory: dir }, Date.now(), Date.now())]),
    async tool(name, { cmd, error } = {}) {
      const s = Date.now(); await sleep(rnd(300, 1400)); const e = Date.now();
      const t = span('Tool.execute', { 'session.id': sid, 'gen_ai.tool.name': name, 'gen_ai.tool.call.id': 'call-' + hex(6), 'gen_ai.agent.name': 'build' }, s, e,
        error ? { status: { code: 2, message: error }, events: [{ name: 'exception', timeUnixNano: nano(e), attributes: kv({ 'exception.message': error }) }] } : {});
      const spans = [t];
      if (cmd) spans.unshift(span('Shell.execute', { 'opencode.shell.command': cmd, 'session.id': sid, 'opencode.shell.status': 'exited', 'process.exit.code': 0 }, s, e, { parentSpanId: t.spanId }));
      return send(spans);
    },
    step: (finish, input, output, cache, cost) => send([span('SessionStep.attempt', { 'session.id': sid, 'gen_ai.request.model': 'claude-sonnet-4-5', 'gen_ai.agent.name': 'build',
      'gen_ai.response.finish_reasons': [finish], 'gen_ai.usage.input_tokens': input, 'gen_ai.usage.output_tokens': output, 'gen_ai.usage.cache_read.input_tokens': cache, 'opencode.usage.cost_usd': cost }, Date.now() - 1500, Date.now())]),
  };
}
async function opencodeFlow(O) {
  await O.hello();
  await O.step('tool-calls', 4200, 90, 3000, 0.0041);
  await O.tool('glob');
  await O.tool('read');
  await O.tool('bash', { cmd: 'npx expo doctor' });
  await O.step('tool-calls', 6100, 150, 4800, 0.0057);
  await O.tool('edit', { error: 'oldString not found in app.json' });
  await O.tool('read');
  await O.tool('edit');
  await O.step('stop', 7000, 210, 6500, 0.0049);
}

// Antigravity: history.jsonl + brain/<uuid>/.system_generated/logs/transcript_full.jsonl, with a linked subagent
function AntigravitySession(dir, title) {
  const id = crypto.randomUUID();
  const makeTranscript = (cid) => {
    const p = path.join(AG_HOME, 'brain', cid, '.system_generated', 'logs', 'transcript_full.jsonl');
    fs.mkdirSync(path.dirname(p), { recursive: true });
    let idx = 0;
    return {
      id: cid,
      user: (text) => append(p, { step_index: idx++, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', created_at: new Date().toISOString(), content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>` }),
      plan: (content, calls = [], model = 'gemini-4-neon-high', tok = [1600, 1200, 180]) => append(p, {
        step_index: idx++, source: 'MODEL', type: 'PLANNER_RESPONSE', status: 'DONE', created_at: new Date().toISOString(),
        model, input_tokens: tok[0], cache_read_tokens: tok[1], output_tokens: tok[2],
        ...(content ? { content } : {}), ...(calls.length ? { tool_calls: calls } : {}),
      }),
      result: (out, status = 'DONE') => {
        const nowIso = new Date().toISOString();
        append(p, { step_index: idx++, source: 'MODEL', type: 'GENERIC', status, created_at: nowIso, content: `Created At: ${nowIso}\nCompleted At: ${nowIso}\n${out}` });
      },
    };
  };
  fs.mkdirSync(AG_HOME, { recursive: true });
  append(path.join(AG_HOME, 'history.jsonl'), { conversationId: id, workspace: dir, display: title, timestamp: new Date().toISOString() });
  return { main: makeTranscript(id), sub: () => makeTranscript(crypto.randomUUID()) };
}
async function antigravityFlow(A, dir) {
  const { main } = A;
  const sub = A.sub();
  main.user('Audit the docs search links and check broken anchors.');
  await sleep(900);
  main.plan('Scanning markdown links and launching a research subagent for anchor verification.', [
    { name: 'run_command', args: { CommandLine: 'rg -n "\\]\\(#" docs/', toolSummary: 'Find anchor links' } },
    { name: 'invoke_subagent', args: { TypeName: 'research', Role: 'Link Auditor', Prompt: 'Verify every heading anchor referenced in docs/' } },
  ]);
  await sleep(700);
  main.result('Command exited with code 0.\n\nCommand output:\ndocs/search.md:14:[see folding](#accent-folding)');
  main.result(JSON.stringify({ conversationId: sub.id }));
  sub.user('Verify every heading anchor referenced in docs/');
  await sleep(600);
  sub.plan(null, [{ name: 'read_file', args: { Path: path.join(dir, 'docs', 'search.md') } }], 'gemini-4-flash', [700, 200, 90]);
  await sleep(500);
  sub.result('Showing lines 1-20 of 20\n## Accent folding');
  await sleep(600);
  sub.plan('All 12 internal anchors match headings in docs/.', [], 'gemini-4-flash', [800, 500, 60]);
  await sleep(700);
  main.plan('Audit finished: all internal anchors are valid and matched.', [], 'gemini-4-neon-high', [1900, 2400, 110]);
}

(async () => {
  const shop = makeRepo('shop-backend', 'main');
  const docs = makeRepo('docs-site', 'fix/accent-search');
  const ml = makeRepo('ml-pipeline', 'exp/baseline');
  for (const d of [CODEX_HOME, PI_DIR, AG_HOME]) fs.rmSync(d, { recursive: true, force: true }); // fresh session files per run
  // Accounts: default (Max) + Pro accounts in ~/.claude-pro1 … (if those dirs don't exist, limits stay empty)
  const H = os.homedir();
  const MAX = { configDir: path.join(H, '.claude'), email: 'max.mustermann@example.de' };
  const PRO1 = { configDir: path.join(H, '.claude-pro1'), email: 'max.privat@example.de' };
  const PRO2 = { configDir: path.join(H, '.claude-pro2'), email: 'mustermann.freelance@example.de' };
  await limits(PRO2, 93, 71);
  console.log('Simulating three projects:', shop, docs, ml, '(docs-site also gets Codex, pi, opencode and Antigravity; Codex, pi and Antigravity need `npm run demo:server`)');
  const s1 = Session(shop, MAX), s2 = Session(docs, PRO1), s3 = Session(ml, MAX);
  await s1.statusline('auth-audit', 9, 41, 62); await s2.statusline('accent-search', 7, 18, 34); await s3.statusline('train-baseline', 11, 41, 62);
  let five = 41;
  const ticker = setInterval(() => { five += 0.5; s1.statusline('auth-audit', 18, Math.round(five), 63).catch(() => {}); }, FAST ? 300 : 2000);
  const later = (ms, fn) => sleep(ms).then(fn);
  await Promise.all([shopWorkflow(s1), docsSession(s2), mlSession(s3),
    later(1500, () => codexFlow(CodexSession(docs, 'fix/accent-search'))),
    later(2500, () => piFlow(PiSession(docs))),
    later(3500, () => opencodeFlow(OpencodeSession(docs))),
    later(4000, () => antigravityFlow(AntigravitySession(docs, 'docs-link-audit'), docs))]);
  clearInterval(ticker);
  console.log('done');
})().catch((e) => { console.error(e); process.exit(1); });

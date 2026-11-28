#!/usr/bin/env node
// Replays made-up Claude Code sessions into the dashboard (telemetry format as in Claude Code 2.1.332):
//   project "shop-backend": a session with an ultracode workflow (13 agents) + a quiet second session
//   project "docs-site":    a session whose main agent starts three Explore subagents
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
const kv = (o) => Object.entries(o).filter(([, v]) => v != null).map(([key, v]) => ({ key, value: typeof v === 'number' ? (Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v }) : typeof v === 'boolean' ? { boolValue: v } : { stringValue: String(v) } }));
const sleep = (ms) => new Promise((r) => setTimeout(r, FAST ? ms / 8 : ms));
const rnd = (a, b) => a + Math.random() * (b - a);
const hex = (n) => crypto.randomBytes(n).toString('hex');
async function post(p, body, headers = {}) {
  const r = await fetch(`http://127.0.0.1:${PORT}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(p + ' ' + r.status + ' ' + await r.text());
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
        await S.log('api_request_body', { ...A, body, body_truncated: 'true', model, query_source: 'agent:custom' });
      }
      await sleep(rnd(300, 900));
      await S.log('api_request', { ...A, model, cost_usd: +rnd(0.004, 0.03).toFixed(4), input_tokens: Math.round(rnd(200, 2000)),
        output_tokens: Math.round(rnd(80, 900)), cache_read_tokens: Math.round(rnd(8000, 30000)), duration_ms: Math.round(rnd(800, 4000)),
        ...(A.agent_id ? { 'agent.name': A._type || 'general-purpose', query_source: 'agent:custom' } : { query_source: 'repl_main_thread' }) });
    },
    async tool(A, name, input, output, ok = true) {
      const tid = 'toolu_' + hex(10); const start = Date.now(); await sleep(rnd(200, 1500)); const end = Date.now();
      const params = name === 'Bash' ? { bash_command: input.command.split(' ')[0], full_command: input.command } : {};
      const ev = name === 'Edit' ? { diff: output, file_path: input.file_path } : name === 'Read' ? { content: output, file_path: input.file_path } : { output, bash_command: input.command };
      const clean = { ...A }; delete clean._type;
      const s = () => S.span({ ...clean, tool_name: name, tool_use_id: tid, duration_ms: end - start }, start, end, [ev]);
      const l = () => S.log('tool_result', { ...clean, tool_name: name, tool_use_id: tid, success: ok ? 'true' : 'false', duration_ms: end - start,
        tool_input: JSON.stringify(input), tool_parameters: JSON.stringify(params), ...(ok ? {} : { error: 'Exit code 1', error_type: 'ShellError' }) });
      if (Math.random() < 0.5) { await s(); await l(); } else { await l(); await s(); }
    },
    say(A, text) { const c = { ...A }; delete c._type; return S.log('assistant_response', { ...c, response: text }); },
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
  const W = () => ({ agent_id: 'a' + hex(8), 'workflow.run_id': run, 'workflow.name': 'audit-routes' });
  const files = ['users', 'orders', 'admin', 'payments', 'auth', 'reports', 'webhooks', 'search'].map((f) => `src/routes/${f}.ts`);
  await S.user('ultracode: audit every API endpoint under src/routes/ for missing auth checks');
  await S.request({}, null, 'claude-opus-5-5');
  await S.say({}, 'I\'ll write a workflow: phase 1 finds the route files, phase 2 audits each file, phase 3 has every finding independently refuted.');
  await S.tool({}, 'Workflow', { name: 'audit-routes' }, '');
  const D = W();
  await S.request(D, 'List every .ts file under src/routes/. Return JSON {files: string[]}.');
  await S.tool(D, 'Glob', { pattern: 'src/routes/**/*.ts' }, files.join('\n'));
  await S.say(D, JSON.stringify({ files }));
  await Promise.all(files.map(async (file, i) => {
    const A = W(); const prompt = `Audit ${file} for missing authentication checks. List every route with method, path and whether an auth middleware call precedes it. Return JSON.`;
    await sleep(i * 400);
    await S.request(A, prompt);
    await S.tool(A, 'Read', { file_path: '/repo/' + file }, `import { Router } from 'express';\nimport { requireAuth } from '../middleware/auth';\n\nconst r = Router();\nr.get('/', requireAuth, list);\nr.post('/', create);   // <- no requireAuth\nr.delete('/:id', requireAuth, remove);\nexport default r;`);
    await S.request(A, null);
    await S.tool(A, 'Grep', { pattern: 'requireAuth', path: file }, `5:r.get('/', requireAuth, list);\n7:r.delete('/:id', requireAuth, remove);`);
    if (i % 3 === 0) await S.tool(A, 'Bash', { command: `git log --oneline -3 -- ${file}` }, 'a1b2c3d Fix pagination\n9f8e7d6 Add delete endpoint\n1234abc Initial routes');
    if (i === 5) await S.tool(A, 'Bash', { command: `npx ts-node scripts/check-route.ts ${file}` }, "Error: Cannot find module 'scripts/check-route.ts'", false);
    await S.request(A, null);
    await S.say(A, `${file}: 1 of 3 routes without an auth check (POST /).`);
  }));
  await Promise.all(files.slice(0, 4).map(async (file) => {
    const A = W(); const prompt = `Try to refute the finding: ${file} has no auth check on POST /. Also check global middleware in src/app.ts.`;
    await S.request(A, prompt);
    await S.tool(A, 'Read', { file_path: '/repo/src/app.ts' }, "app.use(express.json());\napp.use('/api', apiRouter);   // no global auth");
    await S.tool(A, 'Bash', { command: `curl -s -X POST localhost:3000/api/${path.basename(file, '.ts')} -o /dev/null -w '%{http_code}'` }, '201');
    await S.say(A, 'Finding confirmed: a request without a token returns 201.');
  }));
  await S.say({}, '4 confirmed findings: POST routes in users, orders, admin and payments have no auth check.');
}

// ---------------------------------------------------------------- Project 2: main agent with subagents
async function docsSession(S) {
  await S.user('Find out why search on the docs site finds nothing for accented words like “café”, and propose a fix.');
  await S.request({}, null, 'claude-opus-5-5');
  await S.say({}, 'I\'ll look at this from three angles in parallel: index building, query normalization and the tests.');
  const parent = 'main';
  const sub = (prompt, type = 'Explore') => ({ A: { agent_id: 'a' + hex(8), _type: type }, prompt });
  const jobs = [
    sub('Investigate how the search index is built in scripts/build-index.ts. Are words normalized (NFC/NFD, lowercase)?'),
    sub('Check src/search/query.ts: how is user input normalized before searching?'),
    sub('Find existing tests for search and run them.'),
  ];
  for (const j of jobs) await S.tool({}, 'Agent', { subagent_type: 'Explore', description: j.prompt.slice(0, 40) }, '');
  await Promise.all(jobs.map(async ({ A, prompt }, i) => {
    await sleep(i * 300);
    await S.request(A, prompt, 'claude-haiku-5-5');
    if (i === 0) {
      await S.tool(A, 'Read', { file_path: 'scripts/build-index.ts' }, "const words = text.toLowerCase().split(/\\W+/);\n// \\W splits on é, ï, ü!\nindex.add(words);");
      await S.request(A, null, 'claude-haiku-5-5');
      await S.say(A, 'Found it: split(/\\W+/) treats accented letters as separators – “café” becomes “caf”.');
    } else if (i === 1) {
      await S.tool(A, 'Grep', { pattern: 'normalize', path: 'src/search' }, 'src/search/query.ts:12:  return q.normalize("NFD").toLowerCase();');
      await S.say(A, 'The query is normalized to NFD, the index not at all – they don\'t match.');
    } else {
      await S.tool(A, 'Bash', { command: 'npm test -- search' }, ' PASS  test/search.test.ts\n  ✓ finds exact title (4 ms)\n  ✓ ranks headings higher (2 ms)\n\nTests: 2 passed, 2 total');
      await S.say(A, 'There is no test with accented characters.');
    }
  }));
  await S.request({}, null, 'claude-opus-5-5');
  await S.tool({}, 'Edit', { file_path: 'scripts/build-index.ts' }, '- const words = text.toLowerCase().split(/\\W+/);\n+ const words = text.normalize("NFC").toLowerCase().split(/[^\\p{L}\\p{N}]+/u);');
  await S.say({}, 'Fix applied: index and query now use the same normalization, splitting by Unicode classes.');
}

(async () => {
  const shop = makeRepo('shop-backend', 'main');
  const docs = makeRepo('docs-site', 'fix/accent-search');
  // Accounts: default (Max) + Pro accounts in ~/.claude-pro1 … (if those dirs don't exist, limits stay empty)
  const H = os.homedir();
  const MAX = { configDir: path.join(H, '.claude'), email: 'max.mustermann@example.de' };
  const PRO1 = { configDir: path.join(H, '.claude-pro1'), email: 'max.privat@example.de' };
  const PRO2 = { configDir: path.join(H, '.claude-pro2'), email: 'mustermann.freelance@example.de' };
  const idle = Session(shop, PRO2);
  await idle.user('Briefly explain how the rate limits in src/middleware/limits.ts are configured.');
  await idle.request({}, null, 'claude-opus-5-5');
  await idle.tool({}, 'Read', { file_path: 'src/middleware/limits.ts' }, 'export const limits = { window: 60_000, max: 100 };');
  await idle.say({}, '100 requests per minute are allowed, configured in src/middleware/limits.ts.');
  await idle.statusline('rate-limit-explainer', 12, 93, 71);
  console.log('Simulating two projects:', shop, docs);
  const s1 = Session(shop, MAX), s2 = Session(docs, PRO1);
  await s1.statusline('auth-audit', 9, 41, 62); await s2.statusline('accent-search', 7, 18, 34);
  let five = 41;
  const ticker = setInterval(() => { five += 1.5; s1.statusline('auth-audit', 18, Math.round(five), 63).catch(() => {}); }, FAST ? 300 : 2000);
  await Promise.all([shopWorkflow(s1), docsSession(s2)]);
  clearInterval(ticker);
  console.log('done');
})().catch((e) => { console.error(e); process.exit(1); });

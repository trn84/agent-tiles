'use strict';
// Codex adapter: OTLP log mapping, session files, both together, redacted prompts. Fixtures are synthetic and
// mirror the structure captured from codex-cli 0.172 (test/fixtures/codex).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer, makeRepo } = require('./helpers');

const FIX = path.join(__dirname, 'fixtures', 'codex');
const PROMPT = 'list the files and show missing.txt';
const esc = (s) => JSON.stringify(s).slice(1, -1);

function otlp(sid, prompt = PROMPT) {
  const raw = fs.readFileSync(path.join(FIX, 'otlp-logs.json'), 'utf8')
    .replaceAll('__SID__', sid).replaceAll('__PROMPT__', esc(prompt)).replaceAll('__PLEN__', String(prompt.length));
  return JSON.parse(raw);
}
// writes the session fixture to <home>/.codex/sessions/2026/01/15/rollout-…-<sid>.jsonl
function sessionFile(home, sid, cwd) {
  const dir = path.join(home, '.codex', 'sessions', '2026', '01', '15');
  fs.mkdirSync(dir, { recursive: true });
  const raw = fs.readFileSync(path.join(FIX, 'session.jsonl'), 'utf8')
    .replaceAll('__SID__', sid).replaceAll('__CWD__', esc(cwd)).replaceAll('__PROMPT__', esc(PROMPT));
  fs.writeFileSync(path.join(dir, `rollout-2026-01-15T11-00-00-${sid}.jsonl`), raw);
}
const feedOf = (st, sid) => st.agents.find((a) => a.sessionId === 'codex:' + sid && a.isMain);
const SID1 = '0aaaaaaa-1111-7000-8000-000000000001';
const SID2 = '0aaaaaaa-1111-7000-8000-000000000002';
const SID3 = '0aaaaaaa-1111-7000-8000-000000000003';

test('codex OTLP logs: prompt, tool calls, response and errors become feed entries', async () => {
  const srv = await startServer({ adapters: ['codex'] });
  try {
    assert.strictEqual((await srv.post('/v1/logs', otlp(SID1))).status, 200);
    const st = await srv.until((s) => feedOf(s, SID1)?.feed.some((e) => e.t === 'text'));
    const ag = feedOf(st, SID1);
    assert.ok(ag, 'main agent exists');
    const sess = st.sessions.find((x) => x.id === 'codex:' + SID1);
    assert.strictEqual(sess.agent, 'codex');
    assert.strictEqual(sess.model, 'gpt-test-1');
    assert.strictEqual(sess.hint, null);

    const kinds = ag.feed.map((e) => e.t);
    assert.deepStrictEqual(kinds.filter((t) => t === 'user').length, 1);
    assert.strictEqual(ag.prompt, PROMPT);
    const tools = ag.feed.filter((e) => e.t === 'tool');
    assert.strictEqual(tools.length, 2, 'code-mode exec wrapper is not shown next to its inner call');
    assert.deepStrictEqual(tools.map((t) => [t.name, t.summary, t.ok]), [['exec_command', '$ ls', true], ['exec_command', '$ cat missing.txt', false]]);
    assert.match(tools[0].output, /README\.md/);
    assert.strictEqual(tools[1].error, 'exit 1');
    assert.ok(ag.feed.some((e) => e.t === 'text' && /missing\.txt does not exist/.test(e.text)));
    assert.ok(ag.feed.some((e) => e.t === 'error' && /HTTP 500.*internal server error/.test(e.text)));

    assert.strictEqual(ag.cost, null, 'Codex reports no cost');
    assert.deepStrictEqual([ag.tokIn, ag.tokOut, ag.tokCache, ag.requests], [400, 50, 1800, 2]);
    assert.strictEqual(ag.model, 'gpt-test-1');
    // unrelated events (startup_phase, wrapper, metrics debug record) are counted as skipped, nothing throws
    assert.ok(st.stats.adapters.codex.seen === 13 && st.stats.adapters.codex.skipped === 3, JSON.stringify(st.stats.adapters.codex));
    assert.strictEqual(st.stats.adapters.claude.seen, 0, 'Codex payloads are not routed to the Claude handler');
  } finally { await srv.stop(); }
});

test('codex redacted prompt: tile shown without prompt text, hint set, cost unknown', async () => {
  const srv = await startServer({ adapters: ['codex'] });
  try {
    await srv.post('/v1/logs', otlp(SID2, '[REDACTED]'));
    const st = await srv.until((s) => feedOf(s, SID2)?.feed.some((e) => e.t === 'text'));
    const ag = feedOf(st, SID2);
    const sess = st.sessions.find((x) => x.id === 'codex:' + SID2);
    assert.ok(ag, 'tile is shown');
    assert.strictEqual(ag.prompt, null);
    assert.ok(!ag.feed.some((e) => e.t === 'user'), 'no prompt entry');
    assert.ok(!JSON.stringify(st).includes('[REDACTED]'), 'redaction marker is not shown as text');
    assert.match(sess.hint, /^Codex prompt logging is off \(log_user_prompt/);
    assert.strictEqual(ag.cost, null);
    assert.strictEqual(sess.firstPrompt, null);
  } finally { await srv.stop(); }
});

test('codex session file only: project from git root of cwd, model, branch and fallback feed', async () => {
  let repo;
  const srv = await startServer({ adapters: ['codex'], prepare(home) {
    repo = makeRepo(path.join(home, 'work', 'proj'), 'main');
    fs.mkdirSync(path.join(repo, 'pkg', 'sub'), { recursive: true });
    sessionFile(home, SID3, path.join(repo, 'pkg', 'sub'));
  } });
  try {
    const st = await srv.until((s) => feedOf(s, SID3)?.feed.some((e) => /missing\.txt does not exist/.test(e.text || '')));
    const sess = st.sessions.find((x) => x.id === 'codex:' + SID3);
    assert.ok(sess, 'session from file');
    assert.strictEqual(sess.projectKey, repo);
    assert.strictEqual(sess.cwd, path.join(repo, 'pkg', 'sub'));
    assert.strictEqual(sess.model, 'gpt-test-1');
    assert.strictEqual(sess.branch, 'main', 'branch from the repo HEAD wins over the recorded one');
    const ag = feedOf(st, SID3);
    assert.strictEqual(ag.prompt, PROMPT);
    const tools = ag.feed.filter((e) => e.t === 'tool');
    assert.deepStrictEqual(tools.map((t) => [t.name, t.summary, t.ok]),
      [['exec_command', '$ ls', true], ['exec_command', '$ cat missing.txt', false], ['apply_patch', path.join(repo, 'pkg', 'sub', 'notes.txt'), true]]);
    assert.strictEqual(tools[2].outputKind, 'diff');
    assert.deepStrictEqual(ag.feed.filter((e) => e.t === 'text').map((e) => e.text), ['Let me look at the files.', 'Listed the files. missing.txt does not exist.']);
    assert.deepStrictEqual([ag.tokIn, ag.tokOut, ag.tokCache, ag.requests], [400, 50, 1800, 2], 'token_count lines are not counted on top of token_usage_record');
    assert.strictEqual(ag.cost, null);
  } finally { await srv.stop(); }
});

test('codex file and OTLP for the same session: one project, no duplicate entries, usage counted once', async () => {
  let repo;
  const srv = await startServer({ adapters: ['codex'], prepare(home) { repo = makeRepo(path.join(home, 'repo')); sessionFile(home, SID1, repo); } });
  try {
    await srv.until((s) => feedOf(s, SID1)?.feed.some((e) => e.t === 'text' && /does not exist/.test(e.text)));
    await srv.post('/v1/logs', otlp(SID1));
    await srv.wait(600);
    const st = await srv.state();
    assert.strictEqual(st.sessions.filter((x) => x.agent === 'codex').length, 1);
    const sess = st.sessions.find((x) => x.id === 'codex:' + SID1);
    assert.strictEqual(sess.projectKey, repo);
    const ag = feedOf(st, SID1);
    const count = (t) => ag.feed.filter((e) => e.t === t).length;
    assert.strictEqual(count('user'), 1);
    assert.strictEqual(count('tool'), 3);
    assert.strictEqual(count('text'), 2);
    assert.strictEqual(count('error'), 1, 'API error only known from OTLP');
    assert.deepStrictEqual([ag.tokIn, ag.tokOut, ag.tokCache, ag.requests], [400, 50, 1800, 2]);
  } finally { await srv.stop(); }
});

test('codex rate_limits in session files: 5 h and weekly windows, newest reading wins, malformed ignored', async () => {
  let repo;
  const srv = await startServer({ adapters: ['codex'], prepare(home) { repo = makeRepo(path.join(home, 'repo')); sessionFile(home, SID3, repo); } });
  try {
    const st = await srv.until((s) => s.agentLimits.codex);
    const L = st.agentLimits.codex;
    assert.ok(L, 'limits present');
    assert.deepStrictEqual(L.fiveHour, { pct: 14, resetsAt: 1768474800000, minutes: 300 }, 'newer line wins over the older-timestamp line written later');
    assert.deepStrictEqual(L.sevenDay, { pct: 31, resetsAt: 1769000000000, minutes: 10080 });
    assert.strictEqual(L.plan, 'plus');
    assert.strictEqual(L.reached, null);
    assert.strictEqual(L.at, Date.parse('2026-01-15T10:00:05.150Z'), 'malformed rate_limits do not replace it');
    assert.strictEqual(st.agentLimits.claude, undefined);
  } finally { await srv.stop(); }
});

test('codex without rate_limits: no limits', async () => {
  const srv = await startServer({ adapters: ['codex'] });
  try {
    await srv.post('/v1/logs', otlp(SID1));
    await srv.until((s) => feedOf(s, SID1)?.feed.some((e) => e.t === 'text'));
    assert.deepStrictEqual((await srv.state()).agentLimits, {});
  } finally { await srv.stop(); }
});

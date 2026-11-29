'use strict';
// pi adapter: session JSONL files under ~/.pi/agent/sessions (synthetic fixture in test/fixtures/pi)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer, makeRepo } = require('./helpers');

const FIXTURE = path.join(__dirname, 'fixtures', 'pi', 'session.jsonl');
const SID = 'pi:0a1b2c3d-0000-7000-8000-000000000001';
const FILE = '2026-01-10T09-00-00-000Z_0a1b2c3d-0000-7000-8000-000000000001.jsonl';

function writeSession(home, repo, file = FILE, src = fs.readFileSync(FIXTURE, 'utf8')) {
  const dir = path.join(home, '.pi', 'agent', 'sessions', '--' + repo.replace(/^\//, '').replace(/\//g, '-') + '--');
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, file);
  fs.writeFileSync(p, src.replace(/__CWD__/g, path.join(repo, 'pkg')));
  return p;
}
const mainOf = (s, sid = SID) => s.agents.find((a) => a.sessionId === sid && a.isMain);
const line = (o) => JSON.stringify(o) + '\n';

test('pi session entries become feed entries; project, model, tokens; unknown types skipped', async () => {
  let repo;
  const srv = await startServer({ adapters: ['pi'], prepare(home) {
    repo = makeRepo(path.join(home, 'work', 'proj'));
    fs.mkdirSync(path.join(repo, 'pkg'));
    writeSession(home, repo);
  } });
  try {
    const s = await srv.until((st) => mainOf(st)?.feed.some((e) => e.t === 'error'));
    const sess = s.sessions.find((x) => x.id === SID);
    assert.ok(sess, 'pi session present');
    assert.strictEqual(sess.agent, 'pi');
    assert.strictEqual(sess.cwd, path.join(repo, 'pkg'));
    assert.strictEqual(sess.projectKey, repo, 'cwd resolves to the git root');
    assert.strictEqual(sess.branch, 'main');
    assert.strictEqual(sess.name, 'Fix typo in notes');
    assert.strictEqual(sess.model, 'claude-sonnet-4-5');
    assert.strictEqual(sess.firstPrompt, 'List the files and fix the typo in notes.txt');

    const ag = mainOf(s);
    assert.deepStrictEqual(ag.feed.map((e) => e.t + (e.name ? ':' + e.name : '')),
      ['user', 'text', 'tool:bash', 'tool:read', 'tool:edit', 'text', 'error']);
    const [, text, ls, rd, ed, done, err] = ag.feed;
    assert.strictEqual(text.text, 'Let me look at the folder.');
    assert.strictEqual(ls.summary, '$ ls -la');
    assert.strictEqual(ls.ok, true);
    assert.strictEqual(ls.output, 'notes.txt\nREADME.md');
    assert.strictEqual(ls.ms, 500);
    assert.strictEqual(rd.ok, false);
    assert.match(rd.error, /ENOENT/);
    assert.strictEqual(ed.summary, 'notes.txt');
    assert.strictEqual(ed.outputKind, 'diff');
    assert.match(ed.output, /\+1 the notes/);
    assert.strictEqual(done.text, 'Fixed the typo in notes.txt.');
    assert.match(err.text, /429/);
    assert.strictEqual(ag.model, 'claude-sonnet-4-5');
    assert.strictEqual(ag.tools, 3);
    assert.strictEqual(ag.errors, 2); // failed read + assistant error
    assert.strictEqual(ag.requests, 3); // the zero-usage error message is not a request
    assert.strictEqual(ag.tokIn, 4300);
    assert.strictEqual(ag.tokOut, 132);
    assert.strictEqual(ag.tokCache, 3300);
    assert.ok(Math.abs(ag.cost - 0.0162) < 1e-9, 'cost from the file');
    assert.deepStrictEqual(s.stats.adapters.pi, { seen: 13, skipped: 1 });
  } finally { await srv.stop(); }
});

test('pi: appended entries and new session files appear within 5 seconds', async () => {
  let repo, file;
  const srv = await startServer({ adapters: ['pi'], prepare(home) {
    repo = makeRepo(path.join(home, 'proj2'));
    fs.mkdirSync(path.join(repo, 'pkg'));
    file = writeSession(home, repo);
  } });
  try {
    await srv.until((st) => mainOf(st)?.feed.length === 7);
    const ts = Date.now();
    const iso = (d) => new Date(ts + d).toISOString();
    fs.appendFileSync(file,
      line({ type: 'message', id: 'f0000001', parentId: 'e0000012', timestamp: iso(0), message: { role: 'user', content: 'run the tests', timestamp: ts } }) +
      line({ type: 'message', id: 'f0000002', parentId: 'f0000001', timestamp: iso(10), message: { role: 'assistant', model: 'claude-sonnet-4-5', stopReason: 'toolUse', timestamp: ts + 10,
        content: [{ type: 'toolCall', id: 'call_t_1', name: 'bash', arguments: { command: 'npm test' } }],
        usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { total: 0 } } } }));
    let t0 = Date.now();
    let s = await srv.until((st) => mainOf(st)?.feed.some((e) => e.id === 'call_t_1'), 5000);
    assert.ok(Date.now() - t0 < 5000, 'appended tool call shown within 5 s');
    assert.strictEqual(mainOf(s).feed.find((e) => e.id === 'call_t_1').ok, null, 'still running');

    fs.appendFileSync(file, line({ type: 'message', id: 'f0000003', parentId: 'f0000002', timestamp: iso(2000),
      message: { role: 'toolResult', toolCallId: 'call_t_1', toolName: 'bash', content: [{ type: 'text', text: 'all passed' }], isError: false, timestamp: ts + 2000 } }));
    s = await srv.until((st) => mainOf(st)?.feed.find((e) => e.id === 'call_t_1')?.ok === true, 5000);
    const call = mainOf(s).feed.find((e) => e.id === 'call_t_1');
    assert.strictEqual(call.output, 'all passed');
    assert.strictEqual(call.ms, 1990);
    assert.ok(mainOf(s).feed.some((e) => e.t === 'user' && e.text === 'run the tests'));
    assert.ok(Math.abs(mainOf(s).cost - 0.0162) < 1e-9, 'zero cost in the file leaves the total unchanged');

    // a brand-new session file
    const sid2 = '0a1b2c3d-0000-7000-8000-000000000002';
    const src = line({ type: 'session', version: 3, id: sid2, timestamp: iso(0), cwd: '__CWD__' }) +
      line({ type: 'message', id: 'g0000001', parentId: null, timestamp: iso(1), message: { role: 'user', content: 'second session' } });
    writeSession(srv.home, repo, `x_${sid2}.jsonl`, src);
    t0 = Date.now();
    s = await srv.until((st) => mainOf(st, 'pi:' + sid2)?.feed.length === 1, 5000);
    assert.ok(Date.now() - t0 < 5000, 'new session file shown within 5 s');
    const projects = new Set(s.sessions.filter((x) => x.agent === 'pi').map((x) => x.projectKey));
    assert.deepStrictEqual([...projects], [repo], 'both sessions in one project');
  } finally { await srv.stop(); }
});

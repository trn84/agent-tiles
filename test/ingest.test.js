'use strict';
// Agent-neutral ingest API, exercised through an inline test adapter
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { startServer, kv, makeRepo } = require('./helpers');

const DUMMY = `module.exports = (ctx) => ({ name: 'codex',
  matchResource: (res) => res['service.name'] === 'dummy-codex',
  logRecord(lr) {
    const a = ctx.util.attrsToObj(lr.attributes);
    const ag = ctx.ingest.agent({ agent: 'codex', sessionId: a.sid, cwd: a.cwd }, Date.now());
    if (a.hint) ctx.ingest.session('codex', a.sid, Date.now(), { hint: a.hint });
    ctx.ingest.tool(ag, { id: 't1', name: 'shell', summary: '$ ls', ok: true, output: 'x' });
  },
  span: () => false });`;

test('sessions of different agents in one repo share a project; ids are namespaced; cost stays unknown', async () => {
  let repo;
  const srv = await startServer({ adapterSources: { 'codex.js': DUMMY }, prepare: (home) => { repo = makeRepo(path.join(home, 'repo')); } });
  try {
    const res = (svc, extra = {}) => ({ attributes: kv({ 'service.name': svc, ...extra }) });
    await srv.post('/v1/logs', { resourceLogs: [{ resource: res('claude-code', { 'project.dir': path.join(repo, 'sub') }), scopeLogs: [{ logRecords: [{ attributes: kv({ 'session.id': 'c1', 'event.name': 'user_prompt', prompt: 'hi' }) }] }] }] });
    await srv.post('/v1/logs', { resourceLogs: [{ resource: res('dummy-codex'), scopeLogs: [{ logRecords: [{ attributes: kv({ sid: 'x1', cwd: repo, hint: 'enable it' }) }] }] }] });
    const s = await srv.until((st) => st.sessions.length === 2);
    const claude = s.sessions.find((x) => x.agent === 'claude'), codex = s.sessions.find((x) => x.agent === 'codex');
    assert.ok(claude && codex, 'both sessions present');
    assert.strictEqual(codex.id, 'codex:x1');
    assert.strictEqual(claude.projectKey, codex.projectKey);
    assert.strictEqual(codex.hint, 'enable it');
    const ag = s.agents.find((a) => a.sessionId === 'codex:x1');
    assert.strictEqual(ag.cost, null);
    assert.strictEqual(ag.tools, 1);
    assert.deepStrictEqual(s.stats.adapters.codex, { seen: 1, skipped: 0 });
  } finally { await srv.stop(); }
});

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

test('agent limits: the newest reading wins regardless of arrival order and is exposed in the state', async () => {
  const LIM = `module.exports = (ctx) => ({ name: 'codex',
    matchResource: (res) => res['service.name'] === 'dummy-codex',
    logRecord(lr) {
      const a = ctx.util.attrsToObj(lr.attributes);
      ctx.ingest.limits('codex', { fiveHour: { pct: Number(a.pct), resetsAt: 1000, minutes: 300 }, plan: 'plus' }, Number(a.ts));
    },
    span: () => false });`;
  const srv = await startServer({ adapterSources: { 'codex.js': LIM } });
  try {
    const send = (pct, ts) => srv.post('/v1/logs', { resourceLogs: [{ resource: { attributes: kv({ 'service.name': 'dummy-codex' }) }, scopeLogs: [{ logRecords: [{ attributes: kv({ pct, ts }) }] }] }] });
    assert.deepStrictEqual((await srv.state()).agentLimits, {});
    await send(20, 2000);
    await send(5, 1000); // older, arrives later
    const s = await srv.until((st) => st.agentLimits.codex?.at === 2000);
    assert.strictEqual(s.agentLimits.codex.fiveHour.pct, 20);
    assert.strictEqual(s.agentLimits.codex.plan, 'plus');
    assert.strictEqual(s.agentLimits.codex.sevenDay, null);
    await send(30, 3000);
    assert.strictEqual((await srv.until((st) => st.agentLimits.codex?.at === 3000)).agentLimits.codex.fiveHour.pct, 30);
  } finally { await srv.stop(); }
});

test('antigravity inline adapter: namespaced IDs, shared project with Claude, and subagent type/prompt metadata', async () => {
  const AG = `module.exports = (ctx) => ({ name: 'antigravity',
    matchResource: (res) => res['service.name'] === 'dummy-ag',
    logRecord(lr) {
      const a = ctx.util.attrsToObj(lr.attributes);
      const ag = ctx.ingest.agent({
        agent: 'antigravity', sessionId: a.sid, agentId: a.aid || null,
        parentAgentId: a.pid || null, cwd: a.cwd || null, type: a.type || null, prompt: a.prompt || null,
      }, Date.now());
      if (a.text) ctx.ingest.feed(ag, 'text', a.text, Date.now());
    },
    span: () => false });`;
  let repo;
  const srv = await startServer({ adapterSources: { 'antigravity.js': AG }, prepare: (home) => { repo = makeRepo(path.join(home, 'repo-ag')); } });
  try {
    const res = (svc, extra = {}) => ({ attributes: kv({ 'service.name': svc, ...extra }) });
    await srv.post('/v1/logs', { resourceLogs: [{ resource: res('claude-code', { 'project.dir': repo }), scopeLogs: [{ logRecords: [{ attributes: kv({ 'session.id': 'c1', 'event.name': 'user_prompt', prompt: 'hi' }) }] }] }] });
    await srv.post('/v1/logs', { resourceLogs: [{ resource: res('dummy-ag'), scopeLogs: [{ logRecords: [
      { attributes: kv({ sid: 'ag-root', cwd: path.join(repo, 'sub'), text: 'main ready' }) },
      { attributes: kv({ sid: 'ag-root', aid: 'ag-sub-1', type: 'Codebase Researcher', prompt: 'Inspect adapters', text: 'sub done' }) },
    ] }] }] });
    const s = await srv.until((st) => st.agents.some((a) => a.agentId === 'antigravity:ag-sub-1'));
    const claude = s.sessions.find((x) => x.agent === 'claude');
    const agSess = s.sessions.find((x) => x.agent === 'antigravity');
    assert.ok(claude && agSess, 'both sessions present');
    assert.strictEqual(agSess.id, 'antigravity:ag-root');
    assert.strictEqual(agSess.projectKey, claude.projectKey, 'shares project with Claude session');
    const sub = s.agents.find((a) => a.agentId === 'antigravity:ag-sub-1');
    assert.ok(sub && !sub.isMain);
    assert.strictEqual(sub.sessionId, 'antigravity:ag-root');
    assert.strictEqual(sub.type, 'Codebase Researcher');
    assert.strictEqual(sub.prompt, 'Inspect adapters');
    assert.strictEqual(sub.cost, null);
  } finally { await srv.stop(); }
});

'use strict';
// opencode adapter: OTLP spans (synthetic fixture in test/fixtures/opencode, structure as captured from opencode 2.4.2)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer, makeRepo } = require('./helpers');

const FIXTURE = path.join(__dirname, 'fixtures', 'opencode', 'traces.json');
const A = 'opencode:ses_fixtureAAAAAAAAAAAAAAAAAA', B = 'opencode:ses_fixtureBBBBBBBBBBBBBBBBBB';
const OFF = 'opencode:telemetry-off';
const ENV = { XDG_DATA_HOME: '' }; // opencode's data dir resolves inside the temp HOME
const payload = (repo) => JSON.parse(fs.readFileSync(FIXTURE, 'utf8')
  .replace(/__REPO_ENC__/g, encodeURIComponent(repo)).replace(/__REPO__/g, repo));

test('opencode spans become tool calls, usage and notes, grouped per session, project from the directory', async () => {
  let repo;
  const srv = await startServer({ adapters: ['opencode'], env: ENV, prepare(home) { repo = makeRepo(path.join(home, 'work', 'proj')); } });
  try {
    const r = await srv.post('/v1/traces', payload(repo));
    assert.strictEqual(r.status, 200);
    const s = await srv.until((st) => st.agents.length === 2);
    const sa = s.sessions.find((x) => x.id === A), sb = s.sessions.find((x) => x.id === B);
    assert.ok(sa && sb, 'one tessera session per opencode session');
    assert.strictEqual(sa.agent, 'opencode');
    assert.strictEqual(sa.projectKey, repo);
    assert.strictEqual(sb.projectKey, repo, 'sessions of one process share its directory');
    assert.strictEqual(sa.branch, 'main');
    assert.strictEqual(sa.model, 'fixture-model');
    assert.strictEqual(sa.hint, null);

    const ag = s.agents.find((x) => x.sessionId === A);
    assert.strictEqual(ag.isMain, true);
    assert.strictEqual(ag.tools, 3);
    assert.strictEqual(ag.errors, 1);
    assert.strictEqual(ag.requests, 2);
    assert.strictEqual(ag.tokIn, 1000);   // input tokens without the cached part
    assert.strictEqual(ag.tokOut, 70);
    assert.strictEqual(ag.tokCache, 1200);
    assert.ok(Math.abs(ag.cost - 0.0012) < 1e-9);
    const tools = ag.feed.filter((e) => e.t === 'tool');
    assert.deepStrictEqual(tools.map((e) => e.name), ['read', 'bash', 'read']);
    assert.strictEqual(tools[1].summary, '$ ls -la');
    assert.strictEqual(tools[1].ms, 500);
    assert.strictEqual(tools[0].ok, true);
    assert.strictEqual(tools[2].ok, false);
    assert.strictEqual(tools[2].error, 'File not found: missing.txt');
    const notes = ag.feed.filter((e) => e.t === 'note');
    assert.strictEqual(notes.length, 1, 'one response note for the final step, none for the tool-calls step');
    assert.match(notes[0].text, /^Response \(stop\)/);

    const agB = s.agents.find((x) => x.sessionId === B);
    assert.strictEqual(agB.tools, 1);
    assert.strictEqual(agB.cost, 0);
    assert.ok(!s.sessions.some((x) => x.id === OFF), 'no telemetry hint without opencode activity');
    assert.strictEqual(s.stats.adapters.opencode.seen, 12);
    assert.strictEqual(s.stats.adapters.opencode.skipped, 2); // KV.get, ReadTool.read
  } finally { await srv.stop(); }
});

test('opencode in use without spans shows an enable hint, cleared once spans arrive', async () => {
  let repo;
  const srv = await startServer({ adapters: ['opencode'], env: ENV, prepare(home) {
    repo = makeRepo(path.join(home, 'work', 'proj'));
    const dir = path.join(home, '.local', 'share', 'opencode');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'opencode.db'), ''); // only its modification time is looked at
  } });
  try {
    let s = await srv.until((st) => st.sessions.some((x) => x.id === OFF && x.hint), 20000);
    const off = s.sessions.find((x) => x.id === OFF);
    assert.ok(off, 'placeholder session present');
    assert.strictEqual(off.agent, 'opencode');
    assert.match(off.hint, /node setup\.js install --opencode/);

    await srv.post('/v1/traces', payload(repo));
    s = await srv.until((st) => st.sessions.find((x) => x.id === OFF)?.hint === null);
    assert.strictEqual(s.sessions.find((x) => x.id === OFF).hint, null);
    assert.ok(s.sessions.some((x) => x.id === A));
  } finally { await srv.stop(); }
});

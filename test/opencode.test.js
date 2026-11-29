'use strict';
// opencode adapter: OTLP spans (synthetic fixture in test/fixtures/opencode, structure as captured from opencode 2.4.2)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer, makeRepo, kv, nano } = require('./helpers');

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

test('opencode in use without spans shows an enable hint, removed once spans arrive', async () => {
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
    s = await srv.until((st) => !st.sessions.some((x) => x.id === OFF));
    assert.ok(!s.sessions.some((x) => x.id === OFF), 'the placeholder session is gone');
    assert.ok(s.sessions.some((x) => x.id === A));
  } finally { await srv.stop(); }
});

// The background service serves several directories in one process, and no span carries both a session id and a
// directory (opencode 2.4.2). The client asks GET /api/location?location[directory]=… right before it creates the
// session, so the session gets the directory last asked about before it first appeared.
test('opencode service with several directories: a session gets the directory asked for right before it', async () => {
  let repoA, repoB;
  const srv = await startServer({ adapters: ['opencode'], env: ENV, prepare(home) {
    repoA = makeRepo(path.join(home, 'work', 'a')); repoB = makeRepo(path.join(home, 'work', 'b'), 'dev');
  } });
  try {
    const T = Date.UTC(2026, 10, 29, 12, 0, 0);
    let n = 0; const id = () => String(++n).padStart(16, '0');
    const span = (name, t, attrs, trace = id().padStart(32, '0')) => ({ traceId: trace, spanId: id(), name, startTimeUnixNano: nano(t), endTimeUnixNano: nano(t + 100), attributes: kv(attrs), status: {} });
    const loc = (dir, t) => span('GET', t, { 'url.path': '/api/location', 'url.query': 'location%5Bdirectory%5D=' + encodeURIComponent(dir) });
    const sessReq = (sid, t) => span('GET', t, { 'url.path': `/api/session/${sid}/permission` });
    const tool = (sid, t) => span('Tool.execute', t, { 'session.id': sid, 'gen_ai.tool.name': 'shell', 'gen_ai.tool.call.id': 'c' + t });
    const res = { attributes: kv({ 'service.name': 'opencode', 'service.instance.id': 'svc1', 'opencode.run': 'svc1' }) };
    const post = (spans) => srv.post('/v1/traces', { resourceSpans: [{ resource: res, scopeSpans: [{ scope: { name: 'effect' }, spans }] }] });
    // batch 1: the tool calls arrive first (no directory known yet for the process: two are seen later)
    await post([tool('ses_one', T + 5000), tool('ses_two', T + 65000)]);
    // batch 2: directories and session requests, in time order: A, then ses_one; B, then ses_two
    await post([loc(repoA, T), sessReq('ses_one', T + 1000), loc(repoB, T + 60000), sessReq('ses_two', T + 61000), sessReq('ses_listed', T + 62000)]);
    const st = await srv.until((s) => ['opencode:ses_one', 'opencode:ses_two'].every((sid) => s.sessions.find((x) => x.id === sid)?.projectKey));
    assert.strictEqual(st.sessions.find((x) => x.id === 'opencode:ses_one').projectKey, repoA);
    assert.strictEqual(st.sessions.find((x) => x.id === 'opencode:ses_two').projectKey, repoB);
    assert.strictEqual(st.sessions.find((x) => x.id === 'opencode:ses_two').branch, 'dev');
    assert.ok(!st.sessions.some((x) => x.id === 'opencode:ses_listed'), 'a session only seen in a url path (e.g. a session list) creates nothing');
  } finally { await srv.stop(); }
});

'use strict';
// Several Codex accounts (one CODEX_HOME each): discovery, sessions and limits per account, identity from telemetry,
// switching, persistence. Built from the anonymized fixtures in test/fixtures/codex, copied into two homes.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer, makeRepo } = require('./helpers');

const FIX = path.join(__dirname, 'fixtures', 'codex');
const esc = (s) => JSON.stringify(s).slice(1, -1);
const SID_A = '0bbbbbbb-2222-7000-8000-00000000000a';
const SID_B = '0bbbbbbb-2222-7000-8000-00000000000b';

// session fixture into <home>/<homeName>/sessions/…; pct5 replaces the 5 h percentages so the homes differ
function sessionFile(home, homeName, sid, cwd, pct5) {
  const dir = path.join(home, homeName, 'sessions', '2026', '01', '15');
  fs.mkdirSync(dir, { recursive: true });
  let raw = fs.readFileSync(path.join(FIX, 'session.jsonl'), 'utf8')
    .replaceAll('__SID__', sid).replaceAll('__CWD__', esc(cwd)).replaceAll('__PROMPT__', 'hello');
  if (pct5 != null) raw = raw.replace(/"used_percent":(10|14)\.0,"window_minutes":300/g, `"used_percent":${pct5}.0,"window_minutes":300`);
  fs.writeFileSync(path.join(dir, `rollout-2026-01-15T11-00-00-${sid}.jsonl`), raw);
}
function otlp(sid, email) {
  const d = JSON.parse(fs.readFileSync(path.join(FIX, 'otlp-logs.json'), 'utf8').replaceAll('__SID__', sid).replaceAll('__PROMPT__', 'hello').replaceAll('__PLEN__', '5'));
  for (const rl of d.resourceLogs) for (const sl of rl.scopeLogs) for (const r of sl.logRecords) {
    r.attributes = (r.attributes || []).filter((a) => a.key !== 'user.email');
    r.attributes.push({ key: 'user.email', value: { stringValue: email } }, { key: 'user.account_id', value: { stringValue: 'acct-' + email } });
  }
  return d;
}
const codexAccounts = (st) => st.accounts.filter((a) => a.agent === 'codex');
const H = 'x-agent-tiles';

function twoHomes(home) {
  const repo = makeRepo(path.join(home, 'repo'));
  sessionFile(home, '.codex', SID_A, repo, 11);
  sessionFile(home, '.codex-work', SID_B, repo, 77);
  return repo;
}

test('codex accounts: every home is an account with its own sessions and limits', async () => {
  const srv = await startServer({ adapters: ['codex'], prepare: twoHomes });
  try {
    const st = await srv.until((s) => codexAccounts(s).length === 2 && codexAccounts(s).every((a) => a.limits));
    const [main, work] = ['.codex', '.codex-work'].map((d) => codexAccounts(st).find((a) => a.dir === path.join(srv.home, d)));
    assert.ok(main && work, JSON.stringify(codexAccounts(st)));
    assert.strictEqual(main.label, 'Codex'); assert.strictEqual(work.label, 'work');
    assert.strictEqual(main.isDefault, true); assert.strictEqual(main.active, true); assert.strictEqual(work.active, false);
    assert.strictEqual(main.limits.fiveHour.pct, 11); assert.strictEqual(work.limits.fiveHour.pct, 77, 'each home keeps its own reading');
    assert.strictEqual(main.auth.plan, 'plus');
    assert.strictEqual(work.loginCommand, `CODEX_HOME="${path.join(srv.home, '.codex-work')}" codex login`);
    assert.strictEqual(main.loginCommand, 'codex login');
    const sess = (sid) => st.sessions.find((x) => x.id === 'codex:' + sid);
    assert.strictEqual(sess(SID_A).accountDir, main.dir); assert.strictEqual(sess(SID_B).accountDir, work.dir);
    // header: limits of the active Codex account
    assert.strictEqual(st.agentLimits.codex.fiveHour.pct, 11); assert.strictEqual(st.agentLimits.codex.account, 'Codex');
    // Claude accounts are unaffected and never contain a Codex home
    assert.ok(st.accounts.filter((a) => a.agent === 'claude').every((a) => !/\.codex/.test(a.dir)));
    // registry keeps both kinds apart
    const reg = JSON.parse(fs.readFileSync(path.join(srv.home, '.tessera', 'accounts.json'), 'utf8'));
    assert.deepStrictEqual(reg.filter((r) => r.agent === 'codex').map((r) => r.dir).sort(), [main.dir, work.dir].sort());
  } finally { await srv.stop(); }
});

test('codex accounts: activating another account switches the header limits and writes active-codex', async () => {
  const srv = await startServer({ adapters: ['codex'], prepare: twoHomes });
  try {
    await srv.until((s) => codexAccounts(s).filter((a) => a.limits).length === 2);
    const work = path.join(srv.home, '.codex-work');
    const r = await srv.post('/api/accounts/activate', { agent: 'codex', dir: work }, { [H]: '1' });
    assert.strictEqual(r.status, 200);
    assert.strictEqual(fs.readFileSync(path.join(srv.home, '.tessera', 'active-codex'), 'utf8'), work + '\n');
    const st = await srv.until((s) => s.agentLimits.codex?.fiveHour?.pct === 77);
    assert.strictEqual(st.agentLimits.codex.account, 'work');
    assert.strictEqual(codexAccounts(st).find((a) => a.dir === work).active, true);
    assert.ok(!fs.existsSync(path.join(srv.home, '.tessera', 'active')) || fs.readFileSync(path.join(srv.home, '.tessera', 'active'), 'utf8') !== work + '\n', 'the Claude account is not changed');
    // an unknown Codex dir is refused
    assert.strictEqual((await srv.post('/api/accounts/activate', { agent: 'codex', dir: path.join(srv.home, '.claude') }, { [H]: '1' })).status, 404);
  } finally { await srv.stop(); }
});

test('codex accounts: email from telemetry becomes the account identity and is kept in the registry', async () => {
  const srv = await startServer({ adapters: ['codex'], prepare: twoHomes });
  try {
    await srv.until((s) => s.sessions.some((x) => x.id === 'codex:' + SID_B && x.accountDir));
    await srv.post('/v1/logs', otlp(SID_B, 'work@example.com'));
    const st = await srv.until((s) => codexAccounts(s).some((a) => a.auth?.email));
    const work = codexAccounts(st).find((a) => a.dir === path.join(srv.home, '.codex-work'));
    assert.strictEqual(work.auth.email, 'work@example.com');
    assert.strictEqual(work.auth.accountId, 'acct-work@example.com');
    assert.ok(!codexAccounts(st).find((a) => a.dir === path.join(srv.home, '.codex')).auth?.email, 'the other account gets no email');
    const reg = JSON.parse(fs.readFileSync(path.join(srv.home, '.tessera', 'accounts.json'), 'utf8'));
    assert.strictEqual(reg.find((r) => r.dir === work.dir).identity.email, 'work@example.com');
    // a session that only arrives via telemetry is attributed by that email
    const SID_C = '0bbbbbbb-2222-7000-8000-00000000000c';
    await srv.post('/v1/logs', otlp(SID_C, 'work@example.com'));
    const st2 = await srv.until((s) => s.sessions.some((x) => x.id === 'codex:' + SID_C && x.accountDir));
    assert.strictEqual(st2.sessions.find((x) => x.id === 'codex:' + SID_C).accountDir, work.dir);
  } finally { await srv.stop(); }
});

test('codex accounts: limits are saved per account and restored after a restart', async () => {
  const srv = await startServer({ adapters: ['codex'], prepare(home) {
    fs.mkdirSync(path.join(home, '.codex'), { recursive: true }); fs.writeFileSync(path.join(home, '.codex', 'config.toml'), '');
    fs.mkdirSync(path.join(home, '.tessera'), { recursive: true });
    fs.writeFileSync(path.join(home, '.tessera', 'limits.json'), JSON.stringify({
      [path.join(home, '.codex')]: 'a Claude key with this path must not be read as Codex',
      ['codex:' + path.join(home, '.codex')]: { fiveHour: { pct: 42, resetsAt: null, minutes: 300 }, sevenDay: null, extra: [], plan: 'pro', reached: null, at: 1 } }));
  } });
  try {
    const st = await srv.until((s) => codexAccounts(s).length === 1);
    assert.strictEqual(codexAccounts(st)[0].limits.fiveHour.pct, 42);
    assert.strictEqual(st.agentLimits.codex.fiveHour.pct, 42);
  } finally { await srv.stop(); }
  // and written: a new reading ends up in limits.json under the codex: key
  const srv2 = await startServer({ adapters: ['codex'], prepare: twoHomes });
  try {
    const f = path.join(srv2.home, '.tessera', 'limits.json');
    for (let i = 0; i < 80 && !(fs.existsSync(f) && fs.readFileSync(f, 'utf8').includes('codex:')); i++) await srv2.wait(100);
    const saved = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.strictEqual(saved['codex:' + path.join(srv2.home, '.codex-work')].fiveHour.pct, 77);
    assert.strictEqual(saved['codex:' + path.join(srv2.home, '.codex')].fiveHour.pct, 11);
  } finally { await srv2.stop(); }
});

test('codex accounts: adding one from the dashboard creates the home and registers it as Codex', async () => {
  const srv = await startServer({ adapters: ['codex'] });
  try {
    const r = await srv.post('/api/accounts/add', { agent: 'codex', label: 'Team B' }, { [H]: '1' });
    assert.strictEqual(r.status, 200);
    const d = await r.json();
    assert.strictEqual(d.dir, path.join(srv.home, '.codex-team-b'));
    assert.strictEqual(d.loginCommand, `CODEX_HOME="${d.dir}" codex login`);
    assert.ok(fs.statSync(d.dir).isDirectory());
    const st = await srv.until((s) => codexAccounts(s).some((a) => a.dir === d.dir));
    assert.strictEqual(codexAccounts(st).find((a) => a.dir === d.dir).label, 'Team B');
    assert.ok(!st.accounts.some((a) => a.agent === 'claude' && a.dir === d.dir));
  } finally { await srv.stop(); }
});

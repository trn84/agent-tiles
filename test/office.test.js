'use strict';
// The office view is a second file next to index.html: it has to be served, and to parse. Also its names and its gossip
const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
const fs = require('node:fs'), path = require('node:path');
const { startServer } = require('./helpers');

test('the page loads office.js, and the server delivers it as valid JavaScript', async () => {
  const srv = await startServer();
  try {
    const page = await (await fetch(srv.url('/'))).text();
    assert.match(page, /<script src="\/office\.js"><\/script>/);
    const r = await fetch(srv.url('/office.js'));
    assert.strictEqual(r.status, 200);
    assert.match(r.headers.get('content-type'), /javascript/);
    const src = await r.text();
    assert.doesNotThrow(() => new vm.Script(src));
    assert.match(src, /const Office = /);
  } finally { await srv.stop(); }
});

// office.js alone, with just enough of the page around it to call its functions
function loadOffice(agents) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'office.js'), 'utf8');
  return vm.runInNewContext(src + '\nOffice', { matchMedia: () => ({ matches: false }), S: { agents: new Map(agents.map((a) => [a.key, a])) },
    nowSrv: () => 1e6, agentName: (k) => k, fmtCost: (c) => '$' + c, fmtTok: String, fmtDur: (ms) => ms + 'ms' });
}

test('every agent gets a name of its own and keeps it', () => {
  const o = loadOffice([]), keys = Array.from({ length: 500 }, (_, i) => 'session/agent' + i);
  const names = keys.map((k) => o.nameOf(k));
  assert.ok(names.every(Boolean));
  assert.strictEqual(new Set(names).size, keys.length);
  assert.deepStrictEqual(keys.map((k) => o.nameOf(k)), names);
  assert.strictEqual(loadOffice([]).nameOf(keys[0]), names[0]); // the same after a reload
});

test('main agents wear a tie: no Greta among them', () => {
  const o = loadOffice([]), first = new Set(Array.from({ length: 500 }, (_, i) => o.nameOf('main' + i, true).split(' ')[0]));
  assert.ok(first.size > 20);
  for (const n of ['Greta', 'Ada', 'Clara', 'Nora', 'Zoe']) assert.ok(!first.has(n), n);
});

test('gossip is about a third agent, never about the two who talk', () => {
  const o = loadOffice(['a', 'b', 'c'].map((key) => ({ key, errors: 2, tools: 5, cost: 0, tokOut: 0 })));
  const person = (key, name) => ({ key, name, kind: 'claude', state: 'here', goal: 'seat', act: null });
  const a = person('a', 'Ada'), b = person('b', 'Bo'), c = person('c', 'Cleo');
  for (let i = 0; i < 50; i++) {
    const lines = o.gossip({ num: 1, actors: new Map([a, b, c].map((x) => [x.key, x])) }, a, b);
    assert.strictEqual(lines.length, 4);
    assert.strictEqual(lines[0], 'Cleo already made 2 errors');
    assert.doesNotMatch(lines.join(' '), /Ada|Bo\b|%|undefined/);
  }
  assert.strictEqual(o.gossip({ num: 1, actors: new Map([['a', a], ['b', b]]) }, a, b), null); // nobody to talk about
});

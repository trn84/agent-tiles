'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), os = require('os');
const { createTailer } = require('../lib/tail');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tessera-tail-'));
  const got = []; const resets = [];
  const t = createTailer({ roots: [dir], match: (f) => f.endsWith('.jsonl'), onLine: (f, o) => got.push(o), onReset: (f) => resets.push(f), scanMs: 0 });
  return { dir, got, resets, t, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('reads complete lines only and continues after a partial line', () => {
  const { dir, got, t, done } = setup();
  const f = path.join(dir, 'a', 's.jsonl'); fs.mkdirSync(path.dirname(f));
  fs.writeFileSync(f, '{"n":1}\n{"n":2');
  t.tick();
  assert.deepStrictEqual(got, [{ n: 1 }]);
  fs.appendFileSync(f, '}\n{"n":3}\n');
  t.tick();
  assert.deepStrictEqual(got, [{ n: 1 }, { n: 2 }, { n: 3 }]);
  t.tick(); // nothing new
  assert.strictEqual(got.length, 3);
  done();
});

test('skips malformed JSON and keeps going', () => {
  const { dir, got, t, done } = setup();
  fs.writeFileSync(path.join(dir, 's.jsonl'), '{"n":1}\nnot json\n\n{"n":2}\n');
  t.tick();
  assert.deepStrictEqual(got, [{ n: 1 }, { n: 2 }]);
  assert.strictEqual(t.stats.skipped, 1);
  done();
});

test('re-reads a truncated file from the start', () => {
  const { dir, got, resets, t, done } = setup();
  const f = path.join(dir, 's.jsonl');
  fs.writeFileSync(f, '{"n":1}\n{"n":2}\n');
  t.tick();
  fs.writeFileSync(f, '{"n":9}\n');
  t.tick();
  assert.deepStrictEqual(got, [{ n: 1 }, { n: 2 }, { n: 9 }]);
  assert.deepStrictEqual(resets, [f]);
  done();
});

test('ignores old files and non-matching names', () => {
  const { dir, got, t, done } = setup();
  const old = path.join(dir, 'old.jsonl'); fs.writeFileSync(old, '{"old":1}\n');
  const past = (Date.now() - 13 * 3600 * 1000) / 1000; fs.utimesSync(old, past, past);
  fs.writeFileSync(path.join(dir, 'x.txt'), '{"txt":1}\n');
  t.tick();
  assert.deepStrictEqual(got, []);
  done();
});

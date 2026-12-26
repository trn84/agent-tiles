'use strict';
// The office view is a second file next to index.html: it has to be served, and to parse
const test = require('node:test');
const assert = require('node:assert');
const vm = require('node:vm');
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

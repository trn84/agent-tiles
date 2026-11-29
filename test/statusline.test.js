// statusline.js reads its port from the data dir: ~/.tessera, or ~/.claude-agent-tiles while an old install has not been moved.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
const { spawn } = require('child_process');
const STATUSLINE = path.join(__dirname, '..', 'statusline.js');

async function forwardedVia(dirName) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tessera-statusline-test-'));
  const got = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { got.push({ url: req.url, body: b }); res.end('{}'); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    fs.mkdirSync(path.join(home, dirName), { recursive: true });
    fs.writeFileSync(path.join(home, dirName, 'installed.json'), JSON.stringify({ port: srv.address().port, dirs: {} }));
    const child = spawn(process.execPath, [STATUSLINE], { env: { PATH: process.env.PATH, HOME: home }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; child.stdout.on('data', (d) => { out += d; });
    child.stdin.end(JSON.stringify({ session_id: 's1', model: { display_name: 'Test Model' } }));
    await new Promise((r) => child.on('exit', r));
    return { got, out };
  } finally { srv.close(); fs.rmSync(home, { recursive: true, force: true }); }
}

for (const dir of ['.tessera', '.claude-agent-tiles']) {
  test(`statusline forwards to the port recorded in ~/${dir}`, async () => {
    const { got, out } = await forwardedVia(dir);
    assert.strictEqual(got.length, 1, 'one POST to the dashboard');
    assert.strictEqual(got[0].url, '/api/statusline');
    assert.match(got[0].body, /"session_id":"s1"/);
    assert.match(out, /Test Model/);
  });
}

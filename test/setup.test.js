// setup.js against a temporary HOME: default install leaves other agents alone, and --codex / --opencode / --pi / --antigravity
// configure and unconfigure exactly what they add. Never touches the real HOME (HOME, PORT and agent dirs are overridden).
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), os = require('os'), net = require('net'), http = require('http');
const { spawnSync } = require('child_process');
const SETUP = path.join(__dirname, '..', 'setup.js');
const hasCodex = spawnSync('codex', ['--version'], { stdio: 'ignore' }).status === 0;

const freePort = () => new Promise((resolve) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });

async function sandbox(t, { pathOnlyNode = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'tessera-setup-test-'));
  const port = await freePort();
  const env = { PATH: pathOnlyNode ? path.dirname(process.execPath) : process.env.PATH, HOME: home, PORT: String(port), POLL_SESSIONS: '0', TMPDIR: os.tmpdir() };
  const run = (...a) => {
    const r = spawnSync(process.execPath, [SETUP, ...a], { env, encoding: 'utf8', timeout: 60000 });
    return { code: r.status, out: r.stdout + r.stderr };
  };
  const p = (...x) => path.join(home, ...x);
  const write = (f, c, mode) => { fs.mkdirSync(path.dirname(p(f)), { recursive: true }); fs.writeFileSync(p(f), c, mode ? { mode } : undefined); };
  const read = (f) => fs.readFileSync(p(f), 'utf8');
  const state = () => JSON.parse(read('.tessera/installed.json'));
  t.after(() => {
    const pid = p('.tessera', 'server.pid'); // install starts a detached dashboard on the test port
    if (fs.existsSync(pid)) { try { process.kill(Number(fs.readFileSync(pid, 'utf8'))); } catch { /* gone */ } }
    fs.rmSync(home, { recursive: true, force: true });
  });
  fs.mkdirSync(p('.claude'));
  return { home, port, env, run, p, write, read, state };
}
const INSTALL = ['install', '--no-autostart', '--no-shell'];
const backups = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.includes('.bak-tessera-')) : []);

test('default install touches no non-Claude file', async (t) => {
  const s = await sandbox(t);
  const files = {
    '.codex/config.toml': 'model = "o3"\n',
    '.config/opencode/opencode.jsonc': '{\n  // mine\n}\n',
    '.config/opencode/service.json': '{\n  "password": "x"\n}\n',
    '.pi/agent/sessions/a/s.jsonl': '{}\n',
    '.gemini/antigravity-cli/brain/u1/.system_generated/logs/transcript_full.jsonl': '{}\n',
  };
  for (const [f, c] of Object.entries(files)) s.write(f, c);
  const old = new Date('2020-01-01');
  for (const f of Object.keys(files)) fs.utimesSync(s.p(f), old, old);
  const r = s.run(...INSTALL);
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /optional: node setup.js install --codex/);
  for (const f of ['index.html', 'office.js']) assert.ok(fs.existsSync(s.p('.tessera', 'app', 'public', f)), f + ' is installed');
  for (const [f, c] of Object.entries(files)) {
    assert.strictEqual(s.read(f), c, f);
    assert.strictEqual(fs.statSync(s.p(f)).mtimeMs, old.getTime(), f + ' mtime');
  }
  for (const d of ['.codex', '.config/opencode', '.pi/agent', '.gemini/antigravity-cli']) assert.deepStrictEqual(fs.readdirSync(s.p(d)).sort(), Object.keys(files).filter((f) => f.startsWith(d + '/')).map((f) => f.slice(d.length + 1).split('/')[0]).sort(), d);
  assert.deepStrictEqual(s.state().agents, {});
  assert.match(s.read('.claude/settings.json'), /OTEL_EXPORTER_OTLP_ENDPOINT/);
});

test('codex: fresh config is created, validated and removed again', async (t) => {
  const s = await sandbox(t);
  fs.mkdirSync(s.p('.codex'));
  const r = s.run(...INSTALL, '--codex');
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /✓ Codex/); assert.match(r.out, /restart running Codex sessions/);
  const toml = s.read('.codex/config.toml');
  assert.match(toml, new RegExp(`^# >>> tessera[^\\n]*\\n(#[^\\n]*\\n)*\\[otel\\]\\nexporter = \\{ otlp-http = \\{ endpoint = "http://127\\.0\\.0\\.1:${s.port}/v1/logs", protocol = "json" \\} \\}\\nlog_user_prompt = true\\nlog_agent_responses = true\\n# <<< tessera`));
  assert.doesNotMatch(toml, /trace_exporter/);
  if (hasCodex) assert.strictEqual(spawnSync('codex', ['features', 'list'], { env: { ...process.env, CODEX_HOME: s.p('.codex') }, stdio: 'ignore' }).status, 0, 'codex accepts the generated config');
  const u = s.run('uninstall', '--codex');
  assert.strictEqual(u.code, 0, u.out);
  assert.ok(!fs.existsSync(s.p('.codex/config.toml')), u.out);
  assert.ok(fs.existsSync(s.p('.tessera/installed.json')), 'uninstall --codex keeps the rest');
});

for (const trailing of ['\n', '']) {
  test(`codex: existing content is preserved byte for byte (${trailing ? 'with' : 'without'} final newline)`, async (t) => {
    const s = await sandbox(t);
    const orig = `model = "o3"\napproval_policy = "never"\n\n[tui]\ntheme = "dark"\n\n[projects."/tmp/x"]\ntrust_level = "trusted"${trailing}`;
    s.write('.codex/config.toml', orig);
    let r = s.run(...INSTALL, '--codex'); assert.strictEqual(r.code, 0, r.out);
    const after = s.read('.codex/config.toml');
    assert.ok(after.startsWith(orig), 'original bytes kept as prefix');
    assert.strictEqual(backups(s.p('.codex')).length, 1);
    assert.strictEqual(fs.readFileSync(s.p('.codex', backups(s.p('.codex'))[0]), 'utf8'), orig);
    r = s.run(...INSTALL, '--codex'); assert.strictEqual(r.code, 0, r.out); // re-install replaces the block, no duplicate
    assert.strictEqual(s.read('.codex/config.toml'), after);
    r = s.run('uninstall', '--codex'); assert.strictEqual(r.code, 0, r.out);
    assert.strictEqual(s.read('.codex/config.toml'), orig);
  });
}

test('codex: an existing [otel] table is skipped, --force comments it out and uninstall restores it', async (t) => {
  const s = await sandbox(t);
  const orig = 'model = "o3"\n\n[otel]\nenvironment = "corp"\nexporter = { otlp-http = { endpoint = "https://otel.corp/v1/logs", protocol = "binary" } }\n\n[otel.span_attributes]\nteam = "a"\n\n[tui]\ntheme = "dark"\n';
  s.write('.codex/config.toml', orig);
  let r = s.run(...INSTALL, '--codex');
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /⚠ Codex .*already configures telemetry \(\[otel\]\).*--force/);
  assert.strictEqual(s.read('.codex/config.toml'), orig);
  assert.strictEqual(backups(s.p('.codex')).length, 0);

  r = s.run(...INSTALL, '--codex', '--force');
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /commented out/);
  const forced = s.read('.codex/config.toml');
  assert.match(forced, /^# \[tessera-disabled\] \[otel\]$/m);
  assert.match(forced, /^# \[tessera-disabled\] \[otel\.span_attributes\]$/m);
  assert.match(forced, /^\[tui\]\ntheme = "dark"$/m);
  if (hasCodex) assert.strictEqual(spawnSync('codex', ['features', 'list'], { env: { ...process.env, CODEX_HOME: s.p('.codex') }, stdio: 'ignore' }).status, 0);
  r = s.run('uninstall', '--codex'); assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(s.read('.codex/config.toml'), orig);
});

test('codex: a top-level otel key is refused even with --force', async (t) => {
  const s = await sandbox(t);
  const orig = 'otel.environment = "corp"\nmodel = "o3"\n';
  s.write('.codex/config.toml', orig);
  const r = s.run(...INSTALL, '--codex', '--force');
  assert.match(r.out, /cannot disable safely/);
  assert.strictEqual(s.read('.codex/config.toml'), orig);
});

test('codex: malformed config is left unchanged and other agents continue', async (t) => {
  const s = await sandbox(t);
  const orig = hasCodex ? 'model = \n[unclosed\n' : Buffer.from([0x6d, 0x3d, 0xff, 0xfe, 0x0a]);
  s.write('.codex/config.toml', orig);
  fs.mkdirSync(s.p('.pi/agent/sessions'), { recursive: true });
  const r = s.run(...INSTALL, '--codex', '--pi');
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /⚠ Codex .*left unchanged/);
  assert.deepStrictEqual(fs.readFileSync(s.p('.codex/config.toml')), Buffer.from(orig));
  assert.match(r.out, /✓ pi/);
  assert.deepStrictEqual(s.state().agents.pi, { enabled: true });
  assert.strictEqual(s.state().agents.codex, undefined);
});

test('codex: CODEX_HOME is respected', async (t) => {
  const s = await sandbox(t);
  const ch = s.p('elsewhere', 'codex'); fs.mkdirSync(ch, { recursive: true });
  s.env.CODEX_HOME = ch;
  const r = s.run(...INSTALL, '--codex'); assert.strictEqual(r.code, 0, r.out);
  assert.match(fs.readFileSync(path.join(ch, 'config.toml'), 'utf8'), /\[otel\]/);
  assert.ok(!fs.existsSync(s.p('.codex')));
});

test('opencode: service env is merged, password kept, uninstall restores the exact bytes', async (t) => {
  const s = await sandbox(t);
  const orig = '{\n  "password": "secret",\n  "port": 4998\n}\n';
  const jsonc = '{\n  // my comment\n  "$schema": "https://opencode.ai/config.json"\n}\n';
  s.write('.config/opencode/service.json', orig, 0o600);
  s.write('.config/opencode/opencode.jsonc', jsonc);
  let r = s.run(...INSTALL, '--opencode');
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /opencode service restart/);
  const svc = JSON.parse(s.read('.config/opencode/service.json'));
  assert.deepStrictEqual(svc, { password: 'secret', port: 4998, env: { OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${s.port}` } });
  assert.strictEqual(fs.statSync(s.p('.config/opencode/service.json')).mode & 0o777, 0o600);
  assert.strictEqual(s.read('.config/opencode/opencode.jsonc'), jsonc);
  assert.strictEqual(backups(s.p('.config/opencode')).length, 1);
  r = s.run('status');
  assert.match(r.out, /opencode\s+configured for tessera/);
  r = s.run('uninstall', '--opencode'); assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(s.read('.config/opencode/service.json'), orig);
  assert.strictEqual(s.read('.config/opencode/opencode.jsonc'), jsonc);
});

test('opencode: foreign endpoint is skipped, --force replaces it and uninstall restores it; fresh file is removed again', async (t) => {
  const s = await sandbox(t);
  const orig = '{\n  "env": {\n    "OTEL_EXPORTER_OTLP_ENDPOINT": "https://otel.corp",\n    "FOO": "1"\n  }\n}\n';
  s.write('.config/opencode/service.json', orig);
  let r = s.run(...INSTALL, '--opencode');
  assert.match(r.out, /⚠ opencode .*already sets OTEL_EXPORTER_OTLP_ENDPOINT=https:\/\/otel\.corp.*--force/);
  assert.strictEqual(s.read('.config/opencode/service.json'), orig);
  r = s.run(...INSTALL, '--opencode', '--force');
  assert.strictEqual(JSON.parse(s.read('.config/opencode/service.json')).env.OTEL_EXPORTER_OTLP_ENDPOINT, `http://127.0.0.1:${s.port}`);
  // the user changes something else meanwhile → uninstall only reverts our key
  const changed = JSON.parse(s.read('.config/opencode/service.json')); changed.env.BAR = '2';
  fs.writeFileSync(s.p('.config/opencode/service.json'), JSON.stringify(changed, null, 2) + '\n');
  r = s.run('uninstall', '--opencode'); assert.strictEqual(r.code, 0, r.out);
  assert.deepStrictEqual(JSON.parse(s.read('.config/opencode/service.json')), { env: { OTEL_EXPORTER_OTLP_ENDPOINT: 'https://otel.corp', FOO: '1', BAR: '2' } });

  fs.rmSync(s.p('.config/opencode/service.json'));
  s.run(...INSTALL, '--opencode');
  assert.ok(fs.existsSync(s.p('.config/opencode/service.json')));
  s.run('uninstall', '--opencode');
  assert.ok(!fs.existsSync(s.p('.config/opencode/service.json')));
});

test('opencode: malformed service.json is left unchanged; XDG_CONFIG_HOME is respected', async (t) => {
  const s = await sandbox(t);
  s.env.XDG_CONFIG_HOME = s.p('xdg');
  s.write('xdg/opencode/service.json', '{ "password": ');
  const r = s.run(...INSTALL, '--opencode');
  assert.match(r.out, /⚠ opencode .*not valid JSON.*left unchanged/);
  assert.strictEqual(s.read('xdg/opencode/service.json'), '{ "password": ');
});

test('status: not found without binaries, dashboard not running', async (t) => {
  const s = await sandbox(t, { pathOnlyNode: true });
  const r = s.run('status');
  assert.strictEqual(r.code, 0, r.out);
  for (const a of ['codex', 'opencode', 'pi', 'agy']) assert.match(r.out, new RegExp(`not found \\(no "${a}" on PATH`));
  assert.match(r.out, /Claude Code\s+not configured · dashboard not running/);
  const i = s.run(...INSTALL, '--codex', '--antigravity');
  assert.match(i.out, /⚠ Codex\s+not found/);
  assert.match(i.out, /⚠ Antigravity\s+not found/);
  assert.ok(!fs.existsSync(s.p('.codex')));
  assert.ok(!fs.existsSync(s.p('.gemini')));
  assert.strictEqual(s.state().agents.antigravity, undefined);
});

test('antigravity: --antigravity enables without writing to ~/.gemini, status reports it, uninstall --antigravity disables only it', async (t) => {
  const s = await sandbox(t, { pathOnlyNode: true });
  const tf = '.gemini/antigravity-cli/brain/u1/.system_generated/logs/transcript_full.jsonl';
  s.write(tf, '{"step_index":0}\n');
  const old = new Date('2020-01-01');
  fs.utimesSync(s.p(tf), old, old);

  let r = s.run('status');
  assert.match(r.out, /Antigravity\s+installed, not enabled \(node setup\.js install --antigravity\)/);

  r = s.run(...INSTALL, '--antigravity');
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /✓ Antigravity\s+enabled – sessions are read from/);
  assert.match(r.out, /Antigravity: Antigravity needs no restart/);
  assert.deepStrictEqual(s.state().agents.antigravity, { enabled: true });
  assert.strictEqual(s.read(tf), '{"step_index":0}\n');
  assert.strictEqual(fs.statSync(s.p(tf)).mtimeMs, old.getTime());
  assert.deepStrictEqual(fs.readdirSync(s.p('.gemini/antigravity-cli')), ['brain']);

  r = s.run('status');
  assert.match(r.out, /Antigravity\s+enabled \(reads .*antigravity-cli[\\/]brain\)/);

  r = s.run('uninstall', '--antigravity');
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /Antigravity: disabled \(nothing was written\)/);
  assert.strictEqual(s.state().agents.antigravity, undefined);
  assert.ok(fs.existsSync(s.p('.tessera/installed.json')), 'targeted uninstall keeps dashboard and Claude Code');
  assert.strictEqual(s.read(tf), '{"step_index":0}\n');
});

test('status: sessions seen recently, from the running dashboard', async (t) => {
  const s = await sandbox(t);
  fs.mkdirSync(s.p('.codex'));
  fs.mkdirSync(s.p('.pi/agent/sessions'), { recursive: true });
  fs.mkdirSync(s.p('.gemini/antigravity-cli/brain'), { recursive: true });
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(req.url === '/api/state' ? JSON.stringify({ sessions: [
      { agent: 'codex', lastSeen: Date.now() - 5 * 60000 },
      { agent: 'claude', lastSeen: Date.now() },
      { agent: 'antigravity', lastSeen: Date.now() - 2 * 60000 },
    ] }) : '{}');
  });
  await new Promise((r) => srv.listen(s.port, '127.0.0.1', r));
  t.after(() => srv.close());
  const r = await new Promise((resolve) => { // async spawn: the fake dashboard runs in this process
    const p = require('child_process').spawn(process.execPath, [SETUP, 'status'], { env: s.env });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; }); p.on('exit', () => resolve(out));
  });
  assert.match(r, /Dashboard:\s+running/);
  assert.match(r, /Codex\s+.*· sessions seen, last 5 min ago/);
  assert.match(r, /Claude Code\s+.*· sessions seen, last just now/);
  assert.match(r, /pi\s+installed, not enabled.*· no sessions seen/);
  assert.match(r, /Antigravity\s+installed, not enabled.*· sessions seen, last 2 min ago/);
});

test('full uninstall removes what setup added for every agent', async (t) => {
  const s = await sandbox(t);
  const toml = '[tui]\ntheme = "dark"\n';
  s.write('.codex/config.toml', toml);
  fs.mkdirSync(s.p('.config/opencode'), { recursive: true });
  fs.mkdirSync(s.p('.pi/agent/sessions'), { recursive: true });
  fs.mkdirSync(s.p('.gemini/antigravity-cli/brain'), { recursive: true });
  let r = s.run(...INSTALL, '--all-agents');
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /3\. Other agents/);
  assert.deepStrictEqual(Object.keys(s.state().agents).sort(), ['antigravity', 'codex', 'opencode', 'pi']);
  r = s.run('uninstall');
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(s.read('.codex/config.toml'), toml);
  assert.ok(!fs.existsSync(s.p('.config/opencode/service.json')));
  assert.ok(!fs.existsSync(s.p('.tessera/installed.json')));
  assert.ok(fs.existsSync(s.p('.gemini/antigravity-cli/brain')), 'full uninstall keeps ~/.gemini untouched');
});

// ---------------------------------------------------------------- Move from ~/.claude-agent-tiles to ~/.tessera
// An install as the version before the rename left it. No autostart entry and no server.pid: the migration would
// otherwise stop real services (systemctl --user) or processes.
function oldInstall(s) {
  const old = (...x) => s.p('.claude-agent-tiles', ...x);
  const sl = { type: 'command', command: `"${process.execPath}" "${old('app', 'statusline.js')}"` };
  s.write('.claude/settings.json', JSON.stringify({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${s.port}` }, statusLine: sl }, null, 2) + '\n');
  s.write('.claude-agent-tiles/installed.json', JSON.stringify({
    dirs: { [s.p('.claude')]: { keys: ['OTEL_EXPORTER_OTLP_ENDPOINT'], origStatusLine: null, statusLine: true } },
    agents: { codex: { file: s.p('.codex/config.toml'), sep: '\n', disabled: false, created: false, backup: null } },
    rcFiles: [s.p('.bashrc')], port: String(s.port) }, null, 2));
  s.write('.claude-agent-tiles/accounts.json', JSON.stringify([{ dir: s.p('.claude'), label: 'Max' }]));
  s.write('.claude-agent-tiles/active', s.p('.claude') + '\n');
  s.write('.claude-agent-tiles/limits.json', '{"x":{"at":1}}');
  s.write('.claude-agent-tiles/app/statusline.js', '// old copy\n');
  s.write('.bashrc', 'export A=1\n\n# >>> agent-tiles: account switching >>>\nfunction claude {\n  head -n1 "$HOME/.claude-agent-tiles/active"\n}\n# <<< agent-tiles <<<\n');
  s.write('.codex/config.toml', 'model = "o3"\n\n# >>> tessera (agent-tiles): Codex telemetry >>>\n# Remove with: node ~/.claude-agent-tiles/app/setup.js uninstall --codex\n[otel]\nlog_user_prompt = true\n# <<< tessera (agent-tiles): Codex telemetry <<<\n');
}

test('migration: install moves the old data dir, links it and updates every reference', async (t) => {
  const s = await sandbox(t);
  oldInstall(s);
  const st = s.run('status');
  assert.match(st.out, /Data dir:\s+\S*\.claude-agent-tiles \(old name/);
  const r = s.run(...INSTALL);
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /0\. Move /);
  // data kept
  assert.deepStrictEqual(JSON.parse(s.read('.tessera/accounts.json')).filter((r) => r.agent !== 'codex'), [{ dir: s.p('.claude'), label: 'Max' }]);
  assert.strictEqual(s.read('.tessera/active'), s.p('.claude') + '\n');
  assert.strictEqual(s.read('.tessera/limits.json'), '{"x":{"at":1}}');
  assert.strictEqual(s.state().agents.codex.file, s.p('.codex/config.toml'));
  // link at the old path
  assert.ok(fs.lstatSync(s.p('.claude-agent-tiles')).isSymbolicLink());
  assert.strictEqual(fs.realpathSync(s.p('.claude-agent-tiles')), fs.realpathSync(s.p('.tessera')));
  assert.ok(fs.existsSync(s.p('.claude-agent-tiles/app/statusline.js')), 'old status line path still resolves');
  // status line, shell block, Codex block
  const settings = JSON.parse(s.read('.claude/settings.json'));
  assert.ok(settings.statusLine.command.includes(s.p('.tessera', 'app', 'statusline.js')), settings.statusLine.command);
  const rc = s.read('.bashrc');
  assert.match(rc, /^export A=1\n/);
  assert.match(rc, /# >>> tessera: account switching >>>/); assert.match(rc, /\$HOME\/\.tessera\/active/);
  assert.doesNotMatch(rc, /agent-tiles/);
  const toml = s.read('.codex/config.toml');
  assert.match(toml, /^model = "o3"\n\n# >>> tessera: Codex telemetry >>>\n/); assert.match(toml, /# <<< tessera: Codex telemetry <<<\n$/);
  assert.doesNotMatch(toml, /agent-tiles/);
  assert.match(s.run('status').out, /Data dir:\s+\S*\.tessera \(\S*\.claude-agent-tiles links here\)/);

  // a second install changes nothing because of the migration
  const before = ['.bashrc', '.codex/config.toml', '.claude/settings.json'].map((f) => s.read(f));
  const r2 = s.run(...INSTALL);
  assert.strictEqual(r2.code, 0, r2.out);
  assert.doesNotMatch(r2.out, /0\. Move |updated|points to/);
  assert.deepStrictEqual(['.bashrc', '.codex/config.toml'].map((f) => s.read(f)), before.slice(0, 2));
  assert.strictEqual(JSON.parse(s.read('.claude/settings.json')).statusLine.command, JSON.parse(before[2]).statusLine.command);

  // uninstall removes old and new names
  const u = s.run('uninstall');
  assert.strictEqual(u.code, 0, u.out);
  assert.ok(!fs.existsSync(s.p('.claude-agent-tiles')) && !isLinkSync(s.p('.claude-agent-tiles')), 'link removed');
  assert.doesNotMatch(s.read('.bashrc'), /tessera|agent-tiles/);
  assert.strictEqual(s.read('.codex/config.toml'), 'model = "o3"\n');
  assert.strictEqual(JSON.parse(s.read('.claude/settings.json')).statusLine, undefined);
});
function isLinkSync(p) { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } }

test('migration: both dirs present – nothing is moved, the new dir is used', async (t) => {
  const s = await sandbox(t);
  oldInstall(s);
  s.write('.tessera/accounts.json', '[]');
  const r = s.run(...INSTALL);
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /Both \S+\.claude-agent-tiles and \S+\.tessera exist/);
  assert.ok(!isLinkSync(s.p('.claude-agent-tiles')) && fs.existsSync(s.p('.claude-agent-tiles/accounts.json')), 'old dir untouched');
  assert.ok(fs.existsSync(s.p('.tessera/installed.json')), 'install used the new dir');
});

test('migration: the dashboard reads the old dir until it is moved', async (t) => {
  const { startServer } = require('./helpers');
  const srv = await startServer({ prepare: (home) => {
    fs.mkdirSync(path.join(home, '.claude-agent-tiles'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude-agent-tiles', 'accounts.json'), JSON.stringify([{ dir: path.join(home, '.claude'), label: 'From old dir' }]));
  } });
  t.after(() => srv.stop());
  const st = await srv.state();
  assert.ok(st.accounts.some((a) => a.label === 'From old dir'), JSON.stringify(st.accounts));
  assert.ok(!st.accounts.some((a) => ['.claude-agent-tiles', '.tessera'].includes(path.basename(a.dir))), 'own data dir is not an account');
});

test('autostart files use the tessera names and the new data dir', async (t) => {
  const s = await sandbox(t);
  const r = s.run('print-autostart');
  assert.strictEqual(r.code, 0, r.out);
  const a = JSON.parse(r.out);
  const app = s.p('.tessera', 'app', 'server.js'), log = s.p('.tessera', 'server.log');
  assert.strictEqual(a.label, 'dev.tessera'); assert.strictEqual(a.unit, 'tessera.service');
  assert.strictEqual(a.unitPath, s.p('.config', 'systemd', 'user', 'tessera.service'));
  assert.strictEqual(a.plistPath, s.p('Library', 'LaunchAgents', 'dev.tessera.plist'));
  assert.strictEqual(path.basename(a.winStartup), 'tessera.vbs');
  // systemd unit
  assert.match(a.unitFile, /^\[Unit\]\nDescription=tessera dashboard for coding agents\n/);
  assert.ok(a.unitFile.includes(`ExecStart="${process.execPath}" "${app}"`), a.unitFile);
  assert.ok(a.unitFile.includes(`Environment=PORT=${s.port}`));
  assert.ok(a.unitFile.includes(`StandardOutput=append:${log}`) && a.unitFile.includes(`StandardError=append:${log}`));
  assert.match(a.unitFile, /\[Install\]\nWantedBy=default\.target\n$/);
  // launchd plist
  assert.ok(a.plist.includes('<key>Label</key><string>dev.tessera</string>'));
  assert.ok(a.plist.includes(`<string>${app}</string>`) && a.plist.includes(`<key>PORT</key><string>${s.port}</string>`));
  assert.ok(a.plist.includes(`<key>StandardOutPath</key><string>${log}</string>`));
  // Windows Startup script
  assert.strictEqual(a.vbs, `CreateObject("WScript.Shell").Run """${process.execPath}"" ""${app}""", 0, False\r\n`);
  for (const txt of [a.unitFile, a.plist, a.vbs]) assert.doesNotMatch(txt, /\.claude-agent-tiles|claude-agent-tiles\.service/);
});

// ---------------------------------------------------------------- Codex accounts (one CODEX_HOME each)
test('codex accounts: configure --codex <dir>, use --codex, codex() shell function and uninstall', async (t) => {
  const s = await sandbox(t);
  s.write('.codex/config.toml', 'model = "o3"\n');
  s.write('.bashrc', 'export A=1\n');
  let r = s.run('install', '--no-autostart', '--codex');
  assert.strictEqual(r.code, 0, r.out);
  assert.match(r.out, /Shell functions "claude" and "codex"/);
  const rc = s.read('.bashrc');
  assert.match(rc, /function codex \{/); assert.match(rc, /\$HOME\/\.tessera\/active-codex/);
  // a second Codex home, as the dashboard's "Add account" does
  r = s.run('configure', s.p('.codex-work'), '--codex');
  assert.strictEqual(r.code, 0, r.out);
  assert.match(s.read('.codex-work/config.toml'), /# >>> tessera: Codex telemetry >>>/);
  assert.ok(!fs.existsSync(s.p('.codex-work/settings.json')), 'no Claude settings in a Codex home');
  assert.ok(!fs.existsSync(s.p('.codex/settings.json')), 'no Claude settings in a Codex home');
  assert.deepStrictEqual(Object.keys(s.state().codexHomes), [s.p('.codex-work')]);
  assert.strictEqual(s.state().agents.codex.file, s.p('.codex/config.toml'), 'the main home keeps its own record');
  const reg = JSON.parse(s.read('.tessera/accounts.json'));
  assert.ok(reg.some((x) => x.agent === 'codex' && x.dir === s.p('.codex-work') && x.label === 'work'), JSON.stringify(reg));
  // use --codex
  r = s.run('use', 'work', '--codex');
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(s.read('.tessera/active-codex'), s.p('.codex-work') + '\n');
  assert.notStrictEqual(s.read('.tessera/active'), s.p('.codex-work') + '\n', 'the Claude account is unchanged');
  assert.match(s.run('status').out, /Codex accounts:[\s\S]*● work\s+\S+\.codex-work\s+configured/);
  // the codex() function picks the active home (a fake codex prints its CODEX_HOME)
  s.write('bin/codex', '#!/bin/sh\necho "CODEX_HOME=$CODEX_HOME"\n', 0o755);
  const sh = require('child_process').spawnSync('bash', ['-c', `source "${s.p('.bashrc')}"; codex`], { env: { HOME: s.home, PATH: s.p('bin') + ':/usr/bin:/bin' }, encoding: 'utf8' });
  assert.strictEqual(sh.stdout.trim(), 'CODEX_HOME=' + s.p('.codex-work'), sh.stderr);
  // a later install without --codex keeps codex()
  r = s.run('install', '--no-autostart');
  assert.match(s.read('.bashrc'), /function codex \{/);
  // uninstall removes the block from every Codex home and the active-codex file
  r = s.run('uninstall');
  assert.strictEqual(r.code, 0, r.out);
  assert.strictEqual(s.read('.codex/config.toml'), 'model = "o3"\n');
  assert.ok(!fs.existsSync(s.p('.codex-work/config.toml')), 'setup had created it');
  assert.ok(!fs.existsSync(s.p('.tessera/active-codex')));
  assert.doesNotMatch(s.read('.bashrc'), /tessera|function codex/);
});

test('codex accounts: Claude setup never configures a Codex home from the registry', async (t) => {
  const s = await sandbox(t);
  s.write('.codex-x/config.toml', '');
  s.write('.tessera/accounts.json', JSON.stringify([{ agent: 'codex', dir: s.p('.codex-x'), label: 'x' }]));
  const r = s.run(...INSTALL);
  assert.strictEqual(r.code, 0, r.out);
  assert.doesNotMatch(r.out, /\.codex-x/);
  assert.ok(!fs.existsSync(s.p('.codex-x/settings.json')));
  assert.ok(JSON.parse(s.read('.tessera/accounts.json')).some((x) => x.agent === 'codex' && x.dir === s.p('.codex-x')), 'the Codex entry is kept');
});

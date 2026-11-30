'use strict';
// Antigravity adapter: local JSONL transcripts across ~/.gemini/antigravity-cli and ~/.gemini/antigravity
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { startServer, makeRepo } = require('./helpers');

const FIX_SESSION = path.join(__dirname, 'fixtures', 'antigravity', 'session.jsonl');
const FIX_SUB = path.join(__dirname, 'fixtures', 'antigravity', 'subagent.jsonl');
const CID = '11111111-2222-4333-8444-555555555551';
const SID = 'antigravity:' + CID;
const line = (o) => JSON.stringify(o) + '\n';

function writeTranscript(root, cid, content, filename = 'transcript_full.jsonl') {
  const dir = path.join(root, 'brain', cid, '.system_generated', 'logs');
  fs.mkdirSync(dir, { recursive: true });
  const p = path.join(dir, filename);
  fs.writeFileSync(p, content);
  return p;
}

function appendHistory(root, entry) {
  fs.mkdirSync(root, { recursive: true });
  fs.appendFileSync(path.join(root, 'history.jsonl'), line(entry));
}

const mainOf = (s, sid = SID) => s.agents.find((a) => a.sessionId === sid && a.isMain);

test('antigravity: parses prompts, replies, parallel tools, failures, tokens, history.jsonl, and skips bad/unknown lines', async () => {
  let repo;
  const srv = await startServer({
    adapters: ['antigravity'],
    prepare(home) {
      repo = makeRepo(path.join(home, 'work', 'proj'));
      const cliRoot = path.join(home, '.gemini', 'antigravity-cli');
      appendHistory(cliRoot, {
        conversationId: CID,
        workspace: path.join(repo, 'sub'),
        display: 'Check tests and adapters',
        timestamp: '2026-11-30T14:00:00Z',
      });
      const src = fs.readFileSync(FIX_SESSION, 'utf8').replace(/__REPO__/g, repo);
      writeTranscript(cliRoot, CID, src, 'transcript_full.jsonl');
      // Also create compact transcript.jsonl in the same dir: must NOT be ingested twice
      writeTranscript(cliRoot, CID, src, 'transcript.jsonl');
    },
  });
  try {
    const s = await srv.until((st) => mainOf(st)?.feed.some((e) => e.t === 'text' && e.text.includes('package.json looks good')));
    const sess = s.sessions.find((x) => x.id === SID);
    assert.ok(sess, 'antigravity session present');
    assert.strictEqual(sess.agent, 'antigravity');
    assert.strictEqual(sess.cwd, path.join(repo, 'sub'));
    assert.strictEqual(sess.projectKey, repo, 'cwd resolves to git root');
    assert.strictEqual(sess.branch, 'main');
    assert.strictEqual(sess.name, 'Check tests and adapters');
    assert.strictEqual(sess.model, 'gemini-4-neon-high');
    assert.strictEqual(sess.firstPrompt, 'Check the repository tests and inspect adapters');

    const ag = mainOf(s);
    assert.deepStrictEqual(
      ag.feed.map((e) => e.t + (e.name ? ':' + e.name : '')),
      ['user', 'text', 'tool:run_command', 'tool:read_file', 'tool:run_command', 'text'],
    );
    const [u, t1, cmdOk, rd, cmdFail, t2] = ag.feed;
    assert.strictEqual(u.text, 'Check the repository tests and inspect adapters');
    assert.strictEqual(t1.text, 'Checking the test suite and reading package.json.');
    assert.ok(!ag.feed.some((e) => (e.text || '').includes('Internal reasoning')), 'thinking is omitted');

    assert.strictEqual(cmdOk.summary, '$ npm test');
    assert.strictEqual(cmdOk.ok, true);
    assert.strictEqual(cmdOk.ms, 2000);
    assert.match(cmdOk.output, /All 10 tests passed/);

    assert.strictEqual(rd.summary, path.join(repo, 'package.json'));
    assert.strictEqual(rd.ok, true);
    assert.strictEqual(rd.ms, 1000);

    assert.strictEqual(cmdFail.summary, '$ git status --bad-flag');
    assert.strictEqual(cmdFail.ok, false);
    assert.strictEqual(cmdFail.error, 'exit 129');
    assert.strictEqual(t2.text, 'Tests pass and package.json looks good.');

    assert.strictEqual(ag.model, 'gemini-4-neon-high');
    assert.strictEqual(ag.tools, 3);
    assert.strictEqual(ag.errors, 1);
    assert.strictEqual(ag.requests, 3);
    assert.strictEqual(ag.tokIn, 2500);
    assert.strictEqual(ag.tokOut, 215);
    assert.strictEqual(ag.tokCache, 2200);
    assert.strictEqual(ag.cost, null, 'cost stays unknown');
    assert.deepStrictEqual(s.stats.adapters.antigravity, { seen: 9, skipped: 2 });
  } finally { await srv.stop(); }
});

test('antigravity: multi-surface discovery (CLI + Desktop), fallback transcript.jsonl, and path-based project inference', async () => {
  let repoCli, repoApp;
  const cidApp = '22222222-2222-4333-8444-555555555552';
  const srv = await startServer({
    adapters: ['antigravity'],
    prepare(home) {
      repoCli = makeRepo(path.join(home, 'work', 'cli-repo'), 'feat/cli');
      repoApp = makeRepo(path.join(home, 'work', 'app-repo'), 'dev');
      fs.writeFileSync(path.join(repoApp, 'README.md'), '# app\n');

      // CLI session with history.jsonl
      const cliRoot = path.join(home, '.gemini', 'antigravity-cli');
      appendHistory(cliRoot, { conversationId: CID, workspace: repoCli, display: 'CLI task', timestamp: '2026-11-30T14:00:00Z' });
      writeTranscript(cliRoot, CID, line({ step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-30T14:00:00Z', content: 'cli hello' }));

      // Desktop/IDE session under ~/.gemini/antigravity without history.jsonl, using compact transcript.jsonl with stringified args
      const appRoot = path.join(home, '.gemini', 'antigravity');
      writeTranscript(appRoot, cidApp,
        line({ step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-30T14:01:00Z', content: 'read readme' }) +
        line({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-30T14:01:01Z', model: 'gemini-4-pro', input_tokens: 100, output_tokens: 20,
          tool_calls: [{ name: 'read_file', args: { Path: JSON.stringify(path.join(repoApp, 'README.md')) } }] }) +
        line({ step_index: 2, type: 'GENERIC', status: 'DONE', created_at: '2026-11-30T14:01:02Z', content: '# app\n' }),
        'transcript.jsonl',
      );
    },
  });
  try {
    const s = await srv.until((st) => st.sessions.filter((x) => x.agent === 'antigravity').length === 2);
    const sCli = s.sessions.find((x) => x.id === 'antigravity:' + CID);
    const sApp = s.sessions.find((x) => x.id === 'antigravity:' + cidApp);
    assert.strictEqual(sCli.projectKey, repoCli);
    assert.strictEqual(sCli.branch, 'feat/cli');
    assert.strictEqual(sApp.projectKey, repoApp, 'Desktop session infers git root from read_file Path');
    assert.strictEqual(sApp.branch, 'dev');
    const appAg = mainOf(s, 'antigravity:' + cidApp);
    assert.strictEqual(appAg.feed.find((e) => e.t === 'tool').summary, path.join(repoApp, 'README.md'), 'double-quoted compact arg unwrapped');
  } finally { await srv.stop(); }
});

test('antigravity: ANTIGRAVITY_HOME and ANTIGRAVITY_DIRS isolate from default ~/.gemini dirs', async () => {
  const os = require('os');
  const custom1 = '33333333-2222-4333-8444-555555555553';
  const custom2 = '44444444-2222-4333-8444-555555555554';
  const ignored = '55555555-2222-4333-8444-555555555555';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-override-'));
  try {
    const d1 = path.join(tmp, 'd1'), d2 = path.join(tmp, 'd2');
    writeTranscript(d1, custom1, line({ step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-30T14:00:00Z', content: 'from d1' }));
    writeTranscript(d2, custom2, line({ step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-30T14:00:00Z', content: 'from d2' }));

    const srvHome = await startServer({
      adapters: ['antigravity'],
      env: { ANTIGRAVITY_HOME: d1 },
      prepare(home) {
        writeTranscript(path.join(home, '.gemini', 'antigravity-cli'), ignored,
          line({ step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-30T14:00:00Z', content: 'ignored' }));
      },
    });
    try {
      const s = await srvHome.until((st) => st.sessions.length === 1);
      assert.deepStrictEqual(s.sessions.map((x) => x.id), ['antigravity:' + custom1]);
    } finally { await srvHome.stop(); }

    const srvDirs = await startServer({
      adapters: ['antigravity'],
      env: { ANTIGRAVITY_DIRS: `${d1}${path.delimiter}${d2}` },
      prepare(home) {
        writeTranscript(path.join(home, '.gemini', 'antigravity-cli'), ignored,
          line({ step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-30T14:00:00Z', content: 'ignored' }));
      },
    });
    try {
      const s = await srvDirs.until((st) => st.sessions.length === 2);
      assert.deepStrictEqual(s.sessions.map((x) => x.id).sort(), ['antigravity:' + custom1, 'antigravity:' + custom2]);
    } finally { await srvDirs.stop(); }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('antigravity: compaction rewrite stays idempotent and live appends + new sessions appear within 5s', async () => {
  let cliRoot, file, repo;
  const srv = await startServer({
    adapters: ['antigravity'],
    prepare(home) {
      repo = makeRepo(path.join(home, 'work', 'live-repo'));
      cliRoot = path.join(home, '.gemini', 'antigravity-cli');
      appendHistory(cliRoot, { conversationId: CID, workspace: repo, display: 'Live session' });
      file = writeTranscript(cliRoot, CID,
        line({ step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-30T14:00:00Z', content: 'first prompt ' + 'a'.repeat(400) }) +
        line({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-30T14:00:01Z', model: 'gemini-4-flash', input_tokens: 100, output_tokens: 50, content: 'first reply ' + 'b'.repeat(400) }));
    },
  });
  try {
    await srv.until((st) => mainOf(st)?.feed.length === 2);
    // Simulate compaction rewrite: file shrinks (truncated earlier steps) plus new step 2
    fs.writeFileSync(file,
      line({ step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-30T14:00:00Z', content: 'x' }) +
      line({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-30T14:00:01Z', model: 'gemini-4-flash', input_tokens: 100, output_tokens: 50, content: 'y' }) +
      line({ step_index: 2, type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-30T14:00:05Z', content: 'second prompt after compact' }));
    let t0 = Date.now();
    let s = await srv.until((st) => mainOf(st)?.feed.some((e) => e.text === 'second prompt after compact'), 5000);
    assert.ok(Date.now() - t0 < 5000, 'rewritten/appended step shown within 5 s');
    const ag = mainOf(s);
    assert.strictEqual(ag.feed.length, 3, 'no duplicate feed entries after compaction rewrite');
    assert.strictEqual(ag.tokIn, 100, 'tokens not double-counted after rewrite');
    assert.strictEqual(ag.requests, 1, 'requests not double-counted after rewrite');

    // Ordinary live append on the same file
    fs.appendFileSync(file, line({ step_index: 3, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-30T14:00:06Z', model: 'gemini-4-flash', input_tokens: 50, output_tokens: 25, content: 'live reply' }));
    t0 = Date.now();
    s = await srv.until((st) => mainOf(st)?.feed.some((e) => e.text === 'live reply'), 5000);
    assert.ok(Date.now() - t0 < 5000, 'live appended reply shown within 5 s');
    assert.strictEqual(mainOf(s).tokIn, 150);

    // Brand-new conversation created live
    const cid2 = '66666666-2222-4333-8444-555555555556';
    appendHistory(cliRoot, { conversationId: cid2, workspace: repo, display: 'Second live' });
    writeTranscript(cliRoot, cid2, line({ step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-30T14:01:00Z', content: 'brand new session' }));
    t0 = Date.now();
    s = await srv.until((st) => mainOf(st, 'antigravity:' + cid2)?.feed.length === 1, 5000);
    assert.ok(Date.now() - t0 < 5000, 'new session appears within 5 s');
    assert.strictEqual(s.sessions.find((x) => x.id === 'antigravity:' + cid2).projectKey, repo);
  } finally { await srv.stop(); }
});

test('antigravity: invoke_subagent links child transcript (both in-order and out-of-order discovery) and nested subagent', async () => {
  const parentId = 'aaaa0000-0000-4000-8000-000000000001';
  const childInOrder = 'bbbb0000-0000-4000-8000-000000000002';
  const childEarly = 'cccc0000-0000-4000-8000-000000000003';
  const grandChild = 'dddd0000-0000-4000-8000-000000000004';
  let cliRoot, repo, parentFile;

  const srv = await startServer({
    adapters: ['antigravity'],
    prepare(home) {
      repo = makeRepo(path.join(home, 'work', 'sub-repo'));
      cliRoot = path.join(home, '.gemini', 'antigravity-cli');
      appendHistory(cliRoot, { conversationId: parentId, workspace: repo, display: 'Parent session' });

      // ChildEarly exists BEFORE parent links it (tests out-of-order discovery & dropSession replay)
      const subSrc = fs.readFileSync(FIX_SUB, 'utf8').replace(/__REPO__/g, repo);
      writeTranscript(cliRoot, childEarly, subSrc);

      // Parent initially invokes childInOrder only
      parentFile = writeTranscript(cliRoot, parentId,
        line({ step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-30T14:00:00Z', content: 'Analyze repo' }) +
        line({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-30T14:00:01Z', model: 'gemini-4-pro', input_tokens: 200, output_tokens: 40,
          tool_calls: [{ name: 'invoke_subagent', args: { TypeName: 'research', Role: 'Codebase Researcher', Prompt: 'Inspect adapters' } }] }) +
        line({ step_index: 2, type: 'GENERIC', status: 'DONE', created_at: '2026-11-30T14:00:02Z', content: JSON.stringify({ conversationId: childInOrder }) }));
    },
  });
  try {
    // Wait until childEarly was initially ingested standalone and parent has pre-registered childInOrder
    await srv.until((st) => st.sessions.some((x) => x.id === 'antigravity:' + childEarly) && st.agents.some((a) => a.agentId === 'antigravity:' + childInOrder));

    // Write childInOrder transcript + have it spawn grandChild
    writeTranscript(cliRoot, childInOrder,
      line({ step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-30T14:00:03Z', content: 'Inspect adapters' }) +
      line({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-30T14:00:04Z', model: 'gemini-4-flash', input_tokens: 150, output_tokens: 30,
        tool_calls: [{ name: 'invoke_subagent', args: { TypeName: 'research', Role: 'Deep Reader', Prompt: 'Check tail.js' } }] }) +
      line({ step_index: 2, type: 'GENERIC', status: 'DONE', created_at: '2026-11-30T14:00:05Z', content: `Launched subagent conversationId: ${grandChild}` }) +
      line({ step_index: 3, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-30T14:00:08Z', model: 'gemini-4-flash', input_tokens: 100, output_tokens: 25, content: 'Research complete.' }));

    writeTranscript(cliRoot, grandChild,
      line({ step_index: 0, type: 'USER_INPUT', status: 'DONE', created_at: '2026-11-30T14:00:06Z', content: 'Check tail.js' }) +
      line({ step_index: 1, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-30T14:00:07Z', model: 'gemini-4-flash', input_tokens: 80, output_tokens: 15, content: 'tail.js looks solid.' }));

    // Now parent also links childEarly (which was previously standalone!)
    fs.appendFileSync(parentFile,
      line({ step_index: 3, type: 'PLANNER_RESPONSE', status: 'DONE', created_at: '2026-11-30T14:00:10Z', model: 'gemini-4-pro', input_tokens: 100, output_tokens: 20,
        tool_calls: [{ name: 'invoke_subagent', args: { TypeName: 'research', Role: 'Early Worker', Prompt: 'Summarize pi adapter' } }] }) +
      line({ step_index: 4, type: 'GENERIC', status: 'DONE', created_at: '2026-11-30T14:00:11Z', content: `Subagent started (${childEarly})` }));

    const s = await srv.until((st) =>
      !st.sessions.some((x) => x.id === 'antigravity:' + childEarly) &&
      st.agents.some((a) => a.agentId === 'antigravity:' + childEarly && a.tools === 1) &&
      st.agents.some((a) => a.agentId === 'antigravity:' + grandChild && a.feed.some((e) => e.text === 'tail.js looks solid.'))
    , 6000);

    // Only the parent session should exist!
    assert.deepStrictEqual(s.sessions.map((x) => x.id), ['antigravity:' + parentId], 'no duplicate standalone sessions for subagents');

    const sub1 = s.agents.find((a) => a.agentId === 'antigravity:' + childInOrder);
    assert.strictEqual(sub1.sessionId, 'antigravity:' + parentId);
    assert.strictEqual(sub1.parentAgentId, null);
    assert.strictEqual(sub1.type, 'Codebase Researcher');
    assert.strictEqual(sub1.prompt, 'Inspect adapters');
    assert.ok(sub1.feed.some((e) => e.t === 'text' && e.text === 'Research complete.'));

    const subEarly = s.agents.find((a) => a.agentId === 'antigravity:' + childEarly);
    assert.strictEqual(subEarly.sessionId, 'antigravity:' + parentId);
    assert.strictEqual(subEarly.type, 'Early Worker');
    assert.strictEqual(subEarly.prompt, 'Summarize pi adapter');
    assert.strictEqual(subEarly.tools, 1);
    assert.strictEqual(subEarly.tokIn, 1000);
    assert.ok(subEarly.feed.some((e) => e.t === 'text' && e.text.includes('Adapters export a factory')));

    const gc = s.agents.find((a) => a.agentId === 'antigravity:' + grandChild);
    assert.strictEqual(gc.sessionId, 'antigravity:' + parentId);
    assert.strictEqual(gc.parentAgentId, 'antigravity:' + childInOrder, 'nested subagent points to parent subagent');
    assert.strictEqual(gc.type, 'Deep Reader');
  } finally { await srv.stop(); }
});

test('dashboard UI serves Antigravity badge styling, AGENT_KINDS, shortId stripping, and empty-state guidance', async () => {
  const srv = await startServer({ adapters: ['antigravity'] });
  try {
    const html = await (await fetch(srv.url('/'))).text();
    assert.match(html, /--ag-antigravity:\s*#[0-9a-f]+;/i);
    assert.match(html, /\.ab\.antigravity\s*\{\s*--agc:\s*var\(--ag-antigravity\);\s*\}/);
    assert.match(html, /antigravity:\s*\{\s*name:\s*'Antigravity',\s*mark:\s*'Ag'\s*\}/);
    assert.match(html, /replace\(\/\^\(codex\|opencode\|pi\|antigravity\):\/,\s*''\)/);
    assert.match(html, /badgeHtml\('antigravity'\)[\s\S]*install --antigravity/);
  } finally { await srv.stop(); }
});

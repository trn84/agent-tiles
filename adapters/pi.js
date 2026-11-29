// pi (pi-coding-agent) adapter: tails pi's session JSONL files. pi has no telemetry export.
//
//   <agentDir>/sessions/--<cwd with / replaced by ->--/<timestamp>_<uuid>.jsonl
//   agentDir = $PI_CODING_AGENT_DIR or ~/.pi/agent; $PI_CODING_AGENT_SESSION_DIR replaces <agentDir>/sessions.
//
// Each line has a `type`: "session" (header: id, cwd), "message" (message.role user | assistant | toolResult |
// bashExecution | custom | branchSummary | compactionSummary), "model_change", "session_info" (name), "compaction",
// "branch_summary", "custom_message", plus bookkeeping types without anything to show. Entries form a tree
// (id/parentId); tessera shows them in file (append) order, including abandoned branches.
'use strict';
const path = require('path');
const { createTailer } = require('../lib/tail');

const IGNORED = new Set(['thinking_level_change', 'label', 'custom']); // known, nothing to show

module.exports = (ctx) => {
  const { ingest, util } = ctx;
  const files = new Map(); // file -> { sessionId, line, seen: Set(entry ids), calls: Map(toolCallId -> ts) }

  function roots() {
    const expand = (p) => (p.startsWith('~') ? path.join(ctx.HOME, p.slice(1)) : p);
    if (ctx.env.PI_CODING_AGENT_SESSION_DIR) return [expand(ctx.env.PI_CODING_AGENT_SESSION_DIR)];
    const agentDir = ctx.env.PI_CODING_AGENT_DIR ? expand(ctx.env.PI_CODING_AGENT_DIR) : path.join(ctx.HOME, '.pi', 'agent');
    return [path.join(agentDir, 'sessions')];
  }

  function state(file) {
    let f = files.get(file);
    if (!f) {
      const m = path.basename(file, '.jsonl').match(/_([0-9a-f-]{8,})$/i); // <timestamp>_<uuid>.jsonl
      f = { sessionId: m ? m[1] : path.basename(file, '.jsonl'), line: 0, seen: new Set(), calls: new Map() };
      files.set(file, f);
    }
    return f;
  }

  const tsOf = (e) => { const t = Date.parse(e.timestamp); return Number.isFinite(t) ? t : (Number(e.message?.timestamp) || util.now()); };
  const textOf = (c) => (typeof c === 'string' ? c : Array.isArray(c)
    ? c.map((b) => (b?.type === 'text' ? b.text : b?.type === 'image' ? '[image]' : '')).filter(Boolean).join('\n') : '');

  function summary(name, args) {
    const a = args && typeof args === 'object' ? args : {};
    if (name === 'bash') return '$ ' + String(a.command || '').replace(/\s+/g, ' ').trim();
    if (['read', 'write', 'edit', 'ls'].includes(name) && a.path) return String(a.path);
    if ((name === 'grep' || name === 'find') && a.pattern) return `/${a.pattern}/ ${a.path || ''}`.trim();
    return util.toolSummary(name, a, {});
  }

  function onLine(file, e) {
    const f = state(file);
    const seq = f.line++;
    ctx.stats.seen++;
    if (!e || typeof e !== 'object' || typeof e.type !== 'string') { ctx.stats.skipped++; return; }
    if (e.id && e.type !== 'session') { // a rewritten file is read again: do not show entries twice
      if (f.seen.has(e.id)) return;
      f.seen.add(e.id);
    }
    const ts = tsOf(e);
    const sid = f.sessionId;
    const main = () => ingest.agent({ agent: 'pi', sessionId: sid }, ts);

    switch (e.type) {
      case 'session':
        if (e.id) f.sessionId = String(e.id);
        ingest.session('pi', f.sessionId, ts, { cwd: typeof e.cwd === 'string' ? e.cwd : null });
        ingest.agent({ agent: 'pi', sessionId: f.sessionId, cwd: e.cwd }, ts);
        return;
      case 'session_info':
        if (e.name) ingest.session('pi', sid, ts, { name: String(e.name) });
        return;
      case 'model_change':
        if (e.modelId) ingest.session('pi', sid, ts, { model: String(e.modelId) });
        return;
      case 'compaction':
        ingest.feed(main(), 'note', 'context compacted' + (e.tokensBefore ? ` (${e.tokensBefore} tokens)` : ''), ts, seq * 100);
        return;
      case 'branch_summary':
        ingest.feed(main(), 'note', 'branch: ' + util.clip(String(e.summary || ''), 300), ts, seq * 100);
        return;
      case 'custom_message':
        if (e.display) ingest.feed(main(), 'note', textOf(e.content), ts, seq * 100);
        return;
      case 'message':
        if (message(f, main, e.message, ts, seq, e.id) === false) ctx.stats.skipped++;
        return;
      default:
        if (!IGNORED.has(e.type)) ctx.stats.skipped++;
    }
  }

  function message(f, main, m, ts, seq, entryId) {
    if (!m || typeof m !== 'object') return false;
    switch (m.role) {
      case 'user':
        ingest.feed(main(), 'user', textOf(m.content), ts, seq * 100);
        return;
      case 'assistant': {
        const ag = main();
        let i = 0;
        for (const b of Array.isArray(m.content) ? m.content : []) {
          i++;
          if (b?.type === 'text' && b.text) ingest.feed(ag, 'text', b.text, ts, seq * 100 + i);
          else if (b?.type === 'toolCall' && b.id) {
            f.calls.set(b.id, ts);
            const input = b.arguments && typeof b.arguments === 'object' ? b.arguments : null;
            ingest.tool(ag, { id: b.id, ts, seq: seq * 100 + i, name: b.name || 'tool', input, summary: summary(b.name, input) });
          }
        }
        if (m.errorMessage || m.stopReason === 'error' || m.stopReason === 'aborted') {
          ingest.feed(ag, m.stopReason === 'aborted' ? 'note' : 'error', String(m.errorMessage || m.stopReason), ts, seq * 100 + 99);
        }
        const u = m.usage && typeof m.usage === 'object' ? m.usage : null;
        if (u && (u.input || u.output || u.cacheRead || u.cacheWrite)) {
          const total = Number(u.cost?.total);
          ingest.usage(ag, { cost: Number.isFinite(total) && total > 0 ? total : undefined, tokIn: u.input, tokOut: u.output,
            tokCache: (Number(u.cacheRead) || 0) + (Number(u.cacheWrite) || 0), model: m.model || null });
        }
        if (m.model) ingest.session('pi', f.sessionId, ts, { model: String(m.model) });
        return;
      }
      case 'toolResult': {
        if (!m.toolCallId) return false;
        const out = textOf(m.content);
        const diff = typeof m.details?.diff === 'string' ? m.details.diff : null;
        const start = f.calls.get(m.toolCallId);
        f.calls.delete(m.toolCallId);
        ingest.tool(main(), { id: m.toolCallId, name: m.toolName, ok: !m.isError, ms: start != null && ts >= start ? ts - start : null,
          error: m.isError ? (out.split('\n')[0] || 'error').slice(0, 200) : null,
          output: diff && !m.isError ? diff : out, outputKind: diff && !m.isError ? 'diff' : 'output',
          srcTrunc: !!(m.details?.truncation?.truncated) });
        return;
      }
      case 'bashExecution': // a command the user ran with ! in the pi prompt
        ingest.tool(main(), { id: 'bash-' + (entryId || seq), ts, seq: seq * 100, name: 'bash', input: { command: m.command },
          summary: summary('bash', { command: m.command }), ok: !m.cancelled && (m.exitCode == null || m.exitCode === 0),
          error: m.cancelled ? 'cancelled' : m.exitCode ? 'exit ' + m.exitCode : null,
          output: m.output != null ? String(m.output) : null, srcTrunc: !!m.truncated });
        return;
      case 'custom':
        if (m.display) ingest.feed(main(), 'note', textOf(m.content), ts, seq * 100);
        return;
      case 'branchSummary': case 'compactionSummary':
        return;
      default:
        return false;
    }
  }

  const tailer = createTailer({
    roots, match: (p) => p.endsWith('.jsonl'), onLine,
    onReset: (file) => { const f = files.get(file); if (f) { f.line = 0; f.calls.clear(); } },
    intervalMs: 1000, scanMs: 2000, // new session files show up within ~2–3 s
  });

  return { name: 'pi', label: 'pi', start() { tailer.start(); } };
};

// opencode adapter: OTLP spans from opencode (>= 2.x, observed with 2.4.2).
//
// opencode exports traces and logs as OTLP/HTTP JSON as soon as OTEL_EXPORTER_OTLP_ENDPOINT is set in the
// environment of the opencode *server* process (the background service, or the CLI with --standalone).
// Resource: service.name "opencode", service.instance.id / opencode.run (one id per process). Spans come
// from the Effect tracer (scope "effect"). Used here:
//   Tool.execute         session.id, gen_ai.tool.name, gen_ai.tool.call.id, gen_ai.agent.name, status, exception event
//   SessionStep.attempt  session.id, gen_ai.request.model, gen_ai.agent.name, gen_ai.usage.*, opencode.usage.cost_usd,
//                        gen_ai.response.finish_reasons, error.type
//   LLM.stream           only when it failed
//   * with opencode.shell.command (shell tool internals) -> summary of the enclosing tool call
//   LocationWatcher.* (attribute directory) and server spans with ?location[directory]=… -> working directory
// Prompt and response text, tool input and tool output are not part of opencode's telemetry.
// opencode's logs carry no session activity and are skipped. The SQLite store (opencode.db) is not read.
'use strict';
const fs = require('fs');
const path = require('path');

const K = 'opencode';
const OFF_ID = 'telemetry-off';
const HINT = 'opencode is running without telemetry – enable it with: node setup.js install --opencode (then restart opencode)';
const POLL_MS = 5000, ACTIVE_MS = 10 * 60 * 1000, GRACE_MS = 10000;

module.exports = (ctx) => {
  const { attrsToObj, nanoToMs, clip, now } = ctx.util;
  const startedAt = now();
  let lastSpanAt = 0, hintShown = false;

  // bounded maps (insertion order = age)
  const bounded = (max) => { const m = new Map(); m.put = (k, v) => { m.delete(k); m.set(k, v); if (m.size > max) m.delete(m.keys().next().value); return v; }; return m; };
  const instDirs = bounded(200);     // service instance -> Set(dirs)
  const instPending = bounded(200);  // service instance -> Set(session ids still without cwd)
  const traceDir = bounded(2000);    // traceId -> dir
  const traceSess = bounded(2000);   // traceId -> Set(session ids)
  const pending = bounded(2000);     // spanId -> { summary } from a descendant, waiting for its Tool.execute ancestor
  const toolBySpan = bounded(2000);  // Tool.execute spanId -> { ag, id }

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const isErr = (st) => !!st && (st.code === 2 || st.code === 'STATUS_CODE_ERROR');
  const excMsg = (sp) => {
    for (const e of sp.events || []) if (e.name === 'exception') { const ea = attrsToObj(e.attributes); if (ea['exception.message']) return ea['exception.message']; }
    return null;
  };

  function dirOf(a) {
    const d = typeof a.directory === 'string' ? a.directory : null;
    if (d && path.isAbsolute(d)) return d;
    const q = a['url.query'] || (typeof a['url.full'] === 'string' && a['url.full'].includes('?') ? a['url.full'].split('?')[1] : '');
    if (!q) return null;
    try { const p = new URLSearchParams(q); const v = p.get('location[directory]') || p.get('directory'); return v && path.isAbsolute(v) ? v : null; } catch { return null; }
  }
  // The directory of a session: from a span of the same trace, else the only directory its process has seen.
  function cwdFor(inst, traceId) {
    if (traceId && traceDir.has(traceId)) return traceDir.get(traceId);
    const s = instDirs.get(inst);
    return s && s.size === 1 ? [...s][0] : null;
  }
  function learnDir(inst, traceId, dir) {
    const s = instDirs.get(inst) || instDirs.put(inst, new Set());
    s.add(dir);
    if (traceId) traceDir.put(traceId, dir);
    const apply = (sid) => ctx.ingest.session(K, sid, 0, { cwd: dir });
    for (const sid of (traceId && traceSess.get(traceId)) || []) apply(sid);
    if (s.size === 1) { for (const sid of instPending.get(inst) || []) apply(sid); instPending.delete(inst); }
  }

  function agentFor(sid, inst, traceId, ts) {
    if (traceId) (traceSess.get(traceId) || traceSess.put(traceId, new Set())).add(sid);
    const cwd = cwdFor(inst, traceId);
    if (!cwd) (instPending.get(inst) || instPending.put(inst, new Set())).add(sid);
    return ctx.ingest.agent({ agent: K, sessionId: sid, cwd }, ts);
  }

  function clearHint() {
    if (!hintShown) return;
    hintShown = false;
    ctx.ingest.session(K, OFF_ID, 0, { hint: null });
  }

  // Shown when opencode's database is in use but no spans arrive. Only file times are read, never content.
  function checkActivity() {
    const dataDir = path.join(ctx.env.XDG_DATA_HOME || path.join(ctx.HOME, '.local', 'share'), 'opencode');
    let m = 0;
    for (const f of ['opencode.db-wal', 'opencode.db']) { try { m = Math.max(m, fs.statSync(path.join(dataDir, f)).mtimeMs); } catch { /* not there */ } }
    const t = now();
    if (m && t - m < ACTIVE_MS && t - Math.max(lastSpanAt, startedAt) > GRACE_MS) {
      ctx.ingest.session(K, OFF_ID, m, { name: 'opencode (telemetry off)', hint: HINT });
      hintShown = true;
    }
  }

  return {
    name: K,
    label: 'opencode',
    matchResource: (res) => /^opencode/i.test(String(res['service.name'] || '')),
    logRecord: () => false,
    span(sp, res) {
      const a = attrsToObj(sp.attributes);
      const inst = String(res['service.instance.id'] || res['opencode.run'] || '?');
      const ts = nanoToMs(sp.startTimeUnixNano) || now();
      const end = nanoToMs(sp.endTimeUnixNano) || ts;
      lastSpanAt = now();
      clearHint();

      const dir = dirOf(a);
      if (dir) learnDir(inst, sp.traceId, dir);
      const sid = a['session.id'] ? String(a['session.id']) : null;

      if (sp.name === 'Tool.execute') {
        if (!sid) return false;
        const ag = agentFor(sid, inst, sp.traceId, end);
        const id = a['gen_ai.tool.call.id'] || sp.spanId || null;
        const p = pending.get(sp.spanId); pending.delete(sp.spanId);
        const err = isErr(sp.status);
        ctx.ingest.tool(ag, { id, ts, name: a['gen_ai.tool.name'] || 'tool', ok: !err, ms: end - ts,
          error: err ? clip(String(sp.status.message || excMsg(sp) || 'error'), 500) : null, summary: p?.summary });
        if (sp.spanId) toolBySpan.put(sp.spanId, { ag, id });
        return;
      }

      if (sp.name === 'SessionStep.attempt') {
        if (!sid) return false;
        const ag = agentFor(sid, inst, sp.traceId, end);
        const cr = num(a['gen_ai.usage.cache_read.input_tokens']), cw = num(a['gen_ai.usage.cache_creation.input_tokens']);
        const inTok = num(a['gen_ai.usage.input_tokens']), outTok = num(a['gen_ai.usage.output_tokens']);
        const model = a['gen_ai.response.model'] || a['gen_ai.request.model'] || null;
        ctx.ingest.usage(ag, { cost: a['opencode.usage.cost_usd'] != null ? num(a['opencode.usage.cost_usd']) : null,
          tokIn: inTok >= cr + cw ? inTok - cr - cw : inTok, tokOut: outTok, tokCache: cr + cw, model, type: a['gen_ai.agent.name'] });
        if (model) ctx.ingest.session(K, sid, end, { model });
        let fin = a['gen_ai.response.finish_reasons'];
        if (typeof fin === 'string') fin = /^\[/.test(fin) ? (ctx.util.safeJson(fin) || [fin]) : [fin];
        fin = Array.isArray(fin) ? fin.map(String) : [];
        if (isErr(sp.status) || a['error.type']) {
          ctx.ingest.feed(ag, 'error', `${a['error.type'] || 'model request failed'}: ${sp.status?.message || excMsg(sp) || ''}`.replace(/: $/, ''), end);
        } else if (fin.length && !fin.includes('tool-calls')) {
          ctx.ingest.feed(ag, 'note', `Response (${fin.join(', ')}) · ${outTok} tokens out – opencode does not export the text`, end);
        }
        return;
      }

      if (sp.name === 'LLM.stream' && isErr(sp.status) && sid) {
        ctx.ingest.feed(agentFor(sid, inst, sp.traceId, end), 'error', `LLM: ${sp.status.message || excMsg(sp) || 'stream failed'}`, end);
        return;
      }

      // Details from inside a tool call (e.g. the shell command) travel up to the Tool.execute span, which ends last.
      const cmd = a['opencode.shell.command'];
      const info = cmd ? { summary: '$ ' + String(cmd).replace(/\s+/g, ' ').trim() } : pending.get(sp.spanId);
      if (info) {
        pending.delete(sp.spanId);
        const tool = toolBySpan.get(sp.parentSpanId);
        if (tool) ctx.ingest.tool(tool.ag, { id: tool.id, summary: info.summary });
        else if (sp.parentSpanId) pending.put(sp.parentSpanId, info);
        if (cmd) return;
      }
      return dir ? undefined : false;
    },
    start() {
      const t = setInterval(() => { try { checkActivity(); } catch (e) { ctx.log('activity check', e.message); } }, POLL_MS);
      t.unref?.();
    },
  };
};

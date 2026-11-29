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
//   server spans with url.path /api/session/<id>/… -> when a session first appeared
// The directory of a session: from a span of the same trace, else the only directory its process has seen, else the
// directory its process was last asked about (?location[directory]=) before the session first appeared. The client
// asks for its directory right before it creates the session; the background service serves many directories, and
// none of its spans carries both a session id and a directory (checked with 2.4.2).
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
  const instSess = bounded(200);     // service instance -> Set(session ids seen in it)
  const sidCwd = bounded(2000);      // session id -> directory applied
  const traceFixed = bounded(2000);  // session ids whose directory came from their own trace (not recomputed)
  const active = bounded(2000);      // session ids with activity (tool calls, model steps): the only ones shown
  const traceDir = bounded(2000);    // traceId -> dir
  const traceSess = bounded(2000);   // traceId -> Set(session ids)
  const pending = bounded(2000);     // spanId -> { summary } from a descendant, waiting for its Tool.execute ancestor
  const toolBySpan = bounded(2000);  // Tool.execute spanId -> { ag, id }
  const instDirTimes = bounded(200); // service instance -> [{ ts, dir }] (latest 50)
  const sidFirst = bounded(2000);    // session id -> { inst, ts } of its earliest span
  const NEAR_MS = 10 * 60 * 1000, SKEW_MS = 2000;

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
  // The latest directory the process was asked about up to a session's first span (null if none within NEAR_MS)
  function dirBefore(inst, ts) {
    let best = null;
    for (const e of instDirTimes.get(inst) || []) if (e.ts <= ts + SKEW_MS && ts - e.ts < NEAR_MS && (!best || e.ts >= best.ts)) best = e;
    return best ? best.dir : null;
  }
  // Directory of a session without one from its trace: the one asked for right before it first appeared, else the
  // only directory its process has seen. Spans arrive in batches and out of order, so this is recomputed whenever a
  // directory or an earlier span of the session arrives (resolve), and a better answer replaces an earlier one.
  function cwdFor(inst, traceId, sid) {
    if (traceId && traceDir.has(traceId)) return traceDir.get(traceId);
    const f = sid && sidFirst.get(sid);
    const before = f ? dirBefore(f.inst, f.ts) : null;
    if (before) return before;
    const s = instDirs.get(inst);
    return s && s.size === 1 ? [...s][0] : null;
  }
  function resolve(inst, sid) { // only sessions with activity: ids from url paths alone (e.g. a session list) create nothing
    if (traceFixed.has(sid) || !active.has(sid)) return;
    const d = cwdFor(inst, null, sid);
    if (d && sidCwd.get(sid) !== d) { sidCwd.put(sid, d); ctx.ingest.session(K, sid, 0, { cwd: d }); }
  }
  function seenSession(sid, inst, ts) {
    (instSess.get(inst) || instSess.put(inst, new Set())).add(sid);
    const f = sidFirst.get(sid);
    if (f && ts >= f.ts) return false;
    sidFirst.put(sid, { inst, ts });
    return true;
  }
  function learnDir(inst, traceId, dir, ts) {
    (instDirs.get(inst) || instDirs.put(inst, new Set())).add(dir);
    const list = instDirTimes.get(inst) || instDirTimes.put(inst, []);
    list.push({ ts, dir }); if (list.length > 50) list.shift();
    if (traceId) {
      traceDir.put(traceId, dir);
      for (const sid of traceSess.get(traceId) || []) { traceFixed.put(sid, true); sidCwd.put(sid, dir); ctx.ingest.session(K, sid, 0, { cwd: dir }); }
    }
    for (const sid of instSess.get(inst) || []) resolve(inst, sid);
  }

  function agentFor(sid, inst, traceId, ts) {
    if (traceId) (traceSess.get(traceId) || traceSess.put(traceId, new Set())).add(sid);
    const earlier = seenSession(sid, inst, ts);
    const fromTrace = traceId && traceDir.has(traceId);
    if (fromTrace) traceFixed.put(sid, true);
    const cwd = cwdFor(inst, traceId, sid);
    if (cwd) sidCwd.put(sid, cwd);
    active.put(sid, true);
    const ag = ctx.ingest.agent({ agent: K, sessionId: sid, cwd }, ts);
    if (earlier && !fromTrace && sidCwd.get(sid) !== cwd) resolve(inst, sid);
    return ag;
  }

  function clearHint() { // telemetry arrives: the placeholder is no longer needed
    if (!hintShown) return;
    hintShown = false;
    if (ctx.ingest.dropSession) ctx.ingest.dropSession(K, OFF_ID); else ctx.ingest.session(K, OFF_ID, 0, { hint: null });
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
      if (dir) learnDir(inst, sp.traceId, dir, ts);
      const sid = a['session.id'] ? String(a['session.id']) : null;
      const pathSid = /\/api\/session\/(ses_[A-Za-z0-9]+)/.exec(String(a['url.path'] || ''));
      if (pathSid) { // a request for a session (right after it was created): remember when it first appeared
        if (seenSession(pathSid[1], inst, ts)) resolve(inst, pathSid[1]);
      }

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

// Codex (OpenAI Codex CLI / app) adapter. Two sources, both optional:
//
// 1. OTLP/HTTP JSON logs from Codex's [otel] exporter (POST /v1/logs). Observed with codex-cli 0.172:
//    service.name = the originator ("codex_exec", "codex-tui", "codex_vscode", "Codex Desktop", …), scope
//    "codex_otel.log_only"; every record carries event.name, event.timestamp (timeUnixNano is 0), conversation.id
//    and model. Used events: codex.conversation_starts, codex.user_prompt (prompt is "[REDACTED]" unless
//    otel.log_user_prompt = true), codex.agent_response (only with otel.log_agent_responses = true),
//    codex.tool_decision, codex.tool_result (call_id, tool_name, arguments, output, success, duration_ms),
//    codex.sse_event (event.kind response.completed: input/output/cached_token_count), codex.api_request
//    (success false = error). Codex's trace export only contains internal spans (fs.read_file, mcp.request, …)
//    and is not used. No cwd and no cost in the telemetry.
//
// 2. Session files $CODEX_HOME/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl (CODEX_HOME defaults to ~/.codex),
//    tailed with lib/tail.js. Lines are { timestamp, type, payload }: session_meta (id, cwd, git.branch),
//    turn_context (model, cwd), event_msg with payload.type item_completed (item.type UserMessage, AgentMessage,
//    CommandExecution, FileChange, McpToolCall, WebSearch, Extension, ContextCompaction, Reasoning), token_count,
//    turn_aborted, error, plus the older user_message / agent_message events; token_usage_record (per response).
//    The file id equals the OTLP conversation.id.
//
// Rule for sessions reported by both sources: files always provide the metadata (cwd → project, branch, model).
// Feed entries come from both, de-duplicated by the ids the two sources share: a tool call is keyed by its call id
// (OTLP call_id == CommandExecution item id), an agent message by its item id (agent_response item.id ==
// AgentMessage id), a user prompt by its text within the session. Token usage is taken from whichever source
// reports it first for a session, so it is never counted twice. Plan limits (rate_limits in token_count events,
// 5 h and weekly window) are reported with ingest.limits, newest reading wins. Nothing is written to disk.
//
// Accounts: every registered Codex account is a home (CODEX_HOME). Session files are read from all of them; a session
// and its limit readings belong to the home its file is in (accountDir). OTLP records carry user.email and
// user.account_id, which are passed on as the session's identity.
'use strict';
const path = require('path');
const { createTailer } = require('../lib/tail');

const REDACTED_HINT = 'Codex prompt logging is off (log_user_prompt = false in [otel] of config.toml); prompts are only shown from local session files.';
const MAX_SESSIONS = 1000;

module.exports = (ctx) => {
  const { ingest, util } = ctx;
  const sessions = new Map(); // sessionId -> { seen: Set(keys), usage: 'otlp'|'file'|null, innerTs, hinted, ident }

  function st(sid) {
    let s = sessions.get(sid);
    if (!s) {
      if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
      s = { seen: new Set(), usage: null, innerTs: 0, hinted: false, ident: false };
      sessions.set(sid, s);
    }
    return s;
  }
  // true the first time a key is seen for a session (entry should be emitted)
  const once = (s, key) => { if (s.seen.has(key)) return false; s.seen.add(key); return true; };
  const bool = (v) => v === true || v === 'true';
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
  const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
  const redacted = (p) => util.isRedacted(p) || /^\[REDACTED\]$/i.test(String(p).trim());
  const one = (s) => str(s).replace(/\s+/g, ' ').trim();

  function feedUser(ag, s, text, ts) {
    text = str(text).trim();
    if (!text || !once(s, 'user:' + text)) return;
    ingest.feed(ag, 'user', text, ts);
  }
  function feedText(ag, s, id, text, ts) {
    text = str(text).trim();
    if (!text || !once(s, 'msg:' + (id || text))) return;
    ingest.feed(ag, 'text', text, ts);
  }
  function usage(ag, s, source, u) {
    if (!s.usage) s.usage = source;
    if (s.usage !== source) return;
    ingest.usage(ag, u); // cost stays unknown: Codex reports none
  }

  // "Process exited with code N" in exec_command output (OTLP success is true even for a failing command)
  const exitCode = (out) => { const m = /Process exited with code (-?\d+)/.exec(str(out)); return m ? Number(m[1]) : null; };
  const patchFiles = (s) => [...str(s).matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map((m) => m[1].trim());
  function shellLine(cmd) {
    if (Array.isArray(cmd)) return one(cmd.length >= 3 && /^-l?c$/.test(cmd[cmd.length - 2]) ? cmd[cmd.length - 1] : cmd.join(' '));
    return one(cmd);
  }
  function summary(name, input, raw) {
    const i = input && typeof input === 'object' ? input : {};
    if (name === 'exec_command' || name === 'shell' || name === 'local_shell') return '$ ' + shellLine(i.cmd ?? i.command ?? '');
    if (name === 'apply_patch') return patchFiles(typeof i.input === 'string' ? i.input : raw).join(', ');
    if (name === 'exec') return one(raw).slice(0, 200); // code-mode script
    return util.toolSummary(name, i, {});
  }

  // rate_limits of a token_count event -> { fiveHour, sevenDay, extra, plan, reached } or null. Windows are told
  // apart by their length, not by the primary/secondary name; other lengths are kept with their own label.
  function rateLimits(rl) {
    if (!rl || typeof rl !== 'object') return null;
    const out = { fiveHour: null, sevenDay: null, extra: [], plan: typeof rl.plan_type === 'string' ? rl.plan_type : null,
                  reached: typeof rl.rate_limit_reached_type === 'string' ? rl.rate_limit_reached_type : null };
    let any = false;
    for (const w of [rl.primary, rl.secondary]) {
      if (!w || typeof w !== 'object' || w.used_percent == null || !Number.isFinite(Number(w.used_percent))) continue;
      const minutes = num(w.window_minutes), at = num(w.resets_at);
      const win = { pct: Number(w.used_percent), resetsAt: at ? at * 1000 : null, minutes: minutes || null };
      any = true;
      if (minutes === 300) out.fiveHour = win;
      else if (minutes === 10080) out.sevenDay = win;
      else out.extra.push(win);
    }
    return any ? out : null;
  }

  // ------------------------------------------------------------ OTLP logs
  const TOOL_WRAPPER = 'exec'; // code mode: a JS script that calls the other tools, reported after them

  function logRecord(lr, res) {
    const a = util.attrsToObj(lr.attributes);
    const ev = str(a['event.name'] || lr.eventName).replace(/^codex\./, '');
    const sid = a['conversation.id'];
    if (!ev || !sid) return false;
    const ts = Date.parse(a['event.timestamp']) || util.nanoToMs(lr.timeUnixNano) || util.nanoToMs(lr.observedTimeUnixNano) || util.now();
    const s = st(sid);
    const model = a.model || a.slug || null;
    if (!s.ident && (a['user.email'] || a['user.account_id'])) { // once per session: which account it runs under
      s.ident = true;
      ingest.session('codex', sid, ts, { email: a['user.email'] || null, accountId: a['user.account_id'] || null });
    }

    switch (ev) {
      case 'conversation_starts': {
        ingest.agent({ agent: 'codex', sessionId: sid }, ts);
        if (model) ingest.session('codex', sid, ts, { model });
        return true;
      }
      case 'user_prompt': {
        const ag = ingest.agent({ agent: 'codex', sessionId: sid }, ts);
        if (redacted(a.prompt)) {
          if (!s.hinted) { s.hinted = true; ingest.session('codex', sid, ts, { hint: REDACTED_HINT }); }
          return true;
        }
        if (s.hinted) { s.hinted = false; ingest.session('codex', sid, ts, { hint: null }); }
        feedUser(ag, s, a.prompt, ts);
        return true;
      }
      case 'agent_response': {
        if (a.response == null || a.response === '') return false;
        feedText(ingest.agent({ agent: 'codex', sessionId: sid }, ts), s, a['item.id'], a.response, ts);
        return true;
      }
      case 'tool_decision': {
        if (!a.call_id) return false;
        const ag = ingest.agent({ agent: 'codex', sessionId: sid }, ts);
        const denied = /denied|abort|reject/i.test(str(a.decision));
        ingest.tool(ag, { id: a.call_id, ts, name: a.tool_name, ...(denied ? { ok: false, error: `${a.decision} (${a.source || 'user'})` } : {}) });
        return true;
      }
      case 'tool_result': {
        const name = a.mcp_server ? `${a.mcp_server}.${a.tool_name}` : a.tool_name;
        if (!name) return false;
        const ms = num(a.duration_ms);
        if (a.tool_name === TOOL_WRAPPER && !a.mcp_server) {
          if (s.innerTs && s.innerTs >= ts - ms - 50) return false; // its inner tool calls are already shown
        } else s.innerTs = ts;
        const ag = ingest.agent({ agent: 'codex', sessionId: sid }, ts);
        const input = util.safeJson(a.arguments);
        const code = exitCode(a.output);
        const ok = bool(a.success) && !(code != null && code !== 0);
        ingest.tool(ag, { id: a.call_id || null, ts: ts - ms, name,
          input: input && typeof input === 'object' ? input : (a.arguments ? { arguments: str(a.arguments) } : null),
          summary: summary(a.tool_name, input, a.arguments), ok, ms,
          error: ok ? null : (code ? `exit ${code}` : 'failed'),
          output: a.output, outputKind: 'output', srcTrunc: bool(a.output_truncated) });
        return true;
      }
      case 'sse_event': {
        const kind = str(a['event.kind']);
        const ag = () => ingest.agent({ agent: 'codex', sessionId: sid }, ts);
        if (kind === 'response.completed') {
          const tin = num(a.input_token_count), cached = num(a.cached_token_count);
          usage(ag(), s, 'otlp', { tokIn: Math.max(0, tin - cached), tokOut: num(a.output_token_count), tokCache: cached, model });
          return true;
        }
        if (/failed|error/.test(kind) || a['error.message']) {
          ingest.feed(ag(), 'error', `Codex: ${a['error.message'] || kind}`, ts);
          return true;
        }
        return false;
      }
      case 'api_request': case 'websocket_event': case 'websocket_request': {
        if (a.success == null || bool(a.success)) return false;
        const status = a['http.response.status_code'];
        const msg = a['error.message'] || a.error || '';
        ingest.feed(ingest.agent({ agent: 'codex', sessionId: sid }, ts), 'error',
          `Codex ${ev.replace('_', ' ')} failed${status ? ` (HTTP ${status})` : ''}${msg ? ': ' + msg : ''}`, ts);
        return true;
      }
      default: return false; // startup_phase, websocket_connect, turn_ttft, guardian_assessment, …
    }
  }

  // ------------------------------------------------------------ Session files
  const files = new Map(); // file -> { sid, usageRecords: bool, lastTotal }

  function codexHome() {
    const h = ctx.env.CODEX_HOME;
    if (!h) return path.join(ctx.HOME, '.codex');
    return h.startsWith('~') ? path.join(ctx.HOME, h.slice(1)) : h;
  }
  // All homes to read: the registered Codex accounts, plus CODEX_HOME / ~/.codex (also without a registry)
  function codexHomes() {
    const out = [];
    for (const d of [...(ctx.accountDirs ? ctx.accountDirs('codex') : []), codexHome()]) if (d && !out.some((x) => path.resolve(x) === path.resolve(d))) out.push(path.resolve(d));
    return out;
  }
  // The home a session file is in (the longest matching one, so ~/.codex-work never counts as ~/.codex)
  function homeOf(file) {
    let best = null;
    for (const h of codexHomes()) if (file.startsWith(path.join(h, 'sessions') + path.sep) && (!best || h.length > best.length)) best = h;
    return best;
  }
  function fileState(file) {
    let f = files.get(file);
    if (!f) {
      const m = path.basename(file, '.jsonl').match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
      f = { sid: m ? m[1] : path.basename(file, '.jsonl'), usageRecords: false, lastTotal: -1, home: homeOf(file) };
      files.set(file, f);
    }
    return f;
  }
  const textOf = (content) => (Array.isArray(content) ? content : [])
    .map((c) => (c && typeof c.text === 'string' && /^(text|Text|input_text|output_text)$/.test(c.type) ? c.text : '')).filter(Boolean).join('\n');
  const durMs = (d) => (d && typeof d === 'object' ? num(d.secs) * 1000 + Math.round(num(d.nanos) / 1e6) : num(d));

  function fileItem(ag, s, it, ts) {
    switch (it.type) {
      case 'UserMessage': feedUser(ag, s, textOf(it.content), ts); return;
      case 'AgentMessage': feedText(ag, s, it.id, textOf(it.content), ts); return;
      case 'CommandExecution': {
        const code = it.exit_code;
        const ok = !/failed|declined/i.test(str(it.status)) && (code == null || code === 0);
        const ms = durMs(it.duration);
        ingest.tool(ag, { id: it.id || null, ts: ts - ms, name: 'exec_command', input: { command: shellLine(it.command) },
          summary: '$ ' + shellLine(it.command), ok, ms, error: ok ? null : (code ? `exit ${code}` : str(it.status) || 'failed'),
          output: it.aggregated_output ?? it.formatted_output ?? it.stdout ?? null, outputKind: 'output' });
        return;
      }
      case 'FileChange': {
        const ch = it.changes && typeof it.changes === 'object' ? it.changes : {};
        const paths = Object.keys(ch);
        const diff = paths.map((p) => str(ch[p]?.unified_diff)).filter(Boolean).join('\n');
        const ok = !/failed|declined/i.test(str(it.status));
        ingest.tool(ag, { id: it.id || null, ts, name: 'apply_patch', input: { files: paths }, summary: paths.join(', '),
          ok, error: ok ? null : str(it.status), output: diff || null, outputKind: 'diff' });
        return;
      }
      case 'McpToolCall': {
        const content = it.result && Array.isArray(it.result.content) ? textOf(it.result.content) : null;
        const ok = !/failed|declined/i.test(str(it.status)) && !it.result?.isError;
        const name = `${it.server || 'mcp'}.${it.tool || '?'}`;
        const ms = durMs(it.duration);
        ingest.tool(ag, { id: it.id || null, ts: ts - ms, name, input: it.arguments && typeof it.arguments === 'object' ? it.arguments : null,
          summary: util.toolSummary(name, it.arguments, {}), ok, ms, error: ok ? null : (content || str(it.status) || 'failed').slice(0, 300),
          output: content, outputKind: 'output' });
        return;
      }
      case 'WebSearch': case 'Extension': {
        if (it.type === 'Extension' && !/search/.test(str(it.kind))) return;
        const q = it.query || it.action?.query || (Array.isArray(it.action?.queries) ? it.action.queries.join(' | ') : '') || it.action?.url || '';
        const results = Array.isArray(it.results) ? it.results.map((r) => [r?.title, r?.url].filter(Boolean).join(' – ')).filter(Boolean).join('\n') : null;
        ingest.tool(ag, { id: it.id || null, ts, name: 'web_search', summary: str(q), ok: true, output: results || null, outputKind: 'output' });
        return;
      }
      case 'ContextCompaction': if (once(s, 'note:' + it.id)) ingest.feed(ag, 'note', 'context compacted', ts); return;
      default: return; // Reasoning (encrypted), unknown item types
    }
  }

  function onLine(file, o) {
    if (!o || typeof o !== 'object' || !o.payload || typeof o.payload !== 'object') return;
    const f = fileState(file), p = o.payload;
    if (o.type === 'session_meta' && p.id) f.sid = p.id;
    const sid = f.sid, s = st(sid);
    const ts = Date.parse(o.timestamp) || util.now();

    switch (o.type) {
      case 'session_meta': {
        const branch = p.git && typeof p.git.branch === 'string' ? p.git.branch : null;
        ingest.agent({ agent: 'codex', sessionId: sid, cwd: p.cwd || null, branch }, ts);
        ingest.session('codex', sid, ts, { cwd: p.cwd || null, branch, accountDir: f.home });
        return;
      }
      case 'turn_context': {
        ingest.session('codex', sid, ts, { cwd: p.cwd || null, model: p.model || null, accountDir: f.home });
        return;
      }
      case 'token_usage_record': {
        f.usageRecords = true;
        const u = p.usage || {};
        if (p.response_id && !once(s, 'usage:' + p.response_id)) return;
        const cached = num(u.cached_input_tokens);
        usage(ingest.agent({ agent: 'codex', sessionId: sid }, ts), s, 'file',
          { tokIn: Math.max(0, num(u.input_tokens) - cached), tokOut: num(u.output_tokens), tokCache: cached });
        return;
      }
      case 'event_msg': break;
      default: return; // response_item (raw model items, also reported as item_completed), world_state, compacted, …
    }

    const ag = () => ingest.agent({ agent: 'codex', sessionId: sid }, ts);
    switch (p.type) {
      case 'item_completed':
        if (p.item && typeof p.item === 'object') fileItem(ag(), s, p.item, Number(p.completed_at_ms) || ts);
        return;
      case 'user_message': feedUser(ag(), s, p.message, ts); return;            // older Codex versions
      case 'agent_message': feedText(ag(), s, null, p.message, ts); return;     // older Codex versions
      case 'token_count': {
        const lim = rateLimits(p.rate_limits);
        if (lim) ingest.limits('codex', lim, ts, { accountDir: f.home });
        if (f.usageRecords || !p.info) return; // newer files: token_usage_record is the per-response record
        const total = num(p.info.total_token_usage?.total_tokens), u = p.info.last_token_usage || {};
        if (total === f.lastTotal) return; // repeated (rate limit refresh)
        f.lastTotal = total;
        const cached = num(u.cached_input_tokens);
        usage(ag(), s, 'file', { tokIn: Math.max(0, num(u.input_tokens) - cached), tokOut: num(u.output_tokens), tokCache: cached });
        return;
      }
      case 'turn_aborted': ingest.feed(ag(), 'note', 'turn aborted' + (p.reason ? ` (${p.reason})` : ''), ts); return;
      case 'error': if (p.message) ingest.feed(ag(), 'error', str(p.message), ts); return;
      default: return;
    }
  }

  let tailer = null;
  return {
    name: 'codex',
    label: 'Codex',
    matchResource: (res, scopeName) => /codex/i.test(str(res['service.name'])) || /^codex_otel/.test(str(scopeName)),
    logRecord,
    span: () => false, // Codex traces only contain internal spans
    start() {
      tailer = createTailer({
        roots: () => codexHomes().map((h) => path.join(h, 'sessions')),
        match: (file) => /rollout-.*\.jsonl$/.test(path.basename(file)),
        onLine,
        onReset: (file) => { files.delete(file); },
        scanMs: 5000,
      });
      tailer.start();
    },
  };
};

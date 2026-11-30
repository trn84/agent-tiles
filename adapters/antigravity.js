// Google Antigravity (CLI `agy`, Desktop App / 2.0, IDE) adapter: tails local session JSONL transcripts.
// Antigravity has no built-in OTLP exporter.
//
//   <root>/history.jsonl                                                    (conversationId -> workspace, display)
//   <root>/brain/<conversation-id>/.system_generated/logs/transcript_full.jsonl  (preferred)
//   <root>/brain/<conversation-id>/.system_generated/logs/transcript.jsonl       (fallback)
//
// Default roots: ~/.gemini/antigravity-cli and ~/.gemini/antigravity.
// Overrides: ANTIGRAVITY_DIRS (path.delimiter-separated list) or ANTIGRAVITY_HOME (single dir).
//
// Steps have `step_index`, `source`, `type`, `status`, `created_at`:
//   USER_INPUT        user prompt (strips <USER_REQUEST> / <ADDITIONAL_METADATA> / <USER_SETTINGS_CHANGE> envelopes)
//   PLANNER_RESPONSE  model, input_tokens, cache_read_tokens, output_tokens, visible text (content/response/text;
//                     thinking is omitted), and tool_calls: [{ name, args }]
//   GENERIC           tool result paired sequentially (FIFO) with preceding PLANNER_RESPONSE tool_calls
// Subagents spawned via invoke_subagent are linked under their parent session using the returned conversationId.
'use strict';
const fs = require('fs');
const path = require('path');
const { createTailer } = require('../lib/tail');

const K = 'antigravity';
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const SUBAGENT_ID_RE = /(?:conversationId|conversation_id)["']?\s*[:=]\s*["']?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[A-Za-z0-9_-]{8,})/i;
const PATH_KEYS = ['Path', 'TargetFile', 'AbsolutePath', 'DirectoryPath', 'SearchPath', 'Cwd', 'cwd', 'path', 'ScriptPath'];
const ERR_STATUS_RE = /^(ERROR|FAILED|CANCELLED|CANCELED|DENIED|REJECTED)$/i;
const IGNORED_TYPES = new Set(['SYSTEM_INFO', 'CHECKPOINT', 'METADATA']);

module.exports = (ctx) => {
  const { ingest, util } = ctx;
  const convs = new Map();         // convId -> { file, seenSteps: Set, pendingTools: [], emittedStandalone, cwdResolved, seq }
  const history = new Map();       // convId -> { cwd, name }
  const subagentLinks = new Map(); // childConvId -> { parentConvId, role, prompt }
  const geminiPrefix = path.join(ctx.HOME, '.gemini') + path.sep;

  const expand = (p) => (p.startsWith('~') ? path.join(ctx.HOME, p.slice(1)) : p);
  const one = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

  function roots() {
    const out = [];
    const add = (d) => {
      const r = d && path.resolve(expand(d.trim()));
      if (r && !out.includes(r)) out.push(r);
    };
    if (ctx.env.ANTIGRAVITY_DIRS) {
      for (const p of ctx.env.ANTIGRAVITY_DIRS.split(path.delimiter)) add(p);
    } else if (ctx.env.ANTIGRAVITY_HOME) {
      add(ctx.env.ANTIGRAVITY_HOME);
    } else {
      add(path.join(ctx.HOME, '.gemini', 'antigravity-cli'));
      add(path.join(ctx.HOME, '.gemini', 'antigravity'));
    }
    return out;
  }

  function matchTranscript(file) {
    const base = path.basename(file);
    if (base !== 'transcript_full.jsonl' && base !== 'transcript.jsonl') return false;
    const logsDir = path.dirname(file);
    if (path.basename(logsDir) !== 'logs') return false;
    if (path.basename(path.dirname(logsDir)) !== '.system_generated') return false;
    if (base === 'transcript.jsonl' && fs.existsSync(path.join(logsDir, 'transcript_full.jsonl'))) return false;
    return true;
  }

  function convIdOf(file) {
    // <root>/brain/<convId>/.system_generated/logs/transcript[_full].jsonl
    return path.basename(path.dirname(path.dirname(path.dirname(file))));
  }

  function convState(convId, file) {
    let c = convs.get(convId);
    if (!c) {
      c = { file, seenSteps: new Set(), pendingTools: [], emittedStandalone: false, cwdResolved: false, seq: 0 };
      convs.set(convId, c);
    } else if (file) {
      c.file = file;
    }
    return c;
  }

  function resolveTarget(convId) {
    const link = subagentLinks.get(convId);
    if (!link) return { sessionId: convId, agentId: null, parentAgentId: null, type: null, prompt: null };
    let cur = convId;
    const visited = new Set([cur]);
    while (subagentLinks.has(cur)) {
      const p = subagentLinks.get(cur).parentConvId;
      if (!p || visited.has(p)) break;
      visited.add(p);
      cur = p;
    }
    const rootSessionId = cur;
    const parentAgentId = link.parentConvId !== rootSessionId ? link.parentConvId : null;
    return { sessionId: rootSessionId, agentId: convId, parentAgentId, type: link.role, prompt: link.prompt };
  }

  function applyHistoryMeta(convId, ts) {
    const h = history.get(convId);
    if (!h) return;
    const t = resolveTarget(convId);
    const meta = {};
    if (h.cwd) meta.cwd = h.cwd;
    if (h.name && !t.agentId) meta.name = h.name;
    if (meta.cwd || meta.name) ingest.session(K, t.sessionId, ts || 0, meta);
  }

  function stripUserEnvelope(raw) {
    const text = String(raw == null ? '' : raw);
    const req = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i.exec(text);
    if (req) return req[1].trim();
    return text
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
      .trim();
  }

  function normalizeArgs(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'string' && v.length >= 2 && ((v[0] === '"' && v[v.length - 1] === '"') ||
          (v[0] === '{' && v[v.length - 1] === '}') || (v[0] === '[' && v[v.length - 1] === ']'))) {
        const parsed = util.safeJson(v);
        out[k] = parsed !== null ? parsed : v;
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  function summarizeTool(name, args) {
    const a = args && typeof args === 'object' ? args : {};
    switch (name) {
      case 'run_command': return '$ ' + one(a.CommandLine || a.command || '');
      case 'read_file': case 'write_file': case 'edit_file': case 'view_file':
        return String(a.Path || a.AbsolutePath || a.TargetFile || a.path || '');
      case 'search_web': return String(a.query || a.Query || '');
      case 'invoke_subagent':
        return [a.Role || a.TypeName, a.Prompt ? one(a.Prompt).slice(0, 120) : ''].filter(Boolean).join(': ');
      case 'ask_question':
        return Array.isArray(a.questions) && a.questions[0]?.question ? one(a.questions[0].question).slice(0, 160) : '';
      case 'send_message':
        return [a.Recipient ? String(a.Recipient).slice(0, 8) : '', a.Message ? one(a.Message).slice(0, 120) : ''].filter(Boolean).join(': ');
      case 'update_steps':
        if (Array.isArray(a.steps)) {
          const cur = a.steps.find((s) => s && s.status === 'in_progress');
          return cur?.title || `${a.steps.length} steps`;
        }
        return '';
      default: return util.toolSummary(name, a, {});
    }
  }

  function inferCwdFromArgs(args) {
    if (!args || typeof args !== 'object') return null;
    for (const k of PATH_KEYS) {
      const v = args[k];
      if (typeof v !== 'string' || !path.isAbsolute(v) || v.startsWith(geminiPrefix)) continue;
      let dir = path.dirname(v);
      try { if (fs.statSync(v).isDirectory()) dir = v; } catch { /* use dirname */ }
      const root = util.findGitRoot(dir);
      if (root) return root;
    }
    return null;
  }

  function parseGenericOutput(raw, fallbackStart, fallbackEnd) {
    const text = String(raw == null ? '' : raw);
    const createdM = /^Created At:\s*(.+)$/m.exec(text);
    const completedM = /^Completed At:\s*(.+)$/m.exec(text);
    let ms = null;
    if (createdM && completedM) {
      const c = Date.parse(createdM[1].trim()), d = Date.parse(completedM[1].trim());
      if (Number.isFinite(c) && Number.isFinite(d) && d >= c) ms = d - c;
    }
    if (ms == null && fallbackStart != null && fallbackEnd >= fallbackStart) ms = fallbackEnd - fallbackStart;
    const cleaned = text.replace(/^(?:(?:Created|Completed) At:[^\r\n]*\r?\n)+/, '').trimEnd();
    const exitM = /Command exited with code (-?\d+)/.exec(text);
    const exitCode = exitM ? Number(exitM[1]) : null;
    return { output: cleaned, ms, exitCode };
  }

  function extractSubagentId(text) {
    const s = String(text == null ? '' : text);
    const parsed = util.safeJson(s);
    if (parsed && typeof parsed === 'object') {
      const id = parsed.conversationId || parsed.conversation_id;
      if (typeof id === 'string' && id.trim()) return id.trim();
    }
    const m = SUBAGENT_ID_RE.exec(s);
    if (m) return m[1];
    const u = UUID_RE.exec(s);
    return u ? u[0] : null;
  }

  function replayConv(convId) {
    const c = convs.get(convId);
    if (!c || !c.file) return;
    let raw;
    try { raw = fs.readFileSync(c.file, 'utf8'); } catch { return; }
    c.seenSteps.clear();
    c.pendingTools.length = 0;
    c.emittedStandalone = false;
    c.cwdResolved = false;
    c.seq = 0;
    for (const line of raw.split('\n')) {
      if (!line.trim()) continue;
      const obj = util.safeJson(line);
      if (obj && typeof obj === 'object') onTranscriptLine(c.file, obj, true);
    }
  }

  function linkSubagent(parentConvId, childId, role, prompt, ts) {
    if (!childId || childId === parentConvId) return;
    const prev = subagentLinks.get(childId);
    if (prev && prev.parentConvId === parentConvId && prev.role === role && prev.prompt === prompt) return;
    subagentLinks.set(childId, { parentConvId, role: role || 'Subagent', prompt: prompt || null });

    const existing = convs.get(childId);
    if (existing && existing.emittedStandalone) {
      if (ingest.dropSession) ingest.dropSession(K, childId);
      replayConv(childId);
      // Re-attach any grandchildren that had been linked to childId while childId was standalone
      for (const [gcId, gcLink] of subagentLinks) {
        if (gcLink.parentConvId === childId && convs.has(gcId)) replayConv(gcId);
      }
      return;
    }

    const t = resolveTarget(childId);
    const h = history.get(t.sessionId);
    ingest.agent({
      agent: K, sessionId: t.sessionId, agentId: t.agentId, parentAgentId: t.parentAgentId,
      cwd: h?.cwd || null, type: t.type, prompt: t.prompt,
    }, ts);
  }

  function tsOf(e) {
    const t = Date.parse(e.created_at || e.timestamp);
    return Number.isFinite(t) ? t : util.now();
  }

  function onHistoryLine(_file, o) {
    if (!o || typeof o !== 'object') return;
    const cid = o.conversationId || o.conversation_id || o.id;
    if (!cid || typeof cid !== 'string') return;
    const prev = history.get(cid) || { cwd: null, name: null };
    const cwd = typeof o.workspace === 'string' && o.workspace ? o.workspace
      : (typeof o.cwd === 'string' && o.cwd ? o.cwd : prev.cwd);
    const name = typeof o.display === 'string' && o.display.trim() ? o.display.trim()
      : (typeof o.title === 'string' && o.title.trim() ? o.title.trim() : prev.name);
    history.set(cid, { cwd, name });
    if (convs.has(cid)) applyHistoryMeta(cid, Date.parse(o.timestamp) || 0);
  }

  function onTranscriptLine(file, e, isReplay = false) {
    if (!isReplay) ctx.stats.seen++;
    if (!e || typeof e !== 'object' || typeof e.type !== 'string') {
      if (!isReplay) ctx.stats.skipped++;
      return;
    }
    const convId = convIdOf(file);
    const c = convState(convId, file);

    const hasStepIdx = Number.isInteger(e.step_index);
    if (hasStepIdx) {
      if (c.seenSteps.has(e.step_index)) return;
      c.seenSteps.add(e.step_index);
    }

    const stepSeq = hasStepIdx ? e.step_index : c.seq++;
    const ts = tsOf(e);
    const target = resolveTarget(convId);
    const h = history.get(target.sessionId) || history.get(convId);

    const ensureAgent = () => {
      if (!target.agentId) c.emittedStandalone = true;
      const ag = ingest.agent({
        agent: K, sessionId: target.sessionId, agentId: target.agentId, parentAgentId: target.parentAgentId,
        cwd: h?.cwd || null, type: target.type, prompt: target.prompt,
      }, ts);
      if (h?.name && !target.agentId) ingest.session(K, target.sessionId, ts, { name: h.name });
      if (h?.cwd) c.cwdResolved = true;
      return ag;
    };

    switch (e.type) {
      case 'USER_INPUT': {
        c.pendingTools.length = 0; // new user turn: do not let unclosed pending calls drift across turns
        const text = stripUserEnvelope(e.content);
        const ag = ensureAgent();
        if (text) ingest.feed(ag, 'user', text, ts, stepSeq * 100);
        return;
      }

      case 'PLANNER_RESPONSE': {
        const ag = ensureAgent();
        const model = typeof e.model === 'string' && e.model ? e.model : null;
        if (model && !target.agentId) ingest.session(K, target.sessionId, ts, { model });

        const tokIn = num(e.input_tokens);
        const tokOut = num(e.output_tokens);
        const tokCache = num(e.cache_read_tokens) + num(e.cache_creation_tokens);
        if (tokIn || tokOut || tokCache || model) {
          ingest.usage(ag, { tokIn, tokOut, tokCache, model, type: target.type });
        }

        // Visible assistant reply text (never thinking)
        const reply = typeof e.content === 'string' ? e.content
          : (typeof e.response === 'string' ? e.response
          : (typeof e.text === 'string' ? e.text : ''));
        if (reply.trim()) ingest.feed(ag, 'text', reply.trim(), ts, stepSeq * 100 + 1);

        const calls = Array.isArray(e.tool_calls) ? e.tool_calls : [];
        let idx = 0;
        for (const tc of calls) {
          idx++;
          if (!tc || typeof tc !== 'object' || !tc.name) continue;
          const args = normalizeArgs(tc.args || tc.arguments);
          if (!c.cwdResolved) {
            const inferred = inferCwdFromArgs(args);
            if (inferred) {
              c.cwdResolved = true;
              ingest.session(K, target.sessionId, ts, { cwd: inferred });
            }
          }
          const id = `ag-${stepSeq}-${idx}`;
          const name = String(tc.name);
          ingest.tool(ag, { id, ts, seq: stepSeq * 100 + 1 + idx, name, input: args, summary: summarizeTool(name, args) });
          c.pendingTools.push({ id, name, args, ts });
        }

        if (ERR_STATUS_RE.test(String(e.status || '')) && !calls.length && !reply.trim()) {
          const isCancel = /^CANCEL/i.test(String(e.status));
          ingest.feed(ag, isCancel ? 'note' : 'error', String(e.error || e.status), ts, stepSeq * 100 + 99);
        }
        return;
      }

      case 'GENERIC': {
        const ag = ensureAgent();
        const pending = c.pendingTools.shift();
        const statusStr = String(e.status || '');
        const statusErr = ERR_STATUS_RE.test(statusStr);
        const { output, ms, exitCode } = parseGenericOutput(e.content, pending?.ts, ts);
        if (pending) {
          const ok = !statusErr && (exitCode == null || exitCode === 0);
          const error = ok ? null : (exitCode != null && exitCode !== 0 ? `exit ${exitCode}`
            : (statusErr ? statusStr.toLowerCase() : 'error'));
          ingest.tool(ag, { id: pending.id, name: pending.name, ok, ms, error, output, outputKind: 'output' });
          if (pending.name === 'invoke_subagent' && ok) {
            const childId = extractSubagentId(output);
            if (childId) linkSubagent(convId, childId, pending.args?.Role || pending.args?.TypeName, pending.args?.Prompt, ts);
          }
          return;
        }
        if (statusErr) {
          const isCancel = /^CANCEL/i.test(statusStr);
          ingest.feed(ag, isCancel ? 'note' : 'error', util.clip(output || statusStr, 300), ts, stepSeq * 100);
          return;
        }
        // Unpaired GENERIC step (nothing to attach to)
        if (!isReplay) ctx.stats.skipped++;
        return;
      }

      default:
        if (!IGNORED_TYPES.has(e.type) && !isReplay) ctx.stats.skipped++;
    }
  }

  const historyTailer = createTailer({
    roots,
    match: (p) => path.basename(p) === 'history.jsonl',
    onLine: onHistoryLine,
    depth: 0,
    maxAgeMs: 1e13, // keep older workspace entries for resumed conversations
    intervalMs: 1000,
    scanMs: 2000,
  });

  const brainTailer = createTailer({
    roots: () => roots().map((r) => path.join(r, 'brain')),
    match: matchTranscript,
    onLine: (file, obj) => onTranscriptLine(file, obj, false),
    onBadLine: () => { ctx.stats.seen++; ctx.stats.skipped++; },
    onReset: (file) => {
      const c = convs.get(convIdOf(file));
      if (c) c.pendingTools.length = 0; // preserve seenSteps so compaction rewrites stay idempotent
    },
    depth: 3,
    intervalMs: 1000,
    scanMs: 2000,
  });

  return {
    name: K,
    label: 'Antigravity',
    start() {
      historyTailer.start();
      brainTailer.start();
    },
  };
};

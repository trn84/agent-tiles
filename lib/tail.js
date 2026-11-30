// Bounded tailer for append-only JSONL files (session logs of Codex, pi, …). No dependencies.
//
//   const t = createTailer({ roots: () => [dir], match: (file) => file.endsWith('.jsonl'), onLine(file, obj) {} });
//   t.start();   // polls; t.tick() runs one round synchronously (tests)
//
// - keeps a byte offset per file and only reads what was appended since the last round
// - hands over complete lines only; a partial last line waits for the next round
// - skips lines that are not valid JSON (counted in t.stats.skipped)
// - a file that got shorter (truncated / rewritten) is read again from the start (onReset is called first)
// - only files modified within maxAgeMs are read; directories are rescanned every scanMs
'use strict';
const fs = require('fs');
const path = require('path');

function createTailer(opt) {
  const {
    roots, match, onLine, onReset = () => {}, onBadLine = () => {},
    maxAgeMs = 12 * 3600 * 1000, intervalMs = 1000, scanMs = 10000, depth = 5, maxReadBytes = 8 * 1024 * 1024,
  } = opt;
  const files = new Map(); // file -> { offset, size, mtime }
  const stats = { files: 0, lines: 0, skipped: 0 };
  let lastScan = 0, timer = null;

  function scan() {
    const cutoff = Date.now() - maxAgeMs;
    const seen = new Set();
    const walk = (dir, d) => {
      let list; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of list) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) { if (d < depth) walk(p, d + 1); continue; }
        if (!e.isFile() || !match(p)) continue;
        let st; try { st = fs.statSync(p); } catch { continue; }
        if (st.mtimeMs < cutoff) continue;
        seen.add(p);
        if (!files.has(p)) files.set(p, { offset: 0, size: -1, mtime: 0 });
      }
    };
    for (const r of (typeof roots === 'function' ? roots() : roots) || []) walk(r, 0);
    for (const f of [...files.keys()]) if (!seen.has(f)) files.delete(f);
    stats.files = files.size;
    lastScan = Date.now();
  }

  function readFile(file, f) {
    let st; try { st = fs.statSync(file); } catch { files.delete(file); return; }
    if (st.size === f.size && st.mtimeMs === f.mtime) return;
    if (st.size < f.offset) { f.offset = 0; try { onReset(file); } catch { /* adapter error */ } }
    f.size = st.size; f.mtime = st.mtimeMs;
    if (st.size === f.offset) return;
    let fd; try { fd = fs.openSync(file, 'r'); } catch { return; }
    try {
      const len = Math.min(st.size - f.offset, maxReadBytes);
      const buf = Buffer.alloc(len);
      const n = fs.readSync(fd, buf, 0, len, f.offset);
      const end = buf.lastIndexOf(0x0a, n - 1); // last complete line
      if (end < 0) {
        if (n === maxReadBytes) { f.offset += n; stats.skipped++; } // a single line larger than the read window
        return;
      }
      f.offset += end + 1;
      if (f.offset < st.size) f.size = -1; // more to read next round
      for (const raw of buf.slice(0, end).toString('utf8').split('\n')) {
        if (!raw.trim()) continue;
        let obj; try { obj = JSON.parse(raw); } catch { stats.skipped++; try { onBadLine(file, raw); } catch { /* adapter error */ } continue; }
        stats.lines++;
        try { onLine(file, obj); } catch { stats.skipped++; }
      }
    } finally { fs.closeSync(fd); }
  }

  function tick() {
    if (Date.now() - lastScan >= scanMs || !lastScan) scan();
    for (const [file, f] of files) readFile(file, f);
  }

  return {
    stats, tick,
    start() { if (!timer) { tick(); timer = setInterval(tick, intervalMs); timer.unref?.(); } return this; },
    stop() { if (timer) clearInterval(timer); timer = null; },
    rescan() { lastScan = 0; },
  };
}

module.exports = { createTailer };

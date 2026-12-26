// Office view: every project is a floor of a pixel-art office, seen from above (isometric). Agents come out of the
// elevator when they are spawned, work at their desk and leave again when they are done.
//
// A second renderer next to the tiles. It only reads the dashboard state defined in index.html (S, projects(),
// sessStatus(), agentActivity(), agentDone() …) and never changes it. All graphics are drawn in code, no assets.
//
// World: tile coordinates (x → down right, y → down left, z up in pixels); walls stand at x = 0 and y = 0.
// The scene is painted on a small canvas and scaled up by a whole number, so pixels stay square.
'use strict';
const Office = (() => {
  const TW = 16, TH = 8;               // half a tile in pixels
  const WALL = 48, SLAB = 9;           // wall height, thickness of the floor slab
  const MARGIN = 3;                    // corridor along both walls (elevator, racks, kitchen)
  const COLS = 4, ISL_W = 3 + COLS * 2; // a team: main desk + rows of 4 desks
  const LIFT = 5;                      // elevator door: tiles LIFT and LIFT + 1
  const RACK = 10, RACKS = 3;
  const SPEED = 2.8;                   // tiles per second
  const FRAME_MS = 33;

  // ---------------------------------------------------------- Drawing helpers
  const mk = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, w); c.height = Math.max(1, h); return c; };
  const P = (x, y, z = 0) => [(x - y) * TW, (x + y) * TH - z];
  const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };
  const shade = (hex, f) => {
    const n = parseInt(hex.slice(1), 16);
    const c = [n >> 16, (n >>> 8) & 255, n & 255].map((v) => Math.round(f < 1 ? v * f : v + (255 - v) * (f - 1)));
    return '#' + c.map((v) => Math.min(255, v).toString(16).padStart(2, '0')).join('');
  };
  // Scanline fill without anti-aliasing (canvas paths would blur the edges)
  function poly(g, pts, color) {
    g.fillStyle = color;
    let lo = Infinity, hi = -Infinity;
    for (const [, y] of pts) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
    for (let y = Math.floor(lo); y < Math.ceil(hi); y++) {
      const yc = y + 0.5; const xs = [];
      for (let i = 0; i < pts.length; i++) {
        const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % pts.length];
        if ((ay <= yc) !== (by <= yc)) xs.push(ax + (yc - ay) / (by - ay) * (bx - ax));
      }
      xs.sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) { const a = Math.round(xs[i]), b = Math.round(xs[i + 1]); if (b > a) g.fillRect(a, y, b - a, 1); }
    }
  }
  const tones = (c) => [shade(c, 1.18), c, shade(c, 0.74)];
  function box(g, x, y, z, w, d, h, color) {
    const [top, left, right] = Array.isArray(color) ? color : tones(color);
    poly(g, [P(x, y + d, z + h), P(x + w, y + d, z + h), P(x + w, y + d, z), P(x, y + d, z)], left);
    poly(g, [P(x + w, y + d, z + h), P(x + w, y, z + h), P(x + w, y, z), P(x + w, y + d, z)], right);
    poly(g, [P(x, y, z + h), P(x + w, y, z + h), P(x + w, y + d, z + h), P(x, y + d, z + h)], top);
  }
  // Rectangles on the walls: a = position along the wall in tiles, z = height in pixels
  const onY = (g, a0, a1, z0, z1, c) => poly(g, [P(a0, 0, z1), P(a1, 0, z1), P(a1, 0, z0), P(a0, 0, z0)], c);
  const onX = (g, a0, a1, z0, z1, c) => poly(g, [P(0, a0, z1), P(0, a1, z1), P(0, a1, z0), P(0, a0, z0)], c);

  const cache = new Map();
  // Cached sprite; (ox, oy) is where the drawing function's origin lies in it
  function sprite(key, w, h, ox, oy, draw, line) {
    let s = cache.get(key); if (s) return s;
    if (cache.size > 4000) cache.clear();
    const c = mk(w, h), g = c.getContext('2d', { willReadFrequently: true });
    g.save(); g.translate(ox, oy); draw(g); g.restore();
    if (line) outline(g, w, h, line);
    s = { c, ox, oy }; cache.set(key, s); return s;
  }
  function outline(g, w, h, rgb) {
    const im = g.getImageData(0, 0, w, h), d = im.data, solid = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) solid[i] = d[i * 4 + 3] > 0 ? 1 : 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x; if (solid[i]) continue;
      if ((x && solid[i - 1]) || (x < w - 1 && solid[i + 1]) || (y && solid[i - w]) || (y < h - 1 && solid[i + w])) { d.set([...rgb, 255], i * 4); }
    }
    g.putImageData(im, 0, 0);
  }
  const put = (g, s, x, y) => g.drawImage(s.c, Math.round(x) - s.ox, Math.round(y) - s.oy);

  // ---------------------------------------------------------- Furniture
  const LINE = [38, 34, 48];
  const desk = (boss) => sprite('desk' + boss, 64, 60, 20, 34, (g) => {
    const wood = boss ? '#8a5638' : '#c99a62', leg = boss ? '#5f3a28' : '#8d929e';
    box(g, 0.05, 0.1, 0, 0.1, 0.65, 10, leg);
    box(g, 1.2, 0.1, 0, 0.5, 0.62, 10, boss ? '#6d432d' : '#b3b8c2');
    const [hx, hy] = P(1.35, 0.72, 7); g.fillStyle = shade(leg, 0.6); g.fillRect(hx, hy + 1, 3, 1); g.fillRect(hx, hy + 5, 3, 1);
    box(g, 0, 0.05, 10, 1.8, 0.75, 2, wood);
    box(g, 0.78, 0.16, 12, 0.16, 0.12, 3, '#4a4e5a');
    box(g, 0.28, 0.18, 14, 1.18, 0.1, 14, boss ? '#3a3d49' : '#d8dae0'); // monitor; the screen itself is drawn live
    box(g, 0.55, 0.5, 12, 0.62, 0.17, 1, '#e8e9ee');
    box(g, 1.5, 0.45, 12, 0.13, 0.13, 3, boss ? '#d9534f' : '#5b8fd6');
  }, LINE);
  const chairSeat = () => sprite('chair0', 24, 24, 12, 18, (g) => {
    box(g, -0.22, -0.22, 0, 0.44, 0.44, 1, '#3b3e4a'); box(g, -0.05, -0.05, 1, 0.1, 0.1, 5, '#5a5e6b'); box(g, -0.27, -0.27, 6, 0.54, 0.54, 2, '#4a5066');
  }, LINE);
  const chairBack = (boss) => sprite('chair1' + boss, 24, 30, 12, 26, (g) => box(g, -0.27, 0.22, 8, 0.54, 0.09, boss ? 11 : 8, boss ? '#6b4030' : '#566080'), LINE);
  const plant = () => sprite('plant', 28, 44, 14, 38, (g) => {
    box(g, -0.2, -0.2, 0, 0.4, 0.4, 8, '#c4694a');
    const leaf = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
    leaf(-6, -22, 12, 12, '#3f8f4f'); leaf(-9, -18, 5, 6, '#357a43'); leaf(5, -20, 5, 7, '#357a43'); leaf(-4, -29, 7, 8, '#4fa85f');
    leaf(-2, -26, 3, 4, '#6cc47a'); leaf(-7, -17, 3, 3, '#5cb56b'); leaf(3, -17, 3, 3, '#5cb56b'); leaf(-1, -14, 2, 5, '#2f6b3b');
  }, LINE);
  const cabinet = () => sprite('cabinet', 34, 50, 16, 34, (g) => {
    box(g, 0.1, 0.1, 0, 0.75, 0.6, 20, '#8f98a8');
    for (const z of [17, 11, 5]) { const [x, y] = P(0.32, 0.7, z); g.fillStyle = '#5f6776'; g.fillRect(x, y, 5, 1); }
    box(g, 0.2, 0.2, 20, 0.4, 0.35, 3, '#e9dcc0');
  }, LINE);
  const board = () => sprite('board', 60, 66, 16, 44, (g) => { // whiteboard on wheels
    box(g, 0.1, 0.42, 0, 0.08, 0.08, 12, '#8d929e'); box(g, 1.72, 0.42, 0, 0.08, 0.08, 12, '#8d929e');
    box(g, 0, 0.42, 11, 1.9, 0.08, 24, ['#d0d4dc', '#f5f7fa', '#a9afbb']);
    const [x, y] = P(0, 0.5, 35); const m = (u, v, w, h, c) => { g.fillStyle = c; for (let i = 0; i < w; i++) g.fillRect(x + u + i, y + v + ((u + i) >> 1), 1, h); };
    m(3, 4, 5, 4, '#f2c94c'); m(3, 11, 5, 4, '#f2c94c'); m(11, 4, 5, 4, '#ef8f8f'); m(19, 4, 5, 4, '#8fd6a0'); m(19, 11, 5, 4, '#8fd6a0');
    m(11, 12, 5, 1, '#5b8fd6'); m(11, 14, 4, 1, '#5b8fd6'); m(3, 18, 21, 1, '#c3c8d2');
  }, LINE);
  const rack = () => sprite('rack', 34, 64, 14, 44, (g) => {
    box(g, 0.05, 0.08, 0, 0.88, 0.7, 37, '#3a3f4e');
    const [x, y] = P(0.05, 0.78, 37);
    for (let v = 3; v < 34; v += 5) for (let u = 2; u < 12; u++) { g.fillStyle = '#23262f'; g.fillRect(x + u, y + v + (u >> 1), 1, 3); }
  }, LINE);
  const printer = () => sprite('printer', 34, 44, 14, 26, (g) => {
    box(g, 0.08, 0.1, 0, 0.85, 0.65, 13, '#cfd3dc'); box(g, 0.15, 0.15, 13, 0.7, 0.45, 4, '#7d8595'); box(g, 0.25, 0.7, 7, 0.5, 0.2, 1, '#ffffff');
  }, LINE);
  const counter = (n) => sprite('counter' + n, 34, 60, 18, 40, (g) => {
    box(g, 0.02, 0, 0, 0.72, 1, 12, '#e6dcc6'); box(g, 0, 0, 12, 0.78, 1, 2, '#7c8798');
    if (n === 1) { // coffee machine
      box(g, 0.12, 0.2, 14, 0.42, 0.55, 14, '#b5413a'); const [x, y] = P(0.54, 0.62, 22);
      g.fillStyle = '#2b2430'; g.fillRect(x, y - 1, 5, 6); g.fillStyle = '#ffe9a8'; g.fillRect(x + 1, y - 4, 2, 1); g.fillStyle = '#ffffff'; g.fillRect(x + 1, y + 2, 3, 3);
    }
    if (n === 2) { box(g, 0.2, 0.15, 14, 0.14, 0.14, 4, '#5b8fd6'); box(g, 0.25, 0.45, 14, 0.14, 0.14, 4, '#f2c94c'); box(g, 0.2, 0.72, 14, 0.14, 0.14, 4, '#8fd6a0'); }
    if (n === 3) box(g, 0.1, 0.15, 14, 0.5, 0.7, 11, '#dfe3ea'); // microwave
  }, LINE);
  const cooler = () => sprite('cooler', 28, 48, 14, 40, (g) => { box(g, -0.2, -0.2, 0, 0.42, 0.42, 16, '#e8ebf0'); box(g, -0.15, -0.15, 16, 0.32, 0.32, 11, '#8cc8ef'); }, LINE);

  // ---------------------------------------------------------- Monitors (16 × 11 pixels, slanted like the desk)
  const CODE = ['#c792ea', '#82aaff', '#c3e88d', '#f78c6c', '#89ddff'];
  function screen(mode, f) {
    return sprite(`scr:${mode}:${f}`, 20, 24, 0, 0, (g) => {
      const px = (u, v, w, h, c) => { g.fillStyle = c; for (let i = Math.max(0, u); i < Math.min(17, u + w); i++) g.fillRect(i, v + (i >> 1), 1, h); };
      const lines = (cols, bg) => { px(0, 0, 17, 12, bg); for (let r = 0; r < 5; r++) { const n = hash(mode + ((r + f) % 11)); px(1 + (mode === 'code' ? n % 4 : 0), 1 + r * 2, 4 + (n >>> 4) % 9, 1, cols[(n >>> 9) % cols.length]); } };
      if (mode === 'term') lines(['#5fe08a', '#5fe08a', '#b6f5c8'], '#0b1510');
      else if (mode === 'code') lines(CODE, '#1c2033');
      else if (mode === 'doc') { lines(['#8b93a3', '#5e6675'], '#f4f1e8'); px(0, 1 + (f % 5) * 2, 17, 1, '#f2c94c'); }
      else if (mode === 'web') { px(0, 0, 17, 12, '#ffffff'); px(0, 0, 17, 2, '#5b8fd6'); px(1, 4, 6, 5, ['#ef8f8f', '#8fd6a0', '#f2c94c'][f % 3]); px(9, 4, 6, 1, '#8b93a3'); px(9, 6, 5, 1, '#8b93a3'); px(9, 8, 6, 1, '#8b93a3'); }
      else if (mode === 'think') { px(0, 0, 17, 12, '#1c2033'); for (let i = 0; i < 3; i++) px(4 + i * 3, 5 - (f % 4 === i ? 1 : 0), 2, 2, f % 4 === i ? '#ffd58a' : '#6b7392'); }
      else if (mode === 'sleep') { px(0, 0, 17, 12, '#0d1020'); const u = [2, 5, 8, 11, 9, 6, 4, 3][f % 8], v = [2, 4, 6, 4, 2, 5, 7, 4][f % 8]; px(u, v, 3, 2, '#7b6fd6'); }
      else if (mode === 'err') { px(0, 0, 17, 12, f % 2 ? '#e04848' : '#a32c2c'); px(7, 2, 2, 5, '#ffffff'); px(7, 8, 2, 2, '#ffffff'); }
      else if (mode === 'idle') { px(0, 0, 17, 12, '#2d5470'); px(2, 2, 3, 3, '#6fa7c7'); px(0, 10, 17, 2, '#1f3a4e'); }
      else px(0, 0, 17, 12, '#20232c'); // off
    });
  }

  // ---------------------------------------------------------- People
  const SKIN = ['#f6d3b3', '#eab98f', '#cf9566', '#a56b43', '#7a4b30'];
  const HAIR = ['#2b2230', '#5a3825', '#8c5a2e', '#d9a94e', '#b5482e', '#8f8f99', '#3a4a6b'];
  const PANTS = ['#3d4763', '#4c4a55', '#5e4b3c', '#2f5560'];
  const SHIRT = { claude: '#e0824f', codex: '#6f9bf0', opencode: '#3fbdac', pi: '#d583c9', antigravity: '#63c063' };
  function lookOf(a, kind) {
    const h = hash(a.key);
    return { id: `${kind}${a.isMain ? 'M' : ''}${h % 4900}`, skin: SKIN[h % 5], hair: HAIR[(h >>> 4) % 7], style: (h >>> 8) % 4, pants: PANTS[(h >>> 12) % 4],
      shirt: shade(SHIRT[kind] || SHIRT.claude, [1, 0.88, 1.15][(h >>> 16) % 3]), main: !!a.isMain };
  }
  // First names; a key always gets the same one. If it is taken, an initial tells the two apart ("Mika", "Mika R.")
  const NAMES = ('Ada Aiko Akin Alma Amir Anouk Arlo Asha Aylin Bela Benno Bjarne Bo Bruno Cleo Cem Chidi Clara Dana Dario Deniz Dilan Edda Eli Elif Emil Enzo Esra Farah Fela Finn Flora Freya Gia Greta Gus '
    + 'Hana Hugo Ida Ilay Ines Ivo Jara Jin Jona Juna Kaya Kai Kemal Kim Kofi Lale Lars Leo Levi Lina Lou Luca Malik Malu Mara Mateo Mei Milo Mina Mika Moritz Nada Naomi Nico Nils Nora Noor Odin Olga Omar Oona Otto '
    + 'Pablo Paula Pia Quinn Rafa Ravi Remy Rio Romy Rosa Runa Sami Sana Selin Sven Suri Tara Theo Tilda Timur Toni Uma Umut Vera Vito Wanda Willa Xenia Yara Yuki Yusuf Zara Zeki Zoe').split(' ');
  const TIE_NAMES = ('Akin Amir Arlo Benno Bjarne Bruno Cem Chidi Dario Emil Enzo Finn Gus Hugo Ivo Kemal Kofi Lars Leo Levi Malik Mateo Milo Moritz Nico Nils Odin Omar Otto '
    + 'Pablo Rafa Ravi Remy Rio Sami Sven Theo Timur Umut Vito Yusuf Zeki').split(' '); // main agents wear a tie
  const names = new Map(); // agent key → name; survives floors.clear(), so nobody is renamed when the view is left
  function nameOf(key, main) {
    let n = names.get(key); if (n) return n;
    const h = hash('name' + key), used = new Set(names.values()), list = main ? TIE_NAMES : NAMES, first = list[h % list.length]; n = first;
    for (let i = 0; used.has(n) && i < 26; i++) n = `${first} ${String.fromCharCode(65 + ((h >>> 9) + i) % 26)}.`;
    names.set(key, n); return n;
  }
  // Drawn facing down left (front) or up right (back); the other two directions are mirrored
  function person(look, pose, f, dir) {
    const back = dir === 'n' || dir === 'w', flip = dir === 'e' || dir === 'w';
    return sprite(`p:${look.id}:${pose}:${f}:${dir}`, 44, 48, 20, 42, (g) => {
      if (flip) g.scale(-1, 1);
      const r = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
      const { skin, hair, shirt, pants } = look; const dk = shade(shirt, 0.78), skd = shade(skin, 0.85);
      const head = (x, y) => { // top left corner, 9 × 9
        if (back) {
          r(x, y, 9, 8, hair); r(x + 1, y - 1, 7, 1, hair); r(x + 2, y + 8, 5, 1, skd); r(x + 8, y + 4, 1, 2, skin); r(x + 2, y + 1, 3, 1, shade(hair, 1.3));
          if (look.style === 1) r(x, y + 7, 9, 4, hair);
          if (look.style === 2) r(x + 3, y - 3, 4, 3, hair);
        } else {
          r(x, y, 9, 9, skin); r(x + 7, y + 3, 2, 6, skd); r(x, y, 9, 2, hair); r(x + 1, y - 1, 7, 1, hair); r(x + 6, y + 2, 3, 2, hair); r(x + 2, y, 3, 1, shade(hair, 1.3));
          r(x + 1, y + 4, 1, 2, '#2b2230'); r(x + 5, y + 4, 1, 2, '#2b2230'); r(x + 2, y + 7, 3, 1, shade(skin, 0.68));
          if (look.style === 1) r(x + 7, y + 2, 2, 9, hair);
          if (look.style === 2) r(x + 3, y - 3, 4, 3, hair);
          if (look.style === 3) r(x, y + 2, 2, 1, hair);
        }
      };
      if (pose.startsWith('sit')) { // at the desk, seen from behind
        const lean = pose === 'sitthink' ? -2 : 0, nap = pose === 'sitsleep';
        r(-4, -9, 9, 3, pants); r(4, -9, 5, 3, shade(pants, 0.85));
        if (nap) {
          r(-3, -17, 10, 9, shirt); r(2, -19, 7, 4, shirt); r(8, -17, 7, 3, dk);
          head(6, -25 + (f ? 1 : 0));
        } else {
          r(-5 + lean, -19, 10, 11, shirt); r(-5 + lean, -19, 2, 11, dk);
          if (pose === 'sittype') { r(5, -17 - (f & 1), 6, 3, dk); r(11, -18 - (f & 1), 2, 2, skin); r(4, -19 + (f & 1), 7, 2, shirt); r(11, -20 + (f & 1), 2, 2, skin); }
          else if (pose === 'sitthink') { r(-9, -23, 3, 7, dk); r(3, -23, 3, 6, dk); }
          else if (pose === 'sitstretch') { r(-8, -31 - f, 3, 14 + f, dk); r(6, -31 - f, 3, 14 + f, shirt); r(-8, -34 - f, 3, 3, skin); r(6, -34 - f, 3, 3, skin); }
          else { r(4, -16, 4, 3, dk); r(7, -14, 3, 2, skin); }
          head(-4 + lean, -28 + (pose === 'sitthink' ? 1 : 0));
          if (pose === 'sitthink') { r(-8, -25, 3, 2, skin); r(2, -25, 3, 2, skin); }
        }
        return;
      }
      const w = pose === 'walk' || pose === 'carry'; const l1 = w ? [0, 2, 0, 0][f] : 0, l2 = w ? [0, 0, 0, 2][f] : 0; const by = w && f % 2 ? 1 : 0;
      r(-4, -8, 4, 7 - l1, pants); r(1, -8, 4, 7 - l2, shade(pants, 0.85));
      r(-5, -2 - l1, 5, 2, '#2b2430'); r(0, -2 - l2, 5, 2, '#2b2430');
      r(-5, -18 + by, 10, 10, shirt); r(3, -18 + by, 2, 10, dk);
      const sw = w ? [0, 1, 0, -1][f] : 0;
      if (look.main && !back) { r(-3, -18 + by, 4, 2, '#ffffff'); r(-2, -17 + by, 2, 7, '#3a3d59'); }
      if (pose === 'carry' && !back) { r(-7, -16 + by, 2, 5, dk); r(5, -16 + by, 2, 5, dk); r(-6, -13 + by, 9, 6, '#ffffff'); r(-4, -11 + by, 5, 1, '#9aa1ae'); r(-4, -9 + by, 4, 1, '#9aa1ae'); r(-7, -11 + by, 2, 2, skin); r(3, -11 + by, 2, 2, skin); }
      else if (pose === 'hand') { r(-7, -17, 2, 7, dk); r(-7, -10, 2, 2, skin); r(5, -27 - f, 2, 10 + f, shirt); r(5, -30 - f, 3, 3, skin); }
      else if (pose === 'mug') { r(5, -17, 2, 7, dk); r(5, -10, 2, 2, skin); r(-7, -16, 2, 4, dk); r(-8, -14 - f * 3, 3, 2, skin); r(-11, -15 - f * 3, 3, 4, '#ffffff'); }
      else { r(-7, -17 + by, 2, 7 + sw, dk); r(-7, -10 + by + sw, 2, 2, skin); r(5, -17 + by, 2, 7 - sw, dk); r(5, -10 + by - sw, 2, 2, skin); }
      head(-4, -27 + by);
    }, LINE);
  }

  // Speech bubble with an icon; origin = tip of its tail
  function bubble(kind, f) {
    return sprite(`b:${kind}:${f}`, 24, 24, 12, 22, (g) => {
      const r = (x, y, w, h, c) => { g.fillStyle = c; g.fillRect(x, y, w, h); };
      const bg = kind === 'wait' ? '#ffd23f' : '#ffffff';
      r(-8, -17, 16, 13, bg); r(-9, -16, 18, 11, bg); r(-2, -4, 4, 1, bg); r(-1, -3, 2, 2, bg);
      if (kind === 'wait') { r(-1, -15, 3, 6, '#c4261d'); r(-1, -8, 3, 2, '#c4261d'); }
      if (kind === 'think') for (let i = 0; i < 3; i++) r(-6 + i * 4, -11 - (f === i ? 2 : 0), 3, 3, f === i ? '#5b8fd6' : '#aab2c2');
      if (kind === 'sub') for (const [x, c] of [[-6, '#6f9bf0'], [1, '#e0824f']]) { r(x + 1, -14, 3, 3, '#eab98f'); r(x, -11, 5, 4, c); }
      if (kind === 'bg') { r(-4, -15, 8, 1, '#5e6675'); r(-4, -7, 8, 1, '#5e6675'); r(-3, -14, 6, 2, '#e3b04b'); r(-1, -12, 2, 3, '#e3b04b'); r(-3, -9, 6, 2, f ? '#e3b04b' : '#f0dba8'); }
      if (kind === 'talk') { // what people chat about at the coffee machine
        const k = '#3d4763';
        if (f === 0) { r(-6, -14, 11, 2, '#aab2c2'); r(-6, -11, 8, 2, '#aab2c2'); r(-6, -8, 10, 2, '#aab2c2'); }
        if (f === 1) { r(-5, -14, 2, 1, k); r(-6, -13, 1, 6, k); r(-7, -10, 1, 1, k); r(-5, -7, 2, 1, k); r(3, -14, 2, 1, k); r(5, -13, 1, 6, k); r(6, -10, 1, 1, k); r(3, -7, 2, 1, k); r(-2, -9, 1, 1, k); r(1, -9, 1, 1, k); } // { }
        if (f === 2) { r(-4, -14, 3, 1, '#d9425a'); r(1, -14, 3, 1, '#d9425a'); r(-5, -13, 10, 3, '#d9425a'); r(-4, -10, 8, 1, '#d9425a'); r(-3, -9, 6, 1, '#d9425a'); r(-2, -8, 4, 1, '#d9425a'); r(-1, -7, 2, 1, '#d9425a'); }
        if (f === 3) { r(-3, -13, 6, 7, '#4f9d5d'); r(-2, -15, 4, 2, k); r(-1, -13, 1, 7, k); for (const y of [-12, -10, -8]) { r(-5, y, 2, 1, k); r(3, y, 2, 1, k); } } // a bug
        if (f === 4) { r(-4, -11, 7, 5, '#8a5638'); r(3, -10, 2, 1, '#8a5638'); r(4, -9, 1, 2, '#8a5638'); r(3, -7, 1, 1, '#8a5638'); r(-3, -14, 1, 2, '#aab2c2'); r(0, -15, 1, 3, '#aab2c2'); } // coffee
        if (f === 5) { r(-6, -14, 1, 7, k); r(-3, -14, 1, 7, k); r(-5, -11, 2, 1, k); r(0, -11, 4, 1, k); r(0, -11, 1, 4, k); r(0, -8, 4, 1, k); r(4, -11, 1, 4, k); } // "ha"
      }
      if (kind === 'err') { r(-4, -14, 2, 2, '#c4261d'); r(-2, -12, 3, 3, '#c4261d'); r(1, -14, 2, 2, '#c4261d'); r(-4, -9, 2, 2, '#c4261d'); r(1, -9, 2, 2, '#c4261d'); }
    }, LINE);
  }

  // ---------------------------------------------------------- Floors and layout
  const floors = new Map(); // project key → floor
  const RUG = ['#6d86a8', '#a07f92', '#7d9c86', '#a8946d', '#8783b0', '#6f9ba0'];
  let floorSeq = 0;
  function layout(fl) {
    const isl = [...fl.islands.values()]; const n = Math.max(1, isl.length);
    for (const it of isl) it.rows = Math.max(it.need, n === 1 ? 2 : 1); // several teams share a floor: start small
    // The picture is always twice as wide as high, its size depends on width + depth only: take the smallest
    let best = null;
    for (let c = 1; c <= n; c++) {
      const rows = []; isl.forEach((it, i) => { const r = Math.floor(i / c); rows[r] = Math.max(rows[r] || 0, it.rows * 3); });
      const W = MARGIN + c * (ISL_W + 1), D = MARGIN + (rows.length ? rows.reduce((a, b) => a + b + 1, 0) : 7);
      if (!best || W + D < best.W + best.D) best = { c, rows, W, D };
    }
    const { c, rows, W, D } = best; fl.W = W; fl.D = D;
    isl.forEach((it, i) => { it.x = MARGIN + (i % c) * (ISL_W + 1); it.y = MARGIN + rows.slice(0, Math.floor(i / c)).reduce((a, b) => a + b + 1, 0); });
    const bl = fl.block = new Uint8Array(W * D); const set = (x, y, v = 1) => { if (x >= 0 && y >= 0 && x < W && y < D) bl[y * W + x] = v; };
    const props = fl.props = [];
    const prop = (s, x, y, depth, tiles = []) => { props.push({ s, x, y, depth }); for (const [tx, ty] of tiles) set(tx, ty); };
    for (let i = 0; i < RACKS; i++) prop(rack(), RACK + i, 0, RACK + i + 0.9, [[RACK + i, 0]]);
    prop(printer(), RACK - 1, 0, RACK - 0.1, [[RACK - 1, 0]]);
    for (let i = 0; i < 4; i++) prop(counter(i), 0, 2 + i, 2 + i + 0.9, [[0, 2 + i]]);
    set(0, 6); // water cooler, drawn live because it bubbles
    prop(plant(), 0.5, 0.5, 1, [[0, 0]]); prop(plant(), W - 0.5, 0.5, W, [[W - 1, 0]]); prop(plant(), 0.5, D - 0.5, D, [[0, D - 1]]);
    for (const it of isl) {
      for (const st of seatsOf(it)) { set(st.x, st.y); set(st.x + 1, st.y); set(st.x, st.y + 1, 2); } // 2 = chair: only for whoever sits there
      prop(cabinet(), it.x + 2, it.y, it.x + it.y + 2.9, [[it.x + 2, it.y]]);
      if (it.rows > 1) prop(board(), it.x, it.y + 3, it.x + it.y + 4.45, [[it.x, it.y + 3], [it.x + 1, it.y + 3]]);
      if (it.rows > 2) prop(plant(), it.x + 0.6, it.y + 6.5, it.x + it.y + 7.1, [[it.x, it.y + 6]]);
    }
    fl.back = null; fl.dirty = false;
    for (const ac of fl.actors.values()) { // furniture moved: whoever had arrived moves with it, the others find a new way
      if (ac.state !== 'here') continue;
      const g = goalPos(fl, ac);
      if (ac.arrived) { ac.x = g.x; ac.y = g.y; } else { ac.x = Math.min(ac.x, W - 0.5); ac.y = Math.min(ac.y, D - 0.5); route(fl, ac); }
    }
  }
  // Desk positions of a team; index -1 (main agent) comes first
  function seatPos(it, i) { return i < 0 ? { x: it.x, y: it.y } : { x: it.x + 3 + (i % COLS) * 2, y: it.y + Math.floor(i / COLS) * 3 }; }
  function seatsOf(it) { const out = []; for (let i = -1; i < it.rows * COLS; i++) out.push({ i, ...seatPos(it, i) }); return out; }

  function goalPos(fl, ac) {
    const it = fl.islands.get(ac.sid); const s = it ? seatPos(it, ac.seat) : { x: MARGIN, y: MARGIN };
    switch (ac.goal) {
      case 'aisle': return { tx: s.x - 1, ty: s.y + 1, x: s.x - 0.5, y: s.y + 1.4, dir: 's' }; // next to the desk, nothing in front
      case 'deliver': { const m = seatPos(it, -1); return { tx: m.x + 2, ty: m.y + 1, x: m.x + 2, y: m.y + 1.4, dir: 'w' }; }
      case 'coffee': { const x = 1 + Math.floor(ac.spot / 4), y = 2 + ac.spot % 4; return { tx: x, ty: y, x: x + 0.5, y: y + (ac.spot % 2 ? 0.45 : 0.55), dir: 's' }; } // spots 0+1, 2+3 … stand face to face
      case 'water': return { tx: 1, ty: 6, x: 1.4, y: 6.5, dir: 'w' };
      case 'rack': { const x = RACK + ac.spot % RACKS; return { tx: x, ty: 1, x: x + 0.5, y: 1.4 + Math.floor(ac.spot / RACKS) * 0.4, dir: 'n' }; }
      case 'exit': return { tx: LIFT, ty: 0, x: LIFT + 1, y: 0.7, dir: 'n' };
      default: return { tx: s.x, ty: s.y + 1, x: s.x + 0.85, y: s.y + 1.35, dir: 'n' };
    }
  }
  function route(fl, ac) {
    const g = goalPos(fl, ac), { W, D, block } = fl; const cl = (v, m) => Math.max(0, Math.min(m - 1, v));
    const from = cl(Math.floor(ac.y), D) * W + cl(Math.floor(ac.x), W), to = cl(g.ty, D) * W + cl(g.tx, W);
    const prev = new Int32Array(W * D).fill(-1); prev[to] = to; const q = [to]; // backwards, so prev leads to the goal
    for (let i = 0; i < q.length && prev[from] < 0; i++) {
      const c = q[i], x = c % W, y = (c - x) / W;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx, ny = y + dy, n = ny * W + nx;
        if (nx < 0 || ny < 0 || nx >= W || ny >= D || prev[n] >= 0 || (block[n] && n !== from)) continue;
        prev[n] = c; q.push(n);
      }
    }
    ac.path = [];
    if (prev[from] >= 0) for (let c = from; c !== to;) { c = prev[c]; if (c !== to) ac.path.push([c % W + 0.5 + ac.lane, Math.floor(c / W) + 0.5 + ac.lane]); }
    ac.path.push([g.x, g.y]); ac.arrived = false;
  }

  // ---------------------------------------------------------- State → people
  const SCREEN = { 'running command': 'term', 'waiting for the web': 'web', 'searching the web': 'web', reading: 'doc', searching: 'doc', editing: 'code', writing: 'code' };
  const alive = (s) => sessStatus(s).cls !== 'ended';
  let started = false; // people who are already there when the page opens sit at their desk right away

  function sync() {
    const bySess = new Map(); for (const a of S.agents.values()) { if (!bySess.has(a.sessionId)) bySess.set(a.sessionId, []); bySess.get(a.sessionId).push(a); }
    const seen = new Set();
    const projs = projects().sort((a, b) => Math.min(...a.sessions.map((s) => s.firstSeen)) - Math.min(...b.sessions.map((s) => s.firstSeen)));
    for (const p of projs) {
      const live = p.sessions.filter(alive).sort((a, b) => a.firstSeen - b.firstSeen);
      let fl = floors.get(p.key);
      if (!fl) {
        if (!live.length) continue;
        fl = { key: p.key, num: ++floorSeq, islands: new Map(), actors: new Map(), queue: [], teams: 0, pins: [0, 0], pinAt: [-1e9, -1e9], spots: new Map(), talks: [], door: 0, lastSpawn: 0, dirty: true };
        floors.set(p.key, fl);
      }
      fl.name = p.name; fl.dot = projDot(p); seen.add(p.key);
      for (const s of live) {
        let it = fl.islands.get(s.id);
        if (!it) { fl.islands.set(s.id, it = { sid: s.id, need: 1, rows: 1, rug: RUG[(fl.num + fl.teams++) % RUG.length] }); fl.dirty = true; }
        const st = sessStatus(s); it.label = s.name || s.live?.name || 'Session ' + shortId(s.id, 8); it.st = st.cls;
        const ags = (bySess.get(s.id) || []).sort((a, b) => a.firstSeen - b.firstSeen); it.done = 0;
        for (const a of ags) {
          const done = agentDone(a); if (done) it.done++;
          seen.add(a.key); let ac = fl.actors.get(a.key);
          if (done || (!a.isMain && S.dismissed.has(a.key))) { if (ac) leave(fl, ac, !!done); continue; }
          if (!ac) ac = enter(fl, it, a, kindOf(s));
          if (ac.leaving) { ac.leaving = false; ac.paper = false; if (ac.state === 'here') setGoal(fl, ac, 'seat'); else if (ac.state === 'inside') { ac.state = 'queue'; fl.queue.push(ac); } }
          update(fl, ac, a, st);
        }
      }
      countTasks(fl, live, bySess);
    }
    for (const fl of floors.values()) {
      for (const ac of fl.actors.values()) if (!seen.has(ac.key)) leave(fl, ac, false); // session ended or removed
      for (const [sid, it] of fl.islands) {
        const s = S.sessions.get(sid);
        if ((!s || !alive(s) || !seen.has(fl.key)) && ![...fl.actors.values()].some((x) => x.sid === sid)) { fl.islands.delete(sid); fl.dirty = true; } else if (!s || !alive(s)) it.st = 'ended';
      }
      if (!fl.islands.size && !fl.actors.size) { floors.delete(fl.key); continue; }
      if (fl.dirty) layout(fl);
      for (const ac of fl.actors.values()) if (ac.fresh) { ac.fresh = false; const g = goalPos(fl, ac); Object.assign(ac, { x: g.x, y: g.y, dir: g.dir, arrived: true }); }
    }
    started = true;
    renderLift();
  }
  function enter(fl, it, a, kind) {
    let seat = -1;
    if (!a.isMain) {
      const used = new Set([...fl.actors.values()].filter((x) => x.sid === it.sid).map((x) => x.seat));
      seat = 0; while (used.has(seat)) seat++;
      while (seat >= it.need * COLS) { it.need++; fl.dirty = true; }
    }
    const h = hash(a.key);
    const ac = { key: a.key, name: nameOf(a.key, a.isMain), kind, sid: it.sid, main: !!a.isMain, seat, look: lookOf(a, kind), x: LIFT + 1, y: -0.45, dir: 's', goal: 'seat', path: [], lane: ((h >>> 3) % 5 - 2) * 0.07,
      off: h % 1000, walk: 0, state: started ? 'queue' : 'here', fresh: !started, arrived: false, errors: a.errors || 0, errUntil: 0, mode: 'work', modeAt: 0, rest: null };
    fl.actors.set(a.key, ac); if (ac.state === 'queue') fl.queue.push(ac);
    return ac;
  }
  function update(fl, ac, a, st) {
    const act = agentActivity(a); ac.act = act;
    if ((a.errors || 0) > ac.errors) ac.errUntil = performance.now() + 5000;
    ac.errors = a.errors || 0;
    ac.scr = act ? { tool: SCREEN[act.label] || 'term', think: 'think', sleep: 'sleep' }[act.k] || 'idle' : 'idle';
    ac.pose = act ? { tool: 'type', think: 'think', sleep: 'sleep' }[act.k] || 'rest' : 'rest';
    if (act?.k === 'think') { // quick tools are over before anyone sees them: show the last one for a moment
      const e = a.feed.findLast((x) => x.t === 'tool');
      if (e && nowSrv() - Math.max(e.ts + (e.ms || 0), 0) < 2500) { ac.scr = SCREEN[TOOL_LABEL[e.name]] || 'term'; ac.pose = 'type'; }
    }
    // work: at the desk · user: needs you · wait: nothing to do itself (subagents, background work, a sleep, or simply done)
    const mode = act?.k === 'wait' ? 'user' : !act || act.k === 'sub' || act.k === 'bg' || act.k === 'sleep' ? 'wait' : 'work';
    if (mode !== ac.mode) { ac.mode = mode; ac.modeAt = performance.now(); ac.rest = mode === 'wait' ? { what: 'desk', until: ac.modeAt + 4000 + ac.off * 4 } : null; }
    if (mode === 'work') { // a long thought: get up now and then. The next tool call ends the break
      if (act.k !== 'think' || ac.pose !== 'think') ac.rest = null;
      else if (!ac.rest) ac.rest = { what: 'desk', until: performance.now() + 3000 + Math.random() * 3000 };
    }
    ac.dim = (S.filter !== 'all' || !!S.q) && !(a.isMain && !S.showMain) && !agentVisible(a);
    if (ac.fresh) { if (mode === 'wait' && !calm.matches) nextRest(fl, ac, performance.now()); setSpot(fl, ac, goalOf(ac)); } // already on a break when the page opens
  }
  // Waiting is boring: take a nap at the desk, fetch a coffee or some water, stretch. One after the other, at random.
  const REST = { desk: ['seat', 5000, 9000], nap: ['seat', 14000, 32000], stretch: ['seat', 2600, 2600], focus: ['seat', 12000, 25000], coffee: ['coffee', 15000, 30000], water: ['water', 5000, 8000], rack: ['rack', 7000, 11000] };
  const CUPS = 8; // places at the coffee machine
  const mate = (fl, ac) => { const m = fl.actors.get(fl.spots.get('coffee' + (ac.spot ^ 1))); return m && m.goal === 'coffee' && m.arrived && !m.leaving ? m : null; };
  function nextRest(fl, ac, t) {
    const thinks = ac.mode === 'work'; if (thinks && ac.rest.what !== 'desk' && ac.rest.what !== 'focus') { ac.rest = { what: 'focus', until: 0 }; return; } // back to the desk for a while
    const left = ac.act?.total ? ac.act.since + ac.act.total - nowSrv() : 0; if (left > 0 && left < 15000) { ac.rest = { what: 'desk', until: 0, checked: ac.rest?.checked }; return; } // not worth getting up any more
    const last = ac.rest?.what, long = t - ac.modeAt > 5 * 60000;
    if (ac.act?.k === 'bg' && !ac.rest?.checked) { ac.rest = { what: 'rack', until: 0, checked: true }; return; } // first look after the job it started
    const cups = [...fl.spots.keys()].filter((k) => k.startsWith('coffee')); const alone = cups.some((k) => !fl.spots.has('coffee' + (k.slice(6) ^ 1)));
    const odds = { nap: long ? 5 : 3, coffee: cups.length >= CUPS ? 0 : cups.length >= 4 ? 0.7 : alone ? 4 : 2, water: fl.spots.has('water0') ? 0 : 1.5, stretch: 1, desk: 1 }; // someone alone at the machine attracts company
    if (thinks) Object.assign(odds, { nap: 0, desk: 0, stretch: 0.5, focus: 0.7, coffee: cups.length >= CUPS ? 0 : cups.length >= 4 ? 3 : alone ? 8 : 5 }); // thoughts are short: most of the time it goes right away
    if (ac.act?.k === 'sleep') { odds.nap = 6; odds.desk = 4; odds.coffee *= 0.75; odds.water = odds.water && 1; odds.stretch = 0.5; } // mostly it does sleep
    delete odds[last];
    let r = Math.random() * Object.values(odds).reduce((a, b) => a + b, 0), what = 'desk';
    for (const [k, v] of Object.entries(odds)) { if (r < v) { what = k; break; } r -= v; }
    ac.rest = { what, until: 0, checked: ac.rest?.checked };
  }
  const goalOf = (ac) => (ac.mode === 'user' ? 'aisle' : ac.rest ? REST[ac.rest.what][0] : 'seat');
  const napping = (ac) => ac.mode === 'wait' && ac.rest?.what === 'nap' && ac.goal === 'seat' && ac.arrived;

  // Kanban board on the wall: the subagents of this floor's sessions, in progress | done
  const task = (a) => (names.has(a.key) ? names.get(a.key) + ': ' : '') + agentTitle(a);
  function countTasks(fl, live, bySess) {
    const subs = live.flatMap((s) => bySess.get(s.id) || []).filter((a) => !a.isMain); const done = subs.filter(agentDone), pins = [subs.length - done.length, done.length];
    if (fl.tasks) pins.forEach((n, i) => { if (n > fl.pins[i]) fl.pinAt[i] = performance.now(); });
    fl.pins = pins; fl.tasks = { doing: subs.filter((a) => !done.includes(a)).map(task), done: done.sort((a, b) => b.lastSeen - a.lastSeen).map(task) };
  }
  function setSpot(fl, ac, goal) {
    for (const [k, v] of fl.spots) if (v === ac.key) fl.spots.delete(k);
    ac.goal = goal;
    if (goal === 'seat' || goal === 'aisle' || goal === 'deliver' || goal === 'exit') return;
    let i = 0; const free = (n) => !fl.spots.has(goal + n);
    if (goal === 'coffee') { // join someone who stands there alone, else open a new pair
      const all = [...Array(CUPS).keys()].filter(free); i = all.find((n) => !free(n ^ 1)) ?? all.find((n) => n % 2 === 0) ?? all[0] ?? CUPS - 1;
    } else if (goal === 'rack') while (!free(i)) i++;
    fl.spots.set(goal + i, ac.key); ac.spot = i;
  }
  function setGoal(fl, ac, goal) { setSpot(fl, ac, goal); ac.arrivedAt = 0; route(fl, ac); }
  function leave(fl, ac, withResult) {
    if (ac.leaving) return;
    ac.leaving = true; ac.act = null;
    if (ac.state === 'queue') { fl.queue = fl.queue.filter((x) => x !== ac); fl.actors.delete(ac.key); return; }
    if (ac.state !== 'here' || !fl.block) { if (!fl.block) fl.actors.delete(ac.key); return; }
    ac.paper = withResult && !ac.main && fl.islands.has(ac.sid);
    setGoal(fl, ac, ac.paper ? 'deliver' : 'exit');
  }

  // ---------------------------------------------------------- Simulation
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  function step(fl, ac, dt, t) {
    if (ac.state === 'inside') { if (fl.door < 0.05 || t - ac.insideAt > 1600) remove(fl, ac); return; }
    if (!ac.leaving) {
      if (ac.rest?.until && t > ac.rest.until) nextRest(fl, ac, t);
      const want = goalOf(ac);
      if (want !== ac.goal && (ac.mode !== 'user' || t - ac.modeAt > 400)) { setGoal(fl, ac, want); ac.hurry = ac.mode === 'work' && !ac.rest; } // break over: back to work, quickly
      if (ac.arrived && ac.rest && !ac.rest.until) { const [, a, b] = REST[ac.rest.what]; ac.rest.until = t + a + Math.random() * (b - a); }
    }
    if (!ac.arrived) {
      const pace = ac.leaving ? 1.1 : ac.hurry ? 1.7 : ac.mode === 'wait' ? 0.8 : 1; let left = SPEED * dt * pace; ac.walk += dt * pace;
      while (left > 0 && ac.path.length) {
        const [px, py] = ac.path[0], dx = px - ac.x, dy = py - ac.y, d = Math.hypot(dx, dy);
        if (d > 0.02) ac.dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'e' : 'w') : (dy > 0 ? 's' : 'n');
        if (d <= left) { ac.x = px; ac.y = py; left -= d; ac.path.shift(); } else { ac.x += dx / d * left; ac.y += dy / d * left; left = 0; }
      }
      if (!ac.path.length) { ac.arrived = true; ac.arrivedAt = t; if (!ac.boarding) ac.dir = goalPos(fl, ac).dir; const m = ac.goal === 'coffee' && mate(fl, ac); if (m && m.rest?.until) m.rest.until = Math.max(m.rest.until, t + 13000); } // company: stay for a chat
      return;
    }
    if (!ac.leaving) return;
    if (ac.goal === 'deliver' && t - ac.arrivedAt > 900) { ac.paper = false; setGoal(fl, ac, 'exit'); }
    else if (ac.goal === 'exit') {
      if (ac.boarding) { ac.state = 'inside'; ac.insideAt = t; ac.dir = 's'; }
      else if (fl.door > 0.85) { ac.boarding = true; ac.path = [[LIFT + 1 + ac.lane * 2, -0.45]]; ac.arrived = false; }
    }
  }
  function remove(fl, ac) { setSpot(fl, ac, 'seat'); fl.actors.delete(ac.key); }
  function tick(dt, t) {
    const jump = dt > 2 || calm.matches; // page was in the background, or no motion wanted: everyone is where they belong
    for (const fl of floors.values()) {
      if (!fl.block) continue;
      if (jump) {
        fl.queue.length = 0; fl.door = 0;
        for (const ac of [...fl.actors.values()]) {
          if (ac.leaving) { remove(fl, ac); continue; }
          if (calm.matches && ac.mode === 'wait') ac.rest = { what: t - ac.modeAt > 20000 ? 'nap' : 'desk', until: 0 };
          setSpot(fl, ac, goalOf(ac)); const g = goalPos(fl, ac); Object.assign(ac, { state: 'here', x: g.x, y: g.y, dir: g.dir, path: [], arrived: true });
        }
        continue;
      }
      const atDoor = fl.queue.length || [...fl.actors.values()].some((a) => a.state === 'here' && a.y < 1 && Math.abs(a.x - LIFT - 1) < 0.9 && (a.leaving ? a.goal === 'exit' : a.y < 0.6));
      fl.door = Math.max(0, Math.min(1, fl.door + (atDoor ? dt : -dt) * 3));
      if (fl.queue.length && fl.door > 0.9 && t - fl.lastSpawn > Math.max(260, Math.min(650, 5000 / fl.queue.length))) {
        const ac = fl.queue.shift(); fl.lastSpawn = t; Object.assign(ac, { state: 'here', x: LIFT + 1, y: -0.45, boarding: false });
        setSpot(fl, ac, 'seat'); route(fl, ac); ac.path.unshift([LIFT + 1, 0.6]);
      }
      for (const ac of [...fl.actors.values()]) if (ac.state !== 'queue') step(fl, ac, dt, t);
    }
  }

  // ---------------------------------------------------------- Floor, walls (painted once per layout)
  const GLYPH = { 0: [7, 5, 5, 5, 7], 1: [2, 6, 2, 2, 7], 2: [7, 1, 7, 4, 7], 3: [7, 1, 7, 1, 7], 4: [5, 5, 7, 1, 1], 5: [7, 4, 7, 1, 7], 6: [7, 4, 7, 5, 7], 7: [7, 1, 1, 2, 2], 8: [7, 5, 7, 5, 7], 9: [7, 5, 7, 1, 7] };
  function sky() {
    const h = new Date().getHours();
    return h >= 8 && h < 17 ? ['#8fd0f5', '#c9ebfb', '#8aa3b8'] : h >= 6 && h < 8 || h >= 17 && h < 20 ? ['#e88f6c', '#f7c98b', '#6d5a78'] : ['#18204a', '#2a3468', '#0f1430'];
  }
  function paintBack(fl) {
    const { W, D } = fl; const ox = D * TW + 4, oy = WALL + 8;
    const c = mk((W + D) * TW + 8, (W + D) * TH + oy + SLAB + 4), g = c.getContext('2d'); g.translate(ox, oy);
    // Slab
    poly(g, [P(0, D), P(W, D), P(W, D, -SLAB), P(0, D, -SLAB)], '#7a8296'); poly(g, [P(W, D), P(W, 0), P(W, 0, -SLAB), P(W, D, -SLAB)], '#565d70');
    // Carpet tiles
    for (let y = 0; y < D; y++) for (let x = 0; x < W; x++) {
      const cor = x < MARGIN || y < MARGIN; const base = cor ? ((x + y) & 1 ? '#d9d2c0' : '#cfc7b3') : ((x + y) & 1 ? '#8f9db3' : '#8997ae');
      poly(g, [P(x, y), P(x + 1, y), P(x + 1, y + 1), P(x, y + 1)], base);
      if (!cor) for (let i = 0; i < 3; i++) { const h = hash(`${x},${y},${i}`); const [px, py] = P(x + 0.15 + (h % 70) / 100, y + 0.15 + ((h >>> 8) % 70) / 100); g.fillStyle = h & 1024 ? '#9babc2' : '#7f8da4'; g.fillRect(Math.round(px), Math.round(py), 2, 1); }
    }
    for (const it of fl.islands.values()) { // one rug per session
      const h = it.rows * 3, r = (i, col) => poly(g, [P(it.x - 0.2 + i, it.y - 0.2 + i), P(it.x + ISL_W + 0.2 - i, it.y - 0.2 + i), P(it.x + ISL_W + 0.2 - i, it.y + h - 0.1 - i), P(it.x - 0.2 + i, it.y + h - 0.1 - i)], col);
      r(0, shade(it.rug, 0.8)); r(0.12, shade(it.rug, 1.25)); r(0.22, it.rug);
    }
    // Walls
    const [s1, s2, s3] = sky();
    onX(g, 0, D, 0, WALL, '#efe6d2'); onX(g, 0, D, 0, 11, '#5fa3a3'); onX(g, 0, D, 11, 13, '#3f7f82');
    onY(g, 0, W, 0, WALL, '#ddd2ba'); onY(g, 0, W, 0, 11, '#4f8f91'); onY(g, 0, W, 11, 13, '#356d70');
    for (let y = 0.6; y + 2.2 < D; y += 2.9) { // windows
      onX(g, y, y + 2.2, 18, 42, '#ffffff'); onX(g, y + 0.12, y + 2.08, 20, 40, s1); onX(g, y + 0.12, y + 2.08, 20, 29, s2);
      for (let i = 0; i < 4; i++) onX(g, y + 0.15 + i * 0.48, y + 0.55 + i * 0.48, 20, 23 + hash(fl.key + y + i) % 9, s3);
      onX(g, y + 1.04, y + 1.16, 20, 40, '#ffffff');
    }
    poly(g, [P(-0.25, -0.25, WALL), P(0, 0, WALL), P(0, D, WALL), P(-0.25, D, WALL)], '#fbf6ea'); poly(g, [P(-0.25, -0.25, WALL), P(W, -0.25, WALL), P(W, 0, WALL), P(0, 0, WALL)], '#fbf6ea');
    // Elevator frame, pictures
    onY(g, LIFT - 0.2, LIFT + 2.2, 0, 41, '#6b7284'); onY(g, LIFT - 0.1, LIFT + 2.1, 0, 39, '#a7aebd');
    onY(g, LIFT + 2.45, LIFT + 2.7, 16, 23, '#6b7284');
    if (W > 14) { onY(g, W - 1.9, W - 0.9, 22, 40, '#8a5638'); onY(g, W - 1.8, W - 1, 24, 38, '#f2c94c'); onY(g, W - 1.6, W - 1.2, 27, 34, '#c4694a'); }
    fl.back = { c, ox, oy, hour: new Date().getHours() };
  }
  function paintLift(g, fl) {
    const a = LIFT, H = 36;
    onY(g, a, a + 2, 0, H, '#7f6a55'); // cabin: back wall, side wall, floor
    poly(g, [P(a, 0, H), P(a + 1, 0, H), P(a + 1, 0, 16), P(a, 0, 0)], '#64523f');
    poly(g, [P(a, 0, 0), P(a + 1, 0, 16), P(a + 2, 0, 16), P(a + 2, 0, 0)], '#a34a45');
    onY(g, a + 1.05, a + 2, 24, 25, '#d6c08a');
    return () => { // doors are drawn after the people in the cabin
      const w = 1 - fl.door;
      if (w > 0.02) {
        onY(g, a, a + w, 0, H, '#c9cfdb'); onY(g, a, a + w * 0.25, 0, H, '#e3e7ef'); onY(g, a + 2 - w, a + 2, 0, H, '#c0c7d4'); onY(g, a + 2 - w, a + 2 - w * 0.75, 0, H, '#dde2eb');
        onY(g, a + w - 0.06, a + w, 0, H, '#858d9e'); onY(g, a + 2 - w, a + 2 - w + 0.06, 0, H, '#858d9e');
      }
      onY(g, a + 0.85, a + 1.15, 37, 39, fl.door > 0.05 ? '#5fe08a' : '#8c3a3a');
    };
  }

  // ---------------------------------------------------------- Scene
  let el, cv, ctx, tip, liftEl, low, lg, cur = null, slide = null, cam = null, hits = [], hover = null, raf = 0, lastT = 0, drag = null, says = [];
  function drawActor(g, fl, ac, t) {
    const [sx, sy] = P(ac.x, ac.y); const f = Math.floor((t + ac.off) / 160);
    if (ac.dim) g.globalAlpha = 0.3;
    const seated = ac.arrived && ac.goal === 'seat' && !ac.leaving; let head = 32;
    if (seated) {
      const p = napping(ac) ? 'sleep' : ac.rest?.what === 'stretch' ? 'stretch' : ac.pose; const s = person(ac.look, 'sit' + p, p === 'type' ? f & 1 : p === 'sleep' ? Math.floor(f / 6) & 1 : p === 'stretch' ? Math.floor(f / 3) & 1 : 0, 'n');
      put(g, s, sx, sy); if (p === 'sleep') head = 26;
    } else {
      g.fillStyle = 'rgba(30,25,45,.28)'; g.fillRect(Math.round(sx) - 6, Math.round(sy) - 2, 13, 4); g.fillRect(Math.round(sx) - 4, Math.round(sy) - 3, 9, 6);
      let pose = 'stand', fr = 0, dir = ac.dir;
      if (!ac.arrived) { pose = ac.paper ? 'carry' : 'walk'; fr = Math.floor(ac.walk * 8) & 3; }
      else if (ac.paper) pose = 'carry';
      else if (ac.goal === 'aisle') { pose = 'hand'; fr = Math.floor(f / 2) & 1; }
      else if (ac.goal === 'coffee') { pose = 'mug'; const c = chat(fl, ac, t); if (mate(fl, ac)) dir = ac.spot % 2 ? 'n' : 's'; fr = !c?.speaks && f % 28 < 5 ? 1 : 0; }
      else if (ac.goal === 'water') { pose = 'mug'; fr = f % 14 < 5 ? 1 : 0; }
      put(g, person(ac.look, pose, fr, dir), sx, sy - (chat(fl, ac, t)?.speaks && f % 6 === 0 ? 1 : 0));
    }
    g.globalAlpha = 1;
    if (ac.state === 'here' && ac.y > 0) hits.push({ key: ac.key, name: ac.name, dim: ac.dim, seated, x: sx, y: sy, h: head, d: ac.x + ac.y });
    return head;
  }
  function zzz(g, sx, sy, t) {
    const x = Math.round(sx + 12), y = Math.round(sy); g.fillStyle = '#ffffff';
    for (let i = 0; i < 3; i++) { const q = ((t / 1800 + i / 3) % 1), s = 2 + Math.round(q * 3), zx = x + Math.round(q * 8), zy = y - Math.round(q * 16); g.globalAlpha = 1 - q * 0.8; g.fillRect(zx, zy, s, 1); g.fillRect(zx, zy + s - 1, s, 1); for (let k = 1; k < s - 1; k++) g.fillRect(zx + s - 1 - k, zy + k, 1, 1); }
    g.globalAlpha = 1;
  }
  function drawMark(g, fl, ac, head, t) { // bubbles above everything else
    const [sx, sy0] = P(ac.x, ac.y); const sy = sy0 - head; const f = Math.floor((t + ac.off) / 300); const act = ac.act;
    if (ac.dim) return;
    if (t < ac.errUntil) return put(g, bubble('err', 0), sx, sy);
    const c = chat(fl, ac, t); if (c) { if (c.speaks) { if (c.text) says.push({ x: sx, y: sy, text: c.text }); else put(g, bubble('talk', c.topic), sx, sy); } return; }
    if (napping(ac)) zzz(g, sx, sy, t + ac.off * 3);
    if (act?.k === 'think' && ac.arrived && ac.goal === 'coffee' && !mate(fl, ac)) return put(g, bubble('think', f % 4), sx - 2, sy); // still on it
    const bar = (y) => { const q = Math.max(0, Math.min(1, (nowSrv() - act.since) / act.total)), x = Math.round(sx) - 9; g.fillStyle = '#262230'; g.fillRect(x, y, 20, 4); g.fillStyle = '#a99bf0'; g.fillRect(x + 1, y + 1, Math.round(18 * q), 2); };
    if (act?.total && ac.rest && ac.goal !== 'seat' && ac.goal !== 'rack') return bar(Math.round(sy) - 5); // on a break: the time left goes along
    if (!act || (!ac.arrived && act.k !== 'wait') || (ac.rest && ac.goal !== 'seat' && ac.goal !== 'rack')) return;
    if (act.k === 'wait') put(g, bubble('wait', 0), sx, sy - Math.abs(Math.sin(t / 180)) * 5 - 2);
    else if (act.k === 'think' && ac.pose === 'think') put(g, bubble('think', f % 4), sx - 2, sy);
    else if (napping(ac)) { /* dreams */ }
    else if (act.k === 'sub') put(g, bubble('sub', 0), sx, sy);
    else if (act.k === 'bg') put(g, bubble('bg', f & 1), sx, sy);
    else if (act.k === 'sleep' && ac.rest?.what !== 'stretch') zzz(g, sx, sy, t);
    if (act.total) bar(Math.round(sy) - (act.k === 'bg' ? 22 : 1));
  }
  // Two people with a coffee talk in turns, with a pause to drink now and then
  function chat(fl, ac, t) {
    if (ac.goal !== 'coffee' || !ac.arrived || ac.leaving) return null;
    const m = mate(fl, ac); if (!m) return null;
    const from = Math.max(ac.arrivedAt || 0, m.arrivedAt || 0) + 700, u = (t - from) / 1000; if (u < 0 || u % 16 > 11.4) return null;
    const round = Math.floor(u / 16), h = hash(ac.spot >> 1) + round * 7 + Math.floor(from / 1000), pair = ac.spot >> 1, id = from + ':' + round;
    if (fl.talks[pair]?.id !== id) fl.talks[pair] = { id, lines: round % 4 === 3 ? null : gossip(fl, ac, m) }; // now and then something else than gossip
    const { lines } = fl.talks[pair]; const turn = Math.floor((u % 16) / (lines ? 2.86 : 1.9)), speaks = (turn + h) % 2 === (ac.spot & 1);
    return lines ? { speaks, text: lines[turn] } : { speaks, topic: hash('t' + h + turn) % 6 };
  }
  // Two people at the machine talk about a third one: line, answer, line, answer. The numbers are real, the rest is slander.
  function gossip(fl, me, other) {
    const about = (f) => [...f.actors.values()].filter((x) => x !== me && x !== other && x.state === 'here' && !x.leaving && x.goal !== 'coffee' && S.agents.has(x.key));
    let on = fl, l = about(fl); if (!l.length) for (const f of floors.values()) if (f !== fl && about(f).length) { on = f; l = about(f); break; }
    if (!l.length) return null; // nobody else in the house
    if (l.length > 1) l = l.filter((x) => x.key !== fl.victim);
    const x = l[Math.floor(Math.random() * l.length)]; fl.victim = x.key;
    const take = (list) => list.splice(Math.floor(Math.random() * list.length), 1)[0];
    const facts = dirt(x, S.agents.get(x.key), me), slander = SLANDER.map((p) => p.map((q) => q.replace('%', x.name)));
    const [a, b] = take(facts.length ? facts : slander), [c, d] = take(facts.length && Math.random() < 0.5 ? facts : slander);
    return [on === fl ? a : a.replace(x.name, `${x.name} on floor ${on.num}`), b, c, d];
  }
  const SLANDER = [['Have you seen %’s code?', 'I had to look away'], ['% never refills the coffee', 'Never. Not once.'], ['% doesn’t read the docs', 'It shows'], ['% said “quick fix” again', 'So, until Friday then'],
    ['% force-pushes, I heard', 'To main?!'], ['% leaves a TODO and walks off', 'There are hundreds of them'], ['% names variables “data2”', 'I’ve seen “final_final”'], ['% agrees with everyone', '“You’re absolutely right!”'],
    ['% skips the failing tests', 'Green is green, right?'], ['% said it’s “production-ready”', 'Oh no'], ['% took the last cookie', 'I knew it!'], ['Don’t tell %, but …', 'My lips are sealed']];
  function dirt(x, a, me) {
    const n = x.name, k = x.act?.k, t = x.act ? nowSrv() - x.act.since : 0, out = []; const add = (c, ...p) => { if (c) out.push(p); };
    add(a.errors > 0, `${n} already made ${a.errors} error${a.errors > 1 ? 's' : ''}`, 'And blames the tests');
    add(!a.errors && a.tools >= 20, `${n}: ${a.tools} tool calls, no errors`, 'Show-off');
    add(a.cost >= 1, `${n} has burned ${fmtCost(a.cost)}`, 'On what, exactly?');
    add(a.tokOut >= 20000, `${n} wrote ${fmtTok(a.tokOut)} tokens`, 'Never gets to the point');
    add(x.kind !== me.kind, `${n} is one of those ${agentName(x.kind)} folks`, 'That explains a lot');
    add(k === 'wait', `${n} is asking the human again`, 'Can’t decide anything alone');
    add(k === 'sleep', `${n} calls “sleep” a strategy`, 'I want that job');
    add(napping(x), `${n} is asleep at the desk`, 'We saw nothing');
    add(k === 'sub', `${n} lets the subagents do it all`, 'Management material');
    add(k === 'think' && t > 60000, `${n} has been thinking for ${fmtDur(t)}`, 'Must hurt by now');
    add(k === 'tool' && t > 60000, `${n}: “${x.act?.label}” for ${fmtDur(t)}`, 'Has anyone tried Ctrl+C?');
    add(k === 'tool' && x.scr === 'web', `${n} is “researching” on the web`, 'Cat videos, surely');
    add(k === 'tool' && x.scr === 'code', `${n} is changing files again`, 'Quick, make a backup');
    return out;
  }
  // Water cooler: a burst of bubbles every few seconds, and whenever someone fills a cup
  function drawCooler(g, fl, t) {
    const [x, y] = P(0.5, 6.6).map(Math.round); const who = fl.actors.get(fl.spots.get('water0')); const c = t % 9000;
    const on = c < 2200 || (who?.goal === 'water' && who.arrived); const shake = c < 500 ? (Math.floor(t / 70) & 1) : 0;
    put(g, cooler(), x + shake, y); if (!on) return;
    for (let i = 0; i < 5; i++) { const q = (t / 800 + i / 5) % 1; g.fillStyle = i % 2 ? '#ffffff' : '#d8f1ff'; g.fillRect(x + shake + [-4, 1, -2, 3, 0][i], y - 14 - Math.round(q * 11), i % 2 ? 2 : 1, i % 2 ? 2 : 1); }
    for (let i = 0; i < 2; i++) { const q = (t / 1100 + i / 2) % 1, s = 2 + Math.round(q * 2), bx = x - 5 + i * 7 + Math.round(Math.sin(q * 5 + i) * 2), by = y - 32 - Math.round(q * 13); g.globalAlpha = 1 - q; g.fillStyle = '#5fb4e8'; g.fillRect(bx, by - 1, s, s + 2); g.fillRect(bx - 1, by, s + 2, s); g.fillStyle = '#e6f7ff'; g.fillRect(bx, by, s - 1, s - 1); g.globalAlpha = 1; }
  }
  function drawSteam(g, fl, t) { // the coffee machine is running
    const n = [...fl.actors.values()].filter((a) => a.goal === 'coffee' && a.arrived && !a.leaving).length; if (!n) return;
    const [x, y] = P(0.35, 3.5, 29).map(Math.round);
    for (let i = 0; i < 3; i++) { const q = (t / 1900 + i / 3) % 1; g.globalAlpha = 0.75 * (1 - q); g.fillStyle = '#ffffff'; const s = 2 + Math.round(q * 2); g.fillRect(x + Math.round(Math.sin(q * 6 + i) * 3), y - Math.round(q * 15), s, s); }
    g.globalAlpha = 1;
  }
  const BOARD = { x: 18, z: 45, w: 54, h: 30 }; // on the wall y = 0, left of the elevator
  const PIN = [['#ffd84d', '#ffc93c', '#ffe27a'], ['#8edb9b', '#7bcf8a', '#a5e6b0']]; const PINS = 15;
  const pinPos = (col, i) => [3 + col * 26 + (i % 5) * 5 - (col ? 1 : 0), 12 + Math.floor(i / 5) * 6];
  function drawBoard(g, fl, t) {
    const [doing, done] = fl.pins; const moving = [0, 1].map((c) => t - fl.pinAt[c] < 900 && fl.pins[c] > 0 && !calm.matches);
    const X = BOARD.x, Y = -BOARD.z; const at = (h) => (u, v, w, hh, c) => { h.fillStyle = c; for (let i = 0; i < w; i++) h.fillRect(u + i, v + ((X + u + i) >> 1), 1, hh); };
    const s = sprite(`kan:${Math.min(99, doing)}:${Math.min(99, done)}:${moving}`, BOARD.w + 2, 70, 0, 0, (h) => {
      const px = at(h); px(0, 0, BOARD.w, BOARD.h, '#6b4a35'); px(1, 1, BOARD.w - 2, BOARD.h - 2, '#f4f1e8'); px(1, 1, 26, 8, '#f0b429'); px(28, 1, 25, 8, '#57b36a'); px(27, 1, 1, BOARD.h - 2, '#c9c2b0');
      [doing, done].forEach((n, c) => {
        const txt = String(Math.min(99, n)), left = (c ? 40 : 14) - txt.length * 2;
        [...txt].forEach((ch, k) => GLYPH[ch].forEach((row, r) => { for (let b = 0; b < 3; b++) if (row & (4 >> b)) { h.fillStyle = '#2b2230'; h.fillRect(left + k * 4 + b, 2 + r + ((X + left + txt.length * 2) >> 1), 1, 1); } })); // upright: slanted digits this small are unreadable
        const show = Math.min(PINS, n); for (let i = 0; i < show - (moving[c] ? 1 : 0); i++) { const [u, v] = pinPos(c, i); px(u, v, 4, 4, PIN[c][i % 3]); px(u, v + 3, 4, 1, shade(PIN[c][i % 3], 0.82)); }
      });
    });
    g.drawImage(s.c, X, Y);
    g.save(); g.translate(X, Y); const px = at(g);
    [doing, done].forEach((n, c) => { // the newest note flies to its place: from the column on the left, or from above
      if (!moving[c]) return; const q = 1 - Math.pow(1 - (t - fl.pinAt[c]) / 900, 3), i = Math.min(PINS, n) - 1, [u, v] = pinPos(c, i), [fu, fv] = c ? pinPos(0, Math.min(PINS - 1, doing)) : [u, v - 16];
      const nu = Math.round(fu + (u - fu) * q), nv = Math.round(fv + (v - fv) * q - Math.sin(q * Math.PI) * 5); px(nu - 1, nv - 1, 6, 6, '#2b2230'); px(nu, nv, 4, 4, q < 0.9 ? '#ffffff' : PIN[c][i % 3]);
    });
    g.restore();
  }
  function drawFloor(g, fl, t) {
    if (!fl.back || fl.back.hour !== new Date().getHours()) paintBack(fl);
    g.drawImage(fl.back.c, -fl.back.ox, -fl.back.oy); drawBoard(g, fl, t);
    hits = []; const acts = [...fl.actors.values()].filter((a) => a.state !== 'queue'); const heads = new Map();
    const doors = paintLift(g, fl); for (const a of acts) if (a.y < 0) drawActor(g, fl, a, t); doors();
    const items = fl.props.map((p) => [p.depth, () => { const [x, y] = P(p.x, p.y); put(g, p.s, x, y); }]);
    items.push([7.1, () => drawCooler(g, fl, t)], [3.95, () => drawSteam(g, fl, t)]);
    for (const it of fl.islands.values()) {
      const by = new Map(acts.filter((a) => a.sid === it.sid).map((a) => [a.seat, a]));
      for (const st of seatsOf(it)) {
        const boss = st.i < 0, ac = by.get(st.i), d = st.x + st.y;
        items.push([d + 1.25, () => {
          const [x, y] = P(st.x, st.y); put(g, desk(boss), x, y);
          const err = ac && t < ac.errUntil; const on = ac && !ac.leaving && (ac.arrived || ac.goal !== 'seat');
          const mode = !on ? 'off' : err ? 'err' : napping(ac) ? 'sleep' : ac.scr; const f = Math.floor((t + ac?.off || 0) / (mode === 'web' ? 900 : mode === 'sleep' ? 500 : 220)) % 24;
          const [mx, my] = P(st.x + 0.28, st.y + 0.28, 28); g.drawImage(screen(mode, f).c, Math.round(mx) + 1, Math.round(my) + 1);
          if (err) for (let i = 0; i < 4; i++) { const q = (t / 1400 + i / 4) % 1; g.fillStyle = `rgba(70,66,80,${0.8 - q * 0.7})`; const s = 3 + Math.round(q * 4); g.fillRect(Math.round(mx + 9 + Math.sin(i * 2 + q * 4) * 3), Math.round(my - q * 20), s, s); }
          if (boss && it.done) { const [px, py] = P(st.x + 0.18, st.y + 0.62, 12); for (let i = 0; i < Math.min(10, it.done); i++) poly(g, [[px - 5, py - i], [px, py - 3 - i], [px + 6, py - i], [px, py + 3 - i]], i % 2 ? '#ffffff' : '#c9ced8'); }
        }]);
        items.push([d + 2.15, () => { const [x, y] = P(st.x + 0.85, st.y + 1.35); put(g, chairSeat(), x, y); }]);
        items.push([d + 2.25, () => { const [x, y] = P(st.x + 0.85, st.y + 1.35); put(g, chairBack(boss), x, y); }]);
      }
    }
    for (const a of acts) if (a.y >= 0) items.push([a.x + a.y, () => heads.set(a, drawActor(g, fl, a, t))]);
    items.sort((a, b) => a[0] - b[0]); for (const it of items) it[1]();
    for (let i = 0; i < RACKS; i++) { // blinking lights
      const [x, y] = P(RACK + i + 0.05, 0.78, 37); const busy = [...fl.spots.keys()].some((k) => k.startsWith('rack'));
      for (let r = 0; r < 6; r++) { const on = hash(`${i}${r}${Math.floor(t / (busy ? 140 : 700) + r * 0.37)}`) & 1; g.fillStyle = on ? '#5fe08a' : '#2f5a40'; g.fillRect(Math.round(x) + 3, Math.round(y) + 5 + r * 5, 1, 1); g.fillStyle = on ? '#4a5266' : '#ffb84d'; g.fillRect(Math.round(x) + 5, Math.round(y) + 6 + r * 5, 1, 1); }
    }
    says = []; for (const [a, h] of heads) drawMark(g, fl, a, h, t);
  }

  function bounds(fl) { return { x0: -fl.D * TW - 4, y0: -WALL - 8, w: (fl.W + fl.D) * TW + 8, h: (fl.W + fl.D) * TH + WALL + SLAB + 12 }; }
  function view(fl) { // scale and offset in device pixels; follows the size of the floor until the user zooms or drags
    const b = bounds(fl);
    const fit = Math.max(1, Math.floor(Math.min(cv.width / b.w, cv.height / b.h) * 1.07)); // rather cut a few empty pixels than halve the size
    const s = cam?.s || fit;
    return { s, fit, x: Math.round(cam ? cam.x : (cv.width - b.w * s) / 2 - b.x0 * s), y: Math.round(cam ? cam.y : (cv.height - b.h * s) / 2 - b.y0 * s) };
  }
  function frame(t) {
    raf = requestAnimationFrame(frame);
    const due = calm.matches ? 500 : FRAME_MS; if (t - lastT < due - 4) return;
    const dt = lastT ? (t - lastT) / 1000 : 0; lastT = t; tick(dt, t);
    const dpr = window.devicePixelRatio || 1, cw = Math.round(el.clientWidth * dpr), ch = Math.round(el.clientHeight * dpr);
    if (!cw || !ch) return;
    if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, cw, ch);
    const fl = floors.get(cur); if (!fl?.block) { hits = []; return; }
    const v = view(fl); const lw = Math.ceil(cw / v.s) + 2, lh = Math.ceil(ch / v.s) + 2;
    if (!low || low.width !== lw || low.height !== lh) { low = mk(lw, lh); lg = low.getContext('2d'); }
    const cx = Math.floor(v.x / v.s), cy = Math.floor(v.y / v.s), rx = v.x - cx * v.s, ry = v.y - cy * v.s;
    lg.setTransform(1, 0, 0, 1, 0, 0); lg.clearRect(0, 0, lw, lh); lg.setTransform(1, 0, 0, 1, cx + 1, cy + 1);
    drawFloor(lg, fl, t);
    let sy = 0;
    if (slide) { const q = (t - slide.t0) / 380; if (q >= 1 || calm.matches) slide = null; else sy = Math.round(slide.dir * ch * Math.pow(1 - Math.max(0, q), 3)); }
    ctx.imageSmoothingEnabled = false; ctx.drawImage(low, rx - v.s, ry - v.s + sy, lw * v.s, lh * v.s);
    drawLabels(fl, v, dpr, sy);
    if (hover) updateTip(v, dpr);
  }
  function drawLabels(fl, v, dpr, dy) { // session names, in screen resolution so they stay readable
    ctx.textBaseline = 'middle';
    if (v.s / dpr >= 1.5) { // smaller than that the names would cover the people: then only the tooltip has them
      ctx.font = `600 ${10 * dpr}px system-ui, sans-serif`; const h = 13 * dpr; // seated: on the chair, below it is the monitor of the next row
      for (const p of hits) {
        const w = ctx.measureText(p.name).width + 8 * dpr, x = v.x + p.x * v.s - w / 2, y = v.y + (p.y + (p.seated ? -4 : 4)) * v.s + dy; ctx.globalAlpha = p.dim ? 0.3 : 1;
        ctx.fillStyle = 'rgba(24,22,34,.66)'; ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); ctx.fillStyle = '#f2f3f6'; ctx.fillText(p.name, Math.round(x + 4 * dpr), Math.round(y + h / 2 + 0.5 * dpr));
      }
      ctx.globalAlpha = 1;
    }
    const css = getComputedStyle(document.documentElement); const col = { busy: css.getPropertyValue('--ok'), wait: css.getPropertyValue('--warn') };
    ctx.font = `600 ${11.5 * dpr}px system-ui, sans-serif`;
    for (const it of fl.islands.values()) {
      const [px, py] = P(it.x + ISL_W + 0.4, it.y + 1.2); // right edge of the rug
      const text = it.label.length > 34 ? it.label.slice(0, 33) + '…' : it.label; const w = ctx.measureText(text).width + 27 * dpr, h = 20 * dpr;
      const x = Math.min(cv.width - w - 4, v.x + px * v.s), y = v.y + py * v.s - h / 2 + dy;
      ctx.fillStyle = 'rgba(24,22,34,.86)'; ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), h);
      ctx.fillStyle = col[it.st] || '#8b93a3'; ctx.fillRect(Math.round(x + 7 * dpr), Math.round(y + 7 * dpr), 6 * dpr, 6 * dpr);
      ctx.fillStyle = '#f2f3f6'; ctx.fillText(text, Math.round(x + 19 * dpr), Math.round(y + h / 2 + 0.5 * dpr));
    }
    ctx.font = `600 ${12 * dpr}px system-ui, sans-serif`;
    for (const q of says) { // what is said at the coffee machine: a speech bubble like the small ones, with readable text
      const u = Math.max(1, Math.round(v.s / 2)), w = Math.round(ctx.measureText(q.text).width + 18 * dpr), h = Math.round(22 * dpr), tx = Math.round(v.x + q.x * v.s), ty = Math.round(v.y + (q.y - 2) * v.s + dy);
      const x = Math.max(4, Math.min(cv.width - w - 4, tx - Math.round(w / 2))), y = ty - h - 4 * u; const r = (c, i) => { ctx.fillStyle = c; ctx.fillRect(x + i, y - u + i, w - 2 * i, h + 2 * u - 2 * i); ctx.fillRect(x - u + i, y + i, w + 2 * u - 2 * i, h - 2 * i); };
      r('#262230', 0); ctx.fillRect(tx - 3 * u, y + h, 6 * u, 2 * u); ctx.fillRect(tx - 2 * u, y + h + 2 * u, 4 * u, 2 * u);
      r('#ffffff', u); ctx.fillRect(tx - 2 * u, y + h - u, 4 * u, 3 * u); ctx.fillRect(tx - u, y + h + 2 * u, 2 * u, u);
      ctx.fillStyle = '#262230'; ctx.fillText(q.text, x + 9 * dpr, Math.round(y + h / 2 + 0.5 * dpr));
    }
  }

  // ---------------------------------------------------------- Elevator panel, tooltip, input
  function renderLift() {
    if (!liftEl) return;
    const list = [...floors.values()].sort((a, b) => b.num - a.num);
    if (!floors.has(cur)) { // chosen project, else whoever needs you, else where work is going on
      const want = floors.get(S.proj) || list.find((f) => f.dot === 'wait') || list.find((f) => f.dot === 'busy') || list[0]; cur = want ? want.key : null; cam = null; hover = null;
    }
    const html = list.map((f) => { const n = [...f.actors.values()].filter((a) => !a.leaving).length;
      return `<button data-k="${esc(f.key)}" class="${f.key === cur ? 'sel' : ''}" aria-pressed="${f.key === cur}" title="${esc(f.key)}"><b>${f.num}</b><span class="nm">${esc(f.name)}</span><span class="sd ${f.dot}"></span><span class="n" title="Agents in the office">${n}</span></button>`; }).join('');
    if (liftEl._h !== html) { const had = liftEl.contains(document.activeElement); liftEl.innerHTML = liftEl._h = html; if (had) liftEl.querySelector('.sel')?.focus(); }
    el.classList.toggle('nobody', !list.length);
  }
  function go(key) {
    if (!floors.has(key) || key === cur) return;
    slide = { t0: performance.now(), dir: floors.get(key).num > (floors.get(cur)?.num || 0) ? -1 : 1 };
    cur = key; cam = null; hover = null; tip.hidden = true; S.proj = key; store.set('proj', key); renderLift();
  }
  function pick(ev) {
    const fl = floors.get(cur); if (!fl?.block) return null;
    const dpr = window.devicePixelRatio || 1, r = cv.getBoundingClientRect(), v = view(fl);
    const x = ((ev.clientX - r.left) * dpr - v.x) / v.s, y = ((ev.clientY - r.top) * dpr - v.y) / v.s;
    const z = x / 2 - y, onBoard = x >= BOARD.x && x < BOARD.x + BOARD.w && z <= BOARD.z && z > BOARD.z - BOARD.h;
    return hits.filter((h) => Math.abs(x - h.x) <= 9 && y <= h.y + 3 && y >= h.y - h.h - 3).sort((a, b) => b.d - a.d)[0]?.key || (onBoard ? KANBAN : null);
  }
  const KANBAN = '@kanban';
  function boardTip(fl) {
    const part = (name, l) => `<div class="oa"><b>${name}: ${l.length}</b></div>${l.slice(0, 5).map((x) => `<div class="ol">${esc(x.slice(0, 90))}</div>`).join('')}${l.length > 5 ? `<div class="oh">… and ${l.length - 5} more</div>` : ''}`;
    return `<div class="ot"><b>Subagents of ${esc(fl.name)}</b></div>` + part('In progress', fl.tasks?.doing || []) + part('Done', fl.tasks?.done || []);
  }
  function updateTip(v, dpr) {
    if (hover === KANBAN) return showTip(boardTip(floors.get(cur)), { x: BOARD.x + BOARD.w / 2, y: 0, h: BOARD.z - 14 }, v, dpr);
    const a = S.agents.get(hover), h = hits.find((x) => x.key === hover); if (!a || !h) { hover = null; tip.hidden = true; return; }
    const act = agentActivity(a); const s = S.sessions.get(a.sessionId);
    const line = act ? act.label + (act.more ? ` +${act.more}` : '') + ' · ' + fmtDur(nowSrv() - act.since) + (act.total ? ' / ' + fmtDur(act.total) : '') : agentDone(a) ? 'finished' : s ? sessStatus(s).label : '';
    const ac = floors.get(cur)?.actors.get(hover); const pause = ac?.rest && !ac.leaving ? { nap: 'taking a nap', coffee: 'having a coffee', water: 'getting some water', stretch: 'stretching', rack: 'looking after the servers' }[ac.rest.what] : null;
    showTip(`<div class="ot">${badgeHtml(agentKindOfAgent(a))}<b>${esc(nameOf(a.key, a.isMain))}</b></div><div>${esc(agentTitle(a).slice(0, 120))}</div><div class="oa">${esc([line, pause].filter(Boolean).join(' · '))}</div>${act?.detail ? `<div class="od">${esc(act.detail.slice(0, 160))}</div>` : ''}<div class="oh">Click for the full feed</div>`, h, v, dpr);
  }
  function showTip(html, h, v, dpr) {
    if (tip._h !== html) tip.innerHTML = tip._h = html;
    tip.hidden = false;
    const x = (v.x + h.x * v.s) / dpr, y = (v.y + (h.y - h.h) * v.s) / dpr, w = tip.offsetWidth, hh = tip.offsetHeight;
    tip.style.left = Math.max(6, Math.min(el.clientWidth - w - 6, x - w / 2)) + 'px'; tip.style.top = (y - hh - 10 < 4 ? y + h.h * v.s / dpr + 14 : y - hh - 10) + 'px';
  }
  function init() {
    el = $('office'); cv = el.querySelector('canvas'); ctx = cv.getContext('2d'); tip = el.querySelector('.otip'); liftEl = el.querySelector('.lift');
    liftEl.addEventListener('click', (ev) => { const b = ev.target.closest('button'); if (b) go(b.dataset.k); });
    cv.addEventListener('pointerdown', (ev) => { if (ev.button) return; const fl = floors.get(cur); if (!fl) return; drag = { x: ev.clientX, y: ev.clientY, v: view(fl), moved: false }; cv.setPointerCapture(ev.pointerId); });
    cv.addEventListener('pointermove', (ev) => {
      if (drag) {
        const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y, dpr = window.devicePixelRatio || 1; if (!drag.moved && Math.hypot(dx, dy) < 5) return;
        drag.moved = true; hover = null; tip.hidden = true; cam = { s: drag.v.s, x: drag.v.x + dx * dpr, y: drag.v.y + dy * dpr }; cv.style.cursor = 'grabbing'; return;
      }
      const k = pick(ev); if (k !== hover) { hover = k; if (!k) tip.hidden = true; } cv.style.cursor = k === KANBAN ? 'help' : k ? 'pointer' : 'grab';
    });
    cv.addEventListener('pointerup', (ev) => { const d = drag; drag = null; if (d && !d.moved) { const k = pick(ev); if (k && k !== KANBAN) openDetail(k); } });
    cv.addEventListener('pointercancel', () => { drag = null; });
    cv.addEventListener('pointerleave', () => { hover = null; tip.hidden = true; });
    cv.addEventListener('dblclick', () => { cam = null; });
    let acc = 0;
    cv.addEventListener('wheel', (ev) => {
      ev.preventDefault(); const fl = floors.get(cur); if (!fl) return;
      acc += ev.deltaMode ? ev.deltaY * 30 : ev.deltaY; if (Math.abs(acc) < 50) return; const up = acc < 0; acc = 0;
      const v = view(fl), s = Math.max(1, Math.min(v.fit + 6, v.s + (up ? 1 : -1))); if (s === v.s) return;
      const dpr = window.devicePixelRatio || 1, r = cv.getBoundingClientRect(), mx = (ev.clientX - r.left) * dpr, my = (ev.clientY - r.top) * dpr;
      cam = { s, x: mx - (mx - v.x) / v.s * s, y: my - (my - v.y) / v.s * s };
    }, { passive: false });
    document.addEventListener('keydown', (ev) => {
      if (!raf || (ev.key !== 'PageUp' && ev.key !== 'PageDown') || $('dlg').open) return;
      const l = [...floors.values()].sort((a, b) => a.num - b.num), i = l.findIndex((f) => f.key === cur) + (ev.key === 'PageUp' ? 1 : -1); if (l[i]) { ev.preventDefault(); go(l[i].key); }
    });
  }
  return {
    sync() { if (!el) init(); if (S.proj !== '*' && S.proj !== cur && floors.has(S.proj)) { cur = S.proj; cam = null; } sync(); if (!raf) { lastT = 0; raf = requestAnimationFrame(frame); } },
    // Left the view: forget the people, so nobody walks in from a stale state later
    stop() { if (raf) cancelAnimationFrame(raf); raf = 0; floors.clear(); floorSeq = 0; started = false; cur = null; cam = null; hover = null; if (tip) tip.hidden = true; },
    floors, nameOf, gossip, // for tests and debugging
  };
})();

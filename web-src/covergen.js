/* Living Ideas Cover Engine (offline; Canvas 2D + SVG only; no model, no network).
   Architecture (each layer replaceable):
     1. analyze(meta)      -> topic scores, keywords, suggested (style, motif, palette)     [LEXICON: plain local mapping, not "AI"]
     2. plan(meta, cfg)    -> full config (style, variant, palette, motif, decor, texture, typography), seeded and reproducible
     3. buildScene(cfg)    -> a "scene": list of vector ops (paths, gradients, clips, text) in a fixed 600x900 design space
     4. toCanvas / toSVG   -> two renderers of the SAME scene (PNG export + library thumbnail / SVG export)
   Styles = 12 art directions x 3 composition variants. Motifs = 13 illustration generators shared by the styles. */
(function () {
  'use strict';
  var W = 600, H = 900, AR = /[؀-ۿ]/;
  // ---------- helpers ----------
  function hash(s) { var h = 2166136261; s = String(s); for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function rngOf(seed) { var a = seed >>> 0; return function () { a = (a + 0x6D2B79F5) >>> 0; var t = a; t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function f1(n) { return Math.round(n * 10) / 10; }
  function hex(c) { var m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(c); return m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : [0, 0, 0]; }
  function lum(c) { var a = hex(c).map(function (v) { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }); return .2126 * a[0] + .7152 * a[1] + .0722 * a[2]; }
  function contrast(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05); }
  function mix(a, b, t) { var p = hex(a), q = hex(b); return '#' + [0, 1, 2].map(function (i) { return ('0' + Math.round(p[i] + (q[i] - p[i]) * t).toString(16)).slice(-2); }).join(''); }
  function readable(pref, bg) { if (contrast(pref, bg) >= 4.5) return pref; var l = '#fbf7ee', d = '#141414'; return contrast(l, bg) >= contrast(d, bg) ? l : d; }
  function pick(r, a) { return a[Math.floor(r() * a.length) % a.length]; }
  // path builders (absolute coordinates so SVG and Canvas share them)
  function circ(cx, cy, r) { return 'M' + f1(cx - r) + ' ' + f1(cy) + 'a' + f1(r) + ' ' + f1(r) + ' 0 1 0 ' + f1(2 * r) + ' 0a' + f1(r) + ' ' + f1(r) + ' 0 1 0 ' + f1(-2 * r) + ' 0Z'; }
  function rect(x, y, w, h) { return 'M' + f1(x) + ' ' + f1(y) + 'h' + f1(w) + 'v' + f1(h) + 'h' + f1(-w) + 'Z'; }
  function rrect(x, y, w, h, r) { r = Math.min(r, w / 2, h / 2); return 'M' + f1(x + r) + ' ' + f1(y) + 'h' + f1(w - 2 * r) + 'a' + r + ' ' + r + ' 0 0 1 ' + r + ' ' + r + 'v' + f1(h - 2 * r) + 'a' + r + ' ' + r + ' 0 0 1 ' + -r + ' ' + r + 'h' + f1(-(w - 2 * r)) + 'a' + r + ' ' + r + ' 0 0 1 ' + -r + ' ' + -r + 'v' + f1(-(h - 2 * r)) + 'a' + r + ' ' + r + ' 0 0 1 ' + r + ' ' + -r + 'Z'; }
  function poly(pts, close) { return pts.map(function (p, i) { return (i ? 'L' : 'M') + f1(p[0]) + ' ' + f1(p[1]); }).join('') + (close === false ? '' : 'Z'); }
  function ellP(cx, cy, rx, ry, rot, n) { var pts = [], c = Math.cos(rot || 0), s = Math.sin(rot || 0); n = n || 48; for (var i = 0; i < n; i++) { var a = i / n * 6.2832, x = Math.cos(a) * rx, y = Math.sin(a) * ry; pts.push([cx + x * c - y * s, cy + x * s + y * c]); } return poly(pts); }
  function ln(x1, y1, x2, y2) { return 'M' + f1(x1) + ' ' + f1(y1) + 'L' + f1(x2) + ' ' + f1(y2); }
  function arch(x, y, w, h) { var r = w / 2; return 'M' + f1(x) + ' ' + f1(y + h) + 'V' + f1(y + r) + 'a' + f1(r) + ' ' + f1(r) + ' 0 0 1 ' + f1(w) + ' 0V' + f1(y + h) + 'Z'; }
  function leafP(x, y, len, ang, wd) { var c = Math.cos(ang), s = Math.sin(ang); function P(u, v) { return f1(x + u * c - v * s) + ' ' + f1(y + u * s + v * c); } return 'M' + P(0, 0) + 'C' + P(len * .3, -wd) + ' ' + P(len * .8, -wd * .7) + ' ' + P(len, 0) + 'C' + P(len * .8, wd * .7) + ' ' + P(len * .3, wd) + ' ' + P(0, 0) + 'Z'; }
  function blob(cx, cy, r, r2, n, wob) { var pts = [], ph = r2() * 6.28, ph2 = r2() * 6.28; for (var i = 0; i < n; i++) { var a = i / n * 6.2832, k = 1 + wob * (Math.sin(a * 2 + ph) * .6 + Math.sin(a * 3 + ph2) * .4); pts.push([cx + Math.cos(a) * r * k, cy + Math.sin(a) * r * k]); } return poly(pts); }
  // ---------- palettes: bg, bg2, ink, a1, a2, a3, dark ----------
  var PAL = [
    { id: 'ivory', n: ['عاجي وتراكوتا', 'Ivory & terracotta'], bg: '#f6f0e4', bg2: '#eadfc8', ink: '#1f2430', a1: '#b5532f', a2: '#d9a441', a3: '#2f5d62' },
    { id: 'ink', n: ['حبر وذهب', 'Ink & gold'], bg: '#101a2c', bg2: '#1c2a47', ink: '#f2e8cf', a1: '#d4b46a', a2: '#8fa3c7', a3: '#b5532f', dark: 1 },
    { id: 'sage', n: ['مريمية', 'Sage'], bg: '#e6eddf', bg2: '#cfdcc4', ink: '#1f3024', a1: '#4f7a52', a2: '#a8bf8e', a3: '#c98a4b' },
    { id: 'rose', n: ['وردي رملي', 'Dusty rose'], bg: '#f8e6e2', bg2: '#efcfd0', ink: '#4a2634', a1: '#b94c6b', a2: '#e3a3a8', a3: '#7a5c8f' },
    { id: 'indigo', n: ['نيلي', 'Indigo'], bg: '#e7ecf6', bg2: '#cdd8ee', ink: '#14213d', a1: '#2f4ea0', a2: '#e0a83a', a3: '#d1583f' },
    { id: 'forest', n: ['غابة', 'Forest'], bg: '#17281f', bg2: '#23402f', ink: '#efe6cf', a1: '#c9a85a', a2: '#7fae8a', a3: '#d27a54', dark: 1 },
    { id: 'plum', n: ['برقوق', 'Plum'], bg: '#2a1a2c', bg2: '#4a2a4d', ink: '#f6e9ef', a1: '#e6a1b9', a2: '#e8c068', a3: '#8bb7d6', dark: 1 },
    { id: 'sand', n: ['رمل وبحر', 'Sand & sea'], bg: '#f3e8d2', bg2: '#e4d1ac', ink: '#23333a', a1: '#2e7f86', a2: '#d9893b', a3: '#a8483a' },
    { id: 'mono', n: ['أبيض وأسود', 'Black & white'], bg: '#f4f4f1', bg2: '#e3e3de', ink: '#111111', a1: '#111111', a2: '#8a8a85', a3: '#c9c9c3' },
    { id: 'pop', n: ['ألوان حيوية', 'Vivid'], bg: '#fff2d6', bg2: '#ffe0a8', ink: '#1b1b3a', a1: '#e8443a', a2: '#2a6fdb', a3: '#f4b400' },
    { id: 'night', n: ['ليل أزرق', 'Midnight'], bg: '#0d1b2a', bg2: '#1b3a57', ink: '#eaf2f8', a1: '#7cc4e4', a2: '#f2c14e', a3: '#e07a5f', dark: 1 },
    { id: 'matcha', n: ['ماتشا', 'Matcha'], bg: '#eef0e2', bg2: '#d9dfc2', ink: '#25301f', a1: '#b83b2e', a2: '#7d8f5a', a3: '#3c4a33' },
    { id: 'blush', n: ['خوخي', 'Peach'], bg: '#fff0e6', bg2: '#ffd9c2', ink: '#442b2b', a1: '#e0684b', a2: '#f0a58a', a3: '#7b9e89' },
    { id: 'slate', n: ['أردوازي', 'Slate'], bg: '#e8eaee', bg2: '#cfd4dd', ink: '#1c2330', a1: '#3b5b7c', a2: '#c9863a', a3: '#8a97a8' }
  ];
  // ---------- motifs: illustration generators inside a box ----------
  var MOTIFS = {};
  function M(id, n, f) { MOTIFS[id] = { id: id, n: n, f: f }; }
  M('geometry', ['أشكال هندسية', 'Geometry'], function (s, b, p, r, d) { var n = 3 + d * 2, cx = b.x + b.w / 2, cy = b.y + b.h / 2, R = Math.min(b.w, b.h) * .42, cs = [p.a1, p.a2, p.a3]; for (var i = 0; i < n; i++) { var a = i / n * 6.283 + r() * .6, rr = R * (.35 + r() * .45); s.p(circ(cx + Math.cos(a) * R * .38, cy + Math.sin(a) * R * .38, rr), { f: cs[i % 3], o: .5 }); } s.p(circ(cx, cy, R), { s: p.ink, sw: 1.4, o: .8 }); s.p(poly([[cx, cy - R], [cx + R * .87, cy + R * .5], [cx - R * .87, cy + R * .5]]), { s: p.ink, sw: 1.4, o: .7 }); for (var j = 0; j < 4 + d * 2; j++) { var y = b.y + b.h * (j + 1) / (5 + d * 2); s.p(ln(b.x + 8, y, b.x + b.w - 8, y), { s: p.ink, sw: .6, o: .22 }); } });
  M('orbits', ['مدارات ورسوم علمية', 'Orbits & diagrams'], function (s, b, p, r, d) { var cx = b.x + b.w / 2, cy = b.y + b.h / 2, R = Math.min(b.w, b.h) * .44; s.p(circ(cx, cy, R * .18), { f: p.a1 }); for (var i = 0; i < 2 + d; i++) { var rot = i * 3.1416 / (2 + d) + r() * .3, rx = R * (.95 - i * .08), ry = R * (.32 + i * .06); s.p(ellP(cx, cy, rx, ry, rot, 72), { s: p.ink, sw: 1.3, o: .75 }); var t = r() * 6.28; s.p(circ(cx + Math.cos(t) * rx * Math.cos(rot) - Math.sin(t) * ry * Math.sin(rot), cy + Math.cos(t) * rx * Math.sin(rot) + Math.sin(t) * ry * Math.cos(rot), 6 + r() * 5), { f: [p.a1, p.a2, p.a3][i % 3] }); } s.p(circ(cx, cy, R), { s: p.ink, sw: .8, o: .35 }); for (var k = 0; k < 36; k++) { var a = k / 36 * 6.283, l = k % 3 ? 5 : 11; s.p(ln(cx + Math.cos(a) * R, cy + Math.sin(a) * R, cx + Math.cos(a) * (R + l), cy + Math.sin(a) * (R + l)), { s: p.ink, sw: .8, o: .5 }); } s.p(ln(cx - R * 1.1, cy, cx + R * 1.1, cy), { s: p.ink, sw: .5, o: .3 }); s.p(ln(cx, cy - R * 1.1, cx, cy + R * 1.1), { s: p.ink, sw: .5, o: .3 }); });
  M('network', ['شبكة وعلاقات', 'Network'], function (s, b, p, r, d) { var n = 10 + d * 6, pts = [], i, j; for (i = 0; i < n; i++)pts.push([b.x + 20 + r() * (b.w - 40), b.y + 20 + r() * (b.h - 40), 3 + r() * 9]); for (i = 0; i < n; i++) { var near = pts.map(function (q, k) { return [k, Math.hypot(q[0] - pts[i][0], q[1] - pts[i][1])]; }).sort(function (u, v) { return u[1] - v[1]; }).slice(1, 3); near.forEach(function (q) { s.p(ln(pts[i][0], pts[i][1], pts[q[0]][0], pts[q[0]][1]), { s: p.ink, sw: .9, o: .35 }); }); } var cs = [p.a1, p.a2, p.a3]; pts.forEach(function (q, k) { s.p(circ(q[0], q[1], q[2]), { f: cs[k % 3], o: .9 }); if (q[2] > 8) s.p(circ(q[0], q[1], q[2] + 5), { s: p.ink, sw: .8, o: .5 }); }); });
  M('arch', ['عمارة وأقواس', 'Architecture'], function (s, b, p, r, d) { var n = 2 + d, w = b.w / n, i; for (i = 0; i < n; i++) { var x = b.x + i * w + w * .1, ww = w * .8, h = b.h * (.7 + r() * .25); s.p(arch(x, b.y + b.h - h, ww, h), { f: [p.a1, p.a2, p.a3][i % 3], o: .85 }); s.p(arch(x + ww * .17, b.y + b.h - h + ww * .17, ww * .66, h - ww * .17), { f: p.bg, o: .9 }); s.p(arch(x + ww * .3, b.y + b.h - h + ww * .3, ww * .4, h - ww * .3), { s: p.ink, sw: 1, o: .6 }); for (var k = 0; k < 4; k++) s.p(ln(x + ww * (.1 + k * .27), b.y + b.h, x + ww * (.1 + k * .27), b.y + b.h - h * .35), { s: p.ink, sw: .8, o: .3 }); } s.p(rect(b.x, b.y + b.h - 6, b.w, 6), { f: p.ink, o: .85 }); });
  M('landscape', ['منظر طبيعي وجبال', 'Landscape'], function (s, b, p, r, d) { var layers = 2 + d, i; s.p(circ(b.x + b.w * (.3 + r() * .4), b.y + b.h * .28, Math.min(b.w, b.h) * .12), { f: p.a2, o: .95 }); for (i = 0; i < layers; i++) { var base = b.y + b.h * (.5 + i * .17), pts = [[b.x, b.y + b.h], [b.x, base]], n = 6, k; for (k = 1; k <= n; k++)pts.push([b.x + b.w * k / n, base - (k % 2 ? 1 : .2) * b.h * (.22 - i * .04) * (.6 + r() * .6)]); pts.push([b.x + b.w, b.y + b.h]); s.p(poly(pts), { f: mix(p.a3, p.bg, i / layers * .65), o: .95 }); } });
  M('botanical', ['رسم نباتي', 'Botanical'], function (s, b, p, r, d) { var cx = b.x + b.w * .5, y0 = b.y + b.h, ytop = b.y + b.h * .08, sway = (r() - .5) * b.w * .3; s.p('M' + f1(cx) + ' ' + f1(y0) + 'Q' + f1(cx + sway) + ' ' + f1((y0 + ytop) / 2) + ' ' + f1(cx + sway * .4) + ' ' + f1(ytop), { s: p.a3, sw: 3, o: .9 }); var n = 5 + d * 2, i; for (i = 0; i < n; i++) { var t = (i + 1) / (n + 1), yy = y0 - (y0 - ytop) * t, xx = cx + sway * 4 * t * (1 - t), side = i % 2 ? 1 : -1, len = b.w * (.42 - t * .2) * (.8 + r() * .4); s.p(leafP(xx, yy, len, side > 0 ? -.45 - r() * .3 : Math.PI + .45 + r() * .3, len * .2), { f: i % 3 ? p.a1 : p.a3, o: .85 }); } var fx = cx + sway * .4, fy = ytop; for (i = 0; i < 7; i++)s.p(ellP(fx + Math.cos(i / 7 * 6.283) * 20, fy + Math.sin(i / 7 * 6.283) * 20, 18, 9, i / 7 * 6.283), { f: p.a2, o: .85 }); s.p(circ(fx, fy, 9), { f: p.a3 }); });
  M('silhouette', ['شخصية وتجريد نفسي', 'Silhouette'], function (s, b, p, r, d) { var cx = b.x + b.w / 2, cy = b.y + b.h * .42, R = Math.min(b.w, b.h) * .22; s.p('M' + f1(cx - R * 2.1) + ' ' + f1(b.y + b.h) + 'C' + f1(cx - R * 2.1) + ' ' + f1(cy + R * 1.5) + ' ' + f1(cx - R * 1) + ' ' + f1(cy + R * 1.2) + ' ' + f1(cx) + ' ' + f1(cy + R * 1.2) + 'C' + f1(cx + R) + ' ' + f1(cy + R * 1.2) + ' ' + f1(cx + R * 2.1) + ' ' + f1(cy + R * 1.5) + ' ' + f1(cx + R * 2.1) + ' ' + f1(b.y + b.h) + 'Z', { f: p.a3, o: .9 }); s.p(circ(cx, cy, R), { f: p.a1, o: .92 }); for (var i = 0; i < 3 + d; i++)s.p(circ(cx + (r() - .5) * R * 2.6, cy - R * .2 + (r() - .5) * R * 1.8, R * (.3 + r() * .7)), { f: [p.a2, p.a1, p.bg][i % 3], o: .4 }); for (var k = 1; k <= 3 + d; k++)s.p(circ(cx, cy, R * (1 + k * .38)), { s: p.ink, sw: .9, o: .35 - k * .04 }); });
  M('map', ['خريطة وخطوط كنتورية', 'Map & contours'], function (s, b, p, r, d) { var cx = b.x + b.w * .5, cy = b.y + b.h * .5, n = 5 + d * 2, i; for (i = n; i >= 1; i--) { var pts = [], R = Math.min(b.w, b.h) * .5 * i / n, ph = r() * 6, k; for (k = 0; k < 40; k++) { var a = k / 40 * 6.283, w = 1 + .16 * Math.sin(a * 3 + ph + i * .4) + .08 * Math.sin(a * 5 + ph * 2); pts.push([cx + Math.cos(a) * R * w, cy + Math.sin(a) * R * w * .9]); } s.p(poly(pts), { f: mix(p.a2, p.bg, 1 - i / n), o: .55, s: p.ink, sw: .9 }); } for (i = 1; i < 6; i++) { s.p(ln(b.x + b.w * i / 6, b.y, b.x + b.w * i / 6, b.y + b.h), { s: p.ink, sw: .5, o: .22 }); s.p(ln(b.x, b.y + b.h * i / 6, b.x + b.w, b.y + b.h * i / 6), { s: p.ink, sw: .5, o: .22 }); } s.p('M' + f1(b.x + b.w * .15) + ' ' + f1(b.y + b.h * .8) + 'Q' + f1(b.x + b.w * .4) + ' ' + f1(b.y + b.h * .3) + ' ' + f1(b.x + b.w * .85) + ' ' + f1(b.y + b.h * .25), { s: p.a1, sw: 2, o: .9, dash: '6 5' }); s.p(circ(b.x + b.w * .85, b.y + b.h * .25, 6), { f: p.a1 }); });
  M('waves', ['أمواج وقمر', 'Waves & moon'], function (s, b, p, r, d) { s.p(circ(b.x + b.w * (.35 + r() * .3), b.y + b.h * .3, Math.min(b.w, b.h) * .16), { f: p.a2, o: .95 }); var n = 3 + d, i; for (i = 0; i < n; i++) { var y = b.y + b.h * (.52 + i * .1), pts = [[b.x, b.y + b.h]], k, A = 9 + r() * 10, ph = r() * 6; for (k = 0; k <= 40; k++)pts.push([b.x + b.w * k / 40, y + Math.sin(k / 40 * 6.283 * (1.5 + i * .5) + ph) * A]); pts.push([b.x + b.w, b.y + b.h]); s.p(poly(pts), { f: mix(p.a3, p.a1, i / n), o: .82 }); } });
  M('sun', ['شمس وهالات', 'Sun & halos'], function (s, b, p, r, d) { var cx = b.x + b.w / 2, cy = b.y + b.h * .5, R = Math.min(b.w, b.h) * .2; for (var i = 4 + d; i >= 1; i--)s.p(circ(cx, cy, R * (1 + i * .28)), { f: mix(p.a2, p.bg, .5), o: .12 + (5 - i) * .03 }); s.p(circ(cx, cy, R), { f: p.a1 }); for (var k = 0; k < 24; k++) { var a = k / 24 * 6.283; s.p(ln(cx + Math.cos(a) * R * 1.15, cy + Math.sin(a) * R * 1.15, cx + Math.cos(a) * R * (k % 2 ? 1.5 : 1.8), cy + Math.sin(a) * R * (k % 2 ? 1.5 : 1.8)), { s: p.ink, sw: 1.1, o: .6 }); } });
  M('flowers', ['أزهار', 'Blossoms'], function (s, b, p, r, d) { var n = 2 + d, i, k; for (i = 0; i < n; i++) { var cx = b.x + b.w * (.25 + r() * .5), cy = b.y + b.h * (.25 + r() * .5), R = Math.min(b.w, b.h) * (.1 + r() * .14), pn = 6 + Math.floor(r() * 4), col = [p.a1, p.a2, p.a3][i % 3]; for (k = 0; k < pn; k++) { var a = k / pn * 6.283; s.p(ellP(cx + Math.cos(a) * R * .6, cy + Math.sin(a) * R * .6, R * .62, R * .3, a), { f: col, o: .6 }); } s.p(circ(cx, cy, R * .22), { f: p.bg, o: .9 }); s.p(circ(cx, cy, R * .1), { f: p.a2 }); } for (i = 0; i < 8 + d * 3; i++)s.p(leafP(b.x + r() * b.w, b.y + r() * b.h, 28 + r() * 30, r() * 6.28, 8), { f: p.a3, o: .45 }); });
  M('enso', ['دائرة الحبر', 'Ink circle'], function (s, b, p, r, d) { var cx = b.x + b.w / 2, cy = b.y + b.h / 2, R = Math.min(b.w, b.h) * .36, a0 = .5 + r() * 1.2, pts = [], pts2 = [], n = 60, k; for (k = 0; k <= n; k++) { var t = k / n, a = a0 + t * 5.5, w = 14 * (1 - t * .85) + 3; pts.push([cx + Math.cos(a) * (R + w / 2), cy + Math.sin(a) * (R + w / 2)]); pts2.push([cx + Math.cos(a) * (R - w / 2), cy + Math.sin(a) * (R - w / 2)]); } s.p(poly(pts.concat(pts2.reverse())), { f: p.ink, o: .92 }); s.p(circ(cx + R * .18, cy - R * .1, R * .16), { f: p.a1 }); for (var i = 0; i < d; i++)s.p(ln(b.x + b.w * (.15 + i * .1), b.y + b.h * .86, b.x + b.w * (.5 + i * .1), b.y + b.h * .86), { s: p.ink, sw: .8, o: .4 }); });
  M('blocks', ['كتل ملوّنة', 'Colour blocks'], function (s, b, p, r, d) { var cs = [p.a1, p.a2, p.a3, p.ink], n = 3 + d, w = b.w / n, i; for (i = 0; i < n; i++) { var h = b.h * (.35 + r() * .6), x = b.x + i * w, c = cs[i % 4], t = r(); if (t < .4) s.p(circ(x + w / 2, b.y + b.h - h + w / 2, w / 2), { f: c, o: .95 }); else if (t < .7) s.p('M' + f1(x) + ' ' + f1(b.y + b.h) + 'V' + f1(b.y + b.h - h) + 'A' + f1(w) + ' ' + f1(w) + ' 0 0 1 ' + f1(x + w) + ' ' + f1(b.y + b.h - h + w) + 'V' + f1(b.y + b.h) + 'Z', { f: c, o: .95 }); else s.p(rect(x, b.y + b.h - h, w, h), { f: c, o: .95 }); } s.p(circ(b.x + b.w * .75, b.y + b.h * .18, b.w * .1), { f: p.a2 }); });
  M('quill', ['مخطوطة وسطور', 'Manuscript'], function (s, b, p, r, d) { var n = 7 + d * 2, i; for (i = 0; i < n; i++) { var y = b.y + b.h * (i + 1) / (n + 1), w = b.w * (.55 + r() * .4); s.p(ln(b.x + b.w * .08, y, b.x + b.w * .08 + w, y), { s: p.ink, sw: 1.2, o: .35 }); } s.p(leafP(b.x + b.w * .78, b.y + b.h * .15, b.h * .6, 1.9, b.h * .05), { f: p.a1, o: .9 }); s.p(ln(b.x + b.w * .78, b.y + b.h * .15, b.x + b.w * .78 + Math.cos(1.9) * b.h * .6, b.y + b.h * .15 + Math.sin(1.9) * b.h * .6), { s: p.ink, sw: 1.4, o: .7 }); s.p(circ(b.x + b.w * .22, b.y + b.h * .16, b.w * .08), { f: p.a2, o: .9 }); });
  var MOTIF_ORDER = ['geometry', 'orbits', 'network', 'arch', 'landscape', 'botanical', 'silhouette', 'map', 'waves', 'sun', 'flowers', 'enso', 'blocks', 'quill'];
  // ---------- topic lexicon (plain keyword mapping: ar/en/fr/es/it/id stems) ----------
  var LEX = {
    philosophy: { w: 'فلسف|حكمة|منطق|وجود|أخلاق|عقل|فكر|ميتافيزيق|philosoph|wisdom|ethic|logic|metaphys|mind|reason|stoic|sagesse|filosof|sapienza|etica|ethique|pikiran', st: ['geometric', 'finearts', 'minimal', 'editorial'], mo: ['geometry', 'sun', 'enso', 'blocks'], pa: ['ivory', 'indigo', 'ink', 'mono'] },
    history: { w: 'تاريخ|حضار|إمبراطور|حرب|دولة|عصر|سيرة|ملوك|history|empire|war|ancient|medieval|civiliz|century|dynasty|histoire|guerre|historia|guerra|storia|sejarah|perang', st: ['historical', 'architectural', 'classic', 'finearts'], mo: ['map', 'arch', 'quill', 'landscape'], pa: ['sand', 'ivory', 'ink', 'forest'] },
    science: { w: 'علم|فيزياء|كيمياء|رياض|فلك|أحياء|تقني|حاسوب|برمج|طبيعة|science|physic|chemi|math|astronom|biolog|quantum|cosmos|technolog|comput|scienc|ciencia|scienza|sains|fisika', st: ['scientific', 'geometric', 'minimal', 'colorful'], mo: ['orbits', 'geometry', 'network', 'blocks'], pa: ['night', 'slate', 'indigo', 'mono'] },
    literature: { w: 'رواي|قصة|قصص|أدب|شعر|ديوان|مسرح|حكاي|novel|story|stories|poem|poetry|tale|fiction|literat|drama|roman|conte|poes|cuento|poesia|racconto|puisi|cerita', st: ['classic', 'editorial', 'finearts', 'romantic'], mo: ['quill', 'waves', 'sun', 'landscape'], pa: ['ink', 'plum', 'ivory', 'rose'] },
    nature: { w: 'طبيعة|نبات|حديقة|بيئة|حيوان|غابة|زهر|زراعة|nature|plant|garden|forest|botan|animal|ecolog|flora|jardin|jardín|giardino|alam|hutan|bunga', st: ['botanical', 'finearts', 'japanese', 'editorial'], mo: ['botanical', 'flowers', 'landscape', 'sun'], pa: ['sage', 'forest', 'matcha', 'sand'] },
    psychology: { w: 'نفس|سلوك|وعي|عقل باطن|ذكاء|عاطف|تنمية|علاج|psycholog|mind|behavio|emotion|therapy|conscious|self|anxiety|psychologie|psicolog|psikologi|jiwa', st: ['finearts', 'colorful', 'geometric', 'romantic'], mo: ['silhouette', 'geometry', 'blocks', 'sun'], pa: ['plum', 'rose', 'indigo', 'blush'] },
    travel: { w: 'رحل|سفر|جغراف|بلاد|مدينة|سياح|رحلات|travel|journey|voyage|geograph|city|atlas|expedition|tour|viaje|viaggio|perjalanan|kota', st: ['historical', 'architectural', 'editorial', 'colorful'], mo: ['map', 'landscape', 'arch', 'waves'], pa: ['sand', 'sage', 'indigo', 'pop'] },
    economics: { w: 'اقتصاد|مال|تجار|أعمال|إدارة|مجتمع|سياس|اجتماع|economi|market|business|finance|capital|society|social|politic|management|sociolog|économ|econom|ekonomi|masyarakat', st: ['geometric', 'minimal', 'colorful', 'editorial'], mo: ['network', 'blocks', 'geometry', 'orbits'], pa: ['slate', 'indigo', 'pop', 'mono'] },
    spirit: { w: 'دين|إسلام|قرآن|إيمان|روح|تصوف|صلاة|religion|faith|spirit|prayer|sacred|islam|mysti|bible|dieu|dios|dio |agama|iman', st: ['classic', 'architectural', 'historical', 'japanese'], mo: ['arch', 'sun', 'geometry', 'enso'], pa: ['ink', 'forest', 'ivory', 'night'] },
    romance: { w: 'حب|عشق|غرام|قلب|رومانس|love|romance|heart|passion|amour|amor|amore|cinta', st: ['romantic', 'finearts', 'classic', 'botanical'], mo: ['flowers', 'waves', 'sun', 'quill'], pa: ['rose', 'blush', 'plum', 'ivory'] },
    general: { w: '', st: ['editorial', 'minimal', 'geometric', 'finearts'], mo: ['geometry', 'sun', 'blocks', 'waves'], pa: ['ivory', 'sand', 'indigo', 'slate'] }
  };
  var STOP = ' the and for that with this from have are was were but not you your his her its their they them what when which who whom will would there been has had can all any one about into than then also más pero para como com une des les est dans pour sur que qui الذي التي هذا هذه ذلك على من إلى في عن مع كان كانت ولم لم أن إن ما لا هو هي هم كل بعض قد ثم أو أي هناك حيث بين ';
  function normAr(s) { return String(s || '').toLowerCase().replace(/[ً-ٰٟـ]/g, '').replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه'); }
  function keywords(text, n) { var cnt = {}, ws = normAr(text).split(/[^a-zà-ÿ؀-ۿ]+/); ws.forEach(function (w) { if (w.length < 4 || STOP.indexOf(' ' + w + ' ') >= 0) return; cnt[w] = (cnt[w] || 0) + 1; }); return Object.keys(cnt).sort(function (a, b) { return cnt[b] - cnt[a]; }).slice(0, n || 12); }
  function analyze(m) {
    m = m || {}; var parts = [[m.title, 3], [m.subtitle, 2], [m.category, 3], [m.desc, 1.5], [(m.keywords || []).join(' '), 1]], sc = {};
    Object.keys(LEX).forEach(function (k) { if (!LEX[k].w) return; var res = LEX[k].w.split('|').map(function (x) { return normAr(x); }).filter(Boolean); parts.forEach(function (pt) { var t = normAr(pt[0]); if (!t) return; res.forEach(function (x) { if (t.indexOf(x) >= 0) sc[k] = (sc[k] || 0) + pt[1]; }); }); });
    var rank = Object.keys(sc).sort(function (a, b) { return sc[b] - sc[a]; }), topic = rank[0] || 'general';
    return { topic: topic, scores: sc, rank: rank, lex: LEX[topic], keywords: m.keywords || [], lang: m.lang || (AR.test(m.title || '') ? 'ar' : 'en'), confident: !!rank.length };
  }
  // ---------- scene ----------
  function Scene() { this.ops = []; this.defs = 0; }
  Scene.prototype.p = function (d, o) { o = o || {}; o.d = d; this.ops.push(o); };
  Scene.prototype.clip = function (d) { this.ops.push({ clip: d }); };
  Scene.prototype.end = function () { this.ops.push({ end: 1 }); };
  Scene.prototype.t = function (o) { o.text = 1; this.ops.push(o); };
  function grad(c1, c2, vert) { return { g: 'l', x1: 0, y1: 0, x2: vert === false ? W : 0, y2: vert === false ? 0 : H, c: [[0, c1], [1, c2]] }; }
  // ---------- text ----------
  var _m; function meas() { if (!_m) _m = document.createElement('canvas').getContext('2d'); return _m; }
  var FAM = { serif: { lat: '"EB Garamond", Georgia, serif', ar: 'Amiri, serif', w: 500 }, amiri: { lat: 'Amiri, Georgia, serif', ar: 'Amiri, serif', w: 700 }, sans: { lat: '"Plex UI","Segoe UI",Tahoma,sans-serif', ar: '"Plex UI","Segoe UI",Tahoma,sans-serif', w: 500 }, bold: { lat: '"Plex UI","Segoe UI",Tahoma,sans-serif', ar: '"Plex UI","Segoe UI",Tahoma,sans-serif', w: 800 } };
  function fam(k, ar) { var f = FAM[k] || FAM.serif; return { f: ar ? f.ar : f.lat, w: f.w }; }
  function wrapLines(txt, font, mw) { var x = meas(); x.font = font; var out = [], cur = ''; String(txt).split(/\s+/).filter(Boolean).forEach(function (w) { var t = cur ? cur + ' ' + w : w; if (x.measureText(t).width > mw && cur) { out.push(cur); cur = w; } else cur = t; }); if (cur) out.push(cur); return out; }
  // lay out title (+subtitle) and author in boxes. tb: {x,y,w,h,ta,bg,ink,anchor}; ab: same for author line
  function placeText(s, cfg, tb, ab) {
    var ar = AR.test(cfg.title), tf = fam(cfg.tfont, ar), size = (tb.size || 64) * (cfg.tsize || 1), lh = (cfg.tlh || 1.18), lines, i;
    var ta = cfg.talign && cfg.talign !== 'auto' ? cfg.talign : tb.ta || 'center';
    if (ar) lh *= 1.18;
    for (; size >= 18; size -= 2) { lines = wrapLines(cfg.title, tf.w + ' ' + size + 'px ' + tf.f, tb.w); if (lines.length * size * lh <= tb.h && lines.length <= (tb.maxLines || 6)) break; }
    var th = lines.length * size * lh, y0 = tb.y + (tb.va === 'top' ? 0 : tb.va === 'bottom' ? tb.h - th : (tb.h - th) / 2);
    if (cfg.tpos === 'top') y0 = tb.y; else if (cfg.tpos === 'bottom') y0 = tb.y + tb.h - th;
    var ink = readable(tb.ink || cfg.pal.ink, tb.bg || cfg.pal.bg), px = ta === 'center' ? tb.x + tb.w / 2 : ta === 'right' || (ta === 'end') === !ar && ta !== 'start' && ta !== 'left' ? tb.x + tb.w : tb.x;
    if (ta === 'start') px = ar ? tb.x + tb.w : tb.x; if (ta === 'end') px = ar ? tb.x : tb.x + tb.w; if (ta === 'left') px = tb.x; if (ta === 'right') px = tb.x + tb.w;
    var anchor = ta === 'center' ? 'middle' : (px === tb.x ? 'left' : 'right');
    lines.forEach(function (l, k) { s.t({ s: l, x: px, y: y0 + k * size * lh + size * .82, size: size, font: tf.f, wt: tf.w, f: ink, anchor: anchor, rtl: ar, ls: tb.ls || 0, caps: tb.caps }); });
    var yEnd = y0 + th;
    if (cfg.subtitle && !tb.nosub) { var sa = AR.test(cfg.subtitle), sf = fam(cfg.afont === 'auto' ? 'serif' : cfg.afont, sa), ss = Math.max(15, size * .36); var sl = wrapLines(cfg.subtitle, '400 ' + ss + 'px ' + sf.f, tb.w).slice(0, 2); sl.forEach(function (l, k) { s.t({ s: l, x: px, y: yEnd + 10 + (k + 1) * ss * 1.3, size: ss, font: sf.f, wt: 400, f: ink, o: .8, anchor: anchor, rtl: sa }); }); yEnd += 10 + sl.length * ss * 1.3 + 6; }
    if (ab && cfg.author) { var aa = AR.test(cfg.author), af = fam(cfg.afont === 'auto' ? (cfg.tfont === 'bold' ? 'sans' : cfg.tfont) : cfg.afont, aa), as = (ab.size || 26) * (cfg.asize || 1), aink = readable(ab.ink || cfg.pal.ink, ab.bg || tb.bg || cfg.pal.bg), at = ab.ta || ta, ax = at === 'center' ? ab.x + ab.w / 2 : (at === 'right' || (at === 'start' && aa) || (at === 'end' && !aa)) ? ab.x + ab.w : ab.x; var txt = cfg.author, x = meas(); x.font = '500 ' + as + 'px ' + af.f; while (txt.length > 3 && x.measureText(txt).width > ab.w) txt = txt.slice(0, -2); if (txt !== cfg.author) txt += '…';
      s.t({ s: txt, x: ax, y: Math.min(Math.max(ab.y, yEnd + 12), H - 36 - as) + as * .85, size: as, font: af.f, wt: 500, f: aink, anchor: at === 'center' ? 'middle' : (ax === ab.x ? 'left' : 'right'), rtl: aa, ls: ab.ls || 0, o: ab.o || .92 }); }
    return { top: y0, bottom: yEnd, size: size };
  }
  // ---------- decor / texture overlays ----------
  function decor(s, cfg, p, r, kind) {
    if (kind === 'frame') { s.p(rect(24, 24, W - 48, H - 48), { s: p.ink, sw: 1.4, o: .7 }); s.p(rect(32, 32, W - 64, H - 64), { s: p.ink, sw: .6, o: .5 }); }
    else if (kind === 'corners') { [[28, 28, 1, 1], [W - 28, 28, -1, 1], [28, H - 28, 1, -1], [W - 28, H - 28, -1, -1]].forEach(function (c) { s.p('M' + c[0] + ' ' + (c[1] + c[3] * 46) + 'V' + (c[1] + c[3] * 10) + 'Q' + c[0] + ' ' + c[1] + ' ' + (c[0] + c[2] * 10) + ' ' + c[1] + 'H' + (c[0] + c[2] * 46), { s: p.a1, sw: 2.2 }); s.p(circ(c[0] + c[2] * 18, c[1] + c[3] * 18, 3.5), { f: p.a1 }); }); }
    else if (kind === 'dots') { for (var i = 0; i < 26; i++)s.p(circ(20 + r() * (W - 40), 20 + r() * (H - 40), 1.5 + r() * 2.5), { f: [p.a1, p.a2, p.a3][i % 3], o: .5 }); }
    else if (kind === 'lines') { for (var j = 0; j < 5; j++)s.p(ln(34, 40 + j * 5, W - 34, 40 + j * 5), { s: p.ink, sw: .6, o: .3 }); for (var k = 0; k < 5; k++)s.p(ln(34, H - 60 + k * 5, W - 34, H - 60 + k * 5), { s: p.ink, sw: .6, o: .3 }); }
    else if (kind === 'stars') { for (var q = 0; q < 16; q++) { var x = 20 + r() * (W - 40), y = 20 + r() * (H - 40), z = 3 + r() * 6; s.p(poly([[x, y - z], [x + z * .3, y - z * .3], [x + z, y], [x + z * .3, y + z * .3], [x, y + z], [x - z * .3, y + z * .3], [x - z, y], [x - z * .3, y - z * .3]]), { f: p.a2, o: .7 }); } }
  }
  function texture(s, p, r, kind) {
    if (kind === 'paper' || kind === 'grain') { var n = kind === 'paper' ? 260 : 420, d = ''; for (var i = 0; i < n; i++)d += circ(r() * W, r() * H, .5 + r() * 1.1); s.p(d, { f: p.dark ? '#ffffff' : '#000000', o: kind === 'paper' ? .045 : .06 }); }
    else if (kind === 'linen') { var a = '', b = ''; for (var y = 0; y < H; y += 5)a += ln(0, y, W, y); for (var x = 0; x < W; x += 5)b += ln(x, 0, x, H); s.p(a, { s: p.dark ? '#ffffff' : '#000000', sw: .5, o: .035 }); s.p(b, { s: p.dark ? '#ffffff' : '#000000', sw: .5, o: .03 }); }
  }
  // ---------- styles: 12 art directions x 3 variants ----------
  var STYLES = {}, STYLE_ORDER = [];
  function ST(id, n, pal, motif, f) { STYLES[id] = { id: id, n: n, pal: pal, motif: motif, f: f }; STYLE_ORDER.push(id); }
  function mo(c, s, p, r, box) { (MOTIFS[c.motif] || MOTIFS.geometry).f(s, box, p, r, c.detail || 2); }
  ST('editorial', ['تحريري معاصر', 'Contemporary Editorial'], ['ivory', 'indigo', 'sand', 'blush'], 'geometry', function (s, c, p, r, v) {
    s.p(rect(0, 0, W, H), { f: p.bg });
    if (v === 0) { s.clip(rect(0, 0, W, 560)); s.p(rect(0, 0, W, 560), { f: p.bg2 }); mo(c, s, p, r, { x: 40, y: 40, w: W - 80, h: 480 }); s.end(); s.p(rect(48, 590, 70, 7), { f: p.a1 }); return { t: { x: 48, y: 620, w: W - 96, h: 190, ta: 'start', va: 'top', size: 58, bg: p.bg }, a: { x: 48, y: 836, w: W - 96, ta: 'start', size: 24 } }; }
    if (v === 1) { s.p(rect(0, 0, W, H), { f: p.a3, o: .92 }); mo(c, s, p, r, { x: 30, y: 30, w: W - 60, h: H - 60 }); s.p(rect(60, 470, W - 120, 330), { f: p.bg, o: .96 }); s.p(rect(60, 470, 8, 330), { f: p.a1 }); return { t: { x: 96, y: 500, w: W - 180, h: 220, ta: 'start', va: 'top', size: 56, bg: p.bg }, a: { x: 96, y: 744, w: W - 180, ta: 'start', size: 24, bg: p.bg } }; }
    s.p(poly([[0, 0], [W, 0], [W, 520], [0, 720]]), { f: p.a1, o: .9 }); mo(c, s, p, r, { x: W * .35, y: 40, w: W * .6, h: 520 }); s.p(rect(0, 690, W, 4), { f: p.ink, o: .7 });
    return { t: { x: 48, y: 720, w: W - 96, h: 130, ta: 'start', va: 'top', size: 50, bg: p.bg, maxLines: 3 }, a: { x: 48, y: 846, w: W - 96, ta: 'start', size: 22 } };
  });
  ST('geometric', ['هندسي تجريدي', 'Abstract Geometric'], ['indigo', 'pop', 'mono', 'night'], 'blocks', function (s, c, p, r, v) {
    s.p(rect(0, 0, W, H), { f: p.bg });
    if (v === 0) { var n = 5, cw = W / n, i, j, cs = [p.a1, p.a2, p.a3, p.ink, p.bg2]; for (i = 0; i < n; i++)for (j = 0; j < 5; j++) { var x = i * cw, y = j * cw, k = Math.floor(r() * 4), col = cs[Math.floor(r() * 4)]; s.p(k === 0 ? circ(x + cw / 2, y + cw / 2, cw / 2 - 2) : k === 1 ? 'M' + x + ' ' + (y + cw) + 'A' + cw + ' ' + cw + ' 0 0 1 ' + (x + cw) + ' ' + y + 'V' + (y + cw) + 'Z' : k === 2 ? poly([[x, y], [x + cw, y], [x, y + cw]]) : rect(x + 4, y + 4, cw - 8, cw - 8), { f: col, o: .9 }); } s.p(rect(0, 570, W, H - 570), { f: p.bg }); s.p(rect(0, 570, W, 5), { f: p.ink }); return { t: { x: 40, y: 600, w: W - 80, h: 200, ta: 'start', va: 'top', size: 60, bg: p.bg }, a: { x: 40, y: 830, w: W - 80, ta: 'start', size: 24 } }; }
    if (v === 1) { mo(c, s, p, r, { x: 20, y: 150, w: W - 40, h: 560 }); s.p(circ(W / 2, 430, 250), { s: p.ink, sw: 2, o: .8 }); s.p(rect(0, 0, W, 130), { f: p.bg }); s.p(rect(0, 128, W, 3), { f: p.ink }); return { t: { x: 36, y: 20, w: W - 72, h: 100, ta: 'center', size: 44, bg: p.bg, maxLines: 2 }, a: { x: 36, y: 810, w: W - 72, ta: 'center', size: 26 } }; }
    for (var z = 0; z < 9; z++)s.p(poly([[-100 + z * 90, H], [40 + z * 90, 0], [90 + z * 90, 0], [-50 + z * 90, H]]), { f: [p.a1, p.a2, p.a3][z % 3], o: .22 }); mo(c, s, p, r, { x: 40, y: 60, w: W - 80, h: 460 }); s.p(rect(0, 560, W, 340), { f: p.ink, o: .94 });
    return { t: { x: 44, y: 590, w: W - 88, h: 200, ta: 'center', size: 56, bg: p.ink, ink: p.bg }, a: { x: 44, y: 820, w: W - 88, ta: 'center', size: 24, bg: p.ink, ink: p.bg } };
  });
  ST('botanical', ['رسم نباتي', 'Botanical Illustration'], ['sage', 'blush', 'forest', 'sand'], 'botanical', function (s, c, p, r, v) {
    s.p(rect(0, 0, W, H), { f: grad(p.bg, p.bg2) });
    if (v === 0) { mo(c, s, p, r, { x: -30, y: 440, w: 300, h: 460 }); mo(c, s, p, r, { x: 330, y: -40, w: 300, h: 420 }); var cb = p.dark ? mix(p.bg, '#ffffff', .1) : '#fffaf0'; s.p(rrect(70, 300, W - 140, 300, 20), { f: cb, o: .94, s: p.a1, sw: 1.4 }); return { t: { x: 100, y: 320, w: W - 200, h: 190, ta: 'center', size: 50, bg: cb }, a: { x: 100, y: 536, w: W - 200, ta: 'center', size: 22, bg: cb } }; }
    if (v === 1) { mo(c, s, p, r, { x: 100, y: 230, w: 400, h: 650 }); s.p(rect(0, 0, W, 230), { f: p.bg, o: .9 }); return { t: { x: 40, y: 40, w: W - 80, h: 140, ta: 'center', size: 50, bg: p.bg }, a: { x: 40, y: 190, w: W - 80, ta: 'center', size: 23 } }; }
    for (var i = 0; i < 18; i++) { var a = i / 18 * 6.283; s.p(leafP(W / 2 + Math.cos(a) * 205, 450 + Math.sin(a) * 205, 70, a + 1.6, 16), { f: i % 2 ? p.a1 : p.a3, o: .8 }); } s.p(circ(W / 2, 450, 175), { f: p.dark ? mix(p.bg, '#fff', .1) : '#fffaf0', o: .95 });
    return { t: { x: 190, y: 340, w: 220, h: 150, ta: 'center', size: 40, bg: p.dark ? mix(p.bg, '#fff', .1) : '#fffaf0', maxLines: 4 }, a: { x: 190, y: 510, w: 220, ta: 'center', size: 18, bg: p.dark ? mix(p.bg, '#fff', .1) : '#fffaf0' } };
  });
  ST('classic', ['أدبي كلاسيكي', 'Literary Classic'], ['ink', 'plum', 'forest', 'ivory'], 'quill', function (s, c, p, r, v) {
    s.p(rect(0, 0, W, H), { f: grad(p.bg, p.bg2) }); s.p(rect(26, 26, W - 52, H - 52), { s: p.a1, sw: 2.4, o: .9 }); s.p(rect(38, 38, W - 76, H - 76), { s: p.a1, sw: .8, o: .6 }); decor(s, c, p, r, 'corners');
    if (v === 0) { s.clip(circ(W / 2, 270, 150)); s.p(circ(W / 2, 270, 150), { f: p.bg2 }); mo(c, s, p, r, { x: W / 2 - 150, y: 120, w: 300, h: 300 }); s.end(); s.p(circ(W / 2, 270, 150), { s: p.a1, sw: 2.4 }); s.p(circ(W / 2, 270, 158), { s: p.a1, sw: .8, o: .7 }); return { t: { x: 80, y: 470, w: W - 160, h: 230, ta: 'center', size: 56, bg: p.bg, ink: p.dark ? p.a1 : p.ink }, a: { x: 80, y: 770, w: W - 160, ta: 'center', size: 25, bg: p.bg } }; }
    if (v === 1) { s.clip(arch(150, 100, 300, 420)); s.p(arch(150, 100, 300, 420), { f: p.bg2 }); mo(c, s, p, r, { x: 150, y: 100, w: 300, h: 420 }); s.end(); s.p(arch(150, 100, 300, 420), { s: p.a1, sw: 2.4 }); return { t: { x: 70, y: 565, w: W - 140, h: 200, ta: 'center', size: 54, bg: p.bg, ink: p.dark ? p.a1 : p.ink }, a: { x: 70, y: 790, w: W - 140, ta: 'center', size: 24, bg: p.bg } }; }
    s.p(rect(60, 60, W - 120, 120), { f: p.a1, o: .16 }); s.p(rect(60, 720, W - 120, 120), { f: p.a1, o: .16 }); mo(c, s, p, r, { x: 110, y: 200, w: W - 220, h: 500 });
    return { t: { x: 80, y: 70, w: W - 160, h: 100, ta: 'center', size: 42, bg: mix(p.bg, p.a1, .16), maxLines: 2 }, a: { x: 80, y: 760, w: W - 160, ta: 'center', size: 26, bg: mix(p.bg, p.a1, .16) } };
  });
  ST('minimal', ['بسيط حديث', 'Modern Minimal'], ['mono', 'ivory', 'slate', 'sage'], 'enso', function (s, c, p, r, v) {
    s.p(rect(0, 0, W, H), { f: p.bg });
    if (v === 0) { s.p(circ(420, 270, 120), { f: p.a1, o: .92 }); s.p(ln(60, 560, W - 60, 560), { s: p.ink, sw: 1.2 }); return { t: { x: 60, y: 600, w: W - 150, h: 190, ta: 'start', va: 'top', size: 54, bg: p.bg }, a: { x: 60, y: 820, w: W - 120, ta: 'start', size: 22 } }; }
    if (v === 1) { mo(c, s, p, r, { x: 120, y: 160, w: 360, h: 360 }); return { t: { x: 60, y: 600, w: W - 120, h: 150, ta: 'center', size: 46, bg: p.bg }, a: { x: 60, y: 790, w: W - 120, ta: 'center', size: 22 } }; }
    for (var i = 0; i < 5; i++)s.p(rect(60, 100 + i * 26, 60 + r() * (W - 180), 8), { f: [p.a1, p.a2, p.a3, p.ink, p.a2][i], o: .9 }); s.p(rect(60, 280, 6, 440), { f: p.ink });
    return { t: { x: 100, y: 330, w: W - 160, h: 240, ta: 'start', va: 'top', size: 62, bg: p.bg }, a: { x: 100, y: 800, w: W - 160, ta: 'start', size: 22 } };
  });
  ST('architectural', ['معماري', 'Architectural'], ['slate', 'sand', 'ink', 'indigo'], 'arch', function (s, c, p, r, v) {
    s.p(rect(0, 0, W, H), { f: grad(p.bg, p.bg2) });
    for (var g = 0; g < 14; g++) { s.p(ln(0, g * 70, W, g * 70), { s: p.ink, sw: .4, o: .12 }); s.p(ln(g * 50, 0, g * 50, H), { s: p.ink, sw: .4, o: .12 }); }
    if (v === 0) { mo(c, s, p, r, { x: 50, y: 70, w: W - 100, h: 600 }); s.p(rect(0, 690, W, H - 690), { f: p.ink, o: .93 }); return { t: { x: 44, y: 710, w: W - 88, h: 120, ta: 'start', va: 'top', size: 44, bg: p.ink, ink: p.bg, maxLines: 2 }, a: { x: 44, y: 842, w: W - 88, ta: 'start', size: 21, bg: p.ink, ink: p.bg } }; }
    if (v === 1) { var n = 3, i; for (i = 0; i < 3; i++)for (var j = 0; j < 4; j++)s.p(arch(60 + i * 170, 90 + j * 130, 120, 110), { f: [p.a1, p.a2, p.a3][(i + j) % 3], o: .75 }); s.p(rect(40, 640, W - 80, 220), { f: p.bg, o: .96, s: p.ink, sw: 1.5 }); return { t: { x: 60, y: 656, w: W - 120, h: 140, ta: 'center', size: 46, bg: p.bg }, a: { x: 60, y: 804, w: W - 120, ta: 'center', size: 22, bg: p.bg } }; }
    var vx = W / 2, vy = 330; for (var k = 0; k < 13; k++) { s.p(ln(vx, vy, k * 50, H), { s: p.ink, sw: .8, o: .28 }); } s.p(circ(vx, 260, 120), { f: p.a1, o: .85 }); s.p('M' + (vx - 120) + ' 260A120 120 0 0 1 ' + (vx + 120) + ' 260', { s: p.ink, sw: 2 }); s.p(rect(vx - 150, 260, 300, 190), { f: p.a2, o: .7 }); s.p(rect(vx - 150, 450, 300, 8), { f: p.ink });
    return { t: { x: 50, y: 600, w: W - 100, h: 190, ta: 'center', size: 52, bg: p.bg }, a: { x: 50, y: 810, w: W - 100, ta: 'center', size: 23 } };
  });
  ST('historical', ['تاريخي', 'Historical'], ['sand', 'ivory', 'forest', 'ink'], 'map', function (s, c, p, r, v) {
    s.p(rect(0, 0, W, H), { f: grad(p.bg, p.bg2) }); s.p(rect(30, 30, W - 60, H - 60), { s: p.ink, sw: 2, o: .8 }); s.p(rect(40, 40, W - 80, H - 80), { s: p.ink, sw: .7, o: .6 });
    if (v === 0) { s.clip(rect(60, 70, W - 120, 440)); mo(c, s, p, r, { x: 60, y: 70, w: W - 120, h: 440 }); s.end(); s.p(rect(60, 70, W - 120, 440), { s: p.ink, sw: 1.4 }); s.p(poly([[50, 540], [W - 50, 540], [W - 80, 700], [80, 700]]), { f: p.a1, o: .15, s: p.a1, sw: 1.6 }); return { t: { x: 100, y: 548, w: W - 200, h: 144, ta: 'center', size: 48, bg: mix(p.bg, p.a1, .15), maxLines: 3 }, a: { x: 80, y: 760, w: W - 160, ta: 'center', size: 24 } }; }
    if (v === 1) { mo(c, s, p, r, { x: 40, y: 40, w: W - 80, h: H - 80 }); s.p(rrect(90, 330, W - 180, 240, 10), { f: p.bg, o: .94, s: p.ink, sw: 2 }); s.p(rrect(100, 340, W - 200, 220, 6), { s: p.a1, sw: .9 }); return { t: { x: 120, y: 350, w: W - 240, h: 140, ta: 'center', size: 46, bg: p.bg }, a: { x: 120, y: 508, w: W - 240, ta: 'center', size: 22, bg: p.bg } }; }
    for (var i = 0; i < 6; i++) { s.p(rect(70 + i * 82, 80, 26, 560), { f: p.a2, o: .22 }); s.p(rect(64 + i * 82, 70, 38, 14), { f: p.ink, o: .5 }); } s.p(circ(W / 2, 470, 110), { f: p.a1, o: .92, s: p.ink, sw: 2 }); s.p(circ(W / 2, 470, 96), { s: p.bg, sw: 1.2, o: .8 });
    return { t: { x: 60, y: 620, w: W - 120, h: 170, ta: 'center', size: 50, bg: p.bg }, a: { x: 60, y: 812, w: W - 120, ta: 'center', size: 23 } };
  });
  ST('finearts', ['فن تشكيلي', 'Fine Art'], ['plum', 'rose', 'indigo', 'sand'], 'silhouette', function (s, c, p, r, v) {
    s.p(rect(0, 0, W, H), { f: p.bg });
    if (v === 0) { for (var i = 0; i < 9; i++)s.p(blob(r() * W, r() * 620, 90 + r() * 170, r, 14, .35), { f: [p.a1, p.a2, p.a3, p.bg2][i % 4], o: .5 }); mo(c, s, p, r, { x: 100, y: 120, w: W - 200, h: 440 }); var cb = p.dark ? mix(p.bg, '#000', .35) : mix(p.bg, '#fff', .75); s.p(rect(0, 640, W, 260), { f: cb, o: .93 }); return { t: { x: 50, y: 660, w: W - 100, h: 150, ta: 'center', size: 46, bg: cb }, a: { x: 50, y: 830, w: W - 100, ta: 'center', size: 22, bg: cb } }; }
    if (v === 1) { for (var k = 0; k < 14; k++) { var y = r() * 700, x = r() * 300; s.p('M' + f1(x) + ' ' + f1(y) + 'C' + f1(x + 120) + ' ' + f1(y - 80 + r() * 160) + ' ' + f1(x + 300) + ' ' + f1(y + 60) + ' ' + f1(x + 400 + r() * 150) + ' ' + f1(y - 40 + r() * 80), { s: [p.a1, p.a2, p.a3, p.ink][k % 4], sw: 6 + r() * 26, o: .55 }); } var cb2 = p.dark ? mix(p.bg, '#000', .4) : mix(p.bg, '#fff', .8); s.p(rect(50, 600, W - 100, 240), { f: cb2, o: .94 }); return { t: { x: 80, y: 616, w: W - 160, h: 150, ta: 'start', size: 46, bg: cb2 }, a: { x: 80, y: 788, w: W - 160, ta: 'start', size: 22, bg: cb2 } }; }
    s.p(rect(40, 40, W - 80, 380), { f: p.a1, o: .92 }); s.p(rect(40, 430, W - 80, 250), { f: p.a2, o: .9 }); s.p(rect(40, 690, W - 80, 170), { f: p.a3, o: .9 }); return { t: { x: 60, y: 450, w: W - 120, h: 210, ta: 'center', size: 52, bg: p.a2 }, a: { x: 60, y: 724, w: W - 120, ta: 'center', size: 24, bg: p.a3 } };
  });
  ST('scientific', ['رسم علمي', 'Scientific Illustration'], ['night', 'slate', 'indigo', 'ivory'], 'orbits', function (s, c, p, r, v) {
    s.p(rect(0, 0, W, H), { f: p.bg }); for (var i = 0; i < 18; i++) { s.p(ln(0, i * 50, W, i * 50), { s: p.ink, sw: .4, o: .1 }); s.p(ln(i * 40, 0, i * 40, H), { s: p.ink, sw: .4, o: .1 }); }
    if (v === 0) { mo(c, s, p, r, { x: 70, y: 150, w: W - 140, h: 460 }); s.p(ln(40, 130, W - 40, 130), { s: p.ink, sw: 1.2 }); s.p(rect(40, 40, 60, 6), { f: p.a1 }); return { t: { x: 40, y: 56, w: W - 80, h: 68, ta: 'start', va: 'top', size: 36, bg: p.bg, maxLines: 2 }, a: { x: 40, y: 790, w: W - 80, ta: 'start', size: 24 } }; }
    if (v === 1) { s.p(rect(40, 40, W - 80, H - 80), { s: p.ink, sw: 1.6, o: .85 }); mo(c, s, p, r, { x: 80, y: 130, w: W - 160, h: 480 }); s.p(ln(60, 630, W - 60, 630), { s: p.ink, sw: .8, o: .6 }); for (var k = 0; k < 4; k++)s.p(ln(70, 650 + k * 9, 70 + 60 + r() * 220, 650 + k * 9), { s: p.ink, sw: 1, o: .3 }); return { t: { x: 70, y: 56, w: W - 140, h: 64, ta: 'center', size: 34, bg: p.bg, maxLines: 2 }, a: { x: 70, y: 760, w: W - 140, ta: 'center', size: 23 } }; }
    s.p(circ(W / 2, 360, 230), { f: { g: 'r', cx: W / 2, cy: 360, r: 230, c: [[0, mix(p.a1, p.bg, .3)], [1, p.bg]] }, o: .65 }); mo(c, s, p, r, { x: 80, y: 130, w: W - 160, h: 460 });
    return { t: { x: 50, y: 640, w: W - 100, h: 150, ta: 'center', size: 46, bg: p.bg }, a: { x: 50, y: 812, w: W - 100, ta: 'center', size: 24 } };
  });
  ST('romantic', ['رومانسي فني', 'Romantic Artistic'], ['rose', 'blush', 'plum', 'ivory'], 'flowers', function (s, c, p, r, v) {
    s.p(rect(0, 0, W, H), { f: grad(p.bg, p.bg2) });
    if (v === 0) { s.p(circ(W / 2, 330, 250), { f: '#ffffff', o: .35 }); mo(c, s, p, r, { x: 40, y: 60, w: W - 80, h: 560 }); return { t: { x: 60, y: 630, w: W - 120, h: 150, ta: 'center', size: 50, bg: p.bg }, a: { x: 60, y: 808, w: W - 120, ta: 'center', size: 23 } }; }
    if (v === 1) { s.clip(arch(90, 70, W - 180, 520)); s.p(arch(90, 70, W - 180, 520), { f: p.bg2 }); mo(c, s, p, r, { x: 90, y: 70, w: W - 180, h: 520 }); s.end(); s.p(arch(90, 70, W - 180, 520), { s: p.a1, sw: 1.6 }); s.p(arch(100, 80, W - 200, 510), { s: p.a1, sw: .6, o: .6 }); return { t: { x: 60, y: 620, w: W - 120, h: 150, ta: 'center', size: 48, bg: p.bg }, a: { x: 60, y: 800, w: W - 120, ta: 'center', size: 23 } }; }
    mo(c, s, p, r, { x: 0, y: 0, w: W, h: H }); s.p(rrect(60, 330, W - 120, 270, 135), { f: p.bg, o: .92 }); return { t: { x: 120, y: 360, w: W - 240, h: 150, ta: 'center', size: 44, bg: p.bg }, a: { x: 120, y: 528, w: W - 240, ta: 'center', size: 21, bg: p.bg } };
  });
  ST('japanese', ['ياباني بسيط', 'Japanese-inspired'], ['matcha', 'ivory', 'mono', 'sand'], 'enso', function (s, c, p, r, v) {
    s.p(rect(0, 0, W, H), { f: p.bg });
    if (v === 0) { s.p(circ(W / 2, 330, 150), { f: p.a1, o: .93 }); for (var i = 0; i < 3; i++) { var pts = [[0, H - 220 + i * 40]], k; for (k = 1; k <= 8; k++)pts.push([W * k / 8, H - 260 + i * 40 - (k % 2 ? 1 : .3) * 90 * r()]); pts.push([W, H], [0, H]); s.p(poly(pts), { f: mix(p.a3, p.bg, .45 + i * .2), o: .7 }); } s.p(rect(W - 90, 60, 34, 34), { f: p.a1 }); return { t: { x: 60, y: 520, w: W - 120, h: 100, ta: 'center', size: 40, bg: mix(p.a3, p.bg, .5), maxLines: 2 }, a: { x: 60, y: 640, w: W - 120, ta: 'center', size: 20, bg: mix(p.a3, p.bg, .5) } }; }
    if (v === 1) { mo(c, s, p, r, { x: 70, y: 110, w: W - 140, h: 560 }); s.p(rect(W - 100, 740, 36, 36), { f: p.a1 }); return { t: { x: 60, y: 690, w: W - 200, h: 110, ta: 'start', size: 40, bg: p.bg, maxLines: 2 }, a: { x: 60, y: 830, w: W - 200, ta: 'start', size: 20 } }; }
    for (var j = 0; j < 7; j++) { var x = 70 + j * 76 + r() * 20; s.p(rect(x, 40, 10 + r() * 6, 650), { f: p.a3, o: .22 + r() * .25 }); for (var q = 1; q < 5; q++)s.p(rect(x - 2, 40 + q * 120 + r() * 20, 14, 5), { f: p.a3, o: .5 }); } s.p(circ(470, 150, 38), { f: p.a1 }); return { t: { x: 60, y: 690, w: W - 120, h: 100, ta: 'start', size: 40, bg: p.bg, maxLines: 2 }, a: { x: 60, y: 820, w: W - 120, ta: 'start', size: 20 } };
  });
  ST('colorful', ['معاصر ملوّن', 'Colorful Contemporary'], ['pop', 'blush', 'indigo', 'sage'], 'blocks', function (s, c, p, r, v) {
    s.p(rect(0, 0, W, H), { f: p.bg });
    if (v === 0) { s.p(circ(150, 190, 170), { f: p.a1 }); s.p(circ(430, 330, 210), { f: p.a2, o: .92 }); s.p(rect(0, 470, 250, 250), { f: p.a3, o: .95 }); s.p('M600 0V300A300 300 0 0 0 300 0Z', { f: p.ink, o: .9 }); return { t: { x: 40, y: 640, w: W - 80, h: 170, ta: 'start', va: 'bottom', size: 66, bg: p.bg, ls: 0 }, a: { x: 40, y: 828, w: W - 80, ta: 'start', size: 26, bg: p.bg } }; }
    if (v === 1) { mo(c, s, p, r, { x: 0, y: 40, w: W, h: 560 }); s.p(rect(0, 610, W, 290), { f: p.ink }); s.p(rect(0, 600, W, 12), { f: p.a1 }); return { t: { x: 40, y: 630, w: W - 80, h: 190, ta: 'start', size: 64, bg: p.ink, ink: p.bg }, a: { x: 40, y: 836, w: W - 80, ta: 'start', size: 24, bg: p.ink, ink: p.bg } }; }
    for (var i = 0; i < 6; i++)s.p(rect(0, i * 150, W, 150), { f: [p.a1, p.a2, p.a3, p.bg2, p.a2, p.a1][i], o: .9 }); s.p(circ(W / 2, 430, 200), { f: p.bg }); s.p(circ(W / 2, 430, 160), { s: p.ink, sw: 4 });
    return { t: { x: 160, y: 330, w: 280, h: 190, ta: 'center', size: 44, bg: p.bg, maxLines: 4 }, a: { x: 100, y: 790, w: W - 200, ta: 'center', size: 26, bg: p.a1 } };
  });
  // ---------- planning ----------
  var DEF = { style: 'auto', variant: -1, palette: 'auto', motif: 'auto', decor: 'auto', texture: 'auto', detail: 2, tfont: 'auto', tsize: 1, tlh: 1.18, tpos: 'auto', talign: 'auto', afont: 'auto', asize: 1, seed: 0 };
  function combos(an) { var out = [], st = (an.lex && an.lex.st) || LEX.general.st; st.forEach(function (s) { for (var v = 0; v < 3; v++)out.push([s, v]); }); STYLE_ORDER.forEach(function (s) { if (st.indexOf(s) < 0) for (var v = 0; v < 3; v++)out.push([s, v]); }); return out; }
  function plan(meta, cfg) {
    cfg = Object.assign({}, DEF, cfg || {}); var an = meta.analysis || analyze(meta), base = hash((meta.title || '') + '|' + (meta.author || '')), seed = cfg.seed | 0, r = rngOf(base + seed * 7919);
    var topRank = (an.lex && an.lex.st) || LEX.general.st, out = Object.assign({}, cfg);
    out.title = meta.title || ''; out.subtitle = meta.subtitle || ''; out.author = meta.author || '';
    var cb = combos(an), first = (base % topRank.length) * 3, pickC = cb[(first + seed) % Math.min(cb.length, 12)];
    out._autoStyle = cfg.style === 'auto'; out.style = cfg.style === 'auto' ? pickC[0] : cfg.style; out.variant = cfg.variant >= 0 ? cfg.variant : (cfg.style === 'auto' ? pickC[1] : (seed + (base % 3)) % 3);
    var S = STYLES[out.style] || STYLES.editorial, mlist = (an.lex && an.lex.mo) || [];
    out.motif = cfg.motif !== 'auto' ? cfg.motif : (mlist.length && (seed % 5 !== 4) ? mlist[(seed + (base >> 3)) % mlist.length] : S.motif);
    if (cfg.motif === 'auto' && cfg.style !== 'auto' && mlist.indexOf(S.motif) >= 0 && seed % 3 === 0) out.motif = S.motif;
    var plist = S.pal.slice(); (an.lex && an.lex.pa || []).forEach(function (x) { if (plist.indexOf(x) < 0 && seed % 2) plist.push(x); });
    out.palette = cfg.palette !== 'auto' ? cfg.palette : plist[(seed + (base >> 5)) % plist.length];
    out.tfont = cfg.tfont !== 'auto' ? cfg.tfont : ({ editorial: 'serif', geometric: 'bold', botanical: 'serif', classic: 'amiri', minimal: 'sans', architectural: 'bold', historical: 'amiri', finearts: 'serif', scientific: 'sans', romantic: 'serif', japanese: 'serif', colorful: 'bold' })[out.style];
    if (AR.test(out.title) && out.tfont === 'serif') out.tfont = 'amiri';
    out.decor = cfg.decor !== 'auto' ? cfg.decor : ((out.style === 'classic' || out.style === 'historical') ? 'none' : pick(r, ['none', 'none', 'dots', 'stars'])); out.texture = cfg.texture !== 'auto' ? cfg.texture : pick(r, ['paper', 'grain', 'none', 'linen']);
    if (out.style === 'minimal' || out.style === 'colorful' || out.style === 'geometric') { if (cfg.decor === 'auto') out.decor = 'none'; }
    out.pal = Object.assign({}, (PAL.filter(function (q) { return q.id === out.palette; })[0] || PAL[0])); out._rseed = (base + seed * 7919 + hash(out.style + out.variant)) >>> 0;
    return out;
  }
  function buildScene(cfg) {
    var s = new Scene(), p = cfg.pal, r = rngOf(cfg._rseed || 1), S = STYLES[cfg.style] || STYLES.editorial; p = Object.assign({}, p);
    var lay = S.f(s, cfg, p, r, cfg.variant | 0); decor(s, cfg, p, r, cfg.decor); texture(s, p, r, cfg.texture);
    var info = placeText(s, cfg, lay.t, lay.a); s.info = info; s.W = W; s.H = H; return s;
  }
  // ---------- renderers ----------
  function paintFill(x, f, sc) { if (!f) return null; if (typeof f === 'string') return f; var g = f.g === 'r' ? x.createRadialGradient(f.cx * sc, f.cy * sc, 0, f.cx * sc, f.cy * sc, f.r * sc) : x.createLinearGradient(f.x1 * sc, f.y1 * sc, f.x2 * sc, f.y2 * sc); f.c.forEach(function (q) { g.addColorStop(q[0], q[1]); }); return g; }
  function toCanvas(scene, width) {
    var k = width / W, cv = document.createElement('canvas'); cv.width = Math.round(width); cv.height = Math.round(H * k); var x = cv.getContext('2d'); x.scale(k, k);
    var sc1 = 1; scene.ops.forEach(function (o) {
      if (o.clip) { x.save(); x.clip(new Path2D(o.clip)); return; } if (o.end) { x.restore(); return; }
      if (o.text) { x.save(); x.globalAlpha = o.o == null ? 1 : o.o; x.direction = o.rtl ? 'rtl' : 'ltr'; x.font = o.wt + ' ' + o.size + 'px ' + o.font; x.fillStyle = o.f; x.textAlign = o.anchor === 'middle' ? 'center' : o.anchor; x.textBaseline = 'alphabetic'; try { x.letterSpacing = (o.ls || 0) + 'px'; } catch (e) { } x.fillText(o.caps ? o.s.toUpperCase() : o.s, o.x, o.y); x.restore(); return; }
      var pa = new Path2D(o.d); x.globalAlpha = o.o == null ? 1 : o.o; if (o.f) { x.fillStyle = paintFill(x, o.f, sc1); x.fill(pa); } if (o.s) { x.strokeStyle = o.s; x.lineWidth = o.sw || 1; x.setLineDash(o.dash ? o.dash.split(' ').map(Number) : []); x.lineJoin = 'round'; x.lineCap = 'round'; x.stroke(pa); x.setLineDash([]); } x.globalAlpha = 1;
    }); return cv;
  }
  function esc(t) { return String(t).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function toSVG(scene) {
    var defs = '', n = 0, out = '', clips = 0;
    function fillRef(f) { if (!f) return 'none'; if (typeof f === 'string') return f; var id = 'g' + (n++); defs += f.g === 'r' ? '<radialGradient id="' + id + '" gradientUnits="userSpaceOnUse" cx="' + f.cx + '" cy="' + f.cy + '" r="' + f.r + '">' : '<linearGradient id="' + id + '" gradientUnits="userSpaceOnUse" x1="' + f.x1 + '" y1="' + f.y1 + '" x2="' + f.x2 + '" y2="' + f.y2 + '">'; f.c.forEach(function (q) { defs += '<stop offset="' + q[0] + '" stop-color="' + q[1] + '"/>'; }); defs += f.g === 'r' ? '</radialGradient>' : '</linearGradient>'; return 'url(#' + id + ')'; }
    scene.ops.forEach(function (o) {
      if (o.clip) { var id = 'c' + (clips++); defs += '<clipPath id="' + id + '"><path d="' + o.clip + '"/></clipPath>'; out += '<g clip-path="url(#' + id + ')">'; return; } if (o.end) { out += '</g>'; return; }
      if (o.text) { out += '<text x="' + f1(o.x) + '" y="' + f1(o.y) + '" font-size="' + f1(o.size) + '" font-weight="' + o.wt + '" font-family=\'' + o.font.replace(/"/g, '') + '\' fill="' + o.f + '"' + (o.o != null ? ' fill-opacity="' + o.o + '"' : '') + ' text-anchor="' + (o.rtl ? (o.anchor === 'left' ? 'end' : o.anchor === 'right' ? 'start' : 'middle') : (o.anchor === 'left' ? 'start' : o.anchor === 'right' ? 'end' : 'middle')) + '"' + (o.rtl ? ' direction="rtl" unicode-bidi="embed"' : '') + (o.ls ? ' letter-spacing="' + o.ls + '"' : '') + '>' + esc(o.caps ? o.s.toUpperCase() : o.s) + '</text>'; return; }
      out += '<path d="' + o.d + '" fill="' + fillRef(o.f) + '"' + (o.s ? ' stroke="' + o.s + '" stroke-width="' + (o.sw || 1) + '" stroke-linejoin="round" stroke-linecap="round"' + (o.dash ? ' stroke-dasharray="' + o.dash + '"' : '') : '') + (o.o != null ? ' opacity="' + o.o + '"' : '') + '/>';
    });
    return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W * 2 + '" height="' + H * 2 + '"><defs>' + defs + '</defs>' + out + '</svg>';
  }
  function fonts() { return Promise.all(['500 40px "EB Garamond"', '700 40px Amiri', '400 40px Amiri', '500 40px "Plex UI"', '800 40px "Plex UI"'].map(function (f) { try { return document.fonts.load(f, 'Aaأب'); } catch (e) { return Promise.resolve(); } })).catch(function () { }); }
  function make(meta, cfg, width) { return fonts().then(function () { var c = plan(meta, cfg), sc = buildScene(c); return { cfg: c, scene: sc, canvas: toCanvas(sc, width || 600) }; }); }
  window.LiCover = { W: W, H: H, analyze: analyze, keywords: keywords, plan: plan, buildScene: buildScene, toCanvas: toCanvas, toSVG: toSVG, make: make, STYLES: STYLES, STYLE_ORDER: STYLE_ORDER, PALETTES: PAL, MOTIFS: MOTIFS, MOTIF_ORDER: MOTIF_ORDER, DEFAULTS: DEF, fonts: fonts };
})();

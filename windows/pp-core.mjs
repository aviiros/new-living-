// Pure helpers for reading pages with the PaddleOCR models (detector + recognizer) in plain JavaScript:
// image to tensor, text-box finding, CTC decoding, line / paragraph assembly. No Python and no extra runtime.

const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];
// Detector input: long side 1280 by default (was 960..1600 following the page size); a page whose small text may have been missed is read again at 1600 (see readPage).
export const DET_LONG = 1280, DET_RECOVER = 1600;
// Recognizer input is normalised to [-1, 1] ((x/255 - 0.5) / 0.5), so white paper is +1.0. The empty part on the right of a narrow line must be white paper too (it was 0 = mid grey).
export const REC_PAD = 1.0;
// A page is read again at DET_RECOVER when the median detected line is lower than this many pixels in the detector's picture (heuristic; the CI measurement prints the real medians).
export const SMALL_LINE = 14;

// Bilinear resize of a region of an RGBA image into a CHW float tensor in BGR order (as the models were trained).
// mode 'det': (x/255 - mean) / std     mode 'rec': (x/255 - 0.5) / 0.5
export function toTensor(img, region, dw, dh, mode, out, off, outW) {
  const { w: sw, h: sh, data, gray } = img, [x0, y0, x1, y1] = region || [0, 0, sw, sh];
  const rw = Math.max(1, x1 - x0), rh = Math.max(1, y1 - y0), plane = dh * (outW || dw), W = outW || dw;
  const t = out || new Float32Array(3 * plane), base = off || 0, fx = rw / dw, fy = rh / dh;
  const norm = mode === 'det' ? [(v, k) => (v / 255 - MEAN[k]) / STD[k]] [0] : (v) => (v / 255 - 0.5) / 0.5;
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(sh - 1, Math.max(0, y0 + (y + 0.5) * fy - 0.5)), iy = Math.floor(sy), jy = Math.min(sh - 1, iy + 1), wy = sy - iy;
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(sw - 1, Math.max(0, x0 + (x + 0.5) * fx - 0.5)), ix = Math.floor(sx), jx = Math.min(sw - 1, ix + 1), wx = sx - ix;
      if (gray) { // one byte per pixel (the page clean-up leaves a grey page): the same value feeds all three channels, no full-size RGBA copy is needed
        const a = iy * sw + ix, b = iy * sw + jx, c = jy * sw + ix, d = jy * sw + jx, v = (gray[a] * (1 - wx) + gray[b] * wx) * (1 - wy) + (gray[c] * (1 - wx) + gray[d] * wx) * wy;
        for (let k = 0; k < 3; k++) t[base + k * plane + y * W + x] = norm(v, k);
        continue;
      }
      const a = (iy * sw + ix) * 4, b = (iy * sw + jx) * 4, c = (jy * sw + ix) * 4, d = (jy * sw + jx) * 4;
      for (let k = 0; k < 3; k++) { // k = 0 is blue
        const ch = 2 - k, v = (data[a + ch] * (1 - wx) + data[b + ch] * wx) * (1 - wy) + (data[c + ch] * (1 - wx) + data[d + ch] * wx) * wy;
        t[base + k * plane + y * W + x] = norm(v, k);
      }
    }
  }
  return t;
}

// Size for the detector: long side `longSide` (default 1280), but never above what the page has (a tiny page is still enlarged to 960), both sides multiples of 32.
export function detSize(w, h, longSide) {
  const m = Math.max(w, h), L = Math.min(longSide || DET_LONG, Math.max(960, m)), r = L / m;
  const r32 = (v) => Math.max(32, Math.round(v * r / 32) * 32);
  return { dw: r32(w), dh: r32(h) };
}

export function dbBoxes(prob, dw, dh, o) {
  const thresh = o.thresh || 0.3, boxThresh = o.boxThresh || 0.6, unclip = o.unclip || 1.5, minSide = o.minSide || 3;
  const seen = new Uint8Array(dw * dh), stack = new Int32Array(dw * dh), boxes = [];
  for (let s = 0; s < dw * dh; s++) {
    if (seen[s] || prob[s] <= thresh) continue;
    let sp = 0, n = 0, sum = 0, minx = dw, miny = dh, maxx = 0, maxy = 0; stack[sp++] = s; seen[s] = 1;
    while (sp) {
      const p = stack[--sp], x = p % dw, y = (p - x) / dw; n++; sum += prob[p];
      if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y;
      if (x > 0 && !seen[p - 1] && prob[p - 1] > thresh) { seen[p - 1] = 1; stack[sp++] = p - 1; }
      if (x < dw - 1 && !seen[p + 1] && prob[p + 1] > thresh) { seen[p + 1] = 1; stack[sp++] = p + 1; }
      if (y > 0 && !seen[p - dw] && prob[p - dw] > thresh) { seen[p - dw] = 1; stack[sp++] = p - dw; }
      if (y < dh - 1 && !seen[p + dw] && prob[p + dw] > thresh) { seen[p + dw] = 1; stack[sp++] = p + dw; }
    }
    const w = maxx - minx + 1, h = maxy - miny + 1;
    if (n < 10 || Math.min(w, h) < minSide || sum / n < boxThresh) continue;
    const d = (w * h * unclip) / (2 * (w + h)); // grow the shrunk text area back to full size
    boxes.push([Math.max(0, minx - d), Math.max(0, miny - d), Math.min(dw, maxx + 1 + d), Math.min(dh, maxy + 1 + d), sum / n]);
    if (boxes.length >= (o.max || 1000)) break;
  }
  return boxes;
}

// Greedy CTC decoding of one sample: data (flat T x C), index 0 is the blank. Returns text in the order the model wrote it.
export function ctcDecode(data, off, T, C, chars) {
  let prev = -1, out = '', sum = 0, n = 0;
  for (let t = 0; t < T; t++) {
    const b = off + t * C; let best = 0, bv = data[b];
    for (let c = 1; c < C; c++) { const v = data[b + c]; if (v > bv) { bv = v; best = c; } }
    if (best !== 0 && best !== prev) { out += chars[best] == null ? '' : chars[best]; sum += bv; n++; }
    prev = best;
  }
  return { text: out, conf: n ? sum / n : 0 };
}

// Arabic models write in visual order (left to right as drawn). This puts it back in reading order (as PaddleOCR does).
// Units that keep their own left-to-right order: a Latin word or number (3.14, 12:30, a/b, 50%, Arabic-Indic digits too), and a Latin phrase
// ("iPhone 15 Pro": after a Latin letter the spaces and digits stay in the same run, as the bidi rules do). Everything else is one unit per
// character (a letter keeps its diacritics). Brackets and quotes are mirrored: drawn in an RTL line, the glyph is the mirror of the logical one.
const MIRROR = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«', '‹': '›', '›': '‹' };
const ALNUM = 'A-Za-z0-9\\u00C0-\\u024F\\u0660-\\u0669\\u06F0-\\u06F9';
const TOKEN = new RegExp('([' + ALNUM + ']+(?:[.,:/+\\-\'\u2019@_&=#\\u066B\\u066C][' + ALNUM + ']+)*[%\\u066A]?)|(\\s+)|([^])\\p{M}*', 'gu');
const HAS_LATIN = /[A-Za-z\u00C0-\u024F]/;
export function reverseVisual(s) {
  const parts = []; let m; TOKEN.lastIndex = 0;
  while ((m = TOKEN.exec(s))) parts.push(m[1] ? { t: m[1], k: 'w' } : m[2] ? { t: m[2], k: 's' } : { t: m[0], k: 'o' });
  const u = [];
  for (let i = 0; i < parts.length; i++) {
    let p = parts[i];
    if (p.k === 'w' && HAS_LATIN.test(p.t)) { // glue "word  word" after a Latin letter into one phrase
      let t = p.t;
      while (i + 2 < parts.length && parts[i + 1].k === 's' && parts[i + 2].k === 'w') { t += parts[i + 1].t + parts[i + 2].t; i += 2; }
      p = { t, k: 'w' };
    }
    u.push(p);
  }
  return u.reverse().map((p) => (p.k === 'o' && MIRROR[p.t]) || p.t).join('');
}

// The models do not always write in the same order. Three candidates: as is, the whole line reversed, or only the letters of each word reversed.
// Real Arabic text gives itself away: words start with "ال", never start with ة or ى, and end with ة ى ات ون ين.
const revWord = (w) => Array.from(w).reverse().join('');
const perWord = (t) => t.split(' ').map(revWord).join(' ');
export function orderScore(lines) {
  let sc = 0;
  for (const l of lines) for (const w0 of l.split(/\s+/)) {
    const w = w0.replace(/[^\u0621-\u064a]/g, ''); if (w.length < 2) continue;
    if (/^ال./.test(w) || /^(وال|بال|لل|فال)/.test(w)) sc += 2;
    if (/(ة|ى|ات|ون|ين|ان)$/.test(w)) sc += 1;
    if (/^[ةىءًٌٍ]/.test(w)) sc -= 3;
    if (/(لا|لاو|لابو)$/.test(w) && w.length > 3) sc -= 1;
  }
  return sc;
}
export function pickOrder(lines) { // returns a function that puts one raw line into reading order
  const c = [[(t) => reverseVisual(t), lines.map(reverseVisual)], [(t) => t, lines], [perWord, lines.map(perWord)]];
  let best = 0, bs = -1e9; c.forEach((x, i) => { const v = orderScore(x[1]); if (v > bs + 1) { bs = v; best = i; } });
  return c[best][0];
}
export const arabicShare = (s) => { const L = (s.match(/\p{L}/gu) || []).length; if (!L) return 0; return (s.match(/[؀-ۿݐ-ݿﭐ-﷿ﹰ-﻿]/g) || []).length / L; };
export const letters = (s) => (s.match(/\p{L}/gu) || []).length;

// Boxes with text -> Markdown. rtl: Arabic reading order (right to left).
// lines are grouped by height, paragraphs by the gap between lines and by the indent of the first line; big short lines become headings.
export function toMarkdown(items, rtl) {
  const it = items.filter((x) => x.text && x.text.trim());
  if (!it.length) return '';
  const hs = it.map((x) => x.box[3] - x.box[1]).sort((a, b) => a - b), medH = hs[Math.floor(hs.length / 2)] || 20;
  it.sort((a, b) => (a.box[1] + a.box[3]) - (b.box[1] + b.box[3]));
  const lines = [];
  for (const x of it) {
    const cy = (x.box[1] + x.box[3]) / 2, L = lines[lines.length - 1];
    if (L && Math.abs(cy - L.cy) < Math.max(x.box[3] - x.box[1], L.h) * 0.5) { L.parts.push(x); L.cy = (L.cy * (L.parts.length - 1) + cy) / L.parts.length; L.h = Math.max(L.h, x.box[3] - x.box[1]); }
    else lines.push({ parts: [x], cy, h: x.box[3] - x.box[1] });
  }
  for (const L of lines) {
    L.parts.sort((a, b) => (rtl ? b.box[0] - a.box[0] : a.box[0] - b.box[0]));
    L.text = L.parts.map((p) => p.text.trim()).join(' ');
    L.x0 = Math.min(...L.parts.map((p) => p.box[0])); L.x1 = Math.max(...L.parts.map((p) => p.box[2]));
    L.top = Math.min(...L.parts.map((p) => p.box[1])); L.bot = Math.max(...L.parts.map((p) => p.box[3]));
  }
  const edge = rtl ? Math.max(...lines.map((l) => l.x1)) : Math.min(...lines.map((l) => l.x0)), paras = []; let cur = null, prev = null;
  for (const L of lines) {
    const big = L.h > medH * 1.45 && L.text.length < 90, gap = prev ? L.top - prev.bot : 0, indent = rtl ? edge - L.x1 : L.x0 - edge;
    const newPara = !cur || big || cur.head || gap > medH * 0.9 || indent > medH * 1.3;
    if (newPara) { cur = { head: big, text: L.text }; paras.push(cur); }
    else cur.text = /[-­]$/.test(cur.text) && !rtl ? cur.text.slice(0, -1) + L.text : cur.text + ' ' + L.text;
    prev = L;
  }
  return paras.map((p) => (p.head ? '## ' : '') + p.text).join('\n\n');
}

// ---- The whole page reader, shared by the Windows reader process and the in-page reader (Android):
// env = { Tensor, session(key) -> Promise<InferenceSession>, chars(key) -> [string], conf(key) -> PostProcess settings }
// spec.pipelines = { latin|arabic: { det, detYml, rec, recYml, reverse } } (keys name the files)
export function makeReader(env) {
  const free = (t) => { try { if (t && t.dispose) t.dispose(); } catch (e) { /* nothing to release */ } };
  // Share of dark pixels (sampled): tells an empty page from a page whose text the detector missed.
  const inkShare = (img) => {
    const { w, h, data, gray } = img, st = Math.max(1, Math.floor(Math.sqrt(w * h / 40000))); let n = 0, d = 0;
    for (let y = 0; y < h; y += st) for (let x = 0; x < w; x += st) { const v = gray ? gray[y * w + x] : (data[(y * w + x) * 4] + data[(y * w + x) * 4 + 1] + data[(y * w + x) * 4 + 2]) / 3; n++; if (v < 110) d++; }
    return n ? d / n : 0;
  };
  async function detect(img, P, long) {
    const post = env.conf(P.detYml) || {}, { dw, dh } = detSize(img.w, img.h, long), s = await env.session(P.det);
    const x = new env.Tensor('float32', toTensor(img, null, dw, dh, 'det'), [1, 3, dh, dw]);
    const out = await s.run({ [s.inputNames[0]]: x }), res = out[s.outputNames[0]], prob = res.data;
    const bx = dbBoxes(prob, dw, dh, { thresh: post.thresh, boxThresh: post.box_thresh, unclip: post.unclip_ratio, max: post.max_candidates });
    free(x); free(res);
    const hs = bx.map((b) => b[3] - b[1]).sort((p, q) => p - q), med = hs.length ? hs[hs.length >> 1] : 0, fx = img.w / dw, fy = img.h / dh;
    // small text: the median line is under SMALL_LINE px high in the detector's picture, or nothing was found on a page that has ink
    const small = hs.length ? med < SMALL_LINE : inkShare(img) > 0.002;
    return { small, boxes: bx.map((b) => [Math.max(0, Math.floor(b[0] * fx)), Math.max(0, Math.floor(b[1] * fy)), Math.min(img.w, Math.ceil(b[2] * fx)), Math.min(img.h, Math.ceil(b[3] * fy))]).filter((b) => b[2] - b[0] > 4 && b[3] - b[1] > 4) };
  }
  async function recognize(img, boxes, recKey, ymlKey, pad) {
    const s = await env.session(recKey), ch = env.chars(ymlKey), H = 48, res = new Array(boxes.length);
    const order = boxes.map((b, i) => i).sort((a, b) => (boxes[a][2] - boxes[a][0]) / (boxes[a][3] - boxes[a][1]) - (boxes[b][2] - boxes[b][0]) / (boxes[b][3] - boxes[b][1]));
    for (let i = 0; i < order.length; i += 6) {
      const grp = order.slice(i, i + 6), ratios = grp.map((k) => (boxes[k][2] - boxes[k][0]) / (boxes[k][3] - boxes[k][1]));
      const W = Math.min(3200, Math.max(320, Math.ceil(H * Math.max(...ratios)))), data = new Float32Array(grp.length * 3 * H * W).fill(pad);
      grp.forEach((k, j) => { const w = Math.min(W, Math.max(8, Math.ceil(H * ratios[j]))); toTensor(img, boxes[k], w, H, 'rec', data, j * 3 * H * W, W); });
      const x = new env.Tensor('float32', data, [grp.length, 3, H, W]), out = await s.run({ [s.inputNames[0]]: x }), o = out[s.outputNames[0]], [B, T, Cn] = o.dims;
      grp.forEach((k, j) => { const r = ctcDecode(o.data, j * T * Cn, T, Cn, ch); res[k] = { text: r.text, conf: r.conf }; });
      free(x); free(o);
    }
    return res;
  }
  // up to n boxes spread over the page from top to bottom: enough text to tell the script without reading everything twice
  const sample = (boxes, n) => { const o = boxes.map((b, i) => i).sort((a, b) => boxes[a][1] - boxes[b][1]); if (o.length <= n) return o; const r = []; for (let i = 0; i < n; i++) r.push(o[Math.floor(i * o.length / n)]); return r; };
  const mk = (boxes, rs) => boxes.map((b, i) => ({ box: b, text: rs[i].text, conf: rs[i].conf }));
  const fixOrder = (rs) => { const f = pickOrder(rs.map((x) => x.text)); rs.forEach((x) => { x.text = f(x.text); }); };

  // One read of the page with the detector at `long` px. lang = auto | ar | latin
  async function core(img, lang, spec, long) {
    const A = spec.pipelines.arabic, L = spec.pipelines.latin, pad = spec.recPad == null ? REC_PAD : spec.recPad, st = { dets: 0, recLines: 0, small: false };
    const det = async (P) => { const r = await detect(img, P, long); st.dets++; st.small = r.small; return r.boxes; };
    const rec = async (boxes, P) => { st.recLines += boxes.length; return boxes.length ? recognize(img, boxes, P.rec, P.recYml, pad) : []; };
    let script = lang === 'ar' ? 'arabic' : (lang === 'latin' ? 'latin' : 'auto'), items = [];
    if (script === 'latin') { const bx = await det(L); items = mk(bx, await rec(bx, L)); }
    else if (script === 'arabic') { const bx = await det(A), rs = await rec(bx, A); if (A.reverse !== false) fixOrder(rs); items = mk(bx, rs); }
    else {
      // auto: ONE detection (spec.autoDet = 'latin' uses the Latin-pack detector, which is what the Android app asks for; otherwise the Arabic-pack one, as the Windows reader does), then a few lines spread over the page are read with the Arabic recognizer to tell the script. Only the boxes are shared:
      // a Latin page is read once with the Latin recognizer, an Arabic page once with the Arabic one (no second full pass).
      const bx = await det(spec.autoDet === 'latin' ? L : A), sIdx = sample(bx, 8), srs = await rec(sIdx.map((i) => bx[i]), A), sText = srs.map((x) => x.text).join(' ');
      if (letters(sText) >= 8 && arabicShare(sText) < 0.1) {
        script = 'latin'; items = mk(bx, await rec(bx, L));
        // a few Arabic lines on a Latin page: the lines the Latin recognizer is unsure about get a second look with the Arabic one
        const low = items.map((x, i) => i).filter((i) => items[i].conf < 0.6);
        if (low.length) {
          const ars = await rec(low.map((i) => bx[i]), A); if (A.reverse !== false) fixOrder(ars);
          low.forEach((i, j) => { if (arabicShare(ars[j].text) >= 0.5 && ars[j].conf > items[i].conf + 0.1) items[i] = { box: bx[i], text: ars[j].text, conf: ars[j].conf }; });
        }
      } else {
        script = 'arabic';
        const seen = new Set(sIdx), rest = bx.map((b, i) => i).filter((i) => !seen.has(i)), rrs = await rec(rest.map((i) => bx[i]), A), rs = new Array(bx.length);
        sIdx.forEach((i, j) => { rs[i] = srs[j]; }); rest.forEach((i, j) => { rs[i] = rrs[j]; });
        if (A.reverse !== false) fixOrder(rs);
        items = mk(bx, rs);
        const idx = items.map((x, i) => i).filter((i) => letters(items[i].text) >= 3 && arabicShare(items[i].text) < 0.3);
        if (idx.length) { const lrs = await rec(idx.map((i) => items[i].box), L); idx.forEach((i, j) => { if (lrs[j].conf >= items[i].conf - 0.02) items[i] = Object.assign(items[i], lrs[j]); }); }
      }
    }
    items = items.filter((x) => x.conf >= 0.3 && x.text.trim());
    const mean = items.length ? items.reduce((a, x) => a + x.conf, 0) / items.length : 0;
    return { items, script, mean, small: st.small, dets: st.dets, recLines: st.recLines };
  }
  // img = { w, h, data (RGBA) } or { w, h, gray (1 byte per pixel) }; lang = auto | ar | latin
  // spec.detLong / spec.recPad / spec.noRecover / spec.autoDet: only for measuring (the defaults are what the app uses)
  return async function readPage(img, lang, spec) {
    const t0 = Date.now(), long = spec.detLong || DET_LONG, m = Math.max(img.w, img.h);
    let r = await core(img, lang, spec, long), dets = r.dets, recLines = r.recLines, recovered = false;
    // recovery: small text or a weak read on a page bigger than the first detector size -> read again with the detector at 1600 and keep the better read
    if (!spec.noRecover && long < DET_RECOVER && m > long * 1.05 && (r.small || (r.items.length && r.mean < 0.55))) {
      const r2 = await core(img, lang, spec, DET_RECOVER); dets += r2.dets; recLines += r2.recLines;
      if (r2.items.length > r.items.length || r2.mean > r.mean) { r = r2; recovered = true; }
    }
    const items = r.items;
    return { md: toMarkdown(items, r.script === 'arabic'), lines: items.length, script: r.script, ms: Date.now() - t0, w: img.w, h: img.h, dets, recLines, recovered, rows: items.map((x) => ({ t: x.text, b: x.box })) };
  };
}
// dictionary of a recognizer from its settings: blank first, space last
export const charsOf = (conf) => [''].concat(((conf.PostProcess || {}).character_dict || []).map(String), [' ']);

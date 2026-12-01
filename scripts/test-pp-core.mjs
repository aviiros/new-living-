// Focused tests of the shared OCR core (web-src/pp-core.mjs): padding value, one detection in auto mode, detector sizes + recovery, reverseVisual.
// Fake sessions only: this checks the logic of the pipeline, NOT the accuracy of the real models (see test-pp-web.js, which runs them in Chromium on CI).
import fs from 'fs';
const C = await import(new URL('../web-src/pp-core.mjs', import.meta.url).href);
let fail = 0; const ok = (c, m) => { if (!c) { fail++; console.log('FAIL', m); } else console.log('ok  ', m); };
const eq = (a, b, m) => ok(JSON.stringify(a) === JSON.stringify(b), m + (JSON.stringify(a) === JSON.stringify(b) ? '' : '  got ' + JSON.stringify(a) + ' want ' + JSON.stringify(b)));

// 1) windows/ copy identical
ok(fs.readFileSync(new URL('../web-src/pp-core.mjs', import.meta.url), 'utf8') === fs.readFileSync(new URL('../windows/pp-core.mjs', import.meta.url), 'utf8'), 'windows/pp-core.mjs is identical');

// 2) toTensor: gray path == RGBA path, white = +1.0 in rec mode
{
  const w = 40, h = 20, gray = new Uint8Array(w * h).map((_, i) => (i * 7) % 256), data = new Uint8ClampedArray(w * h * 4);
  gray.forEach((v, i) => { data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v; data[i * 4 + 3] = 255; });
  const a = C.toTensor({ w, h, data }, [2, 2, 30, 18], 24, 12, 'rec'), b = C.toTensor({ w, h, gray }, [2, 2, 30, 18], 24, 12, 'rec');
  ok(a.every((v, i) => Math.abs(v - b[i]) < 1e-6), 'gray fast path gives the same tensor as the RGBA path');
  const white = C.toTensor({ w: 4, h: 4, gray: new Uint8Array(16).fill(255) }, null, 4, 4, 'rec');
  ok(white.every((v) => Math.abs(v - 1) < 1e-6), 'white pixel normalises to +1.0');
}

// fake env
function fakeEnv(opts) {
  const log = { det: [], recIn: [], recCount: {} };
  const detMap = (dw, dh, boxes) => { const p = new Float32Array(dw * dh); for (const [x0, y0, x1, y1] of boxes) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) p[y * dw + x] = 0.95; return p; };
  const chars = ['', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'ا', 'ب', 'ت', 'ك', ' '];
  const sessions = {
    detA: { inputNames: ['x'], outputNames: ['o'], run: async (f) => { const [, , dh, dw] = f.x.dims; log.det.push(['detA', dw, dh]); const s = dw / 1000; return { o: { data: detMap(dw, dh, opts.boxes(s, dw, dh)), dispose() {} } }; } },
    detL: { inputNames: ['x'], outputNames: ['o'], run: async (f) => { const [, , dh, dw] = f.x.dims; log.det.push(['detL', dw, dh]); const s = dw / 1000; return { o: { data: detMap(dw, dh, opts.boxes(s, dw, dh)), dispose() {} } }; } },
  };
  const rec = (key, tokens) => ({ inputNames: ['x'], outputNames: ['o'], run: async (f) => {
    const [B, , H, W] = f.x.dims; log.recIn.push({ key, B, W, tensor: f.x.data }); log.recCount[key] = (log.recCount[key] || 0) + B;
    const T = 10, C2 = chars.length, d = new Float32Array(B * T * C2);
    for (let b = 0; b < B; b++) for (let t = 0; t < T; t++) { const ci = tokens[(t) % tokens.length]; d[(b * T + t) * C2 + (t % 2 ? 0 : ci)] = 0.9; }
    return { o: { dims: [B, T, C2], data: d, dispose() {} } };
  } });
  sessions.recA = rec('recA', [9, 10, 11, 12]);  // Arabic letters
  sessions.recL = rec('recL', [1, 2, 3, 4]);     // Latin letters
  return { log, env: { Tensor: class { constructor(t, data, dims) { this.type = t; this.data = data; this.dims = dims; } dispose() {} }, session: async (k) => sessions[k], chars: () => chars, conf: () => ({ thresh: 0.3, box_thresh: 0.5, unclip_ratio: 1.5, max_candidates: 100 }) } };
}
const spec = { pipelines: { arabic: { det: 'detA', detYml: 'y', rec: 'recA', recYml: 'y', reverse: true }, latin: { det: 'detL', detYml: 'y', rec: 'recL', recYml: 'y', reverse: false } } };
const page = (w, h) => ({ w, h, gray: new Uint8Array(w * h).fill(255) });
const rowsOf = (n, hh) => (s, dw, dh) => Array.from({ length: n }, (_, i) => [Math.round(dw * 0.1), Math.round(dh * (0.1 + i * 0.09)), Math.round(dw * 0.8), Math.round(dh * (0.1 + i * 0.09)) + hh]);

// 3) padding: the empty right part of a narrow line is white (+1.0), real pixels are not touched
{
  const { env, log } = fakeEnv({ boxes: (s, dw, dh) => [[10, 10, 60, 40], [10, 60, dw - 10, 90]] });
  const img = page(1000, 800); await C.makeReader(env)(img, 'latin', Object.assign({ noRecover: true }, spec));
  const t = log.recIn[0], H = 48, W = t.W, plane = H * W; // batch holds both lines; the narrow one is first (sorted by ratio)
  const narrow = 0; let pads = 0, padWrong = 0;
  const wUsed = Math.min(W, Math.max(8, Math.ceil(H * (50 / 30))));
  for (let k = 0; k < 3; k++) for (let y = 0; y < H; y++) for (let x = wUsed; x < W; x++) { pads++; if (Math.abs(t.tensor[narrow * 3 * plane + k * plane + y * W + x] - 1) > 1e-6) padWrong++; }
  ok(pads > 0 && padWrong === 0, 'recognizer padding is +1.0 (white) on all channels: ' + pads + ' padded values checked');
  const real = t.tensor[narrow * 3 * plane + 5 * W + 2];
  ok(Math.abs(real - 1) < 1e-6, 'a white pixel of the line itself is also +1.0');
  const z = fakeEnv({ boxes: (s, dw, dh) => [[10, 10, 60, 40]] }); await C.makeReader(z.env)(page(1000, 800), 'latin', Object.assign({ noRecover: true, recPad: 0 }, spec));
  ok(z.log.recIn[0].tensor[3 * 3 * 48 * 320 - 1] === 0 || z.log.recIn[0].tensor[z.log.recIn[0].tensor.length - 1] === 0, 'spec.recPad = 0 still available for measuring (old behaviour)');
}

// 4) detector sizes
{
  eq(C.detSize(2000, 1500), { dw: 1280, dh: 960 }, 'default detector long side is 1280 for a large page');
  eq(C.detSize(2000, 1500, 1600), { dw: 1600, dh: 1216 }, 'recovery size 1600');
  eq(C.detSize(500, 400), { dw: 960, dh: 768 }, 'a tiny page is still enlarged to 960');
  ok(C.detSize(3000, 3000).dw % 32 === 0 && C.detSize(1234, 777).dh % 32 === 0, 'sides are multiples of 32');
}

// 5) auto mode: ONE detection; Latin page -> Latin recognizer only; Arabic page -> Arabic recognizer only
{
  const big = { w: 1800, h: 1400 }, mk = () => page(big.w, big.h);
  let e = fakeEnv({ boxes: (s, dw, dh) => rowsOf(10, 40)(s, dw, dh) });
  // make Latin look-alike: the Arabic recognizer is a fake that returns Arabic letters, so give a spec whose "arabic" recognizer returns Latin
  const latinPage = fakeEnv({ boxes: (s, dw, dh) => rowsOf(10, 40)(s, dw, dh) });
  const sp2 = JSON.parse(JSON.stringify(spec)); sp2.pipelines.arabic.rec = 'recL'; sp2.pipelines.latin.rec = 'recL';
  let r = await C.makeReader(latinPage.env)(mk(), 'auto', Object.assign({ noRecover: true }, sp2));
  ok(r.dets === 1 && latinPage.log.det.length === 1, 'auto on a Latin page: exactly one detection (was: two full passes)');
  ok(r.script === 'latin', 'auto detects the Latin page');
  const arPage = fakeEnv({ boxes: (s, dw, dh) => rowsOf(10, 40)(s, dw, dh) });
  r = await C.makeReader(arPage.env)(mk(), 'auto', Object.assign({ noRecover: true }, spec));
  ok(r.dets === 1 && arPage.log.det.length === 1 && r.script === 'arabic', 'auto on an Arabic page: one detection, script arabic');
  ok(!arPage.log.recCount.recL, 'Arabic page: the Latin recognizer is not run when every line is Arabic');
  ok((arPage.log.recCount.recA || 0) === r.lines, 'Arabic page: every line is recognized once by the Arabic recognizer (' + arPage.log.recCount.recA + ' for ' + r.lines + ' lines)');
  // manual choice keeps its own pipeline
  const m1 = fakeEnv({ boxes: (s, dw, dh) => rowsOf(4, 40)(s, dw, dh) }); r = await C.makeReader(m1.env)(mk(), 'ar', Object.assign({ noRecover: true }, spec));
  ok(r.script === 'arabic' && m1.log.det[0][0] === 'detA' && !m1.log.recCount.recL, 'manual Arabic: Arabic detector + recognizer only');
  const m2 = fakeEnv({ boxes: (s, dw, dh) => rowsOf(4, 40)(s, dw, dh) }); r = await C.makeReader(m2.env)(mk(), 'latin', Object.assign({ noRecover: true }, spec));
  ok(r.script === 'latin' && m2.log.det[0][0] === 'detL' && !m2.log.recCount.recA, 'manual Latin: Latin detector + recognizer only');
}

// 6) recovery path at 1600 for small text, not for normal text, not for empty pages
{
  const small = fakeEnv({ boxes: (s, dw, dh) => rowsOf(14, 4)(s, dw, dh) }); // lines ~8 px high at 1280
  const r = await C.makeReader(small.env)(page(2000, 1500), 'ar', spec);
  ok(small.log.det.length === 2 && small.log.det[0][1] === 1280 && small.log.det[1][1] === 1600, 'small text: detector runs at 1280 then again at 1600: ' + JSON.stringify(small.log.det.map((d) => d[1])));
  const norm = fakeEnv({ boxes: (s, dw, dh) => rowsOf(10, 40)(s, dw, dh) });
  await C.makeReader(norm.env)(page(2000, 1500), 'ar', spec);
  ok(norm.log.det.length === 1, 'normal text: no recovery pass');
  const blank = fakeEnv({ boxes: () => [] });
  await C.makeReader(blank.env)(page(2000, 1500), 'ar', spec);
  ok(blank.log.det.length === 1, 'empty white page: no recovery pass');
  const ink = page(2000, 1500); for (let i = 0; i < ink.gray.length; i += 5) ink.gray[i] = 0;
  const lost = fakeEnv({ boxes: () => [] }); await C.makeReader(lost.env)(ink, 'ar', spec);
  ok(lost.log.det.length === 2, 'page with ink but no boxes found: recovery pass runs');
  const sm = fakeEnv({ boxes: rowsOf(10, 40) }); await C.makeReader(sm.env)(page(1200, 900), 'ar', Object.assign({}, spec));
  ok(sm.log.det.length === 1, 'page not larger than 1280: never a second pass');
}

// 7) reverseVisual
{
  const R = C.reverseVisual;
  eq(R('.2020 ةملك'), 'كلمة 2020.', 'final full stop goes to the end, number stays whole');
  eq(R('(2020) ةملك'), 'كلمة (2020)', 'brackets around a number come out as ( ... ) in reading order');
  eq(R('ةملك ،ةملك'), 'كلمة، كلمة', 'Arabic comma stays attached to the word before it');
  eq(R('«ةملك»'), '«كلمة»', 'guillemets are mirrored back');
  eq(R('[ةملك]'), '[كلمة]', 'square brackets');
  eq(R('iPhone 15 ةملك'), 'كلمة iPhone 15', 'Latin phrase with number keeps its order');
  eq(R('15 ةملك 21'), '21 كلمة 15', 'two separate numbers swap places (right-to-left reading)');
  eq(R('٣٫١٤ ةملك'), 'كلمة ٣٫١٤', 'Arabic-Indic number with decimal mark is not reversed');
  eq(R('12:30 ةملك'), 'كلمة 12:30', 'time keeps its order');
  eq(R('50% ةملك'), 'كلمة 50%', 'percent sign stays on the number');
  eq(R('?ةملك'), 'كلمة?', 'question mark at the left end goes to the end');
  eq(R('ةملك'), 'كلمة', 'plain word');
  eq(R(''), '', 'empty');
  eq(R('Hello'), 'Hello', 'pure Latin word is untouched');
  // mark stays after its base letter: visual "ل ك" + fatha on kaf  -> logical kaf+fatha first
  eq(R('لكَ'), 'كَل', 'a diacritic stays with its base letter when the line is reversed');
}
console.log(fail ? fail + ' FAILED' : 'ALL OK'); process.exit(fail ? 1 : 0);

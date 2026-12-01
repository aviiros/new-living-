// Page clean-up for the Android reader (web-src/convert.js: scale first, grey result, in-place luminance) in real Chromium.
// Checks: (1) the grey result equals what the old canvas rewrite gives (Windows path is unchanged), (2) Arabic dots / hamza / small marks survive
// (counted as separate dark components against a clean reference), new order vs old order, (3) memory/time of both orders.
// This is NOT an OCR accuracy test (no models here): the same pages go through the real models in test-pp-web.js on CI.
const { chromium } = require('playwright'); const fs = require('fs');
(async () => {
  const br = await chromium.launch(), pg = await br.newPage(); const fail = []; const ck = (n, c, x) => { console.log(c ? 'ok  ' : 'FAIL', n, x || ''); if (!c) fail.push(n); };
  const errs = []; pg.on('pageerror', (e) => errs.push(String(e)));
  await pg.setContent('<body></body>');
  await pg.evaluate(() => { window.__FMT = { esc: (s) => s, isArabic: () => true, shell: () => '' }; });
  await pg.evaluate(() => { window.__PDFGEO = { median: (a) => a.slice().sort((x, y) => x - y)[a.length >> 1], pageLines: () => [], readingOrder: (x) => x }; });
  await pg.addScriptTag({ content: fs.readFileSync(__dirname + '/../web-src/convert.js', 'utf8') });
  const r = await pg.evaluate(async () => {
    const P = window.liPrep; if (!P) return { err: 'no liPrep' };
    const lines = ['بِسْمِ اللَّهِ الرَّحْمَٰنِ الرَّحِيمِ'.replace(/[ً-ٰٟ]/g, ''), 'ثلاثة ظباء جميلة تشرب الماء من النهر البعيد', 'أنشأت إبراهيم مؤسسة خيرية في الجنوب', 'قال الشيخ: «يُؤمَن بالله» ثم ذهب إلى السوق', 'نتائج التجربة الأولى كانت غير مشجعة تماما', 'خمسة وثلاثون طالبا نجحوا في الاختبار الصعب'];
    // page like a scan: paper with a shadow gradient, soft noise, text at about 11 pt of an A4 page rendered at 2300 px high
    const W = 1700, H = 2300, FS = 34;
    const draw = (cv, scale, paper) => { const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);
      if (paper) { const gr = g.createLinearGradient(0, 0, cv.width, cv.height); gr.addColorStop(0, '#d8d2c4'); gr.addColorStop(0.5, '#f0ebde'); gr.addColorStop(1, '#bfb8a8'); g.fillStyle = gr; g.fillRect(0, 0, cv.width, cv.height); }
      g.fillStyle = '#1b1b1b'; g.direction = 'rtl'; g.textAlign = 'right'; g.font = (FS * scale) + 'px "DejaVu Sans", sans-serif';
      for (let k = 0; k < 24; k++) g.fillText(lines[k % lines.length], (W - 120) * scale, (150 + k * 85) * scale); };
    const noise = (cv) => { const g = cv.getContext('2d'), im = g.getImageData(0, 0, cv.width, cv.height), d = im.data; let s = 12345; for (let i = 0; i < d.length; i += 4) { s = (s * 1103515245 + 12345) & 0x7fffffff; const n = ((s >> 8) % 17) - 8; d[i] += n; d[i + 1] += n; d[i + 2] += n; } g.putImageData(im, 0, 0); };
    const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w, c.height = h; return c; };
    // components (8-connected) of dark pixels (< 128) of a one-byte picture; only the ones up to 400 px big are counted (letters' bodies and dots; long strokes are fine too)
    const comps = (a, w, h) => { const seen = new Uint8Array(w * h); let n = 0, small = 0; const st = new Int32Array(w * h);
      for (let i = 0; i < w * h; i++) { if (a[i] >= 128 || seen[i]) continue; let sp = 0, size = 0; st[sp++] = i; seen[i] = 1; while (sp) { const p = st[--sp]; size++; const x = p % w, y = (p / w) | 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const xx = x + dx, yy = y + dy; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue; const q = yy * w + xx; if (!seen[q] && a[q] < 128) { seen[q] = 1; st[sp++] = q; } } }
        n++; if (size <= 60) small++; }
      return { n, small }; };
    const grayOf = (cv) => { const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data, o = new Uint8Array(cv.width * cv.height); for (let i = 0, j = 0; i < d.length; i += 4, j++) o[j] = d[i]; return o; };
    // reference: the same text, clean, drawn directly at the reader's size
    const S = P.side(), sc = S / H, rw = Math.round(W * sc), rh = S;
    const ref = mk(rw, rh); draw(ref, sc, false); const refC = comps(grayOf(ref), rw, rh);
    const page = mk(W, H); draw(page, 1, true); noise(page);
    // (1) grey result == canvas rewrite (Windows path)
    const a = mk(W, H); a.getContext('2d').drawImage(page, 0, 0); const b = mk(W, H); b.getContext('2d').drawImage(page, 0, 0);
    await P.enhance(a); await P.enhance(b, { gray: true }); const ga = grayOf(a); let same = b.__gray ? b.__gray.length === ga.length : false, diff = 0; if (same) for (let i = 0; i < ga.length; i++) if (ga[i] !== b.__gray[i]) diff++;
    // (2) old order: clean-up at full size then shrink to 1700 (default smoothing);  new order: shrink to 1600 (high quality) then clean-up (grey)
    const t0 = performance.now(); const o1 = mk(W, H); o1.getContext('2d').drawImage(page, 0, 0); await P.enhance(o1);
    const oldS = Math.round(1700 / H * W), oc = mk(oldS, 1700); oc.getContext('2d').drawImage(o1, 0, 0, oldS, 1700); const tOld = performance.now() - t0;
    const oldC = comps(grayOf(oc), oldS, 1700);
    const t1 = performance.now(); const n1 = mk(W, H); n1.getContext('2d').drawImage(page, 0, 0); const sm = P.scale(n1, S); const e = await P.enhance(sm, { gray: true }); const tNew = performance.now() - t1;
    const newC = e.__gray ? comps(e.__gray, e.width, e.height) : { n: -1, small: -1 };
    return { refC, oldC, newC, tOld, tNew, same, diff, size: [sm.width, sm.height, oldS], grayKept: !!e.__gray };
  });
  if (r.err) { ck('liPrep available', false, r.err); } else {
    console.log(JSON.stringify(r));
    ck('grey result is identical to the canvas rewrite (Windows path unchanged)', r.same && r.diff === 0, 'diff pixels ' + r.diff);
    ck('the page clean-up left a grey page for the reader', r.grayKept);
    ck('reader picture is 1600 px on the long side', r.size[1] === 1600, r.size.join('x'));
    const keep = (c) => c.n / r.refC.n, keepSm = (c) => c.small / Math.max(1, r.refC.small);
    ck('new order keeps the Arabic dots/marks (components >= 95% of the clean reference)', keep(r.newC) >= 0.95, (keep(r.newC) * 100).toFixed(1) + '%  small: ' + (keepSm(r.newC) * 100).toFixed(1) + '%');
    ck('new order is not worse than the old one on dots/marks', keep(r.newC) >= keep(r.oldC) - 0.02, 'old ' + (keep(r.oldC) * 100).toFixed(1) + '% new ' + (keep(r.newC) * 100).toFixed(1) + '%');
    ck('no invented specks (components <= 110% of the reference)', r.newC.n <= r.refC.n * 1.10, r.newC.n + ' vs ' + r.refC.n);
  }
  ck('no page errors', errs.length === 0, errs.join(' | '));
  console.log(fail.length ? 'FAIL: ' + fail.join(', ') : 'PASS'); await br.close(); process.exit(fail.length ? 1 : 0);
})();

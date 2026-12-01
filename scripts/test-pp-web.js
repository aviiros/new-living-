// Reads drawn test pages with the in-page PaddleOCR reader (the Android code path) in Chromium, and checks accuracy.
// Run after "npm install" and "node scripts/prepare-www.js"; needs internet (models come from Hugging Face).
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const T = require('../windows/pp-testdata.js'), YAML = require('yaml');
const root = path.join(__dirname, '..', 'www');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' };
const srv = http.createServer((q, r) => { let f = path.join(root, decodeURIComponent(q.url.split('?')[0])); if (f.endsWith(path.sep) || !fs.existsSync(f)) f = path.join(root, 'index.html'); r.writeHead(200, { 'Content-Type': mime[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); }).listen(0);
(async () => {
  const out = { pages: {}, yml: {} }, port = srv.address().port;
  const b = await chromium.launch({ args: ['--enable-precise-memory-info'] }), pg = await b.newPage();
  pg.on('pageerror', (e) => console.log('pageerror', String(e).slice(0, 200)));
  await pg.goto('http://127.0.0.1:' + port + '/pp-test.html');
  await pg.evaluate(T.DRAW);
  // 1. the small yml reader gives the same answer as the real YAML parser
  for (const k of ['det6', 'rec6', 'det5', 'recar']) {
    const repo = await pg.evaluate((k) => window.liPP._Y[k], k);
    const txt = await (await fetch('https://huggingface.co/PaddlePaddle/' + repo + '/resolve/main/inference.yml')).text();
    const mine = await pg.evaluate((t) => window.liPP.parseYml(t), txt), real = (YAML.parse(txt).PostProcess) || {};
    const a = JSON.stringify((mine.PostProcess.character_dict || []).map(String)), c = JSON.stringify((real.character_dict || []).map(String));
    const ma = (mine.PostProcess.character_dict || []).map(String), re = (real.character_dict || []).map(String), diffs = []; for (let i = 0; i < Math.max(ma.length, re.length) && diffs.length < 8; i++) if (ma[i] !== re[i]) diffs.push([i, ma[i], re[i]]);
    out.yml[k] = { diffs, lens: [ma.length, re.length], dictSame: a === c, n: (real.character_dict || []).length, thresh: [mine.PostProcess.thresh, real.thresh], unclip: [mine.PostProcess.unclip_ratio, real.unclip_ratio] };
  }
  // 2. download (one time) and read the pages
  const t0 = Date.now(); out.prepSec = await pg.evaluate(async () => { const t = Date.now(); await window.liPP.prep(); return Math.round((Date.now() - t) / 1000); });
  out.haveAfter = await pg.evaluate(() => window.liPP.have());
  let sum = 0, n = 0;
  for (const [k, v] of T.JOBS) {
    const key = k + '_' + v, r = await pg.evaluate(async ([lines, deg]) => { const url = window.__mkPage(lines, false, deg), img = new Image(); await new Promise((ok) => { img.onload = ok; img.src = url; }); const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height; cv.getContext('2d').drawImage(img, 0, 0); const t = Date.now(); const md = await window.liPP.page(cv, 'auto'); return { md, ms: Date.now() - t }; }, [T.PAGES[k], v === 'deg']);
    const e = T.cer(T.PAGES[k].join(' '), r.md); out.pages[key] = { cer: e, sec: Math.round(r.ms / 100) / 10, text: r.md.slice(0, 200) }; sum += e; n++;
  }
  out.meanCER = Math.round(sum / n * 10) / 10;
  // 3. A/B of the settings on the same pages (the real models): old values (detector 1600, grey padding 0) against the new ones.
  // Times are of this CI machine, not of a phone. Heap = JS heap only (the WASM memory of the runtime is not in it).
  const VARIANTS = { old_det5_1600_pad0: { autoDet: 'arabic', detLong: 1600, recPad: 0, noRecover: true }, det5_1280_pad1: { autoDet: 'arabic', detLong: 1280, recPad: 1, noRecover: true }, det6_1600_pad0: { detLong: 1600, recPad: 0, noRecover: true }, det6_1600_pad1: { detLong: 1600, recPad: 1, noRecover: true }, det6_1280_pad0: { detLong: 1280, recPad: 0, noRecover: true }, det6_1280_pad1: { detLong: 1280, recPad: 1, noRecover: true }, det6_1024_pad1: { detLong: 1024, recPad: 1, noRecover: true }, default_app: {} };
  out.ab = {};
  // scale 1: the test pages as they are (1100 px wide, so the detector size hardly matters); scale 0.6: the same page drawn at 60% on a 1700 x 1300 sheet
  // = small text on a big page (like a dense A4 page), the case where the detector size and the 1600 recovery matter
  for (const sc of [1, 0.6]) for (const [vn0, opt] of Object.entries(VARIANTS)) {
    const vn = vn0 + (sc === 1 ? '' : '@' + sc);
    await pg.evaluate((o) => window.liPP._set(o), opt); let s2 = 0, ms = 0, dets = 0, rec = 0, heap = 0, k2 = 0; const per = {};
    for (const [k, v] of T.JOBS) {
      const r = await pg.evaluate(async ([lines, deg, sc]) => { const url = window.__mkPage(lines, false, deg), img = new Image(); await new Promise((ok) => { img.onload = ok; img.src = url; }); const cv = document.createElement('canvas'); if (sc === 1) { cv.width = img.width; cv.height = img.height; cv.getContext('2d').drawImage(img, 0, 0); } else { cv.width = 1700; cv.height = 1300; const g = cv.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 1700, 1300); g.drawImage(img, 0, 0, img.width * sc, img.height * sc); } const md = await window.liPP.page(cv, 'auto'); const l = window.liPP._last(); return { md, l, heap: (performance.memory || {}).usedJSHeapSize || 0, w: cv.width, h: cv.height }; }, [T.PAGES[k], v === 'deg', sc]);
      const e = T.cer(T.PAGES[k].join(' '), r.md); per[k + '_' + v] = { cer: e, ms: r.l.ms, dets: r.l.dets, recovered: r.l.recovered, script: r.l.script, size: r.w + 'x' + r.h }; s2 += e; ms += r.l.ms; dets += r.l.dets; rec += r.l.recLines; heap = Math.max(heap, r.heap); k2++;
    }
    out.ab[vn] = { meanCER: Math.round(s2 / k2 * 10) / 10, totalSec: Math.round(ms / 100) / 10, dets, recLines: rec, peakJsHeapMB: Math.round(heap / 1048576), per };
  }
  await pg.evaluate(() => window.liPP._set(null));
  // line boxes (for the text layer of scanned PDFs): every line has text and a box inside the page
  out.lines = await pg.evaluate(async () => { const url = window.__mkPage(window.__T0 || ['Hello world, this is a test line', 'A second line of the page'], false, 0), img = new Image(); await new Promise((ok) => { img.onload = ok; img.src = url; }); const cv = document.createElement('canvas'); cv.width = img.width; cv.height = img.height; cv.getContext('2d').drawImage(img, 0, 0); const r = await window.liPP.lines(cv, 'auto'); return { w: r.w, h: r.h, n: r.rows.length, inside: r.rows.every((x) => x.t && x.b[0] >= 0 && x.b[1] >= 0 && x.b[2] <= r.w && x.b[3] <= r.h && x.b[2] > x.b[0]) }; });

  console.log(JSON.stringify(out, null, 1));
  fs.writeFileSync('pp-web-report.json', JSON.stringify(out, null, 1));
  const ok = out.haveAfter && Object.values(out.yml).every((y) => y.dictSame) && out.meanCER < 8 && out.lines.n >= 1 && out.lines.inside && out.ab.default_app.meanCER <= out.ab.old_det5_1600_pad0.meanCER + 1.0 && out.ab['default_app@0.6'].meanCER <= out.ab['old_det5_1600_pad0@0.6'].meanCER + 1.0;
  await b.close(); srv.close(); process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });

// Application-integration checks for Phase 3 in a real browser (Chromium) running the REAL page code (convert.js, platform-android.js, library page).
// The OCR engines and the translator are STAND-INS here (MOCK): they only record what the page asks of them. Real engines are covered by the
// Windows runner scripts (hymt3-real.mjs, engines-real.mjs, and the packaged-app self-test).
const { chromium } = require('playwright'); const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
const W = path.join(__dirname, '..'); const fail = [], ck = (n, c, x) => { console.log((c ? 'ok   ' : 'FAIL ') + n + (x ? '  ' + x : '')); if (!c) fail.push(n) };
(async () => {
  const b = await chromium.launch();
  const root = os.tmpdir() + '/wint-' + process.pid; fs.cpSync(W + '/web-src', root, { recursive: true }); fs.mkdirSync(root + '/lib', { recursive: true });
  fs.copyFileSync(W + '/node_modules/jszip/dist/jszip.min.js', root + '/lib/jszip.min.js'); fs.copyFileSync(W + '/platform/platform-android.js', root + '/platform-android.js');
  fs.writeFileSync(root + '/conv.html', '<!doctype html><meta charset=utf-8><body><script src="lib/jszip.min.js"></script><script src="formats.js"></script><script src="pdfgeo.js"></script><script src="ar-fix.js"></script><script src="convert.js"></script></body>');
  fs.writeFileSync(root + '/book.html', '<!doctype html><meta charset=utf-8><body><h1>Chapter</h1>' + Array.from({ length: 30 }, (_, i) => '<p>This is paragraph number ' + i + ' of a test book, long enough to be translated by the engine.</p>').join('') + '<script src="platform-android.js"></script></body>');
  fs.writeFileSync(root + '/index.html', fs.readFileSync(W + '/web-src/library.html', 'utf8').replace('<script src="i18n.js"></script>', '<script src="lib/jszip.min.js"></script><script src="formats.js"></script><script src="pdfgeo.js"></script><script src="ar-fix.js"></script><script src="convert.js"></script><script src="platform-android.js"></script><script src="i18n.js"></script>'));
  const T = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', wasm: 'application/wasm', png: 'image/png', svg: 'image/svg+xml' };
  const srv = http.createServer((q, s) => { let u = decodeURIComponent(q.url.split('?')[0]); fs.readFile(path.join(root, u), (e, d) => { if (e) { s.writeHead(404); s.end(); return } s.writeHead(200, { 'content-type': T[path.extname(u).slice(1)] || 'application/octet-stream' }); s.end(d) }) }).listen(0); await new Promise((r) => srv.once('listening', r)); const base = 'http://127.0.0.1:' + srv.address().port;

  // ===================== A. OCR conversion on the Windows path (convert.js) with a stand-in PaddleOCR / Tesseract / dialog
  const mkConv = async (cfg) => {
    const pg = await b.newPage(); const errs = []; pg.on('pageerror', (e) => errs.push(String(e)));
    await pg.addInitScript((cfg) => {
      window.__calls = []; window.__asks = []; window.__tess = { made: 0, pages: 0 }; window.LANG = 'en';
      window.liDesk = { ocrStatus: () => Promise.resolve(cfg.status), ocrBegin: () => { __calls.push('begin'); return Promise.resolve(); }, ocrEnd: () => { __calls.push('end'); }, ocrStop: () => { __calls.push('stop'); return Promise.resolve(); },
        ocrPrep: () => Promise.resolve({ kind: 'ok' }), ocrPage: () => { __calls.push('page'); const n = __calls.filter((x) => x === 'page').length; return new Promise((r) => setTimeout(() => r(cfg.fail && n === cfg.fail ? { kind: 'err', text: 'engine crashed' } : { kind: 'ok', text: 'Page text number ' + n + ' read by PaddleOCR.' }), cfg.pageMs || 30)); }, ocrLines: () => Promise.resolve(null), onTr() {}, onAi() {} };
      window.__liAsk = (t, body, y, n) => { __asks.push({ t, body, y, n }); return Promise.resolve(cfg.answer); };
      window.Tesseract = { createWorker: () => { __tess.made++; return Promise.resolve({ recognize: () => { __tess.pages++; return Promise.resolve({ data: { text: 'Page text read by Tesseract.', blocks: [], paragraphs: [] } }); }, terminate: () => Promise.resolve() }); } };
    }, cfg);
    await pg.goto(base + '/conv.html'); await pg.waitForTimeout(500);
    return { pg, errs };
  };
  const png = (pg, n) => pg.evaluate(async (n) => { const out = []; for (let i = 0; i < n; i++) { const c = document.createElement('canvas'); c.width = 900; c.height = 1200; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 900, 1200); g.fillStyle = '#000'; g.font = '40px serif'; for (let k = 0; k < 14; k++) g.fillText('Sample line ' + k + ' of page ' + (i + 1) + ' to be read', 40, 80 + k * 70); out.push(await new Promise((r) => c.toBlob(r, 'image/png'))); } window.__files = out.map((b, i) => new File([b], 'p' + i + '.png', { type: 'image/png' })); return out.length; }, n);
  const run = (pg, extra) => pg.evaluate(async (extra) => { const cx = {}; window.__cx = cx; try { const r = await window.__FMT.imagesToHtml(window.__files, 'Scan', function () {}, cx); return { ok: true, len: r.html.length }; } catch (e) { return { ok: false, err: String(e.message || e) }; } }, extra);
  const OK = { win: true, ram: true, have: true };
  // A1 normal run: PaddleOCR (stand-in) answers, Tesseract is never touched, no question is asked
  { const { pg, errs } = await mkConv({ status: OK, answer: false }); await png(pg, 3); const r = await run(pg); const c = await pg.evaluate(() => ({ calls: __calls, asks: __asks.length, tess: __tess }));
    ck('OCR A1 [mock engine] a normal conversion reserves the engine first (begin), reads each page with PaddleOCR, releases it (end, stop)', r.ok && c.calls[0] === 'begin' && c.calls.filter((x) => x === 'page').length === 3 && c.calls.slice(-2).join() === 'end,stop', c.calls.join(' ') + ' ' + JSON.stringify(r));
    ck('OCR A1 [mock] Tesseract was never created and nothing was asked', c.tess.made === 0 && c.asks === 0 && errs.length === 0, JSON.stringify(c.tess)); await pg.close(); }
  // A2 PaddleOCR fails on page 2 and the person says NO
  { const { pg } = await mkConv({ status: OK, fail: 2, answer: false }); await png(pg, 3); const r = await run(pg); const c = await pg.evaluate(() => ({ calls: __calls, asks: __asks, tess: __tess }));
    ck('OCR A2 [mock] PaddleOCR fails on a page: the person is asked, the question names PaddleOCR and page 2', c.asks.length === 1 && /PaddleOCR/.test(c.asks[0].body) && /page 2/.test(c.asks[0].body), c.asks[0] && c.asks[0].body.slice(0, 160));
    ck('OCR A2 [mock] answer "no": conversion stops, Tesseract is NOT used, the engine is released', !r.ok && /cancel/.test(r.err) && c.tess.made === 0 && c.tess.pages === 0 && c.calls.includes('end') && c.calls.includes('stop'), JSON.stringify(r) + ' ' + c.calls.join(' ')); await pg.close(); }
  // A3 same failure and the person says YES
  { const { pg } = await mkConv({ status: OK, fail: 2, answer: true }); await png(pg, 3); const r = await run(pg); const c = await pg.evaluate(() => ({ calls: __calls, asks: __asks.length, tess: __tess }));
    ck('OCR A3 [mock] answer "yes": only the failed page (and later ones) use Tesseract, and the book is built', r.ok && c.tess.made === 1 && c.tess.pages >= 1 && c.asks === 1, JSON.stringify(c.tess) + ' ' + JSON.stringify(r)); await pg.close(); }
  // A4 gate: the engine cannot start at all (not enough memory) -> asked BEFORE any page, "no" = nothing read
  { const { pg } = await mkConv({ status: { win: true, ram: false, have: true }, answer: false }); await png(pg, 2); const r = await run(pg); const c = await pg.evaluate(() => ({ calls: __calls, asks: __asks, tess: __tess }));
    ck('OCR A4 [mock] PaddleOCR cannot start (memory): asked before reading, "no" stops, no page was sent anywhere, no Tesseract', !r.ok && c.asks.length === 1 && /memory/.test(c.asks[0].body) && !c.calls.includes('page') && c.tess.made === 0, c.asks[0] && c.asks[0].body.slice(0, 140)); await pg.close(); }
  { const { pg } = await mkConv({ status: { win: true, ram: false, have: true }, answer: true }); await png(pg, 2); const r = await run(pg); const c = await pg.evaluate(() => ({ calls: __calls, tess: __tess }));
    ck('OCR A4b [mock] same, answer "yes": Tesseract reads (explicit choice) and PaddleOCR pages are never called', r.ok && c.tess.made === 1 && !c.calls.includes('page') && !c.calls.includes('begin'), c.calls.join(' ')); await pg.close(); }
  // A5 cancellation in the middle of a conversion
  { const { pg } = await mkConv({ status: OK, answer: false, pageMs: 150 }); await png(pg, 6); const p = run(pg); await pg.waitForFunction(() => __calls.filter((x) => x === 'page').length >= 2, null, { timeout: 8000 }); await pg.evaluate(() => { window.__cx.stop = true; }); const r = await p; const c = await pg.evaluate(() => ({ calls: __calls, tess: __tess }));
    ck('OCR A5 [mock] pressing stop in the middle: the conversion ends as cancelled, later pages are not read, the engine is released (end + stop), Tesseract untouched', !r.ok && /cancel/.test(r.err) && c.calls.filter((x) => x === 'page').length < 6 && c.calls.includes('end') && c.calls.includes('stop') && c.tess.made === 0, c.calls.join(' ')); await pg.close(); }
  // A6 the window stays responsive while pages are cleaned (real browser code, real canvas work)
  { const { pg } = await mkConv({ status: OK, answer: false, pageMs: 5 }); await pg.evaluate(async () => { const c = document.createElement('canvas'); c.width = 2400; c.height = 3300; const g = c.getContext('2d'); g.fillStyle = '#ddd'; g.fillRect(0, 0, 2400, 3300); g.fillStyle = '#000'; g.font = '60px serif'; for (let k = 0; k < 40; k++) g.fillText('Large page line ' + k, 100, 120 + k * 75); const bl = await new Promise((r) => c.toBlob(r, 'image/png')); window.__files = [0, 1, 2].map((i) => new File([bl], 'big' + i + '.png', { type: 'image/png' })); window.__gap = 0; let last = performance.now(); window.__tick = setInterval(() => { const n = performance.now(); window.__gap = Math.max(window.__gap, n - last); last = n; }, 10); });
    const r = await run(pg); const gap = await pg.evaluate(() => { clearInterval(window.__tick); return Math.round(window.__gap); });
    ck('OCR A6 [real page code, headless Chromium] the longest freeze of the page during 3 large pages is below 400 ms (clean-up and PNG encoding run in slices)', r.ok && gap < 400, 'longest gap ' + gap + ' ms (headless Chromium on this machine; not a measure for the Windows PC)'); await pg.close(); }

  // ===================== B. translation cancellation from the reader (platform-android.js is the page code the Windows app also uses)
  const mkBook = async () => { const pg = await b.newPage(); const errs = []; pg.on('pageerror', (e) => errs.push(String(e)));
    await pg.addInitScript(() => { try { window.__tr = (window.parent !== window && window.parent.__tr) ? window.parent.__tr : { asked: [], cancels: [] }; } catch (e) { window.__tr = { asked: [], cancels: [] }; } window.__dbg = []; window.liTrDbg = (m) => __dbg.push(String(m).slice(0, 120)); window.LiNative = { translate: (id, t, s, g) => { __tr.asked.push(id); }, cancelPending: (ids) => { __tr.cancels.push(ids.slice()); }, onTr() {}, speakBatch() {}, keepAlive() {}, online() { return false }, hq() { return false }, packs() {}, sleepTimer() {}, sleepLeft() { return 0 }, setHQ() {}, setOnline() {} }; });
    await pg.goto(base + '/index.html'); await pg.waitForTimeout(2200);
    const html = '<html><body><h1>Chapter one</h1>' + Array.from({ length: 30 }, (_, i) => '<p>This is paragraph number ' + i + ' of a small test book. It is written in English and is long enough to be sent to the translator.</p>').join('') + '</body></html>';
    await pg.evaluate(async (h) => { await window.api.addFile(new File([h], 'Test.html', { type: 'text/html' })); }, html); await pg.reload(); await pg.waitForTimeout(2200);
    await pg.evaluate(() => { const c = document.querySelector('[data-id]'); c && c.click(); }); await pg.waitForTimeout(2800);
    const fh = await pg.$('#frame'), fr = fh && await fh.contentFrame(); return { pg, fr, errs }; };
  const fsend = (fr, m) => fr.evaluate((m) => window.postMessage(m, '*'), m);
  const openMenu = async (fr) => { await fr.evaluate(() => { const u = document.querySelector('#li-tr-ui'); const b = u && u.querySelector('button'); if (b) b.click(); }); await new Promise((r) => setTimeout(r, 300)); };
  { const { pg, fr, errs } = await mkBook(); ck('TR B0 the book opened in the reader frame', !!fr); if (process.env.DBG) { pg.on('console', (m) => console.log('CONSOLE', m.text().slice(0, 160))); console.log('frame', await fr.evaluate(() => JSON.stringify({ tr: !!window.__TRS, N: !!window.LiNative, idb: typeof indexedDB, ps: document.querySelectorAll('p').length, ui: !!document.querySelector('#li-tr-ui') }))); } await fsend(fr, { liCmd: 'trgo', tgt: 'ar' }); await pg.waitForFunction(() => __tr.asked.length > 0, null, { timeout: 10000 }).catch(() => {}); if (process.env.DBG) console.log('after', await fr.evaluate(() => document.querySelector('#li-tr-ui') ? document.querySelector('#li-tr-ui').innerText : 'noui'));
    const asked = await pg.evaluate(() => __tr.asked.slice());
    // choose "show original" in the real A文 menu
    await openMenu(fr); const items = await fr.evaluate(() => [...document.querySelectorAll('#li-tr-ui button')].map((b) => b.textContent.trim()).filter(Boolean).slice(0, 8)); await fr.evaluate(() => { const bs = [...document.querySelectorAll('#li-tr-ui button')]; if (bs[1]) { window.__clicked = bs[1].textContent; bs[1].click(); } }); await pg.waitForTimeout(400);
    const c = await pg.evaluate(() => ({ cancels: __tr.cancels, n: __tr.asked.length, }));
    if (process.env.DBG) console.log(await pg.evaluate(() => __dbg.slice(0, 8))); ck('TR B1 [mock translator] the A文 menu starts a translation: the page sends paragraphs to the engine', asked.length > 0, asked.length + ' requests; menu: ' + items.join(' | ').slice(0, 120));
    if (process.env.DBG) console.log('clicked', await fr.evaluate(() => window.__clicked), JSON.stringify(c)); ck('TR B2 [mock translator] choosing "show original" in the real A文 menu cancels the pending requests: cancelPending receives exactly the ids still waiting', c.cancels.length >= 1 && asked.length > 0 && c.cancels[c.cancels.length - 1].length > 0 && asked.every((id) => c.cancels[c.cancels.length - 1].includes(id)), JSON.stringify(c.cancels).slice(0, 120));
    await pg.waitForTimeout(500); const n2 = await pg.evaluate(() => __tr.asked.length); ck('TR B3 [mock] after the cancel no further paragraphs are sent', n2 === c.n, c.n + ' -> ' + n2);
    ck('TR B4 no page errors', errs.length === 0, errs.join('|')); await pg.close(); }
  { const { pg, fr } = await mkBook(); await fsend(fr, { liCmd: 'trgo', tgt: 'fr' }); await pg.waitForFunction(() => __tr.asked.length > 0, null, { timeout: 10000 }).catch(() => {}); const before = await pg.evaluate(() => __tr.asked.length);
    await fsend(fr, { liCmd: 'trstop' }); await pg.waitForTimeout(500); const c = await pg.evaluate(() => ({ cancels: __tr.cancels, n: __tr.asked.length }));
    ck('TR B5 [mock] the stop command from the reader (liCmd trstop, used by the dock) also cancels pending requests and stops sending', c.cancels.length >= 1 && c.n <= before + 2, JSON.stringify(c.cancels).slice(0, 100) + ' sent ' + before + '->' + c.n); await pg.close(); }
  await b.close(); srv.close(); console.log(fail.length ? '\n' + fail.length + ' FAILED' : '\nall integration UI checks passed'); process.exit(fail.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

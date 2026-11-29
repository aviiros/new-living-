// Hy-MT3 settings page checks in a browser with a stand-in for the desktop shell (liDesk). The Electron app is NOT started here.
const { chromium } = require('playwright'); const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
const W = path.join(__dirname, '..'); const fail = [], ck = (n, c, x) => { console.log((c ? 'ok   ' : 'FAIL ') + n + (x ? '  ' + x : '')); if (!c) fail.push(n) };
(async () => {
  const b = await chromium.launch();
  const root = os.tmpdir() + '/hy3ui-' + process.pid; fs.cpSync(W + '/web-src', root, { recursive: true }); fs.mkdirSync(root + '/lib', { recursive: true });
  fs.copyFileSync(W + '/node_modules/jszip/dist/jszip.min.js', root + '/lib/jszip.min.js'); fs.copyFileSync(W + '/platform/platform-android.js', root + '/platform-android.js');
  const html = fs.readFileSync(W + '/web-src/library.html', 'utf8').replace('<script src="i18n.js"></script>', '<script src="lib/jszip.min.js"></script><script src="formats.js"></script><script src="pdfgeo.js"></script><script src="ar-fix.js"></script><script src="convert.js"></script><script src="platform-android.js"></script><script src="i18n.js"></script>'); fs.writeFileSync(root + '/index.html', html);
  const T = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', wasm: 'application/wasm', png: 'image/png', svg: 'image/svg+xml' };
  const srv = http.createServer((q, s) => { let u = decodeURIComponent(q.url.split('?')[0]); if (u === '/') u = '/index.html'; fs.readFile(path.join(root, u), (e, d) => { if (e) { s.writeHead(404); s.end(); return } s.writeHead(200, { 'content-type': T[path.extname(u).slice(1)] || 'application/octet-stream' }); s.end(d) }) }).listen(0);
  await new Promise((r) => srv.once('listening', r));
  const run = async (lang, have3, legacy) => {
    const pg = await b.newPage(); const errs = []; pg.on('pageerror', (e) => errs.push(String(e)));
    await pg.addInitScript(([lang, have3, legacy]) => {
      window.__calls = []; localStorage.setItem('li-lang', lang);
      const models = [{ id: 'hymt3', engine: 'llama', kind: 'translate', name: 'Hy-MT3 (1.8B)', quant: 'Q4_K_M', version: '3', mb: 1286, ramMB: 2200, have: have3, active: true, tested: false, license: 'Apache-2.0', repo: 'tencent/Hy-MT3-1.8B-GGUF', langs: { n: 102, app: true } }, { id: 'ppocr', engine: 'ppocr', kind: 'ocr', name: 'PaddleOCR', have: true, active: true, mb: 20 }];
      window.liDesk = { aiList() {}, aiState: () => Promise.resolve({ models, settings: { idleMin: 5, cpu: 'auto' }, sys: { cores: 4, ramMB: 8192, freeMB: 4000, limiter: true }, stats: { translate: {}, ocr: {} } }), aiLegacy: () => Promise.resolve({ have3, files: legacy ? [{ name: 'Hy-MT2-1.8B-Q4_K_M.gguf', mb: 1100 }] : [] }), aiLegacyClean: () => { window.__calls.push('clean'); return Promise.resolve({ ok: true, n: 1 }); }, aiAdd: (k) => { window.__calls.push('add:' + k); return Promise.resolve({ ok: false }); }, pairInfo: () => Promise.resolve({ pairs: [], listSaved: false }), prefs: () => ({}), setPref() {}, onTr() {}, onAi() {}, translate() {}, cancel() {} };
      window.LiNative = { speakBatch() {}, keepAlive() {}, online() { return false }, packs() {}, sleepTimer() {}, sleepLeft() { return 0 } };
    }, [lang, have3, legacy]);
    await pg.goto(`http://127.0.0.1:${srv.address().port}/`); await pg.waitForTimeout(1500);
    await pg.evaluate(() => document.querySelector('#dSet').click()); await pg.waitForTimeout(400); await pg.click('[data-sa=lang][data-v2=' + lang + ']'); await pg.waitForTimeout(800);
    await pg.evaluate(() => { try { document.querySelector('#dSet').click(); setTimeout(() => document.querySelector('[data-sa=ai]').click(), 400); } catch (e) { window.__err = String(e) } }); await pg.waitForTimeout(2500);
    const out = await pg.evaluate(() => ({ txt: (document.querySelector('#box') || {}).innerText || '', hasClean: !!document.querySelector('[data-ai=legclean]'), addTr: !!document.querySelector('[data-ai=add][data-k=translate]'), addOcr: !!document.querySelector('[data-ai=add][data-k=ocr]'), rows: [...document.querySelectorAll('[data-id]')].map((e) => e.dataset.id), err: window.__err || '' }));
    if (process.env.DBG) console.log(JSON.stringify(out).slice(0, 600), errs);
    return { pg, out, errs };
  };
  let r = await run('en', true, true);
  ck('settings: the translation section lists Hy-MT3 only (no old model rows)', /Hy-MT3/.test(r.out.txt) && !/HY-MT ?(1\.5|2)|PLaMo|Hy-MT2/i.test(r.out.txt) && !r.out.rows.some((x) => /hymt-|hymt2|plamo/.test(x)), r.out.rows.join());
  ck('settings: no "add a model from this computer" button for translation (kept for OCR)', !r.out.addTr && r.out.addOcr);
  ck('settings: old files are offered for deletion when Hy-MT3 is installed', r.out.hasClean && /Old translation model files/.test(r.out.txt));
  await r.pg.evaluate(() => { window.__liAsk = () => Promise.resolve(false); }); await r.pg.click('[data-ai=legclean]'); await r.pg.waitForTimeout(300);
  ck('settings: declining the question deletes nothing', !(await r.pg.evaluate(() => window.__calls)).includes('clean'));
  await r.pg.evaluate(() => { window.__liAsk = () => Promise.resolve(true); }); await r.pg.click('[data-ai=legclean]'); await r.pg.waitForTimeout(500);
  ck('settings: confirming calls the cleanup', (await r.pg.evaluate(() => window.__calls)).includes('clean'));
  ck('settings: no page errors', r.errs.length === 0 && !r.out.err, r.errs.join('|') + r.out.err); await r.pg.close();
  r = await run('en', false, true);
  ck('settings: while Hy-MT3 is NOT installed the old files are kept and no delete button is shown', !r.out.hasClean && /stay until Hy-MT3 is installed/.test(r.out.txt)); await r.pg.close();
  for (const [l, w] of [['ar', 'ملفات نماذج الترجمة القديمة'], ['fr', 'Anciens fichiers'], ['es', 'Archivos antiguos'], ['it', 'Vecchi file'], ['id', 'File model terjemahan lama']]) { r = await run(l, true, true); ck('settings: the old-files section is written in ' + l, r.out.txt.includes(w), r.out.txt.slice(0, 40).replace(/\n/g, ' ')); await r.pg.close(); }
  await b.close(); srv.close(); console.log(fail.length ? '\n' + fail.length + ' FAILED' : '\nall Hy-MT3 UI checks passed'); process.exit(fail.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

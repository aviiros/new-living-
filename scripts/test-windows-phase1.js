// Windows phase 1 checks. Browser + Node only: the Electron app and the real engines are NOT started here.
const { chromium } = require('playwright'); const fs = require('fs'), path = require('path'), os = require('os'), http = require('http');
const W = path.join(__dirname, '..'); const fail = [], ck = (n, c, x) => { console.log((c ? 'ok   ' : 'FAIL ') + n + (x ? '  ' + x : '')); if (!c) fail.push(n) };
(async () => {
  const br = await chromium.launchPersistentContext(os.tmpdir() + '/wp1-' + process.pid, { headless: true }).catch(() => null);
  const b = br || await chromium.launch();
  // ===== 1. mode selection in the page glue (platform-desktop-pre.js) with a recording stand-in for the shell
  const pre = fs.readFileSync(W + '/platform/platform-desktop-pre.js', 'utf8');
  const pg = await b.newPage();
  const run = (stored) => pg.evaluate(([src, stored]) => {
    const prefs = Object.assign({}, stored), calls = [], sets = [];
    window.liDesk = { prefs: () => prefs, setPref: (k, v) => { sets.push([k, v]); prefs[k] = v; }, translate: (...a) => calls.push(a), onTr() {}, cancel() {}, schedule() {}, printPdf() {} };
    delete window.LiNative; new Function(src)(); const N = window.LiNative, out = {};
    N.translate('1', 'hi', 'en', 'ar'); out.fast = calls.pop();
    N.setHQ(true); N.translate('2', 'hi', 'en', 'ar'); out.hq = calls.pop(); out.setsHQ = sets.slice();
    N.setHQ(false); N.setAcc(true); N.translate('3', 'hi', 'en', 'ar'); out.accOnly = calls.pop();
    N.setHQ(true); N.translate('4', 'hi', 'en', 'ar'); out.hqAcc = calls.pop();
    N.setOnline(true); N.translate('5', 'hi', 'en', 'ar'); out.online = calls.pop(); out.sets = sets.slice(); out.onlineWas = [N.hq(), N.acc()];
    return out;
  }, [pre, stored]);
  await pg.setContent('<body></body>');
  const r = await run({});
  // D.translate(id,text,src,tgt,online,hq,acc)
  ck('default = Fast mode (hq off, bigger model off, internet off)', r.fast[4] === false && r.fast[5] === false && r.fast[6] === false, JSON.stringify(r.fast.slice(4)));
  ck('High Quality toggle writes "hq", not "acc"', r.setsHQ.length === 1 && r.setsHQ[0][0] === 'hq' && r.setsHQ[0][1] === true, JSON.stringify(r.setsHQ));
  ck('High Quality = hq on, Q8 off (Q4_K_M model)', r.hq[5] === true && r.hq[6] === false, JSON.stringify(r.hq.slice(4)));
  ck('bigger-model choice is separate from High Quality', r.accOnly[5] === false && r.accOnly[6] === true && r.hqAcc[5] === true && r.hqAcc[6] === true);
  ck('internet translation only after it is switched on', r.hq[4] === false && r.online[4] === true);
  // ===== 2. the saved choices in the main process (windows/main.js): defaults and one-time migration of the old "acc" name
  const ms = fs.readFileSync(W + '/windows/main.js', 'utf8');
  const def = ms.match(/const PREF_DEFAULT = (\{[^}]*\});/)[1], pf = ms.slice(ms.indexOf('function prefs() {'), ms.indexOf('\n}\n', ms.indexOf('function prefs() {')) + 3);
  const mk = (file) => new Function('fs', 'prefFile', 'PREF_DEFAULT', pf + ';return prefs')({ readFileSync: () => { if (file === null) throw new Error('none'); return JSON.stringify(file) } }, () => 'x', eval('(' + def + ')'));
  const p0 = mk(null)(), p1 = mk({ acc: true, online: false })(), p2 = mk({ acc: false })(), p3 = mk({ v: 2, hq: false, acc: true })(), p4 = mk({ online: true })();
  ck('main: no file -> Fast mode default', p0.hq === false && p0.acc === false && p0.online === false, JSON.stringify(p0));
  ck('main: old saved "acc: true" (it was the High Quality toggle) becomes hq on, bigger model off', p1.hq === true && p1.acc === false, JSON.stringify(p1));
  ck('main: old "acc: false" stays Fast', p2.hq === false && p2.acc === false);
  ck('main: new-format file keeps both choices separate', p3.hq === false && p3.acc === true);
  ck('main: internet stays exactly as saved', p4.online === true && p0.online === false);
  ck('main: pref:set stores the new format marker', /p\[k\] = !!v; p\.v = 2;/.test(ms));
  // ===== 3. what the worker and registry actually do with those two flags
  const wk = fs.readFileSync(W + '/windows/translator-worker.mjs', 'utf8');
  ck('worker: local AI only when hq is on', /if \(m\.hq\) \{/.test(wk) && /viaAi\(text, src, tgt, m\.acc, id\)/.test(wk));
  ck('worker: Fast path = Bergamot then Marian', /\} else \{[\s\S]*?r = await viaBergamot\(text, src, tgt, id\)/.test(wk) && /r = await marian\(text, src, tgt, id\)/.test(wk));
  ck('worker: internet only when the online flag is set', /if \(m\.online && process\.env\.LI_SMOKE !== '1'\)/.test(wk));
  const reg = await import(W + '/windows/ai-registry.mjs'); const cache = fs.mkdtempSync(os.tmpdir() + '/reg-');
  const base = reg.resolve(cache, 'translate'), acc = reg.resolveId(cache, reg.ACC_ID);
  ck('registry: High Quality model = HY-MT 2 Q4_K_M', base.id === 'hymt2' && base.quant === 'Q4_K_M' && /HY-MT2.*Q4_K_M\.gguf$/i.test(base.files[0].name), base.id + ' ' + base.quant + ' ' + base.files[0].name);
  ck('registry: the bigger variant is separate (Q8_0) and only used when acc is on', acc.quant === 'Q8_0' && base.id !== acc.id);
    ck('worker: acc picks Q8 only when true', /aiAcc && R\.resolveId\(workerData\.cache, R\.ACC_ID\)\) \|\| R\.resolve\(workerData\.cache, 'translate'\)/.test(wk), 'model = (acc && Q8) || the chosen translate model (hymt2 Q4_K_M by default)');
  // ===== 4. library page: fullscreen message vs font-size message
  const root = os.tmpdir() + '/wp1site-' + process.pid; fs.cpSync(W + '/web-src', root, { recursive: true }); fs.mkdirSync(root + '/lib', { recursive: true });
  fs.copyFileSync(W + '/node_modules/jszip/dist/jszip.min.js', root + '/lib/jszip.min.js'); fs.copyFileSync(W + '/platform/platform-android.js', root + '/platform-android.js');
  fs.writeFileSync(root + '/index.html', fs.readFileSync(W + '/web-src/library.html', 'utf8').replace('<script src="i18n.js"></script>', '<script src="lib/jszip.min.js"></script><script src="formats.js"></script><script src="pdfgeo.js"></script><script src="ar-fix.js"></script><script src="convert.js"></script><script src="platform-android.js"></script><script src="i18n.js"></script>'));
  const T = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', wasm: 'application/wasm', png: 'image/png', svg: 'image/svg+xml' };
  const srv = http.createServer((q, s) => { let u = decodeURIComponent(q.url.split('?')[0]); if (u === '/') u = '/index.html'; fs.readFile(path.join(root, u), (e, d) => { if (e) { s.writeHead(404); s.end(); return } s.writeHead(200, { 'content-type': T[path.extname(u).slice(1)] || 'application/octet-stream' }); s.end(d) }) }).listen(0);
  const lib = await b.newPage(); const errs = []; lib.on('pageerror', e => errs.push(String(e)));
  await lib.addInitScript(() => { window.__fs = 0; window.LiNative = { speakBatch() {}, keepAlive() {}, online() { return false }, packs() {}, sleepTimer() {}, sleepLeft() { return 0 } } });
  await lib.goto(`http://127.0.0.1:${srv.address().port}/`); await lib.waitForTimeout(2500);
  await lib.evaluate(async () => {
    window.api.fullscreen = function () { window.__fs++; return Promise.resolve() };
    const st = await window.api.addFile(new File(['<html><body><p>Hello book. This is a short test book.</p></body></html>'], 'Test.html', { type: 'text/html' }));
    await window.api.settings({ fs: 130 }); location.hash = '';
  });
  await lib.reload(); await lib.waitForTimeout(2500);
  await lib.evaluate(() => { window.api.fullscreen = function () { window.__fs++; return Promise.resolve() } });
  await lib.evaluate(() => { const c = document.querySelector('[data-id]'); c && c.click(); }); await lib.waitForTimeout(2500);
  const fh = await lib.$('#frame'), fr = fh && await fh.contentFrame();
  await lib.evaluate(() => window.api.settings({ fs: 130 })); console.log('book frame open:', !!fr, fr && fr.url().slice(0, 40));
  const send = (m) => fr.evaluate((m) => parent.postMessage(Object.assign({ liBook: 1 }, m), '*'), m);
  await send({ type: 'fs' }); await lib.waitForTimeout(300);
  let st = await lib.evaluate(async () => ({ fs: (await window.api.state()).settings.fs, n: window.__fs }));
  ck('fullscreen message (F11 / dock) reaches the window and does NOT touch the font size', st.n === 1 && st.fs === 130, JSON.stringify(st));
  await send({ type: 'fs', fs: 150 }); await lib.waitForTimeout(300);
  st = await lib.evaluate(async () => ({ fs: (await window.api.state()).settings.fs, n: window.__fs }));
  ck('font-size message still saves the size and does not toggle fullscreen', st.fs === 150 && st.n === 1, JSON.stringify(st));
  await send({ type: 'fs', fs: NaN }); await send({ type: 'fs', fs: -5 }); await send({ type: 'fs', fs: 'big' }); await lib.waitForTimeout(300);
  st = await lib.evaluate(async () => ({ fs: (await window.api.state()).settings.fs, n: window.__fs }));
  ck('undefined / invalid sizes never overwrite the saved size and never toggle fullscreen', st.fs === 150 && st.n === 1, JSON.stringify(st));
  ck('no page errors (library)', errs.length === 0, errs.join(' | '));
  await lib.close();
  // ===== 5. reading queue and power state in the dock (real dock.js in a page with a recording speechSynthesis)
  const dock = fs.readFileSync(W + '/web-src/dock.js', 'utf8'), reader = fs.readFileSync(W + '/web-src/reader.js', 'utf8');
  const html = (n) => '<!doctype html><html lang="en"><body>' + Array.from({ length: n }, (_, i) => `<p>Sentence number ${i} of the long book is here. Another sentence follows it in the same paragraph, and more.</p>`).join('') + '</body></html>';
  async function dockPage(native, n) {
    const p = await b.newPage(); const errs = []; p.on('pageerror', e => errs.push(String(e)));
    await p.setContent(html(n)); await p.evaluate((native) => {
      window.__msgs = []; addEventListener('message', e => { if (e.data && e.data.liBook) window.__msgs.push(e.data) });
      window.__q = []; window.__cancel = 0; window.__LI = { ui: 'en', id: 'k' }; if (native) window.LiNative = { speakBatch() {}, init() {} }; else window.LiNative = { init() {} };
      const ss = { speaking: false, getVoices: () => [], speak(u) { window.__q.push(u) }, cancel() { window.__cancel++; window.__q.length = 0 }, pause() {}, resume() {}, onvoiceschanged: null };
      Object.defineProperty(window, 'speechSynthesis', { value: ss, configurable: true });
      window.SpeechSynthesisUtterance = function (t) { this.text = t };
    }, native);
    await p.addScriptTag({ content: reader }).catch(() => { }); await p.addScriptTag({ content: dock }); await p.waitForTimeout(700); return { p, errs };
  }
  let { p: dp, errs: de } = await dockPage(false, 400);
  const d1 = await dp.evaluate(async () => { const a = window.__liDock; const look = a.lookahead(); a.act('splay'); await new Promise(r => setTimeout(r, 400)); const queued = window.__q.length; return { look, queued, msgs: window.__msgs.filter(m => m.type === 'speak-state').map(m => m.on) } });
  ck('Windows reading queue is bounded', d1.look <= 12 && d1.queued > 0 && d1.queued <= 12, JSON.stringify(d1));
  ck('starting to read reports "speaking" to the shell (keeps the computer awake)', d1.msgs[d1.msgs.length - 1] === true, JSON.stringify(d1.msgs));
  const d2 = await dp.evaluate(async () => { const before = window.__q.length; const first = window.__q[0]; first.onend && first.onend(); first.onstart && first.onstart(); await new Promise(r => setTimeout(r, 100)); return { before, after: window.__q.length } });
  ck('each finished piece is replaced by the next (queue stays bounded)', d2.after >= d2.before && d2.after <= 13, JSON.stringify(d2));
  const t0 = Date.now(); const d3 = await dp.evaluate(async () => { window.__liDock.act('splay'); await new Promise(r => setTimeout(r, 50)); return { cancel: window.__cancel, q: window.__q.length, msgs: window.__msgs.filter(m => m.type === 'speak-state').map(m => m.on) } });
  ck('pause cancels the speech at once and releases the keep-awake request', d3.q === 0 && d3.cancel >= 1 && d3.msgs[d3.msgs.length - 1] === false, JSON.stringify(d3) + ' ' + (Date.now() - t0) + ' ms');
  const d4 = await dp.evaluate(async () => { window.__liDock.act('splay'); await new Promise(r => setTimeout(r, 200)); const q1 = window.__q.length; window.__liDock.act('sstop'); await new Promise(r => setTimeout(r, 100)); return { resumed: q1, afterStop: window.__q.length, msgs: window.__msgs.filter(m => m.type === 'speak-state').map(m => m.on) } });
  ck('resume works, stop empties the queue and releases keep-awake', d4.resumed > 0 && d4.afterStop === 0 && d4.msgs[d4.msgs.length - 1] === false, JSON.stringify(d4));
  ck('no page errors (dock, Windows)', de.length === 0, de.join(' | ')); await dp.close();
  ({ p: dp, errs: de } = await dockPage(true, 400));
  const n1 = await dp.evaluate(async () => { const a = window.__liDock; a.act('splay'); await new Promise(r => setTimeout(r, 400)); return { look: a.lookahead(), queued: window.__q.length, msgs: window.__msgs.filter(m => m.type === 'speak-state').length } });
  ck('phone (native speech) keeps the whole-book queue and does not send its own speak-state', n1.look >= 1e6 && n1.queued > 12 && n1.msgs === 0, JSON.stringify(n1)); await dp.close();
  // ===== 6. styles: the translate button survives the night theme, dock / panel keep their own font
  const sp = await b.newPage({ viewport: { width: 420, height: 800 } }); const se = []; sp.on('pageerror', e => se.push(String(e)));
  await sp.setContent(html(20) + '<div id="li-tr-ui" style="position:fixed;left:12px;bottom:12px"><button id="trb" style="background:rgba(29,43,51,.88);color:#f5eedd;border:1px solid rgba(176,141,87,.8);font:700 15px system-ui,sans-serif;min-width:42px;height:42px">A文</button></div>');
  await sp.evaluate(() => { window.__LI = { ui: 'en', id: 's', theme: 'night' }; window.LiNative = { init() {} }; try { localStorage.setItem('li-dock', JSON.stringify({ ff: 'serif', lh: 1.8, just: 1 })) } catch (e) { } });
  await sp.addScriptTag({ content: reader.replace(/var prefs = [^;]*;/, "var prefs = { theme: 'night', fs: 100 };") }).catch(() => { }); await sp.addScriptTag({ content: dock }); await sp.waitForTimeout(900);
  await sp.evaluate(() => { const st = document.getElementById('li-theme'); if (!st) { const s = document.createElement('style'); s.id = 'li-theme'; document.head.appendChild(s) } });
  const css = await sp.evaluate(() => { const b = document.getElementById('trb'), cs = getComputedStyle(b), dk = document.querySelector('.li-dock'), bp = document.querySelector('p'); return { bg: cs.backgroundColor, color: cs.color, dockFont: dk && getComputedStyle(dk).fontFamily, pFont: getComputedStyle(bp).fontFamily, themeRule: (document.getElementById('li-theme') || {}).textContent || '' } });
  console.log('STYLE', JSON.stringify(css).slice(0, 420));
  ck('night theme rule leaves the translate button alone', /not\(#li-tr-ui\)/.test(fs.readFileSync(W + '/web-src/reader.js', 'utf8')) && css.bg !== 'rgba(0, 0, 0, 0)', css.bg + ' ' + css.color);
  ck('book font setting does not reach the dock', css.dockFont && css.pFont && css.dockFont !== css.pFont, 'dock=' + css.dockFont + ' book=' + css.pFont);
  ck('no page errors (styles)', se.length === 0, se.join(' | '));
  await b.close(); srv.close();
  if (fail.length) { console.log('FAILED: ' + fail.join(' | ')); process.exit(1) } console.log('all windows phase 1 checks passed');
})();

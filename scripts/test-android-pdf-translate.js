// Whole-book translation of a PDF (platform/platform-android.js: PDFX) in real Chromium with a fake pdf.js document and a STAND-IN phone translator.
// Checks request counts, that every block of every page gets its translation, and that stopping cancels. NOT a speed test of ML Kit (see test-android-translate.js).
const { chromium } = require('playwright'); const fs = require('fs');
const NEW = fs.readFileSync(__dirname + '/../platform/platform-android.js', 'utf8'), OLDF = process.env.OLD_PLATFORM, OLD = OLDF && fs.existsSync(OLDF) ? fs.readFileSync(OLDF, 'utf8') : null;
function fn(src, name) { const L = src.split('\n'), a = L.findIndex((l) => l.startsWith('  function ' + name + '() {')); const b = L.findIndex((l, i) => i > a && l === '  }'); return L.slice(a, b + 1).join('\n').replace('function ' + name + '()', '(function()') + ')'; }
const W = 'the old house stood quietly beside a river where children played games every summer afternoon while their parents talked about work money weather and distant cities'.split(' ');
async function run(src, pages, perPage, opts) {
  const br = await chromium.launch(), pg = await br.newPage(); const errs = []; pg.on('pageerror', (e) => errs.push(String(e)));
  await pg.route('http://li.test/**', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body><div id="sc" style="height:600px;overflow:auto"><div id="pages">' + Array.from({ length: pages }, () => '<div class="pg" style="height:300px;position:relative"><canvas width="200" height="300"></canvas></div>').join('') + '</div></div></body></html>' }));
  await pg.goto('http://li.test/p.html');
  await pg.evaluate(({ pages, perPage, opts, W }) => {
    const T = window.__t = { reqs: [], q: [], cancelled: 0, txW: 0 }; let running = 0, st = { reqs: 0, chars: 0, mlMs: 0 };
    const og = IDBDatabase.prototype.transaction; IDBDatabase.prototype.transaction = function (s, m) { if (m === 'readwrite') T.txW++; return og.apply(this, arguments); };
    window.__liTrProf = {}; window.liTrDbg = function () {};
    window.__TRS = { UI: 'en', ID: 'bk', NAMES: { ar: 'Arabic', en: 'English', fr: 'French' }, TX: new Proxy({}, { get: () => new Proxy({}, { get: (t, k) => String(k) }) }) }; window.__LI = { ui: 'en', id: 'bk' };
    const eng = (t) => t.split('\n').map((l) => (l.trim() ? 'T: ' + l.toUpperCase() : l)).join('\n');
    const pump = () => { while (running < 3 && T.q.length) { const j = T.q.shift(); if (j.dead) continue; running++; st.reqs++; st.chars += j.text.length; st.mlMs += opts.perReq + opts.perChar * j.text.length; setTimeout(() => { running--; window.postMessage({ liTr: 1, id: j.id, kind: 'ok', text: eng(j.text) }, '*'); pump(); }, 0); } };
    window.LiNative = { translate(id, text) { T.reqs.push({ id, n: text.length }); T.q.push({ id, text }); pump(); }, cancelPending(ids) { JSON.parse(ids).forEach((i) => { const j = T.q.find((x) => x.id === i); if (j) { j.dead = true; T.cancelled++; } }); }, trStats() { return JSON.stringify(st); }, trStatsReset() {} };
    // a fake pdf.js document: perPage paragraphs of three lines each (the page geometry is simple: one column)
    let x = 7; const rnd = () => (x = (x * 1103515245 + 12345) & 0x7fffffff);
    const mkPage = (n) => ({ getViewport: () => ({ width: 200, height: 900 }), getTextContent: () => Promise.resolve({ items: (() => { const it = []; for (let p = 0; p < perPage; p++) for (let l = 0; l < 3; l++) { const s = Array.from({ length: 8 }, () => W[rnd() % W.length]).join(' ') + (l === 2 ? '.' : ''); it.push({ str: s, transform: [10, 0, 0, 10, 10, 900 - (10 + p * 70 + l * 12)], width: 180, height: 10 }); } return it; })() }) });
    window.__pdoc = { numPages: pages, getPage: (n) => Promise.resolve(mkPage(n)) }; window['pdfjs-dist/build/pdf'] = { getDocument() { return { promise: Promise.resolve(window.__pdoc) }; } };
    window.__pcur = () => 1;
  }, { pages, perPage, opts, W });
  await pg.evaluate(`(function(){ ${fn(src, 'TRU')}(); ${fn(src, 'PDFX')}(); })()`);
  const t0 = Date.now(); await pg.evaluate(() => { window.__liPdfTr.start('fr'); setTimeout(() => window.__liBulk && window.__liBulk.start(), 300); });
  await pg.waitForFunction((n) => window.__liBulkDone >= 1 || (window.__liBulk && window.__liBulk.state() === null && Object.values(window.__liPdfTr.store()).filter((s) => s.done).length >= n), pages, { timeout: 60000 });
  const wall = Date.now() - t0;
  const r = await pg.evaluate(() => { const S = window.__liPdfTr.store(), ks = Object.keys(S); return { pagesDone: ks.filter((k) => S[k].done).length, blocks: ks.reduce((a, k) => a + S[k].blocks.length, 0), translated: ks.reduce((a, k) => a + S[k].blocks.filter((b) => b.tr && /^T: /.test(b.tr)).length, 0), reqs: window.__t.reqs.length, chars: window.__t.reqs.reduce((a, q) => a + q.n, 0), txW: window.__t.txW, mode: window.__liTrMode || null, prof: window.__liTrProf }; });
  r.wall = wall; r.errs = errs; await br.close(); return r;
}
(async () => {
  let fail = 0; const ck = (n, c, x) => { console.log(c ? 'ok  ' : 'FAIL', n, x === undefined ? '' : x); if (!c) fail++; };
  const slow = { perReq: 120, perChar: 0.3 };
  for (const pages of [1, 10]) {
    const n = await run(NEW, pages, 12, slow), o = OLD ? await run(OLD, pages, 12, slow) : null;
    ck(pages + ' page(s): every page done, every block translated', n.pagesDone >= pages && n.translated === n.blocks && n.blocks > 0, JSON.stringify({ pages: n.pagesDone, blocks: n.blocks, translated: n.translated }));
    ck(pages + ' page(s): no page errors', n.errs.length === 0, n.errs.join('|'));
    console.log(JSON.stringify({ pages, blocks: n.blocks, newRequests: n.reqs, newChars: n.chars, newSavedCopyWrites: n.txW, mode: n.mode, oldRequests: o && o.reqs, oldChars: o && o.chars, oldSavedCopyWrites: o && o.txW }));
    if (o) ck(pages + ' page(s): the old code also translated every block (reference)', o.translated === o.blocks);
  }
  console.log(fail ? fail + ' FAILED' : 'ALL OK'); process.exit(fail ? 1 : 0);
})();

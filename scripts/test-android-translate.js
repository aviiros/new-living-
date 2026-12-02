// Android book translation (platform/platform-android.js: TRU + TRX, the page-side code) in real Chromium with a STAND-IN phone translator.
// What this proves: request counts, order and formatting of the result, batching + fallback, cancel, saved-copy writes, and the page's own (JS) cost.
// What it does NOT prove: how fast ML Kit is on a phone. The stand-in's latency is a MODEL (ms per request + ms per character) used only to exercise scheduling;
// real speed is measured on the phone (Translation language packs > Diagnostics).
const { chromium } = require('playwright'); const fs = require('fs');
const NEW = fs.readFileSync(__dirname + '/../platform/platform-android.js', 'utf8'), OLDF = process.env.OLD_PLATFORM; const OLD = OLDF && fs.existsSync(OLDF) ? fs.readFileSync(OLDF, 'utf8') : null;
function fn(src, name) { const L = src.split('\n'), a = L.findIndex((l) => l.startsWith('  function ' + name + '() {')); const b = L.findIndex((l, i) => i > a && l === '  }'); return L.slice(a, b + 1).join('\n').replace('function ' + name + '()', '(function()') + ')'; }
const WORDS = 'the old house stood quietly beside a river where children played games every summer afternoon while their parents talked about work money weather and distant cities that nobody had visited'.split(' ');
function para(i) { let s = [], x = i * 7919 + 13; for (let k = 0; k < 5; k++) { let w = []; for (let j = 0; j < 9 + (k % 3); j++) { x = (x * 1103515245 + 12345) & 0x7fffffff; w.push(WORDS[x % WORDS.length]); } const t = w.join(' '); s.push(t[0].toUpperCase() + t.slice(1) + '.'); } return s.join(' '); }
const html = (pages, per) => '<!doctype html><html lang="en"><body>' + Array.from({ length: pages }, (_, p) => '<section>' + Array.from({ length: per }, (_, q) => '<p>' + para(p * per + q) + '</p>').join('') + '</section>').join('') + '</body></html>';
const SETUP = (opts) => `
  window.__t = { reqs: [], log: [], ml: 0, chars: 0, cancelled: 0, active: 0, peak: 0, q: [], tx: 0, txW: 0 };
  const O = ${JSON.stringify(opts)}; const T = window.__t;
  const origTx = IDBDatabase.prototype.transaction; IDBDatabase.prototype.transaction = function (s, m) { T.tx++; if (m === 'readwrite') T.txW++; return origTx.apply(this, arguments); };
  window.__liTrProf = {}; window.liTrDbg = function (m) { T.log.push(m); };
  window.__TRS = { UI: 'en', ID: 'bk', NAMES: { ar: 'Arabic', en: 'English', fr: 'French' }, TX: new Proxy({}, { get: () => new Proxy({}, { get: (t, k) => String(k) }) }) }; window.__LI = { ui: 'en' };
  function engine(text) { const lines = text.split('\\n'); if (O.collapse && lines.length > 1) return 'T: ' + lines.join(' '); return lines.map((l) => (l.trim() ? 'T: ' + l.toUpperCase() : l)).join('\\n'); }
  let stat = { reqs: 0, chars: 0, mlMs: 0 };
  const busy = []; let running = 0; const pump = () => { while (running < (O.conc || 3) && T.q.length) { const j = T.q.shift(); if (j.dead) continue; running++; const ml = (O.perReq || 0) + (O.perChar || 0) * j.text.length; stat.reqs++; stat.chars += j.text.length; stat.mlMs += ml; T.ml += ml; setTimeout(() => { running--; window.postMessage({ liTr: 1, id: j.id, kind: 'ok', text: engine(j.text) }, '*'); pump(); }, O.real ? 0 : 0); } };
  window.LiNative = { translate(id, text, s, t) { T.reqs.push({ id, n: text.length, parts: text.split('\\n').length }); T.q.push({ id, text }); pump(); },
    cancelPending(ids) { const a = JSON.parse(ids); a.forEach((i) => { const j = T.q.find((x) => x.id === i); if (j) { j.dead = true; T.cancelled++; } }); },
    trStats() { return JSON.stringify(stat); }, trStatsReset() {} };
  window.__stat = () => stat;`;
async function serve(pg, body) { await pg.route('http://li.test/**', (r) => r.fulfill({ contentType: 'text/html', body })); await pg.goto('http://li.test/b.html'); }
async function run(src, name, opts, pages, per, tgt, reuse) {
  const br = await chromium.launch(), pg = await br.newPage(); const errs = []; pg.on('pageerror', (e) => errs.push(String(e)));
  await serve(pg, html(pages, per)); await pg.evaluate(SETUP(opts));
  await pg.evaluate(`(function(){ ${fn(src, 'TRU')}(); ${fn(src, 'TRX')}(); })()`);
  await pg.evaluate(() => { window.__before = [].map.call(document.querySelectorAll('p'), (p) => p.textContent); });
  const t0 = Date.now(); await pg.evaluate((t) => { window.__liTrAPI.start(t); }, tgt);
  await pg.waitForFunction(() => window.__liTrAPI.state.total > 0 && window.__liTrAPI.state.done >= window.__liTrAPI.state.total, null, { timeout: 120000 });
  const wall = Date.now() - t0;
  const r = await pg.evaluate(() => ({ after: [].map.call(document.querySelectorAll('p'), (p) => p.textContent), before: window.__before, reqs: window.__t.reqs, tx: window.__t.tx, txW: window.__t.txW, dirs: [].map.call(document.querySelectorAll('p'), (p) => p.getAttribute('dir')), prof: window.__liTrProf, mode: window.parent.__liTrMode || null, bad: window.__liTrAPI.state.bad, log: window.__t.log.slice(-6), total: window.__liTrAPI.state.total }));
  r.wall = wall; r.errs = errs; await br.close(); return r;
}
(async () => {
  let fail = 0; const ck = (n, c, x) => { console.log(c ? 'ok  ' : 'FAIL', n, x === undefined ? '' : x); if (!c) fail++; };
  // 1) order and formatting: every paragraph is translated in place, none lost, none swapped (batched mode forced by an engine with a large per-request cost)
  const fast = { perReq: 0, perChar: 0 }, slow = { perReq: 120, perChar: 0.3 };
  const exp = (b) => 'T: ' + b.toUpperCase();
  let r = await run(NEW, 'new', slow, 4, 10, 'fr');
  ck('every paragraph translated, in its own place', r.after.length === 40 && r.after.every((a, i) => a.replace(/\s+/g, ' ').trim().length > 0 && /^T: /.test(a)), r.after.length + ' paragraphs');
  ck('no failures', r.bad === 0 && r.errs.length === 0, JSON.stringify(r.errs));
  // paragraphs keep the engine's text for THEIR source (uppercase of its own text): compare after with uppercase of before once the engine prefix is removed
  const same = r.after.every((a, i) => { const bef = r.before[i].replace(/\s+/g, ' ').trim(); const aft = a.replace(/T: /g, '').replace(/\s+/g, ' ').trim(); return aft.toLowerCase().replace(/[^a-z]/g, '') === bef.toLowerCase().replace(/[^a-z]/g, ''); });
  ck('each paragraph holds the translation of its own text (order kept across batches)', same);
  const it = (n, a) => (n ? ' ' : '') + a;
  // 2) RTL target keeps its direction marks
  r = await run(NEW, 'new', fast, 2, 6, 'ar'); ck('Arabic target: paragraphs get dir=auto, as before', r.dirs.every((d) => d === 'auto'));
  // 3) a translator that does not keep line breaks: results still right, pieces asked again on their own, batching switched off
  r = await run(NEW, 'new', Object.assign({ collapse: true }, slow), 6, 12, 'fr');
  ck('translator that collapses line breaks: all paragraphs still translated', r.after.every((a) => /^T: /.test(a)) && r.bad === 0);
  ck('batching is switched off after the answers could not be split', r.mode === 's', 'mode=' + r.mode);
  // 4) measured mode choice: a translator with a big per-request cost -> batching; a translator with only per-character cost -> single
  r = await run(NEW, 'new', slow, 8, 14, 'fr'); ck('big per-request cost: the measurement chooses batching', r.mode === 'b', 'mode=' + r.mode + ' ' + JSON.stringify(r.prof.probe));
  r = await run(NEW, 'new', { perReq: 0, perChar: 1 }, 8, 14, 'fr'); ck('cost only per character: the measurement keeps single requests', r.mode === 's', 'mode=' + r.mode + ' ' + JSON.stringify(r.prof.probe));
  // 5) before / after on the same pages (stand-in translator, model latency): request counts, saved-copy writes, JS cost
  const rows = [];
  for (const [pages, per] of [[1, 14], [10, 14], [25, 14]]) {
    const o = OLD ? await run(OLD, 'old', fast, pages, per, 'fr') : null, n = await run(NEW, 'new', { perReq: 120, perChar: 0.3 }, pages, per, 'fr'), nz = await run(NEW, 'new', fast, pages, per, 'fr');
    const chars = (x) => x.reqs.reduce((a, q) => a + q.n, 0);
    rows.push({ pages, paragraphs: pages * per, old: o && { requests: o.reqs.length, chars: chars(o), savedCopyWrites: o.txW, jsMs: o.wall }, new: { requests: n.reqs.length, chars: chars(n), savedCopyWrites: n.txW, mode: n.mode }, newZeroLatencyJsMs: nz.wall });
    if (o) ck(pages + ' page(s): same text as before', o.after.length === n.after.length && o.after.every((a, i) => a.replace(/T: /g, '').replace(/\s+/g, ' ').toLowerCase() === n.after[i].replace(/T: /g, '').replace(/\s+/g, ' ').toLowerCase()));
  }
  console.log(JSON.stringify(rows, null, 1));
  // 6) cancel: stopping the translation drops what is still waiting
  { const br = await chromium.launch(), pg = await br.newPage(); await pg.setContent(html(6, 14)); await pg.evaluate(SETUP({ perReq: 0, perChar: 0, conc: 1 }));
    await pg.evaluate(`(function(){ ${fn(NEW, 'TRU')}(); ${fn(NEW, 'TRX')}(); })()`);
    // hold the engine: the first request never finishes while we cancel
    await pg.evaluate(() => { const T = window.__t; window.LiNative.translate = function (id, text) { T.reqs.push({ id, n: text.length }); T.q.push({ id, text }); }; window.__liTrAPI.start('fr'); });
    await pg.waitForTimeout(800); const before = await pg.evaluate(() => window.__t.reqs.length);
    await pg.evaluate(() => { window.__liTrAPI.revert(true); }); await pg.waitForTimeout(300); const c = await pg.evaluate(() => ({ n: window.__t.reqs.length, cancelled: window.__t.cancelled, paras: [].every.call(document.querySelectorAll('p'), (p) => !/^T: /.test(p.textContent)) }));
    ck('stop: the waiting requests are cancelled and the text is back to the original', c.cancelled > 0 && c.paras, JSON.stringify(c) + ' sent before stop ' + before); await br.close(); }
  console.log(fail ? fail + ' FAILED' : 'ALL OK'); process.exit(fail ? 1 : 0);
})();

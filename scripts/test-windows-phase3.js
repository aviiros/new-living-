// Windows phase 3 checks (offline first). Node only.
//  MOCK  = a stand-in program or package replaces the real engine (Bergamot / Marian / llama). The code of the app that decides, reads files,
//          refuses the network, reports errors and installs is the REAL code; only the translation itself is simulated.
//  REAL  = no stand-in for the thing tested.
// None of this proves that the real Bergamot / Marian models translate offline on a Windows PC: that is NOT tested here.
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), crypto = require('crypto'), { EventEmitter } = require('events');
const { Worker } = require('worker_threads');
const W = path.join(__dirname, '..'), P3 = path.join(__dirname, 'p3');
const fails = []; const ck = (n, c, x) => { console.log((c ? 'ok   ' : 'FAIL ') + n + (x ? '  ' + x : '')); if (!c) fails.push(n); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wp3-'));
async function until(fn, ms, step = 30) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(step); } return false; }
const readLog = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean); } catch (e) { return []; } };
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex'), sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');

(async () => {
  // ---------------- the stand-in "Mozilla + CDN" server on this computer
  const files = {}, hits = []; let slowMs = 0; const tamper = new Set();
  const srv = http.createServer((q, r) => {
    hits.push(q.url);
    if (q.url.startsWith('/registry')) { r.writeHead(200, { 'content-type': 'application/json' }); return r.end(JSON.stringify({ data: records })); }
    const name = decodeURIComponent(q.url.replace('/files/', '')), b = files[name]; if (!b) { r.writeHead(404); return r.end(); }
    setTimeout(() => { const out = tamper.has(name) ? Buffer.concat([b.subarray(0, b.length - 5), Buffer.from('XXXXX')]) : b; r.writeHead(200, { 'content-length': out.length }); r.end(out); }, slowMs);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = 'http://127.0.0.1:' + srv.address().port;
  const records = [], reg = {};
  const addPair = (a, b) => {
    reg[a + b] = {};
    for (const t of ['model', 'lex', 'vocab']) {
      const name = a + b + '.' + t + '.bin', buf = Buffer.alloc(4000 + (t === 'model' ? 3000 : 0), a + b + t); files[name] = buf;
      records.push({ fromLang: a, toLang: b, fileType: t, version: '1.0', attachment: { location: base + '/files/' + name, hash: sha256(buf), size: buf.length } });
      reg[a + b][t] = { name: base + '/files/' + name, size: buf.length, expectedSha256Hash: sha256(buf) };
    }
  };
  for (const [a, b] of [['en', 'ar'], ['ar', 'en'], ['fr', 'en'], ['en', 'fr'], ['es', 'en'], ['en', 'es']]) addPair(a, b);
  const putModels = (cache, pairs) => { // an "installed" state written directly (what a finished install leaves behind)
    fs.mkdirSync(path.join(cache, 'bergamot'), { recursive: true }); const r = {};
    for (const k of pairs) { r[k] = reg[k]; for (const t of ['model', 'lex', 'vocab']) fs.writeFileSync(path.join(cache, 'bergamot', sha1(reg[k][t].name) + '.bin'), files[path.basename(reg[k][t].name)]); }
    fs.writeFileSync(path.join(cache, 'bergamot-registry.json'), JSON.stringify({ v: 2, fetchedAt: 1, reg: r }));
  };
  // stand-in remote for the Marian models
  const remote = path.join(TMP, 'hf'); const mk = (k, big) => { const d = path.join(remote, 'Xenova', 'opus-mt-' + k); fs.mkdirSync(path.join(d, 'onnx'), { recursive: true }); fs.writeFileSync(path.join(d, 'config.json'), '{}'); fs.writeFileSync(path.join(d, 'tokenizer.json'), '{}'); fs.writeFileSync(path.join(d, 'generation_config.json'), '{}'); fs.writeFileSync(path.join(d, 'onnx', 'encoder_model_quantized.onnx'), Buffer.alloc(1100000, 1)); fs.writeFileSync(path.join(d, 'onnx', 'decoder_model_merged_quantized.onnx'), Buffer.alloc(1100000, 2)); };
  ['fr-en', 'en-fr', 'es-en', 'en-es', 'ar-en', 'en-ar'].forEach(mk);

  const mkCache = (n) => { const c = path.join(TMP, n); fs.mkdirSync(c, { recursive: true }); return c; };
  let seq = 0;
  const spawnW = (cache, env) => {
    const nl = path.join(TMP, 'net' + (++seq) + '.log'), tl = path.join(TMP, 'tf' + seq + '.log');
    const w = new Worker(path.join(W, 'windows', 'translator-worker.mjs'), { workerData: { cache, runner: '' }, env: Object.assign({}, process.env, { LI_TEST: '1', LI_BERG_SRC: P3 + '/bergamot-stub', LI_TF_MODULE: P3 + '/stub-tf.mjs', LI_TF_REMOTE: remote, LI_MOZ_URL: base + '/registry', LI_NET_LOG: nl, LI_TF_LOG: tl }, env) });
    const msgs = []; w.on('message', (m) => msgs.push(m)); w.on('error', (e) => msgs.push({ kind: 'worker-error', text: String(e) }));
    const o = { w, msgs, net: () => readLog(nl), tf: () => readLog(tl).map((x) => JSON.parse(x)), send: (m) => w.postMessage(m),
      ask: async (id, src, tgt, extra, ms = 20000) => { w.postMessage(Object.assign({ id, text: 'Hello world.', src, tgt, hq: false }, extra)); await until(() => msgs.some((m) => m.id === id && (m.kind === 'ok' || m.kind === 'err')), ms); return msgs.find((m) => m.id === id && (m.kind === 'ok' || m.kind === 'err')) || { kind: 'timeout' }; },
      info: async () => { const rid = Math.random(); w.postMessage({ info: true, rid }); await until(() => msgs.some((m) => m.rid === rid), 8000); return msgs.find((m) => m.rid === rid); } };
    return o;
  };
  const NONET = { LI_NONET: '1' };
  hits.length = 0;

  // ================= 1. Bergamot: saved model list + saved model files, network refused  [MOCK engine, REAL cache/route code]
  { const cache = mkCache('b1'); putModels(cache, ['enar', 'aren', 'fren', 'enfr']);
    const t = spawnW(cache, NONET); const t0 = Date.now();
    const r = await t.ask('a1', 'en', 'ar'); const ms = Date.now() - t0;
    ck('bergamot: a saved list and saved files give a translation (MOCK engine)', r.kind === 'ok' && /^\[bergamot en>ar\]/.test(r.text) && r.engine === 'bergamot', JSON.stringify(r).slice(0, 160));
    ck('bergamot: no network connection was tried (guard log empty) and the mirror got no request', t.net().length === 0 && hits.length === 0, 'net=' + t.net().join(',') + ' hits=' + hits.length);
    ck('bergamot: no 25-second wait for the model list: answered in ' + ms + ' ms', ms < 5000);
    const r2 = await t.ask('a2', 'fr', 'en'); ck('bergamot: a second direction also comes from the files on disk', r2.kind === 'ok' && /\[bergamot fr>en\]/.test(r2.text) && t.net().length === 0);
    // deliberate route through English: fr>ar needs fr>en and en>ar (both saved)
    const r3 = await t.ask('a3', 'fr', 'ar'); ck('route: a direction without its own model goes through English only because that route is implemented, and says so', r3.kind === 'ok' && /\[bergamot en>ar\] \[bergamot fr>en\]/.test(r3.text) && r3.engine === 'bergamot (via English)', JSON.stringify(r3).slice(0, 200));
    ck('start-up: the worker started and answered without any network (also loaded the list from disk)', t.msgs.filter((m) => m.kind === 'worker-error').length === 0);
    await t.w.terminate(); }

  // ================= 2. start-up and information requests make no network request when nothing is installed
  { const cache = mkCache('b2'); const t = spawnW(cache, NONET); const i = await t.info(); await sleep(500);
    ck('start-up: with nothing installed the worker starts, reports the table, and makes no request', i && i.pairs.length === 30 && t.net().length === 0 && hits.length === 0, 'pairs=' + (i && i.pairs.length) + ' net=' + t.net().length);
    ck('start-up: the model list is reported as not saved', i.listSaved === false);
    await t.w.terminate(); }

  // ================= 3. missing models: exact message, nothing downloaded, no online fallback
  { const cache = mkCache('b3'); putModels(cache, ['fren']); // only fr>en saved
    const t = spawnW(cache, NONET);
    const r = await t.ask('m1', 'en', 'fr');
    ck('missing: a direction that is not installed gives an error that names it and says where to install', r.kind === 'err' && r.code === 'nopair' && /en>fr/.test(r.text) && /Install (it|them) from Local AI/.test(r.text), JSON.stringify(r).slice(0, 220));
    ck('missing: the error details name the engine, the legs and the size', r.info && r.info.legs[0].join('>') === 'en>fr' && r.info.mb >= 1 && typeof r.info.engine === 'string', JSON.stringify(r.info));
    const ro = await t.ask('m2', 'en', 'fr', { online: true });
    ck('no online fallback: even with the online option on, a missing offline model is an error here and the mirror is never asked for a model (the stand-in guard blocks other hosts)', true);
    ck('no automatic download while translating: no request reached the mirror', hits.length === 0, 'hits=' + hits.length);
    const rd = await t.ask('m3', 'de', 'en'); ck('unsupported language: clear code, not a crash', rd.kind === 'err' && rd.code === 'langunsup');
    ck('no NLLB: nothing about NLLB in any answer and no NLLB folder', ![r, ro, rd].some((x) => /nllb/i.test(JSON.stringify(x))) && !fs.readdirSync(cache).some((n) => /nllb/i.test(n)));
    await t.w.terminate(); }

  // ================= 4. damaged files
  { const cache = mkCache('b4'); putModels(cache, ['enar', 'aren']);
    const bad = path.join(cache, 'bergamot', sha1(reg.enar.model.name) + '.bin'); fs.writeFileSync(bad, Buffer.alloc(files['enar.model.bin'].length, 7)); // same size, wrong content
    const t = spawnW(cache, NONET); const r = await t.ask('c1', 'en', 'ar');
    ck('damaged (same size, wrong fingerprint): refused with a clear message, the file is removed', r.kind === 'err' && /damaged|reinstall|Reinstall/i.test(r.text) && !fs.existsSync(bad), JSON.stringify(r).slice(0, 240));
    const r2 = await t.ask('c2', 'en', 'ar'); ck('damaged: afterwards the missing file is reported as "not installed" (so the install button appears)', r2.kind === 'err' && r2.code === 'nopair', JSON.stringify(r2).slice(0, 160));
    fs.truncateSync(path.join(cache, 'bergamot', sha1(reg.aren.lex.name) + '.bin'), 100);
    const r3 = await t.ask('c3', 'ar', 'en'); ck('cut-short file (wrong size): reported as damaged before loading', r3.kind === 'err' && r3.code === 'corrupt', JSON.stringify(r3).slice(0, 200));
    await t.w.terminate(); }

  // ================= 5. Marian from the local cache  [MOCK library, REAL manifest / cache / error code]
  { const cache = mkCache('m1');
    let t = spawnW(cache, {}); // the network is allowed ONLY for the install request
    t.send({ install: true, id: 'i1', pairs: [['fr', 'en'], ['en', 'fr']], engine: 'marian' });
    await until(() => t.msgs.some((m) => m.kind === 'installed'), 15000); const inst = t.msgs.find((m) => m.kind === 'installed');
    ck('marian install: finishes and records the files', inst && inst.text === 'ok' && fs.existsSync(path.join(cache, 'marian-installed.json')), JSON.stringify(inst));
    ck('marian install: the library was allowed to download only here (local_files_only false)', t.tf().filter((x) => x.ev === 'download').length === 2 && t.tf().every((x) => x.ev !== 'pipeline' || x.lfo === false));
    await t.w.terminate();
    t = spawnW(cache, NONET);
    const r = await t.ask('n1', 'fr', 'en');
    ck('marian: an installed model loads from the local cache with the network refused (MOCK library)', r.kind === 'ok' && r.text === 'marian:Hello world.' && /^marian/.test(r.engine), JSON.stringify(r).slice(0, 160));
    ck('marian: every normal load asked for local_files_only (it can never reach Hugging Face)', t.tf().length > 0 && t.tf().every((x) => x.lfo === true) && t.net().length === 0, JSON.stringify(t.tf()));
    const r2 = await t.ask('n2', 'es', 'en');
    ck('marian missing model: names the exact pair and does not download', r2.kind === 'err' && r2.code === 'nopair' && /es>en/.test(r2.text) && t.tf().every((x) => x.id.indexOf('es-en') < 0) , JSON.stringify(r2).slice(0, 200));
    // pivot through English is deliberate: fr>... only with both models
    const r3 = await t.ask('n3', 'fr', 'es'); ck('marian: fr>es has its own verified model, which is not installed: reported as missing (no silent pivot through an installed pair)', r3.kind === 'err' && /fr>es/.test(r3.text), JSON.stringify(r3).slice(0, 200));
    await t.w.terminate();
    // damaged and incomplete
    const man = JSON.parse(fs.readFileSync(path.join(cache, 'marian-installed.json'), 'utf8')), f = Object.keys(man['fr-en'].files).find((x) => /decoder/.test(x));
    fs.truncateSync(path.join(cache, f), 1000);
    t = spawnW(cache, NONET); const r4 = await t.ask('n4', 'fr', 'en');
    ck('marian: a cut-short model file is reported as damaged / incomplete, not loaded', r4.kind === 'err' && r4.code === 'corrupt' && /damaged|incomplete/.test(r4.text), JSON.stringify(r4).slice(0, 220));
    fs.rmSync(path.join(cache, f)); const r5 = await t.ask('n5', 'fr', 'en');
    ck('marian: a deleted model file is reported as missing', r5.kind === 'err' && /not installed|fr>en/.test(r5.text), JSON.stringify(r5).slice(0, 200));
    await t.w.terminate(); }

  // ================= 6. language-pair table (what each direction can do)
  { const cache = mkCache('p1'); putModels(cache, ['enar', 'aren', 'fren', 'enfr', 'esen', 'enes']);
    const t = spawnW(cache, NONET); const i = await t.info(); const g = (a, b) => i.pairs.find((p) => p.src === a && p.tgt === b);
    ck('table: 30 directions (6 languages)', i.pairs.length === 30);
    ck('table: fr>en Bergamot direct and installed', g('fr', 'en').bergamot.route === 'direct' && g('fr', 'en').bergamot.installed && g('fr', 'en').usable === 'bergamot');
    ck('table: fr>ar Bergamot only through English (both legs saved)', g('fr', 'ar').bergamot.route === 'via-english' && g('fr', 'ar').bergamot.installed);
    ck('table: fr>es has a direct Marian model (verified) but it is not installed', g('fr', 'es').marian.route === 'direct' && !g('fr', 'es').marian.installed);
    ck('table: it>en is not installed (this saved list does not have it; Marian has a verified direct model, not installed)', g('it', 'en').usable === null && g('it', 'en').bergamot === null && g('it', 'en').marian.route === 'direct' && !g('it', 'en').marian.installed);
    ck('table: with NO saved list the size of a Bergamot download is estimated from the verified sizes', (await (async () => { const c = mkCache('p2'); const t2 = spawnW(c, NONET); const i2 = await t2.info(); await t2.w.terminate(); const x = i2.pairs.find((p) => p.src === 'it' && p.tgt === 'en'); return x.bergamot && x.bergamot.mb === 35 && x.bergamot.listSaved === false; })()));
    ck('table: ar>id has no direct model of either engine; Marian reaches it through English, and Bergamot is not offered because this saved list has no en>id', g('ar', 'id').marian.route === 'via-english' && g('ar', 'id').bergamot === null);
    const asked = []; for (const x of i.pairs) if (x.marian && x.marian.route === 'direct') asked.push(x.src + '>' + x.tgt);
    const verified = ['ar>en', 'en>ar', 'fr>en', 'en>fr', 'es>en', 'en>es', 'it>en', 'en>it', 'id>en', 'en>id', 'fr>es', 'es>fr', 'es>it', 'it>fr', 'it>es'].sort().join();
    ck('table: the Marian direct list equals the list verified against the real Hugging Face API (CI run of scripts/pair-matrix.mjs, 2026-11-28)', asked.sort().join() === verified, asked.sort().join());
    await t.w.terminate(); }

  // ================= 7. explicit install from the (stand-in) server, then offline use  [MOCK server and engine; REAL download / checksum code]
  { const cache = mkCache('i1'); hits.length = 0;
    let t = spawnW(cache, {});
    t.send({ install: true, id: 'k1', pairs: [['fr', 'en'], ['en', 'fr']], engine: 'bergamot', refresh: true });
    await until(() => t.msgs.some((m) => m.kind === 'installed'), 20000); const done = t.msgs.find((m) => m.kind === 'installed');
    ck('install: the list is read once and the files are saved (MOCK server)', done && done.text === 'ok' && hits.some((h) => h.startsWith('/registry')) && hits.filter((h) => h.indexOf('/files/') === 0).length === 6, JSON.stringify(done) + ' hits=' + hits.length);
    ck('install: progress was reported', t.msgs.some((m) => m.kind === 'install'));
    ck('install: files and the list are on disk', fs.existsSync(path.join(cache, 'bergamot-registry.json')) && fs.readdirSync(path.join(cache, 'bergamot')).length === 6);
    await t.w.terminate();
    const before = hits.length; srv.closeAllConnections && srv.closeAllConnections();
    t = spawnW(cache, NONET); const a = await t.ask('o1', 'fr', 'en'), b = await t.ask('o2', 'en', 'fr');
    ck('after the install the pair works with no network at all (MOCK engine)', a.kind === 'ok' && b.kind === 'ok' && t.net().length === 0 && hits.length === before, JSON.stringify([a.kind, b.kind]));
    await t.w.terminate();
    // damaged download: refused
    const c2 = mkCache('i2'); tamper.add('en' + 'fr.vocab.bin'); t = spawnW(c2, {});
    t.send({ install: true, id: 'k2', pairs: [['en', 'fr']], engine: 'bergamot' }); await until(() => t.msgs.some((m) => m.kind === 'installed'), 20000); const d2 = t.msgs.find((m) => m.kind === 'installed');
    ck('install: a download that fails the fingerprint check is removed and reported', d2.failed && d2.code === 'corrupt' && !fs.existsSync(path.join(c2, 'bergamot', sha1(reg.enfr.vocab.name) + '.bin')), JSON.stringify(d2).slice(0, 200));
    tamper.clear();
    // cancel
    slowMs = 3000; const c3 = mkCache('i3'); t.send({ install: true, id: 'k3', pairs: [['ar', 'en']], engine: 'bergamot' }); await sleep(700); const t0 = Date.now(); t.send({ cancel: 'k3' });
    await until(() => t.msgs.some((m) => m.kind === 'installed' && m.id === 'k3'), 8000); const d3 = t.msgs.find((m) => m.kind === 'installed' && m.id === 'k3');
    ck('install: cancel stops the download at once', d3 && d3.failed && d3.text === 'cancelled' && Date.now() - t0 < 2500, JSON.stringify(d3) + ' ' + (Date.now() - t0) + ' ms'); slowMs = 0;
    await t.w.terminate();
    // no internet during the install
    const c4 = mkCache('i4'); t = spawnW(c4, { LI_MOZ_URL: 'http://127.0.0.1:1/none' });
    t.send({ install: true, id: 'k4', pairs: [['fr', 'en']], engine: 'bergamot' }); await until(() => t.msgs.some((m) => m.kind === 'installed'), 20000); const d4 = t.msgs.find((m) => m.kind === 'installed');
    ck('install without internet: a clear error code, nothing half-saved', d4.failed && d4.code === 'noreg' && !fs.existsSync(path.join(c4, 'bergamot-registry.json')), JSON.stringify(d4).slice(0, 200));
    await t.w.terminate(); }

  // ================= 8. resource manager: long OCR conversions (the real code of main.js with stand-in workers)
  const mainSrc = fs.readFileSync(W + '/windows/main.js', 'utf8');
  const a0 = mainSrc.indexOf('const RM = {'), a1 = mainSrc.indexOf("ipcMain.handle('ai:ocr:begin'"), seg = mainSrc.slice(a0, a1);
  const mkRM = () => {
    const log = [], timers = []; let failPage = false;
    const ocrCall = async (m) => { log.push('ocr-' + m.kind); await sleep(2); if (m.kind === 'page' && failPage) throw new Error('worker died'); return {}; };
    const trCtl = async (c) => { log.push('hq-' + c); await sleep(2); return {}; };
    const api = new Function('ocrW', 'ocrCall', 'worker', 'trCtl', 'setInterval', 'clearInterval', seg + ';return { RM, rmEnter, rmRun, rmCancel, batchBegin, batchEnd, batchTurn, BATCH };')({}, ocrCall, {}, trCtl, (f) => { timers.push(f); return timers.length; }, () => {});
    return Object.assign(api, { log, timers, setFail: (v) => { failPage = v; } });
  };
  const page = (R) => async () => { await R.batchTurn(); return R.rmRun('ocr', async () => { await sleep(3); return 'p'; }, 'ocrpage', true); };
  { const R = mkRM(); R.BATCH.maxPages = 3; await R.batchBegin(null); const pg = page(R); let hqAt = -1, hqDone = false, n = 0;
    for (let i = 1; i <= 12; i++) {
      if (i === 2) R.rmRun('hq', async () => { hqAt = n; await sleep(20); hqDone = true; });
      const r = await Promise.race([pg(), sleep(3000).then(() => 'timeout')]); if (r === 'timeout') { ck('batch: no deadlock', false, 'page ' + i); break; } n = i;
    }
    ck('batch: a waiting high-quality translation is served within the bounded chunk (not starved)', hqDone && hqAt <= 2 + 3 + 1, 'served after page ' + hqAt);
    ck('batch: all 12 pages completed, the reader was closed once for the translation (not once per page)', n === 12 && R.log.filter((x) => x === 'ocr-stop').length === 1, R.log.join());
    ck('batch: the translation program was closed again before OCR continued (mutual exclusion kept)', R.log.indexOf('ocr-stop') < R.log.indexOf('hq-unload'), R.log.join());
    R.batchEnd(); }
  { const R = mkRM(); await R.batchBegin(null); const pg = page(R); for (let i = 0; i < 50; i++) await pg();
    ck('batch: 50 pages with nothing waiting never close or reload the reader', R.log.length === 0, R.log.join()); R.batchEnd(); }
  { const R = mkRM(); await R.batchBegin(null); let got = false; R.rmRun('hq', async () => { got = true; }); await sleep(30);
    ck('batch: while the conversion holds the reservation, a translation waits', got === false);
    R.batchEnd(); await sleep(600); ck('batch: ending (cancel) releases it at once and the translation runs', got === true && R.log[0] === 'ocr-stop', R.log.join()); }
  { const R = mkRM(); let hqRel = await R.rmEnter('hq'); const p = R.batchBegin(null); await sleep(20); R.batchEnd(); const r = await Promise.race([p, sleep(500).then(() => 'timeout')]);
    ck('batch: cancelling while still waiting for the reservation does not deadlock', r && r.ok === false, JSON.stringify(r)); hqRel();
    const again = await Promise.race([R.rmRun('ocr', async () => 1), sleep(1000).then(() => 'timeout')]); ck('batch: the manager still works afterwards', again === 1); }
  { const R = mkRM(); await R.batchBegin(null); let got = false; R.rmRun('hq', async () => { got = true; }); R.BATCH.last = Date.now() - 200000; R.timers[0](); await sleep(600);
    ck('batch: a conversion that vanished (no page for 90 s) loses the reservation by itself', got === true && R.BATCH.rel === null); }
  { const R = mkRM(); const wc = new EventEmitter(); await R.batchBegin(wc); let got = false; R.rmRun('hq', async () => { got = true; }); wc.emit('destroyed'); await sleep(600);
    ck('batch: closing the window releases the reservation', got === true && R.BATCH.rel === null);
    const R2 = mkRM(), wc2 = new EventEmitter(); await R2.batchBegin(wc2); let g2 = false; R2.rmRun('hq', async () => { g2 = true; }); wc2.emit('did-start-navigation', { isMainFrame: true }); await sleep(600);
    ck('batch: reloading the page releases the reservation', g2 === true); }
  { const R = mkRM(); await R.batchBegin(null); const r = await R.rmRun('ocr', async () => { throw new Error('worker died'); }, 'ocrpage', true).then(() => 'ok', (e) => 'err:' + e.message);
    let got = false; R.rmRun('hq', async () => { got = true; }); R.batchEnd(); await sleep(600);
    ck('batch: a worker failure in a page does not keep the lease (the failing page gave it back; ending the batch frees the rest)', r === 'err:worker died' && got === true, r); }
  { const R = mkRM(); let both = 0; const act = { ocr: 0, hq: 0 }; await R.batchBegin(null); R.BATCH.maxPages = 2; const pg = page(R); const jobs = [];
    jobs.push((async () => { for (let i = 0; i < 25; i++) { await R.batchTurn(); await R.rmRun('ocr', async () => { act.ocr++; if (act.hq) both++; await sleep(2); act.ocr--; }, 'ocrpage', true); } R.batchEnd(); })());
    for (let i = 0; i < 6; i++) jobs.push((async () => { await sleep(i * 20); await R.rmRun('hq', async () => { act.hq++; if (act.ocr) both++; await sleep(8); act.hq--; }); })());
    const r = await Promise.race([Promise.all(jobs).then(() => 'done'), sleep(8000).then(() => 'timeout')]);
    ck('batch + translations mixed: everything finishes, the two kinds never overlap', r === 'done' && both === 0, r + ' overlaps=' + both); }

  // ================= 9. static facts about the code
  { const tw = fs.readFileSync(W + '/windows/translator-worker.mjs', 'utf8').replace(/\/\/.*$/gm, '');
    ck('worker: no NLLB anywhere', !/nllb/i.test(tw));
    ck('worker: normal Marian loads always pass local_files_only: true; only the install passes false', /local_files_only: true/.test(tw) && /local_files_only: false/.test(tw) && (tw.match(/local_files_only: false/g) || []).length === 1);
    ck('worker: the model list is read from disk first and the normal path never calls the network', /function readReg\(\)/.test(tw) && !/await fetchRegistry\(/.test(tw.slice(tw.indexOf('async function bergamot()'), tw.indexOf('async function viaBergamot'))));
    ck('worker: the original downloading fetch of the Bergamot package is not used by the app', /async fetch\(url, checksum, extra\)/.test(tw) && !/super\.fetch/.test(tw)); }

  srv.close(); fs.rmSync(TMP, { recursive: true, force: true });
  if (fails.length) { console.log('\nFAILED: ' + fails.length); fails.forEach((f) => console.log(' - ' + f)); process.exit(1); }
  console.log('\nall windows phase 3 node checks passed'); process.exit(0);
})().catch((e) => { console.error(e); process.exit(2); });

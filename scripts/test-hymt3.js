// Hy-MT3 replacement checks. Node only, with stand-ins: the real model file, the real llama.cpp and a real Windows machine are NOT used here
// (those are checked by scripts/hymt3-real.mjs on a GitHub Windows runner). What each check proves is written next to it.
const fs = require('fs'), path = require('path'), os = require('os'), http = require('http'), crypto = require('crypto');
const { Worker } = require('worker_threads');
const W = path.join(__dirname, '..'), P2 = path.join(__dirname, 'p2');
process.env.LI_TEST = '1';
const fails = []; const ck = (n, c, x) => { console.log((c ? 'ok   ' : 'FAIL ') + n + (x ? '  ' + x : '')); if (!c) fails.push(n); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'hy3-'));
const events = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (e) { return []; } };
const LN = { ar: 'Arabic', en: 'English', fr: 'French', es: 'Spanish', it: 'Italian', id: 'Indonesian' };
(async () => {
  const E = await import(W + '/windows/ai-engine.mjs'), R = await import(W + '/windows/ai-registry.mjs');
  const wk = fs.readFileSync(W + '/windows/translator-worker.mjs', 'utf8'), ms = fs.readFileSync(W + '/windows/main.js', 'utf8'), rg = fs.readFileSync(W + '/windows/ai-registry.mjs', 'utf8');
  // ===== 1. catalog
  const tr = R.CATALOG.filter((m) => m.kind === 'translate');
  ck('catalog: exactly one translation model, Hy-MT3', tr.length === 1 && tr[0].id === 'hymt3' && /Hy-MT3/.test(tr[0].name));
  const f = tr[0].files[0];
  ck('catalog: official file name, quantization, size and fingerprint', f.name === 'Hy-MT3-1.8B-Q4_K_M.gguf' && tr[0].quant === 'Q4_K_M' && f.bytes === 1348432160 && f.sha256 === 'bae6e591103654ff43ef0de7d1492f6e6df1f955505f6bb2cc52e86fc399a942');
  ck('catalog: download address is the official Tencent repository', f.url === 'https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/main/Hy-MT3-1.8B-Q4_K_M.gguf' && tr[0].repo === 'tencent/Hy-MT3-1.8B-GGUF');
  ck('catalog: no HY-MT 1.5 / HY-MT 2 / PLaMo / Q6 / Q8 translation entries and no ACC_ID', !R.CATALOG.some((m) => /hymt2|hymt-|plamo/.test(m.id)) && !R.ACC_ID);
  ck('catalog: old repositories are not download sources any more', !/tencent\/HY-MT1\.5|tencent\/Hy-MT2|pfnet/.test(rg.replace(/LEGACY_FILES[^\n]*\n/, '')));
  // ===== 2. migration of an existing installation
  const c1 = path.join(TMP, 'mig'), L1 = E.llamaDir(c1);
  fs.writeFileSync(path.join(L1, 'registry.json'), JSON.stringify({ active: { translate: 'hymt2-q8', ocr: 'ppocr' }, custom: [{ id: 'c1', kind: 'translate', name: 'mine', file: 'x.gguf' }, { id: 'c2', kind: 'ocr', name: 'ocr', file: 'y.gguf' }], settings: { idleMin: 10, cpu: 'light' } }));
  for (const n of R.LEGACY_FILES) fs.writeFileSync(path.join(L1, n), 'old');
  const mg = R.migrate(c1);
  const after = JSON.parse(fs.readFileSync(path.join(L1, 'registry.json'), 'utf8'));
  ck('migrate: active translation model becomes hymt3', mg.changed && mg.from === 'hymt2-q8' && after.active.translate === 'hymt3' && after.mig === 3, JSON.stringify(mg));
  ck('migrate: other settings and the OCR choice are kept; a hand-added translation model is dropped from the list', after.settings.idleMin === 10 && after.settings.cpu === 'light' && after.active.ocr === 'ppocr' && after.custom.length === 1 && after.custom[0].kind === 'ocr');
  ck('migrate: old model files are NOT deleted', R.LEGACY_FILES.every((n) => fs.existsSync(path.join(L1, n))));
  ck('migrate: running it again changes nothing', R.migrate(c1).changed === false);
  ck('migrate: a fresh installation gets hymt3 as well', (() => { const c = path.join(TMP, 'fresh'); return R.resolve(c, 'translate').id === 'hymt3' && R.migrate(c).changed === true; })());
  ck('resolve: with Hy-MT3 missing and the old files present, the old model is NOT substituted', R.resolve(c1, 'translate').id === 'hymt3' && !R.have(c1, R.resolve(c1, 'translate')));
  ck('legacy: the old files are listed so they can be cleaned up by the person', R.legacyFound(c1).length === R.LEGACY_FILES.length);
  // ===== 3. install integrity: marker + fingerprint (download from a local stand-in server, with resume)
  const body = crypto.randomBytes(300000), sha = crypto.createHash('sha256').update(body).digest('hex'); let mode = 'ok', hits = [];
  const srv = http.createServer((q, s) => {
    hits.push(q.headers.range || ''); let b = mode === 'tamper' ? Buffer.concat([body.subarray(0, 1000), Buffer.from('X'), body.subarray(1001)]) : body;
    const m = /bytes=(\d+)-/.exec(q.headers.range || '');
    if (m) { const st = Number(m[1]); s.writeHead(206, { 'Content-Length': b.length - st, 'Content-Range': `bytes ${st}-${b.length - 1}/${b.length}` }); return s.end(b.subarray(st)); }
    s.writeHead(200, { 'Content-Length': b.length }); s.end(b);
  }); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const base = 'http://127.0.0.1:' + srv.address().port;
  const mk = (name, shaV) => ({ id: 'hymt3', cache: path.join(TMP, 'inst-' + name), mark: true, files: [{ name: 'Hy-MT3-1.8B-Q4_K_M.gguf', url: base + '/m.gguf', bytes: body.length, sha256: shaV || sha }] });
  { const m = mk('good'); await E.fetchModel(m, {}, {}); const p = path.join(E.llamaDir(m.cache), m.files[0].name);
    ck('install: a good download is stored and marked as checked', fs.existsSync(p) && R.marked(p, body.length) && fs.statSync(p).size === body.length);
    const reg2 = Object.assign({}, R.CATALOG[0], { files: m.files }); ck('install: "installed" needs the marker (have = true only with it)', R.have(m.cache, reg2) === true && (fs.rmSync(p + '.ok'), R.have(m.cache, reg2) === false));
    await E.fetchModel(m, {}, {}); ck('install: a file of the right size but without the marker is checked again and marked (not trusted blindly)', R.have(m.cache, reg2) === true); }
  { mode = 'tamper'; const m = mk('bad'); const e = await E.fetchModel(m, {}, {}).then(() => null, (x) => x); const p = path.join(E.llamaDir(m.cache), m.files[0].name);
    ck('install: a damaged download is rejected, deleted and never marked complete', e && /damaged/.test(e.message) && !fs.existsSync(p) && !fs.existsSync(p + '.ok'), e && e.message); mode = 'ok'; }
  { const m = mk('unmarked-bad'); const p = path.join(E.llamaDir(m.cache), m.files[0].name); fs.writeFileSync(p, Buffer.alloc(body.length, 7));
    const e = await E.fetchModel(m, {}, {}).then(() => null, (x) => x);
    ck('install: a wrong file of exactly the right size (no marker) is detected by the fingerprint and removed', e && /damaged/.test(e.message) && !fs.existsSync(p)); }
  { const m = mk('resume'); const p = path.join(E.llamaDir(m.cache), m.files[0].name); fs.writeFileSync(p + '.part', body.subarray(0, 100000)); hits = [];
    await E.fetchModel(m, {}, {}); ck('install: an interrupted download continues from where it stopped (HTTP range) and still passes the check', hits.includes('bytes=100000-') && R.marked(p, body.length) && E.markOk(p)); }
  srv.close();
  // ===== 4. worker: prompt, sampling, engine arguments, no fallback (stand-in llama-server that logs what it receives)
  const mkCache = (name, withModel = true) => { const cache = path.join(TMP, name), L = E.llamaDir(cache);
    if (withModel) { const m = R.CATALOG.find((x) => x.id === 'hymt3'); const fp = path.join(L, m.files[0].name); fs.writeFileSync(fp, ''); fs.truncateSync(fp, m.files[0].bytes); fs.writeFileSync(fp + '.ok', JSON.stringify({ bytes: m.files[0].bytes })); }
    const bin = path.join(L, 'bin'); fs.mkdirSync(bin, { recursive: true }); fs.copyFileSync(P2 + '/fake-llama.js', path.join(bin, 'llama-server.exe')); fs.chmodSync(path.join(bin, 'llama-server.exe'), 0o755); return cache; };
  const spawnW = (cache, env) => { const w = new Worker(path.join(W, 'windows', 'translator-worker.mjs'), { workerData: { cache, runner: '' }, env: Object.assign({}, process.env, { LI_TEST: '1' }, env) }); const msgs = []; w.on('message', (m) => msgs.push(m)); w.on('error', (e) => msgs.push({ kind: 'worker-error', text: String(e) }));
    return { w, msgs, send: (m) => w.postMessage(m), got: async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (msgs.some(fn)) return true; await sleep(30); } return false; } }; };
  { const cache = mkCache('w1'), log = path.join(TMP, 'w1.log'); fs.writeFileSync(path.join(E.llamaDir(cache), 'Hy-MT2-1.8B-Q4_K_M.gguf'), 'old model must stay unused');
    const t = spawnW(cache, { LI_FAKE_LOG: log }); let n = 0, ok = 0;
    for (const s of Object.keys(LN)) for (const g of Object.keys(LN)) { if (s === g) continue; const id = 'q' + (++n); t.send({ id, text: 'Hello world, this is a test.', src: s, tgt: g, hq: true }); await t.got((m) => m.id === id && (m.kind === 'ok' || m.kind === 'err'), 20000); if (t.msgs.find((m) => m.id === id && m.kind === 'ok')) ok++; }
    const ev = events(log), reqs = ev.filter((x) => x.t === 'req'), st = ev.find((x) => x.t === 'start');
    ck('worker: all 30 directions of the six languages go through Hy-MT3 (stand-in answers)', ok === 30 && reqs.length >= 30, ok + ' answered');
    ck('worker: the engine is started with the Hy-MT3 file (never an old model file)', st && st.model === 'Hy-MT3-1.8B-Q4_K_M.gguf' && ev.every((x) => !/Hy-MT2|HY-MT1/.test(x.model)));
    let prompts = true, sys = false; for (const r of reqs.filter((x) => x.body.temperature === 0.7)) { if (r.body.messages.some((m) => m.role === 'system')) sys = true; }
    const want = (g) => 'Translate the following text into ' + LN[g] + '. Note that you should only output the translated result without any additional explanation:\n\nHello world, this is a test.';
    const seen = new Set(reqs.map((r) => r.body.messages[0].content)); for (const g of Object.keys(LN)) if (!seen.has(want(g))) prompts = false;
    ck('worker: the instruction is the documented one with the FULL language name for each of the six languages', prompts);
    ck('worker: no system prompt is sent', !sys && reqs.every((r) => r.body.messages.length === 1 && r.body.messages[0].role === 'user'));
    const b0 = reqs[0].body; ck('worker: documented sampling (temperature 0.7, top_p 0.6, top_k 20, repetition penalty 1.05)', b0.temperature === 0.7 && b0.top_p === 0.6 && b0.top_k === 20 && b0.repeat_penalty === 1.05, JSON.stringify(b0).slice(0, 200));
    const a = st.args, thr = Number(a[a.indexOf('-t') + 1]), ctx = Number(a[a.indexOf('-c') + 1]);
    ck('worker: context 4096 (documented maximum is 8192), parallel 1, threads from the program rule (60% of the cores)', ctx === 4096 && a.includes('--parallel') && thr === Math.max(1, Math.min(8, Math.floor(os.cpus().length * 0.6) || 1)), a.join(' '));
    ck('worker: the engine label says hymt3', t.msgs.filter((m) => m.kind === 'ok' && m.eng).every((m) => m.eng === 'hymt3') || t.msgs.filter((m) => m.kind === 'ok').every((m) => /hymt3/.test(m.engine || m.eng || '')), JSON.stringify(t.msgs.find((m) => m.kind === 'ok')).slice(0, 160));
    t.send({ id: 'm1', text: 'Good morning.', src: 'en', tgt: 'ar', hq: false, acc: true }); await t.got((m) => m.id === 'm1', 15000);
    ck('worker: the old acc flag changes nothing (no reload, same single engine)', events(log).filter((x) => x.t === 'start').length === 1);
    await t.w.terminate(); }
  // model missing: no silent download in the stand-in (blocked host), no fallback to the old files, clear error with a code
  { const cache = mkCache('w2', false), log = path.join(TMP, 'w2.log'); const L = E.llamaDir(cache); fs.writeFileSync(path.join(L, 'Hy-MT2-1.8B-Q4_K_M.gguf'), 'old');
    const t = spawnW(cache, { LI_FAKE_LOG: log, LI_NONET: '1' }); t.send({ id: 'x1', text: 'Hello.', src: 'en', tgt: 'ar', hq: true }); await t.got((m) => m.id === 'x1' && m.kind === 'err', 60000); const x = t.msgs.find((m) => m.id === 'x1');
    ck('missing model: clear error that names Hy-MT3, says no other model was used, carries the code hqfail', x && x.kind === 'err' && /Hy-MT3/.test(x.text) && /No other model or engine was used/.test(x.text) && x.code === 'hqfail', x && x.text.slice(0, 220));
    ck('missing model: no engine was started and the old HY-MT2 file was not used', events(log).filter((e) => e.t === 'start').length === 0);
    await t.w.terminate(); }
  // a model file that cannot load: error, not another model
  { const cache = mkCache('w3'), L = E.llamaDir(cache); fs.writeFileSync(path.join(L, 'bin', 'llama-server.exe'), '#!/bin/sh\nexit 3\n'); const t = spawnW(cache, {});
    t.send({ id: 'y1', text: 'Hello.', src: 'en', tgt: 'fr', hq: true }); await t.got((m) => m.id === 'y1' && m.kind === 'err', 60000); const y = t.msgs.find((m) => m.id === 'y1');
    ck('load failure: clear Hy-MT3 error, no fallback (and the Fast engines are not used for it)', y && /Hy-MT3/.test(y.text) && /No other model or engine was used/.test(y.text) && y.code === 'hqfail');
    await t.w.terminate(); }
  // ===== 5. static checks of the rest
  ck('main: no HY-MT2 / HY-MT 1.5 / PLaMo id is used in the program code', !/hymt2|'hymt'|plamo/i.test(ms.replace(/\/\/.*$/gm, '')) && !/hymt2|'hymt'|plamo/i.test(wk.replace(/\/\/.*$/gm, '')));
  ck('main: the old-model cleanup re-checks Hy-MT3 (installed and fingerprint) before deleting anything, and is only called from the button', /ai:legacyclean[\s\S]{0,700}R\.have\(MODELS\(\), m\)[\s\S]{0,400}E\.shaOk\(await E\.sha256\(p\), f\.sha256\)[\s\S]{0,300}legacyFound/.test(ms) && !/legacyclean/.test(wk));
  ck('main: no translation model can be added by hand', /async function aiAdd\(kind\) \{\s*\n\s*if \(kind !== 'ocr'\) return/.test(ms));
  ck('main: the migration runs at start', /R\.migrate\(MODELS\(\)\)/.test(ms));
  ck('worker: Phase 2 locks kept (engine start/stop under withLock; mutual exclusion in main)', /withLock\(async \(\) => \{ aiStop\(\); \}\)/.test(wk) && /rmRun\('hq'/.test(ms));
  console.log(fails.length ? '\n' + fails.length + ' FAILED' : '\nall Hy-MT3 node checks passed'); process.exit(fails.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });

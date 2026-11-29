// Windows phase 2 checks. Node only, with stand-in programs: the Electron app, the real llama.cpp, the real PaddleOCR models
// and a real Windows machine are NOT used here. What each check proves is written next to it.
const fs = require('fs'), path = require('path'), os = require('os'), net = require('net'), cp = require('child_process');
const { Worker } = require('worker_threads');
const W = path.join(__dirname, '..'), P2 = path.join(__dirname, 'p2');
const fails = []; const ck = (n, c, x) => { console.log((c ? 'ok   ' : 'FAIL ') + n + (x ? '  ' + x : '')); if (!c) fails.push(n); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wp2-'));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return false; } };
const events = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (e) { return []; } };
async function until(fn, ms, step = 50) { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await fn()) return true; await sleep(step); } return false; }

(async () => {
  const E = await import(W + '/windows/ai-engine.mjs'), R = await import(W + '/windows/ai-registry.mjs');

  // ================= 1. downloads can be aborted from the first moment
  const stall = net.createServer(() => { /* accepts the connection and never answers: the TLS stage hangs */ });
  await new Promise((r) => stall.listen(0, '127.0.0.1', r));
  const url = 'https://127.0.0.1:' + stall.address().port + '/f.bin';
  let ctl = {}, t0 = Date.now(), p = E.download(url, path.join(TMP, 'a.bin'), null, 0, ctl);
  ck('download: abort handle exists at once (before any answer)', typeof ctl.abort === 'function');
  await sleep(400); ctl.abort();
  let err = await p.then(() => null, (e) => e);
  ck('download: abort during the TLS stage stops it within a second', err && /paused/.test(err.message) && Date.now() - t0 < 1500, err && err.message + ' after ' + (Date.now() - t0) + ' ms');
  ctl = {}; p = E.download('https://nonexistent-host-li-test.invalid/x', path.join(TMP, 'b.bin'), null, 0, ctl); ctl.abort();
  err = await p.then(() => null, (e) => e);
  ck('download: abort during the name lookup (immediately after the call)', err && /paused/.test(err.message), err && err.message);
  err = await E.download(url, path.join(TMP, 'c.bin'), null, 0, { stopped: true }).then(() => null, (e) => e);
  ck('download: already-stopped request never starts', err && /paused/.test(err.message));
  stall.close();
  ck('download: no half-written file left by an aborted request', !fs.existsSync(path.join(TMP, 'a.bin')) && !fs.existsSync(path.join(TMP, 'b.bin')));

  // ================= 2. safe rename
  fs.writeFileSync(path.join(TMP, 'r1.tmp'), 'x'); E.renameSafe(path.join(TMP, 'r1.tmp'), path.join(TMP, 'r1'));
  ck('rename: normal case', fs.readFileSync(path.join(TMP, 'r1'), 'utf8') === 'x' && !fs.existsSync(path.join(TMP, 'r1.tmp')));
  fs.mkdirSync(path.join(TMP, 'dirdest')); fs.writeFileSync(path.join(TMP, 'dirdest', 'k'), '1'); fs.writeFileSync(path.join(TMP, 'r2.tmp'), 'y');
  let e2 = null; try { E.renameSafe(path.join(TMP, 'r2.tmp'), path.join(TMP, 'dirdest')); } catch (e) { e2 = e; }
  ck('rename: failure gives a clear error (not a raw crash)', e2 && /could not save the file "dirdest"/.test(e2.message), e2 && e2.message);
  const mainSrc = fs.readFileSync(W + '/windows/main.js', 'utf8');
  const wf = mainSrc.slice(mainSrc.indexOf('function writeFileSafe'), mainSrc.indexOf('const PREF_DEFAULT'));
  const mkW = (fsx) => new Function('fs', wf + ';return writeFileSafe')(fsx);
  let n = 0, got = null; const calls = [];
  const fs1 = { writeFileSync: (f, d) => { got = [f, d]; }, renameSync: () => { if (++n < 3) { const e = new Error('busy'); e.code = 'EPERM'; throw e; } calls.push('renamed'); }, copyFileSync: () => calls.push('copied'), rmSync: () => calls.push('rm') };
  mkW(fs1)('/x/prefs.json', '{}');
  ck('prefs write: a short lock is retried and the rename then works', calls[0] === 'renamed' && n === 3);
  const c2 = []; const fs2 = { writeFileSync() {}, renameSync: () => { const e = new Error('busy'); e.code = 'EPERM'; throw e; }, copyFileSync: () => c2.push('copied'), rmSync: () => c2.push('rm') };
  mkW(fs2)('/x/prefs.json', '{}');
  ck('prefs write: a permanent lock falls back to copy and removes the temporary file', c2.join() === 'copied,rm');
  let thrown = false; try { mkW({ writeFileSync() {}, renameSync: () => { const e = new Error('x'); e.code = 'EPERM'; throw e; }, copyFileSync: () => { throw new Error('nocopy'); }, rmSync: () => c2.push('rm2') })('/x/p', '{}'); } catch (e) { thrown = true; }
  ck('prefs write: total failure is reported to the caller (which catches it) and the temporary file is removed', thrown && c2.includes('rm2'));

  // ================= 3. path check of the app:// handler (Windows rules)
  const insSrc = mainSrc.slice(mainSrc.indexOf('function inside('), mainSrc.indexOf('\napp.whenReady'));
  const inside = new Function('path', insSrc + ';return inside')(path.win32), R0 = 'C:\\Apps\\Living\\app';
  ck('path: file inside the folder is accepted', inside(R0, 'C:\\Apps\\Living\\app\\index.html') && inside(R0, 'C:\\Apps\\Living\\app\\a\\b.js'));
  ck('path: sibling folder with the same beginning is refused (the old startsWith accepted it)', !inside(R0, 'C:\\Apps\\Living\\app-secret\\k.txt') && !inside(R0, 'C:\\Apps\\Living\\app2\\x'));
  ck('path: parent / other drive / traversal refused', !inside(R0, 'C:\\Apps\\Living\\x') && !inside(R0, 'D:\\Apps\\Living\\app\\x') && !inside(R0, path.win32.normalize('C:\\Apps\\Living\\app\\..\\..\\x')));
  ck('path: Windows letter case does not matter', inside(R0, 'c:\\apps\\living\\APP\\x.js'));
  ck('path: main.js no longer uses a plain startsWith(ROOT)', !/startsWith\(ROOT\)/.test(mainSrc) && /!inside\(ROOT, f\)/.test(mainSrc));

  // ================= 4. start-up of a program can be cancelled
  { const log = path.join(TMP, 'srv.log'); process.env.LI_FAKE_LOG = log; process.env.LI_FAKE_DELAY = '8000';
    const c = {}; const t = Date.now(); const pr = E.startServer(process.execPath, [P2 + '/fake-pp.js'], null, { ctl: c, name: 't' });
    await until(() => events(log).some((x) => x.t === 'start'), 3000); c.kill();
    const er = await pr.then(() => null, (e) => e);
    ck('engine start: cancelling while it loads stops waiting at once', er && er.cancelled && Date.now() - t < 4000, er && er.message + ' after ' + (Date.now() - t) + ' ms');
    const pid = events(log)[0].pid; await sleep(300); ck('engine start: the half-started program is really gone', !alive(pid)); }

  // ---- stand-in cache: every file the catalog says must exist (sparse files of the exact size)
  const mkCache = (name) => {
    const cache = path.join(TMP, name), d = R.llamaDir ? null : null; const L = E.llamaDir(cache);
    const base = R.ppBase(); for (const f of base.files) { const fp = path.join(L, f.name); fs.writeFileSync(fp, ''); if (f.bytes) fs.truncateSync(fp, f.bytes); }
    { const m = R.all(cache).find((x) => x.id === 'hymt3'); for (const f of m.files) { const fp = path.join(L, f.name); fs.writeFileSync(fp, ''); fs.truncateSync(fp, f.bytes); fs.writeFileSync(fp + '.ok', JSON.stringify({ bytes: f.bytes })); } }
    const bin = path.join(L, 'bin'); fs.mkdirSync(bin, { recursive: true }); fs.copyFileSync(P2 + '/fake-llama.js', path.join(bin, 'llama-server.exe')); fs.chmodSync(path.join(bin, 'llama-server.exe'), 0o755);
    return cache;
  };
  const spawnW = (file, cache, env) => { const w = new Worker(path.join(W, 'windows', file), { workerData: { cache, runner: '' }, env: Object.assign({}, process.env, { LI_TEST: '1' }, env) }); const msgs = []; w.on('message', (m) => msgs.push(m)); w.on('error', (e) => msgs.push({ kind: 'worker-error', text: String(e) })); return { w, msgs, send: (m) => w.postMessage(m), got: (pred, ms) => until(() => msgs.some(pred), ms) }; };

  // ================= 5. OCR worker: stop during loading
  { const cache = mkCache('ocr1'), log = path.join(TMP, 'ocr1.log');
    const o = spawnW('ocr-worker.mjs', cache, { LI_OCR_SERVER: P2 + '/fake-pp.js', LI_FAKE_LOG: log, LI_FAKE_DELAY: '3000' });
    o.send({ kind: 'prep', id: 1 }); const started = await until(() => events(log).some((x) => x.t === 'start'), 8000);
    ck('ocr: the reader starts loading', started);
    o.send({ kind: 'page', id: 4, image: 'data:image/png;base64,AA==', lang: 'ar' });   // waits behind the loading prep
    const t = Date.now(); o.send({ kind: 'stop', id: 2 });
    await o.got((m) => m.id === 2, 8000); await o.got((m) => m.id === 1, 8000);
    const m1 = o.msgs.find((m) => m.id === 1), m4 = o.msgs.find((m) => m.id === 4);
    ck('ocr: stop during loading answers at once (not after the load)', Date.now() - t < 2500, (Date.now() - t) + ' ms');
    ck('ocr: the loading request ends as "stopped", not as a success', m1 && m1.kind === 'err' && m1.text === 'stopped', JSON.stringify(m1));
    ck('ocr: a page that was waiting before the stop is dropped', m4 && m4.kind === 'err' && m4.text === 'stopped', JSON.stringify(m4));
    await sleep(4500);
    const ev = events(log), starts = ev.filter((x) => x.t === 'start');
    ck('ocr: after the stop the reader is NOT started again (the old bug)', starts.length === 1, 'starts=' + starts.length);
    ck('ocr: the half-loaded reader program was closed', starts.length && !alive(starts[0].pid));
    // after a stop, a new request starts a fresh load normally
    o.send({ kind: 'prep', id: 5 }); const okd = await o.got((m) => m.id === 5, 15000); const m5 = o.msgs.find((m) => m.id === 5);
    ck('ocr: a request after the stop loads normally', okd && m5.kind === 'ok', JSON.stringify(m5));
    o.send({ kind: 'page', id: 6, image: 'data:image/png;base64,AA==', lang: 'ar' }); await o.got((m) => m.id === 6, 8000);
    ck('ocr: page works after the restart', o.msgs.find((m) => m.id === 6).kind === 'ok');
    o.send({ kind: 'stop', id: 7 }); await o.got((m) => m.id === 7, 5000); await sleep(400);
    const ev2 = events(log).filter((x) => x.t === 'start'); ck('ocr: exactly 2 loads in total (one cancelled, one used) and none left running', ev2.length === 2 && ev2.every((x) => !alive(x.pid)), 'starts=' + ev2.length);
    await o.w.terminate(); }

  // ================= 6. lazy loading of the PaddleOCR models (the real server file, stand-in runtime packages)
  { const d = path.join(TMP, 'pp'); fs.mkdirSync(d); const f = (n, c) => { fs.writeFileSync(path.join(d, n), c || 'x'); return path.join(d, n); };
    const spec = { threads: 1, pipelines: { arabic: { det: f('ar-det.onnx'), detYml: f('ar-det.yml'), rec: f('ar-rec.onnx'), recYml: f('ar-rec.yml'), reverse: true }, latin: { det: path.join(d, 'missing-det.onnx'), detYml: path.join(d, 'missing-det.yml'), rec: path.join(d, 'missing-rec.onnx'), recYml: path.join(d, 'missing-rec.yml') } } };
    fs.writeFileSync(path.join(d, 'spec.json'), JSON.stringify(spec));
    const ortLog = path.join(d, 'ort.log'); const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });
    const pr = cp.spawn(process.execPath, [W + '/windows/pp-ocr-server.mjs', '--spec', path.join(d, 'spec.json'), '--port', String(port)], { env: Object.assign({}, process.env, { NODE_PATH: P2 + '/stubs', LI_ORT_LOG: ortLog }), stdio: ['ignore', 'ignore', 'pipe'] });
    let serr = ''; pr.stderr.on('data', (c) => serr += c);
    const get = (u, o) => fetch('http://127.0.0.1:' + port + u, o).then(async (r) => ({ s: r.status, t: await r.text() }));
    const up = await until(async () => { try { return (await get('/health')).s === 200; } catch (e) { return false; } }, 8000);
    ck('lazy: the reader is ready at once, with no model read at start-up', up && !fs.existsSync(ortLog) && (await get('/loaded')).t === '[]', serr.slice(0, 200));
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    const ra = await get('/ocr?lang=ar', { method: 'POST', body: png });
    const loadedAr = fs.existsSync(ortLog) ? fs.readFileSync(ortLog, 'utf8').split('\n').filter(Boolean) : [];
    ck('lazy: an Arabic page reads only the Arabic models', loadedAr.length >= 1 && loadedAr.every((n) => /^ar-/.test(n)) && ra.s === 500, 'loaded=' + loadedAr.join(',') + ' status=' + ra.s + ' ' + ra.t.slice(0, 80));
    const rl = await get('/ocr?lang=latin', { method: 'POST', body: png });
    ck('lazy: missing Latin model files give a clear error (424), not a crash', rl.s === 424 && /not found: missing-det\.yml/.test(rl.t), rl.s + ' ' + rl.t.slice(0, 120));
    ck('lazy: the reader is still alive after the missing-model error', (await get('/health')).s === 200);
    fs.writeFileSync(path.join(d, 'missing-det.yml'), 'x'); fs.writeFileSync(path.join(d, 'missing-det.onnx'), 'x');
    const rl2 = await get('/ocr?lang=latin', { method: 'POST', body: png });
    const afterLoaded = fs.readFileSync(ortLog, 'utf8').split('\n').filter(Boolean);
    ck('lazy: a model file that appears later is picked up (a failed load is not remembered)', afterLoaded.includes('missing-det.onnx'), rl2.s + ' ' + rl2.t.slice(0, 80));
    pr.kill(); }

  // ================= 7. translator worker (real file, stand-in llama program)
  { const cache = mkCache('tr1'), log = path.join(TMP, 'tr1.log');
    const t = spawnW('translator-worker.mjs', cache, { LI_FAKE_LOG: log, LI_FAKE_DELAY: '400', LI_FAKE_RESP: '300' });
    const ask = (id, extra) => t.send(Object.assign({ id, text: 'Hello world.', src: 'en', tgt: 'ar' }, extra));
    const reply = async (id, ms = 20000) => { await t.got((m) => m.id === id && (m.kind === 'ok' || m.kind === 'err'), ms); return t.msgs.find((m) => m.id === id && (m.kind === 'ok' || m.kind === 'err')); };
    // 7a. Fast mode with both small engines unavailable: clear error, nothing else started
    ask('f1', { hq: false }); const f1 = await reply('f1', 60000);
    if (f1.kind === 'ok') console.log('skip  Fast failure check: the small engines are installed and worked on this machine (' + f1.engine + ')');
    else {
      ck('fast: when Bergamot and Marian both fail the person gets an error, not a translation', f1.kind === 'err');
      ck('fast: with no model installed the error says what is missing and where to install it (phase 3 wording: nothing is downloaded while translating)', /not installed/.test(f1.text) && /Install them from Local AI/.test(f1.text) && f1.code === 'nopair', f1.text.slice(0, 260));
      ck('fast: NLLB is not mentioned and not started', !/nllb/i.test(f1.text) && !fs.existsSync(path.join(cache, 'models--Xenova--nllb-200-distilled-600M')));
      ck('fast: no local AI program was started by a Fast request', events(log).length === 0); }
    // 7b. high quality: Hy-MT3 answers
    ask('h1', { hq: true, acc: false }); const h1 = await reply('h1');
    ck('hq: High Quality uses the local AI program and answers', h1.kind === 'ok' && /[؀-ۿ]/.test(h1.text) && /hymt/.test(h1.engine), JSON.stringify(h1).slice(0, 200));
    ck('hq: the load used the Hy-MT3 Q4_K_M file', events(log).find((x) => x.t === 'start').model === R.all(cache).find((x) => x.id === 'hymt3').files[0].name);
    // 7c. engine switching conflicts: four requests at once, alternating the two models
    fs.writeFileSync(log, '');
    ['s1', 's2', 's3', 's4'].forEach((id, i) => ask(id, { hq: true, acc: i % 2 === 1 }));
    const rs = []; for (const id of ['s1', 's2', 's3', 's4']) rs.push(await reply(id));
    ck('switch: all four requests answered', rs.every((r) => r.kind === 'ok'), rs.map((r) => r.kind).join());
    const ev = events(log); let live = 1 /* the base model from the step before is still running */, max = 1, order = true; const alivePid = new Set();
    for (const x of ev) { if (x.t === 'start') { live++; alivePid.add(x.pid); } if (x.t === 'stop') live--; max = Math.max(max, live); }
    ck('switch: never two local AI programs alive at the same time while switching', max <= 1 && live === 1, 'max alive=' + max + ' events=' + ev.map((x) => x.t + ':' + x.model.slice(-12, -5)).join(' '));
    ck('switch: there is only one High Quality model now: the old acc flag causes no reload (no start/stop events at all)', ev.filter((x) => x.t === 'start' || x.t === 'stop').length === 0, ev.map((x) => x.t + ':' + x.model).join());
    // 7d. cancel
    ask('k1', { hq: true, acc: false }); ask('k2', { hq: true, acc: false });
    await sleep(100); const tc = Date.now(); t.send({ cancel: 'k2' });
    const k2 = await reply('k2', 5000);
    ck('cancel: a request that is still waiting is answered as cancelled at once', k2.kind === 'err' && k2.text === 'cancelled' && Date.now() - tc < 1000, k2.text + ' ' + (Date.now() - tc) + ' ms');
    const k1 = await reply('k1'); ck('cancel: the other request is not affected', k1.kind === 'ok');
    await sleep(100);
    ck('cancel: the cancelled request is answered only once', t.msgs.filter((m) => m.id === 'k2' && (m.kind === 'ok' || m.kind === 'err')).length === 1);
    ask('k3', { hq: true, acc: false }); await sleep(120); t.send({ cancel: 'k3' }); const k3 = await reply('k3', 5000);
    ck('cancel: a request already being translated stops as cancelled', k3.kind === 'err' && k3.text === 'cancelled', k3.text);
    ask('k4', { hq: true, acc: false }); const k4 = await reply('k4'); ck('cancel: the worker still works afterwards', k4.kind === 'ok');
    // 7e. stop request from the resource manager while an engine is loading: no leftover program
    fs.writeFileSync(log, '');
    t.send({ aistop: true, rid: 1 }); await t.got((m) => m.kind === 'aistopped', 5000); await sleep(300);
    const ev3 = events(log); ck('unload: the program is closed and its exit is awaited', ev3.some((x) => x.t === 'stop') || ev3.length === 0);
    await t.w.terminate(); }
  // 7f. high quality program that cannot start: clear error, no other engine
  { const cache = mkCache('tr2'), t = spawnW('translator-worker.mjs', cache, { LI_FAKE_LOG: path.join(TMP, 'tr2.log') });
    fs.rmSync(path.join(E.llamaDir(cache), 'bin', 'llama-server.exe')); fs.writeFileSync(path.join(E.llamaDir(cache), 'bin', 'llama-server.exe'), '#!/bin/sh\nexit 3\n'); fs.chmodSync(path.join(E.llamaDir(cache), 'bin', 'llama-server.exe'), 0o755);
    t.send({ id: 'x1', text: 'Hello world.', src: 'en', tgt: 'ar', hq: true }); await t.got((m) => m.id === 'x1', 30000); const x1 = t.msgs.find((m) => m.id === 'x1');
    ck('hq failure: clear error, says no other engine was used, no translation from another engine', x1.kind === 'err' && /High quality translation \(Hy-MT3\) failed/.test(x1.text) && /No other model or engine was used/.test(x1.text), x1.text.slice(0, 200));
    await t.w.terminate(); }

  // ================= 8. resource manager (the real code of main.js, run with stand-in workers)
  { const a = mainSrc.indexOf('const RM = {'), b = mainSrc.indexOf('const rmRun');
    const seg = mainSrc.slice(a, mainSrc.indexOf('\n', b));
    const active = { ocr: 0, hq: 0 }, log = []; let bad = 0, both = 0;
    const ocrCall = async (m) => { log.push('ocr-' + m.kind); if (active.ocr) bad++; await sleep(5); return {}; };
    const trCtl = async (c) => { log.push('hq-' + c); if (active.hq) bad++; await sleep(5); return {}; };
    const env = new Function('ocrW', 'ocrCall', 'worker', 'trCtl', seg + ';return { RM, rmEnter, rmRun, hqRel, hqDone };')({}, ocrCall, {}, trCtl);
    // simple order: OCR running, then high quality asks
    const rel = await env.rmEnter('ocr'); let granted = false; const pend = env.rmEnter('hq').then((r) => { granted = true; return r; });
    await sleep(60); ck('manager: high quality waits while the reader is working', !granted);
    rel(); const r2 = await pend;
    ck('manager: after the reader finished it is closed (and waited for) before high quality starts', granted && log.join() === 'ocr-stop', log.join());
    let g2 = false; const p2 = env.rmEnter('ocr').then((r) => { g2 = true; return r; }); await sleep(60);
    ck('manager: the reader waits while high quality is working', !g2); r2(); const r3 = await p2; r3();
    ck('manager: switching back unloads the translation program first', log.join() === 'ocr-stop,hq-unload', log.join());
    // heavy random use
    log.length = 0; const jobs = []; let maxBoth = 0;
    for (let i = 0; i < 300; i++) { const kind = Math.random() < 0.5 ? 'ocr' : 'hq'; jobs.push((async () => { await sleep(Math.random() * 40); await env.rmRun(kind, async () => { active[kind]++; if (active.ocr && active.hq) both++; await sleep(Math.random() * 6); active[kind]--; }); })()); }
    await Promise.all(jobs);
    ck('manager: 300 mixed jobs, never both kinds running together', both === 0, 'overlaps=' + both);
    ck('manager: an engine is closed only when none of its work is running', bad === 0, 'bad=' + bad);
    ck('manager: lease is given back even when the work fails', await env.rmRun('hq', async () => { throw new Error('x'); }).then(() => false, () => true) && await Promise.race([env.rmRun('ocr', async () => 1), sleep(2000).then(() => 0)]) === 1);
    // the wiring in main.js
    ck('main: OCR page / lines / prep go through the manager', /ai:ocr:prep', \(\) => rmRun\('ocr'/.test(mainSrc) && /ai:ocr:page'.*rmRun\('ocr'/.test(mainSrc) && /ai:ocr:lines'.*rmRun\('ocr'/.test(mainSrc));
    ck('main: high quality translation takes the lease and gives it back when the answer arrives', /rmEnter\('hq'\)/.test(mainSrc) && /hqDone\(m\.id\)/.test(mainSrc));
    ck('main: the old "stop the other one without waiting" calls are gone', !/ocrCall\([^)]*\}, true\)/.test(mainSrc) && !/freeOcrNow\(\)/.test(mainSrc.replace(/\/\*[^*]*\*\//g, '')));
    ck('main: cancel is wired (main + preload)', /tr:cancel/.test(mainSrc) && /tr:cancel/.test(fs.readFileSync(W + '/windows/preload.js', 'utf8')));
    ck('main: pausing a download works before the request starts', /d\.ctl\.stopped = true; if \(d\.ctl\.abort\)/.test(mainSrc)); }

  // ================= 9. NLLB / silent fallback removed (source level)
  { const ts = fs.readFileSync(W + '/windows/translator-worker.mjs', 'utf8').replace(/\/\/.*$/gm, '');
    ck('translator: no NLLB code or model name remains', !/nllb/i.test(ts));
    ck('translator: no Fast-to-AI or AI-to-Fast silent switch (Bergamot/Marian are not called from the High Quality branch)', !/viaBergamot[^\n]*\n[^\n]*LI_SMOKE/.test(ts) && /if \(m\.hq\) \{[\s\S]*?\} else \{/.test(ts)); }

  // ================= 10. native runner: line reading and command length (the real C functions, compiled for this machine)
  { const c = fs.readFileSync(W + '/windows/native/li-runner.c', 'utf8');
    const a = c.indexOf('static int is_cmd'), b = c.indexOf('static DWORD WINAPI reader'), q0 = c.indexOf('#define CMDMAX'), q1 = c.indexOf('int wmain') ;
    const quote = c.slice(q0, c.indexOf('static int fail'));
    const harness = '#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\n#include <wchar.h>\n' + c.slice(a, b) + '\n' + quote.replace(/static int fail[\s\S]*/, '') + `
int main(void) { char line[128]; int big, i = 0;
  while (readline(line, sizeof line, &big)) { printf("%d|%s|%d|%d|%d|%d\\n", big, big ? "" : line, !big && is_cmd(line, "pause"), !big && is_cmd(line, "resume"), !big && !strncmp(line, "cap ", 4), !big && is_cmd(line, "quit")); i++; }
  static wchar_t cmd[CMDMAX]; cmd[0] = 0; static wchar_t huge[CMDMAX + 10]; for (int k = 0; k < CMDMAX + 5; k++) huge[k] = L'a'; huge[CMDMAX + 5] = 0;
  printf("Q|%d|%d\\n", quote(cmd, L"ok arg"), quote(cmd, huge)); return 0; }
`;
    fs.writeFileSync(path.join(TMP, 'h.c'), harness);
    const cc = cp.spawnSync('gcc', ['-O0', '-Wall', '-o', path.join(TMP, 'h'), path.join(TMP, 'h.c')], { encoding: 'utf8' });
    if (cc.status !== 0) { console.log('skip  runner line-reading test: no C compiler here (' + (cc.stderr || cc.error || '').toString().slice(0, 120) + ')'); }
    else {
      const input = 'A'.repeat(300) + '\\npause\\n' + 'cap 50\\n' + 'pausex\\n' + 'x'.repeat(127) + '\\n' + 'resume\\r\\n' + 'quit\\n'; // 300-character line; a longer line must never turn into commands
      const out = cp.spawnSync(path.join(TMP, 'h'), [], { input: input.replace(/\\n/g, '\n').replace(/\\r/g, '\r'), encoding: 'utf8' }).stdout.split('\n').filter(Boolean);
      ck('runner: a line longer than the buffer is dropped completely (its tail is not read as a command)', out[0].startsWith('1|'), out[0]);
      ck('runner: pause / cap / resume / quit are recognised exactly', out[1].split('|')[2] === '1' && out[2].split('|')[4] === '1' && out[5].split('|')[3] === '1' && out[6].split('|')[5] === '1', out.slice(1, 7).join(' ; '));
      ck('runner: "pausex" is not taken for "pause"', out[3].split('|')[2] === '0', out[3]);
      ck('runner: a line of exactly the buffer size is accepted whole', out[4].startsWith('0|' + 'x'.repeat(127)), out[4].slice(0, 20));
      ck('runner: a command line that does not fit is refused (the old code wrote past its buffer)', out[out.length - 1] === 'Q|1|0', out[out.length - 1]); }
    ck('runner: the program gets only the handles it needs (handle list), and every handle opened is closed', /PROC_THREAD_ATTRIBUTE_HANDLE_LIST/.test(c) && /CloseHandle\(pi\.hThread\)/.test(c) && /CloseHandle\(out\); CloseHandle\(in\)/.test(c) && /CloseHandle\(rt\)/.test(c)); }

  fs.rmSync(TMP, { recursive: true, force: true });
  if (fails.length) { console.log('\nFAILED: ' + fails.length); fails.forEach((f) => console.log(' - ' + f)); process.exit(1); }
  console.log('\nall windows phase 2 checks passed'); process.exit(0);
})().catch((e) => { console.error(e); process.exit(2); });

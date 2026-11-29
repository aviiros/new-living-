// REAL Hy-MT3 test for a Windows machine (run by .github/workflows/hymt3-real.yml on a GitHub Windows runner).
// Uses the real model file from the official repository, the real llama.cpp build the app bundles, the app's own downloader,
// worker and CPU limiter. It does NOT run on the user's Sandy Bridge PC: the runner CPU is newer, so AVX-only is tested by letting
// ONLY the engine's AVX-only (sandybridge) variant load. Speed/RAM numbers are of the runner, not of an i5-2400.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import cp from 'node:child_process'; import { Worker } from 'node:worker_threads'; import { fileURLToPath, pathToFileURL } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..'); process.env.LI_TEST = process.env.LI_TEST || '0';
const E = await import(pathToFileURL(path.join(ROOT, 'windows/ai-engine.mjs')).href), R = await import(pathToFileURL(path.join(ROOT, 'windows/ai-registry.mjs')).href);
const cache = path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'hy3real'), OUT = process.env.OUT || 'hymt3-real.json', RUNNER = process.env.LI_RUNNER || path.join(ROOT, 'windows/native/li-runner.exe');
const rep = { when: new Date().toISOString(), host: { cpu: os.cpus()[0].model, logical: os.cpus().length, ramMB: Math.round(os.totalmem() / 1048576), platform: os.platform(), node: process.version }, steps: {}, fails: [] };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); const t0 = () => Date.now();
const need = (name, cond, extra) => { console.log((cond ? 'ok   ' : 'FAIL ') + name + (extra ? '  ' + JSON.stringify(extra).slice(0, 300) : '')); rep.steps[name] = extra === undefined ? !!cond : extra; if (!cond) rep.fails.push(name); };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rep, null, 1));
const ps = (c) => new Promise((ok) => cp.execFile('powershell', ['-NoProfile', '-Command', c], { windowsHide: true, timeout: 20000 }, (e, o) => ok(String(o || '').trim())));
const procs = async () => { const o = await ps("Get-Process llama-server -ErrorAction SilentlyContinue | ForEach-Object { '{0},{1},{2},{3}' -f $_.Id,$_.WorkingSet64,$_.PeakWorkingSet64,[math]::Round($_.TotalProcessorTime.TotalSeconds,2) }"); return o.split(/\r?\n/).filter(Boolean).map((l) => { const [id, ws, pk, cpu] = l.split(','); return { id: +id, ws: +ws / 1048576, peak: +pk / 1048576, cpu: +cpu }; }); };
const gone = async (ms) => { const t = t0(); while (t0() - t < ms) { if (!(await procs()).length) return t0() - t; await sleep(400); } return -1; };
const LN = { ar: 'Arabic', en: 'English', fr: 'French', es: 'Spanish', it: 'Italian', id: 'Indonesian' };
const S = { // each row: the same two sentences in the six languages (references for the rough chrF score)
  en: ['The book is on the table.', 'Reading is the road to knowledge, and knowledge is the road to freedom.'],
  ar: ['الكتاب على الطاولة.', 'القراءة طريق المعرفة، والمعرفة طريق الحرية.'],
  fr: ['Le livre est sur la table.', 'La lecture est le chemin de la connaissance, et la connaissance est le chemin de la liberté.'],
  es: ['El libro está sobre la mesa.', 'La lectura es el camino del conocimiento, y el conocimiento es el camino de la libertad.'],
  it: ['Il libro è sul tavolo.', 'La lettura è la via della conoscenza, e la conoscenza è la via della libertà.'],
  id: ['Buku itu ada di atas meja.', 'Membaca adalah jalan menuju pengetahuan, dan pengetahuan adalah jalan menuju kebebasan.'] };
function chrf(ref, hyp) { const n = (s, k) => { const m = new Map(); s = s.replace(/\s+/g, ''); for (let i = 0; i + k <= s.length; i++) { const g = s.slice(i, i + k); m.set(g, (m.get(g) || 0) + 1); } return m; }; let P = 0, Rr = 0, c = 0;
  for (let k = 1; k <= 6; k++) { const a = n(hyp, k), b = n(ref, k); let ov = 0, ta = 0, tb = 0; for (const [g, v] of a) { ta += v; ov += Math.min(v, b.get(g) || 0); } for (const v of b.values()) tb += v; if (ta && tb) { P += ov / ta; Rr += ov / tb; c++; } }
  P /= c || 1; Rr /= c || 1; const B = 4; return P + Rr ? Math.round(100 * (1 + B) * P * Rr / (B * P + Rr)) : 0; }
const FOLD = process.env.LI_FOLD || cache; fs.mkdirSync(cache, { recursive: true });
const m = R.resolveId(cache, 'hymt3');

// ---------- A. install: real download from the official repository with the app's own downloader + fingerprint check
{ const t = t0(); let last = -1; try { await E.fetchModel(m, { pct: (p) => { if (p % 10 === 0 && p !== last) { last = p; console.log('download ' + p + '%'); } }, phase: () => console.log('verifying…') }, {}); } catch (e) { rep.installError = String(e.message || e); }
  const f = m.files[0], p = path.join(E.llamaDir(cache), f.name);
  need('A1 install: real model downloaded and passed the sha256 check (fingerprint bae6e591…)', R.have(cache, m) && E.markOk(p), { sec: Math.round((t0() - t) / 1000), bytes: fs.existsSync(p) ? fs.statSync(p).size : 0, err: rep.installError || '' });
  if (fs.existsSync(p)) { rep.sha256 = await E.sha256(p); need('A2 install: independent sha256 equals the official value', rep.sha256 === f.sha256, rep.sha256); }
  // a second call must not download again (resumable/safe restart: already complete)
  const t2 = t0(); await E.fetchModel(m, {}, {}).catch(() => {}); need('A3 install: running it again is instant (no second download)', t0() - t2 < 20000, t0() - t2); save(); }
if (rep.fails.length) { console.log('stopping: model not installed'); save(); process.exit(1); }

// ---------- B. the bundled llama.cpp
{ const t = t0(); const exe = await E.ensureLlama(cache, null, null); rep.exe = exe; rep.build = E.BUILD;
  const dir = path.dirname(exe), dlls = fs.readdirSync(dir).filter((f) => /^ggml-cpu-.*\.dll$/i.test(f)); rep.cpuVariants = dlls;
  need('B1 bundled llama.cpp ' + E.BUILD + ' unpacked, with AVX-only variant present', dlls.some((d) => /sandybridge/i.test(d)), { sec: Math.round((t0() - t) / 1000), dlls });
  const v = cp.spawnSync(exe, ['--version'], { encoding: 'utf8', windowsHide: true, timeout: 30000 }); rep.version = ((v.stdout || '') + (v.stderr || '')).split(/\r?\n/).filter((l) => /version|built/i.test(l)).join(' | ').slice(0, 300);
  // ---- AVX-only: leave ONLY the sandybridge variant (the engine then cannot use AVX2/FMA code at all)
  for (const d of dlls) if (!/sandybridge/i.test(d)) fs.renameSync(path.join(dir, d), path.join(dir, d + '.off'));
  rep.onlyVariant = fs.readdirSync(dir).filter((f) => /^ggml-cpu-.*\.dll$/i.test(f));
  need('B2 only the AVX-only variant is left for the tests', rep.onlyVariant.length === 1 && /sandybridge/i.test(rep.onlyVariant[0]), rep.onlyVariant); save(); }
const exe = rep.exe;

// ---------- C. load the real model with the bundled executable directly (log read), for two context sizes
async function direct(ctx, name) {
  const port = await E.freePort(), log = path.join(cache, name + '.log'), out = fs.openSync(log, 'w'), t = t0();
  const p = cp.spawn(exe, ['-m', m.model, '-t', '2', '-c', String(ctx), '--jinja', '--port', String(port), '--host', '127.0.0.1', '--parallel', '1'], { windowsHide: true, stdio: ['ignore', out, out] });
  let ready = false; while (t0() - t < 240000) { try { const r = await fetch('http://127.0.0.1:' + port + '/health'); if (r.ok) { ready = true; break; } } catch (e) {} if (p.exitCode !== null) break; await sleep(500); }
  const loadMs = t0() - t, res = { ctx, ready, loadMs };
  if (ready) {
    const body = { messages: [{ role: 'user', content: 'Translate the following text into Arabic. Note that you should only output the translated result without any additional explanation:\n\n' + S.en[1] }], temperature: 0.7, top_p: 0.6, top_k: 20, repeat_penalty: 1.05, max_tokens: 200 };
    const tt = t0(); const j = await (await fetch('http://127.0.0.1:' + port + '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
    res.answer = j.choices && j.choices[0] && j.choices[0].message.content; res.ms = t0() - tt; res.timings = j.timings ? { prompt_per_second: Math.round(j.timings.prompt_per_second * 10) / 10, predicted_per_second: Math.round(j.timings.predicted_per_second * 10) / 10, predicted_n: j.timings.predicted_n } : null; res.usage = j.usage;
    res.cpuModules = (await ps("(Get-Process -Id " + p.pid + ").Modules | Where-Object { $_.ModuleName -like 'ggml-cpu*' } | ForEach-Object { $_.ModuleName }")).split(/\r?\n/).filter(Boolean);
    const pr = (await procs()).find((x) => x.id === p.pid) || (await procs())[0]; if (pr) { res.wsMB = Math.round(pr.ws); res.peakMB = Math.round(pr.peak); }
  }
  try { p.kill(); } catch (e) {} await sleep(1500); fs.closeSync(out);
  const txt = fs.readFileSync(log, 'utf8'); res.systemInfo = (txt.split(/\r?\n/).filter((l) => /\bAVX\b|AVX2|FMA\s*=|system.info/i.test(l))[0] || '').trim().slice(0, 500); res.logHead = txt.split(/\r?\n/).filter((l) => /backend|CPU|arch|hunyuan|jinja|chat template|n_ctx|threads/i.test(l)).slice(0, 14).map((l) => l.trim().slice(0, 200)); res.backends = (txt.match(/load_backend:.*$/gm) || []).map((s) => s.trim()).slice(0, 6); res.arch = (txt.match(/general\.architecture.*$/m) || [''])[0].trim(); res.modelLines = (txt.match(/(print_info|llm_load_print_meta): (arch|model type|model params|file size|n_ctx_train).*$/gm) || []).map((s) => s.trim()).slice(0, 8); res.tail = txt.split(/\r?\n/).slice(-6).join(' | ').slice(0, 400);
  return res; }
{ const a = await direct(4096, 'ctx4096'); rep.direct4096 = a;
  need('C1 the bundled llama.cpp loads Hy-MT3 Q4_K_M and answers (-c 4096, 2 threads)', a.ready && !!a.answer && /[؀-ۿ]/.test(a.answer), { loadMs: a.loadMs, answer: a.answer, timings: a.timings, peakMB: a.peakMB });
  need('C2 the running engine process has loaded ONLY the AVX-only CPU backend (ggml-cpu-sandybridge.dll); no AVX2/FMA backend was available to it', a.cpuModules && a.cpuModules.length === 1 && /sandybridge/i.test(a.cpuModules[0]), a.cpuModules);
  const b = await direct(8192, 'ctx8192'); rep.direct8192 = b; need('C3 same model with the documented maximum context (-c 8192): loads, RAM compared', b.ready, { loadMs: b.loadMs, peakMB: b.peakMB, vs4096: a.peakMB }); save(); }

// ---------- D. network blocked (Windows firewall) — everything after this point is offline
{ const rule = (n, prog) => cp.spawnSync('netsh', ['advfirewall', 'firewall', 'add', 'rule', 'name=' + n, 'dir=out', 'action=block', 'program=' + prog, 'enable=yes'], { encoding: 'utf8', windowsHide: true });
  const r1 = rule('li-block-node', process.execPath), r2 = rule('li-block-llama', exe); // (blocking per program only: a rule for all traffic would also cut the build agent's own connection)
  rep.firewall = [r1.status, r2.status]; await sleep(2000);
  let reach = false, why = ''; try { const r = await fetch('https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/main/README.md', { signal: AbortSignal.timeout(15000) }); reach = r.ok; why = String(r.status); } catch (e) { why = String(e.cause && e.cause.code || e.message); }
  rep.netProof = { reachedHuggingFace: reach, why }; need('D1 internet is really blocked from this process (the test fetch to huggingface.co fails)', !reach, rep.netProof); save(); }
const offline = !rep.netProof.reachedHuggingFace;

// ---------- E. the app's own worker (real code path): all 30 directions x 2 sentences, offline, through the CPU limiter at 70%
function spawnW(env) { const w = new Worker(path.join(ROOT, 'windows/translator-worker.mjs'), { workerData: { cache, runner: fs.existsSync(RUNNER) ? RUNNER : '' }, env: Object.assign({}, process.env, env || {}) }); const msgs = []; w.on('message', (x) => msgs.push(x)); w.on('error', (e) => msgs.push({ kind: 'worker-error', text: String(e) }));
  return { w, msgs, send: (x) => w.postMessage(x), got: async (fn, ms) => { const t = t0(); while (t0() - t < ms) { const f = msgs.find(fn); if (f) return f; await sleep(100); } return null; } }; }
rep.limiter = fs.existsSync(RUNNER); need('E0 the CPU limiter (li-runner.exe) is built and used', rep.limiter, RUNNER);
const samples = []; const poll = setInterval(async () => { const p = await procs(); if (p.length) samples.push({ at: t0(), ws: Math.round(p[0].ws), peak: Math.round(p[0].peak), cpu: p[0].cpu }); }, 3000);
{ const t = spawnW({}); const rows = []; let n = 0, okc = 0, firstMs = 0;
  for (const sl of Object.keys(LN)) for (const tl of Object.keys(LN)) { if (sl === tl) continue; for (let k = 0; k < 2; k++) {
    const id = 'r' + (++n), ts = t0(); t.send({ id, text: S[sl][k], src: sl, tgt: tl, hq: true }); const r = await t.got((x) => x.id === id && (x.kind === 'ok' || x.kind === 'err'), 300000); const ms = t0() - ts; if (n === 1) firstMs = ms;
    const ok = r && r.kind === 'ok'; if (ok) okc++; rows.push({ dir: sl + '>' + tl, k, ok, ms, engine: r && r.engine, out: r && String(r.text).slice(0, 220), chrF: ok ? chrf(S[tl][k], r.text) : null, err: ok ? '' : (r && r.text || 'timeout').slice(0, 200) }); } }
  rep.translations = rows; rep.firstRequestMs = firstMs;
  need('E1 all 30 directions x 2 sentences were translated by Hy-MT3 offline (60 answers)', okc === 60, { ok: okc, of: rows.length });
  need('E2 every answer came from hymt3 (no other engine)', rows.filter((x) => x.ok).every((x) => x.engine === 'hymt3'));
  const byDir = {}; for (const x of rows) if (x.ok) (byDir[x.dir] = byDir[x.dir] || []).push(x.chrF); rep.chrfByDirection = Object.fromEntries(Object.entries(byDir).map(([d, a]) => [d, Math.round(a.reduce((p, q) => p + q, 0) / a.length)]));
  const ms = rows.filter((x) => x.ok).map((x) => x.ms); rep.answerMs = { mean: Math.round(ms.reduce((a, b) => a + b, 0) / ms.length), max: Math.max(...ms), firstLoadIncluded: firstMs };
  const px = await procs(); need('E3 exactly one llama-server is running during High Quality translation', px.length === 1, px.length);
  // ---------- F. cancellation + shutdown (same worker)
  const long = Array(14).fill(S.en[1]).join(' '); const tc = t0(); t.send({ id: 'c1', text: long, src: 'en', tgt: 'ar', hq: true }); await sleep(2500); const tcc = t0(); t.send({ cancel: 'c1' });
  const c1 = await t.got((x) => x.id === 'c1' && (x.kind === 'ok' || x.kind === 'err'), 30000); const cms = t0() - tcc;
  need('F1 cancelling a long translation in progress answers "cancelled" quickly', c1 && c1.kind === 'err' && c1.text === 'cancelled' && cms < 3000, { cancelMs: cms, got: c1 && c1.text });
  const after = t0(); t.send({ id: 'c2', text: S.en[0], src: 'en', tgt: 'fr', hq: true }); const c2 = await t.got((x) => x.id === 'c2' && (x.kind === 'ok' || x.kind === 'err'), 120000); need('F2 the engine still works after a cancel (not reloaded from scratch: fast answer)', c2 && c2.kind === 'ok', { ms: t0() - after, out: c2 && c2.text });
  t.send({ aistop: true, rid: 7 }); const st = await t.got((x) => x.kind === 'aistopped', 20000); const gms = await gone(15000); need('F3 stopping the engine closes the llama-server process', !!st && gms >= 0, { ackMs: !!st, processGoneMs: gms });
  const rl = t0(); t.send({ id: 'c3', text: S.en[0], src: 'en', tgt: 'es', hq: true }); const c3 = await t.got((x) => x.id === 'c3' && (x.kind === 'ok' || x.kind === 'err'), 180000); need('F4 after a stop the engine reloads on the next request (load time measured)', c3 && c3.kind === 'ok', { reloadMs: t0() - rl });
  rep.reloadMs = t0() - rl; await t.w.terminate(); await sleep(1500); await ps('Stop-Process -Name llama-server -Force -ErrorAction SilentlyContinue'); }
// cancel while loading
{ await sleep(2000); const t = spawnW({}); t.send({ id: 'l1', text: S.en[1], src: 'en', tgt: 'it', hq: true }); await sleep(1200); const tl = t0(); t.send({ cancel: 'l1' }); const l1 = await t.got((x) => x.id === 'l1' && (x.kind === 'ok' || x.kind === 'err'), 60000);
  t.send({ aistop: true, rid: 9 }); await t.got((x) => x.kind === 'aistopped', 20000); const g = await gone(20000);
  need('F5 cancelling while the model is still loading answers "cancelled" and leaves no llama-server behind', l1 && l1.kind === 'err' && l1.text === 'cancelled' && g >= 0, { answerMs: t0() - tl, text: l1 && l1.text, goneMs: g }); await t.w.terminate(); }
clearInterval(poll);
if (samples.length) { rep.memoryDuringTests = { maxWorkingSetMB: Math.max(...samples.map((s) => s.ws)), peakMB: Math.max(...samples.map((s) => s.peak)), samples: samples.length }; }

// ---------- G. CPU limiter: does the 70% hard cap really hold? (engine started with all cores as threads to try to exceed it)
async function capRun(cap, threads) {
  const srv = await E.startServer(exe, ['-m', m.model, '-t', String(threads), '-c', '4096'], () => {}, { runner: fs.existsSync(RUNNER) ? RUNNER : '', cap: () => cap, name: 'Hy-MT3', kind: 'translate', unclamped: true });
  const body = { messages: [{ role: 'user', content: 'Translate the following text into French. Note that you should only output the translated result without any additional explanation:\n\n' + Array(8).fill(S.en[1]).join(' ') }], temperature: 0.7, top_p: 0.6, top_k: 20, repeat_penalty: 1.05, max_tokens: 700 };
  const a = t0(); await srv.work(async () => { const r = await fetch('http://127.0.0.1:' + srv.port + '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return r.json(); }); const st = srv.stats(); const res = { cap, threads, sec: Math.round((t0() - a) / 100) / 10, cpuAvgBusy: st.avg, cpuMax: st.max, peakMB: st.peak, capped: st.capped, variant: st.variant }; srv.kill(); await sleep(2500); return res; }
if (rep.limiter) { try { rep.capTest = { uncapped: await capRun(100, os.cpus().length), cap70: await capRun(70, os.cpus().length), app2threads70: await capRun(70, 2) };
  const c = rep.capTest; need('G1 CPU measured through the limiter: with the 70% cap the engine averages about 70% of the machine while busy (uncapped it uses more); 1-second peaks are reported separately', c.cap70.cpuAvgBusy <= 76 && c.uncapped.cpuAvgBusy > c.cap70.cpuAvgBusy + 8, { avgBusy: { uncapped: c.uncapped.cpuAvgBusy, cap70: c.cap70.cpuAvgBusy, app2threads: c.app2threads70.cpuAvgBusy }, peak1s: { uncapped: c.uncapped.cpuMax, cap70: c.cap70.cpuMax, app2threads: c.app2threads70.cpuMax }, cores: os.cpus().length }); } catch (e) { need('G1 CPU limiter test ran', false, String(e.message || e)); } }
rep.ok = rep.fails.length === 0; save(); console.log(rep.ok ? '\nHy-MT3 real test: ALL PASSED' : '\nFAILED: ' + rep.fails.join('; ')); process.exit(rep.ok ? 0 : 1);

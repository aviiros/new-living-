// REAL test, Windows: Marian and Bergamot run in the helper process that li-runner limits (the shipping configuration).
// Shows (1) the helper process is the one that computes (and is capped), (2) CPU use of THAT process from outside at 70 % and 50 %,
// (3) cancelling a running translation really stops the computing, (4) the next translation starts a fresh helper.
// GitHub runner (not an i5-2400). Network is blocked by the workflow; models were installed by engines-real.mjs.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import cp from 'node:child_process'; import { Worker } from 'node:worker_threads'; import { fileURLToPath } from 'node:url';
import * as R from '../windows/ai-registry.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..'), OUT = process.env.OUT || 'fast-host-real.json';
const RUNNER = process.env.LI_RUNNER || path.join(ROOT, 'windows/native/li-runner.exe');
const base = path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'engreal'); const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); const now = () => Date.now(); const ncpu = os.cpus().length;
const rep = { when: new Date().toISOString(), cpu: os.cpus()[0].model.trim(), logical: ncpu, fails: [], runs: [] };
const need = (n, c, x) => { console.log((c ? 'ok   ' : 'FAIL ') + n + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 500) : '')); if (!c) rep.fails.push(n); rep[n] = x === undefined ? !!c : x; };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rep, null, 1));
const S = 'Reading is the road to knowledge, and knowledge is the road to freedom. A good book is a friend who never betrays.';
function spawnW(cache, runner = RUNNER) { const w = new Worker(path.join(ROOT, 'windows/translator-worker.mjs'), { workerData: { cache, runner }, env: Object.assign({}, process.env) }); const msgs = []; w.on('message', (x) => { x.__t = now(); msgs.push(x); }); w.on('error', (e) => msgs.push({ kind: 'worker-error', text: String(e && e.stack || e) }));
  const o = { w, msgs, send: (x) => w.postMessage(x), until: async (fn, ms) => { const t = now(); while (now() - t < ms) { const f = msgs.find(fn); if (f) return f; await sleep(50); } return null; } };
  o.ask = async (id, text, src, tgt) => { const t0 = now(); o.send({ id, text, src, tgt }); const r = await o.until((x) => x.id === id && (x.kind === 'ok' || x.kind === 'err'), 240000); return { r, ms: now() - t0 }; };
  o.mem = async () => { const id = 'm' + Math.random(); o.send({ memreport: true, rid: id }); return o.until((x) => x.kind === 'memreport' && x.rid === id, 30000); }; return o; }
function sampler(pid) { const ps = cp.spawn('powershell', ['-NoProfile', '-Command', `$sw=[Diagnostics.Stopwatch]::StartNew(); while($true){ try{ $p=Get-Process -Id ${pid} -ErrorAction Stop; '{0} {1}' -f $sw.Elapsed.TotalMilliseconds,$p.TotalProcessorTime.TotalMilliseconds }catch{ break }; Start-Sleep -Milliseconds 50 }`], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const pts = []; let b = ''; ps.stdout.on('data', (d) => { b += d; let i; while ((i = b.indexOf('\n')) >= 0) { const l = b.slice(0, i).trim(); b = b.slice(i + 1); const [t, c] = l.split(' ').map(Number); if (isFinite(t) && isFinite(c)) pts.push([t, c]); } }); return { pts, stop: () => { try { ps.kill(); } catch (e) {} } }; }
function stats(pts) { const f = (t) => { let lo = 0, hi = pts.length - 1; if (t <= pts[0][0]) return pts[0][1]; if (t >= pts[hi][0]) return pts[hi][1]; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m][0] <= t) lo = m; else hi = m; } const [t0, c0] = pts[lo], [t1, c1] = pts[hi]; return c0 + (c1 - c0) * (t - t0) / (t1 - t0); };
  const t0 = pts[0][0] + 3000, t1 = pts[pts.length - 1][0] - 300, res = { samples: pts.length, wholePct: Math.round((f(t1) - f(t0)) / ((t1 - t0) * ncpu) * 1000) / 10, windows: {} };
  for (const w of [0.25, 1, 5, 10]) { let mx = 0; for (let a = t0; a + w * 1000 <= t1; a += w * 250) mx = Math.max(mx, (f(a + w * 1000) - f(a)) / (w * 1000 * ncpu) * 100); res.windows[w + 's'] = Math.round(mx * 10) / 10; } return res; }

if (!fs.existsSync(RUNNER)) { need('li-runner.exe exists', false); save(); process.exit(1); }
const LONG = Array(12).fill(S).join('\n');
for (const [eng, dir, cap] of [['marian', 'marian', 70], ['marian', 'marian', 50], ['marian', 'marian', 0], ['bergamot', 'bergamot', 70]]) {
  const cache = path.join(base, dir); const r0 = R.load(cache); r0.settings = Object.assign({}, r0.settings, { cpu: cap === 50 ? 'light' : 'normal' }); R.save(cache, r0);
  const t = spawnW(cache, cap === 0 ? '' : RUNNER); // cap 0 = no limiter at all (comparison: what the same helper uses when nothing limits it)
  const first = await t.ask('w', S, 'en', 'fr'); const m = await t.mem(); const pid = m && m.hostPid;
  need(eng + ' cap ' + cap + ': translation answered through the helper process', first.r && first.r.kind === 'ok' && !!pid && pid !== process.pid && !!m.hostRunning, { pid, mainPid: process.pid, answer: first.r && String(first.r.text).slice(0, 40), cap: m && m.hostStats && m.hostStats.cap, capped: m && m.hostStats && m.hostStats.capped });
  const sp = sampler(pid); const cpu0 = process.cpuUsage(); const T0 = now(); let n = 0;
  while (now() - T0 < 30000) { const x = await t.ask('l' + n++, LONG, 'en', 'fr'); if (!(x.r && x.r.kind === 'ok')) { rep.fails.push(eng + ' translation failed during load: ' + JSON.stringify(x.r).slice(0, 200)); break; } }
  const cpu1 = process.cpuUsage(cpu0); sp.stop(); await sleep(300); const st = stats(sp.pts), mm = await t.mem();
  const run = { engine: eng, cap, requests: n, helper: st, mainProcessCpuPct: Math.round((cpu1.user + cpu1.system) / 1000 / (now() - T0) / ncpu * 1000) / 10, runnerStats: mm && mm.hostStats, helperRssMB: mm && mm.host && mm.host.rssMB }; rep.runs.push(run); console.log(JSON.stringify(run)); save();
  need(eng + ' cap ' + cap + ': the helper process is the one that computes (the app process stays below 25 % of what the helper uses)', st.wholePct > 5 && run.mainProcessCpuPct < Math.max(5, st.wholePct * 0.25), { helperPct: st.wholePct, mainPct: run.mainProcessCpuPct });
  if (cap === 0) { rep.uncappedMarianPct = st.wholePct; t.send({ hostkill: true }); await t.w.terminate(); await sleep(500); continue; }
  need(eng + ' cap ' + cap + ': helper whole-run average within the cap', st.wholePct <= cap + 3, { avg: st.wholePct, cap });
  need(eng + ' cap ' + cap + ': helper use over 5 s windows within the cap + 5', st.windows['5s'] <= cap + 5, st.windows);
  if (cap === 70) { // hard cancel: the helper is closed, computing stops, the next translation starts a fresh helper
    const ids = 'cx'; t.send({ id: ids, text: Array(40).fill(S).join('\n'), src: 'en', tgt: 'fr' }); await sleep(1200); const m1 = await t.mem(); const c0 = now(); t.send({ cancel: ids }); const cr = await t.until((x) => x.id === ids && (x.kind === 'ok' || x.kind === 'err'), 60000); const cms = now() - c0;
    await sleep(1500); const m2 = await t.mem(); const nxt = await t.ask('after', S, 'en', 'fr'); const m3 = await t.mem();
    let alive = true; try { process.kill(pid, 0); } catch (e) { alive = false; }
    const cres = { answer: cr && cr.kind + ':' + String(cr.text).slice(0, 20), cancelMs: cms, hostRunningAfterCancel: m2 && m2.hostRunning, oldHelperStillAlive: alive, nextAnswerOk: nxt.r && nxt.r.kind === 'ok', nextMs: nxt.ms, newPid: m3 && m3.hostPid }; rep[eng + 'Cancel'] = cres;
    need(eng + ': cancelling stops the running translation quickly and closes the helper (real in-flight stop)', cr && cr.kind === 'err' && cms < 3000 && !alive, cres);
    need(eng + ': after the cancel the next translation works (fresh helper)', cres.nextAnswerOk && cres.newPid && cres.newPid !== pid, cres);
  }
  t.send({ hostkill: true }); await t.w.terminate(); await sleep(500);
}
rep.ok = rep.fails.length === 0; save(); console.log(rep.ok ? 'FAST HOST REAL: ALL PASSED' : 'FAILED: ' + rep.fails.join('; ')); process.exit(rep.ok ? 0 : 1);

// What does "70 %" mean? Measures the CPU limiter (li-runner.exe, Windows Job Object hard cap) from OUTSIDE with a 100 ms sampler and
// reports the use for several window lengths. Real Windows machine (GitHub runner), a synthetic CPU burner, no model involved.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import cp from 'node:child_process'; import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..'), RUNNER = process.env.LI_RUNNER || path.join(ROOT, 'windows/native/li-runner.exe'), OUT = process.env.OUT || 'limiter-window.json';
const ncpu = os.cpus().length, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const burn = path.join(os.tmpdir(), 'li-burn.js');
fs.writeFileSync(burn, "const {Worker,isMainThread}=require('worker_threads');const n=require('os').cpus().length;if(process.env.MODE==='light'){setTimeout(()=>process.exit(0),Number(process.env.SECS||30)*1000);let x=0;setInterval(()=>{const t=Date.now();while(Date.now()-t<5){x+=Math.sqrt(x+1)}},20)}else if(isMainThread){for(let i=0;i<n;i++)new Worker(__filename);setTimeout(()=>process.exit(0),Number(process.env.SECS||30)*1000)}else{let x=0;for(;;){x+=Math.sqrt(x+1)}}");
async function run(cap, secs, extra = {}) {
  const env = Object.assign({}, process.env, { SECS: String(secs) }, extra);
  const rn = cp.spawn(RUNNER, [String(cap), process.execPath, burn], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  let pid = 0, lastLine = null; const rl = []; let buf = '';
  rn.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const j = JSON.parse(l); if (j.pid) pid = j.pid; if (j.cpu !== undefined) { rl.push(j.cpu); lastLine = j; } } catch (e) {} } });
  while (!pid) await sleep(50);
  const ps = cp.spawn('powershell', ['-NoProfile', '-Command', `$sw=[Diagnostics.Stopwatch]::StartNew(); while($true){ try{ $p=Get-Process -Id ${pid} -ErrorAction Stop; '{0} {1}' -f $sw.Elapsed.TotalMilliseconds,$p.TotalProcessorTime.TotalMilliseconds }catch{ break }; Start-Sleep -Milliseconds 80 }`], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const pts = []; let b2 = ''; ps.stdout.on('data', (d) => { b2 += d; let i; while ((i = b2.indexOf('\n')) >= 0) { const l = b2.slice(0, i).trim(); b2 = b2.slice(i + 1); const [t, c] = l.split(' ').map(Number); if (isFinite(t) && isFinite(c)) pts.push([t, c]); } });
  await new Promise((r) => rn.on('exit', r)); try { ps.kill(); } catch (e) {}
  // cpu(t) is linear between samples; take windows of w seconds, skipping the first 3 s (start-up)
  const f = (t) => { let lo = 0, hi = pts.length - 1; if (t <= pts[0][0]) return pts[0][1]; if (t >= pts[hi][0]) return pts[hi][1]; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (pts[m][0] <= t) lo = m; else hi = m; } const [t0, c0] = pts[lo], [t1, c1] = pts[hi]; return c0 + (c1 - c0) * (t - t0) / (t1 - t0); };
  const t0 = pts[0][0] + 3000, t1 = pts[pts.length - 1][0] - 500, res = { cap, secs, samples: pts.length, meanGapMs: Math.round((pts[pts.length - 1][0] - pts[0][0]) / pts.length), runnerLines: rl.length, runnerMean: Math.round(rl.slice(3).reduce((a, b) => a + b, 0) / Math.max(1, rl.length - 3)), runnerMax: Math.round(Math.max(...rl.slice(3))), runnerLast: lastLine, windows: {} };
  const whole = (f(t1) - f(t0)) / ((t1 - t0) * ncpu) * 100; res.wholeRunPct = Math.round(whole * 10) / 10;
  for (const w of [0.1, 0.25, 0.5, 1, 2, 5, 10]) { const v = []; for (let a = t0; a + w * 1000 <= t1; a += w * 1000) v.push((f(a + w * 1000) - f(a)) / (w * 1000 * ncpu) * 100); if (!v.length) continue; v.sort((x, y) => x - y);
    res.windows[w + 's'] = { n: v.length, mean: Math.round(v.reduce((a, b) => a + b, 0) / v.length * 10) / 10, p95: Math.round(v[Math.floor(v.length * 0.95)] * 10) / 10, max: Math.round(v[v.length - 1] * 10) / 10, over: Math.round(v.filter((x) => x > cap + 0.5).length / v.length * 100) + '% of windows above the cap' }; }
  return res;
}
const rep = { when: new Date().toISOString(), cpu: os.cpus()[0].model.trim(), logical: ncpu, runs: [] };
if (!fs.existsSync(RUNNER)) { rep.error = 'li-runner.exe missing'; fs.writeFileSync(OUT, JSON.stringify(rep, null, 1)); process.exit(1); }
const VAR = [['job-only (old)', { LI_GOV: '0' }], ['governor + job cap, burst 20 ms (default)', { LI_GOV: '1' }], ['governor + job cap, burst 10 ms', { LI_GOV: '1', LI_BURST_MS: '10' }], ['governor + job cap, burst 5 ms', { LI_GOV: '1', LI_BURST_MS: '5' }]];
for (const [name, env] of VAR) for (const cap of [100, 70, 50]) { const r = await run(cap, 26, env); r.variant = name; rep.runs.push(r); console.log(name, 'cap', cap, JSON.stringify(r)); fs.writeFileSync(OUT, JSON.stringify(rep, null, 1)); }
// light program (about 25 % of one core): the limiter must not slow it down
{ const r0 = await run(70, 20, { LI_GOV: '1', MODE: 'light' }); r0.variant = 'light program, governor on'; rep.runs.push(r0); const r1 = await run(70, 20, { LI_GOV: '0', MODE: 'light' }); r1.variant = 'light program, job only'; rep.runs.push(r1); }
fs.writeFileSync(OUT, JSON.stringify(rep, null, 1)); console.log('done');

// REAL memory test of the Fast-mode engines on Windows: one model resident at a time, no accumulation when pairs are switched.
// Uses the app's real translator-worker.mjs and the models that engines-real.mjs installed (RUNNER_TEMP/engreal/{marian,bergamot}). Run in its OWN process so that
// earlier tests cannot inflate the numbers. The worker is a thread of this process, so process RSS is the memory the app's translator really holds.
// GitHub runner, not the user's PC.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { Worker } from 'node:worker_threads'; import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.join(HERE, '..'), MODE = process.env.MODE === 'host' ? 'host' : 'inproc', RUNNER = process.env.LI_RUNNER || path.join(ROOT, 'windows/native/li-runner.exe'), OUT = process.env.OUT || 'memory-real-' + MODE + '.json';
const base = path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'engreal'); const sleep = (ms) => new Promise((r) => setTimeout(r, ms)); const now = () => Date.now();
const rep = { mode: MODE === 'host' ? 'helper process under li-runner (the shipping configuration): RSS = RSS of the helper process' : 'engines inside this process: RSS = RSS of the whole process', when: new Date().toISOString(), cpu: os.cpus()[0].model.trim(), totalMemMB: Math.round(os.totalmem() / 1048576), fails: [], marian: {}, bergamot: {} };
const need = (n, c, x) => { console.log((c ? 'ok   ' : 'FAIL ') + n + (x !== undefined ? '  ' + JSON.stringify(x).slice(0, 400) : '')); if (!c) rep.fails.push(n); };
const save = () => fs.writeFileSync(OUT, JSON.stringify(rep, null, 1));
let hostRss = 0, cur = null; const rss = () => MODE === 'host' ? hostRss : Math.round(process.memoryUsage().rss / 1048576);
let pollBusy = false; setInterval(async () => { if (MODE !== 'host' || !cur || pollBusy) return; pollBusy = true; try { const m = await cur.mem(); if (m && m.host && m.host.rssMB) hostRss = m.host.rssMB; else if (m && !m.hostRunning) hostRss = 0; } catch (e) {} pollBusy = false; }, 150).unref();
const S = { en: 'Reading is the road to knowledge, and knowledge is the road to freedom.', ar: 'القراءة طريق المعرفة، والمعرفة طريق الحرية.', fr: 'La lecture est le chemin de la connaissance, et la connaissance est le chemin de la liberté.', es: 'La lectura es el camino del conocimiento, y el conocimiento es el camino de la libertad.', it: 'La lettura è la via della conoscenza, e la conoscenza è la via della libertà.', id: 'Membaca adalah jalan menuju pengetahuan, dan pengetahuan adalah jalan menuju kebebasan.' };
let series = []; setInterval(() => series.push([now(), rss()]), 40).unref();
const maxIn = (a, b) => { let m = 0; for (const [t, r] of series) if (t >= a && t <= b) m = Math.max(m, r); return m; };
function spawnW(cache) { const w = new Worker(path.join(ROOT, 'windows/translator-worker.mjs'), { workerData: { cache, runner: MODE === 'host' ? RUNNER : '' }, env: Object.assign({}, process.env) }); const msgs = []; w.on('message', (x) => { x.__t = now(); msgs.push(x); }); w.on('error', (e) => msgs.push({ kind: 'worker-error', text: String(e && e.stack || e), __t: now() }));
  const o = { w, msgs, send: (x) => w.postMessage(x), until: async (fn, ms) => { const t = now(); while (now() - t < ms) { const f = msgs.find(fn); if (f) return f; await sleep(50); } return null; } };
  o.ask = async (id, text, src, tgt) => { const t0 = now(); o.send({ id, text, src, tgt }); const r = await o.until((x) => x.id === id && (x.kind === 'ok' || x.kind === 'err'), 240000); return { r, t0, t1: now() }; };
  o.mem = async () => { const id = 'm' + Math.random(); o.send({ memreport: true, rid: id }); return o.until((x) => x.kind === 'memreport' && x.rid === id, 20000); };
  o.free = async () => { const id = 'f' + Math.random(); o.send({ freemodels: true, rid: id }); return o.until((x) => x.kind === 'memfreed' && x.rid === id, 30000); };
  return o; }
const X = ['ar', 'fr', 'es', 'it', 'id'], DIRECT = X.flatMap((l) => [[l, 'en'], ['en', l]]);
const MARIAN = DIRECT.concat([['fr', 'es'], ['es', 'fr'], ['es', 'it'], ['it', 'fr'], ['it', 'es']]);

async function engineTest(name, cache, pairs, limitPeakMB) {
  const R = rep[name]; const t = spawnW(cache); cur = t; hostRss = 0; await sleep(1500); const st = {}; R.stages = st;
  const b = await t.mem(); await sleep(500); st.beforeLoading = { rssMB: rss(), appProcessMB: b && b.rssMB, note: MODE === 'host' ? 'the helper process is not started yet (0); appProcessMB is the app translator process' : '' };
  // first pair: loading and translating are told apart by the worker's own 'prep' / 'ready' events
  const [a0, b0] = pairs[0]; series = []; const { r, t0, t1 } = await t.ask('first', S[a0], a0, b0);
  const prep = t.msgs.find((x) => x.kind === 'prep'), ready = t.msgs.find((x) => x.kind === 'ready');
  const tp = prep ? prep.__t : t0, tr = ready ? ready.__t : t0;
  st.duringLoading = { rssMB: maxIn(tp, tr), note: 'highest while the model files were being read' };
  st.duringTranslation = { rssMB: maxIn(tr, t1) };
  await sleep(1500); const af = await t.mem(); st.afterTranslation = { rssMB: rss(), marianResident: af && af.marian, bergamotModels: af && af.bergamot };
  need(name + ' first translation answered offline', r && r.kind === 'ok', r && String(r.text).slice(0, 40));
  // switch through all pairs, one translation each, two passes
  const pass = []; let resident = [];
  for (let k = 0; k < 3; k++) {
    series = []; const row = [];
    for (const [a, b2] of pairs) { const x = await t.ask('s' + k + a + b2, S[a], a, b2); const m = await t.mem(); row.push({ pair: a + '>' + b2, ok: x.r && x.r.kind === 'ok', rssMB: rss(), resident: m && (m.marian || m.bergamot), ms: x.t1 - x.t0 }); if (!(x.r && x.r.kind === 'ok')) row[row.length - 1].err = String(x.r && x.r.text).slice(0, 120); }
    pass.push({ peakMB: maxIn(0, now() + 1), rows: row }); await sleep(1000); pass[k].endRssMB = rss();
  }
  st.switching = { pairs: pairs.length, pass1: { peakMB: pass[0].peakMB, endRssMB: pass[0].endRssMB, answered: pass[0].rows.filter((x) => x.ok).length }, pass2: { peakMB: pass[1].peakMB, endRssMB: pass[1].endRssMB, answered: pass[1].rows.filter((x) => x.ok).length }, pass3: { peakMB: pass[2].peakMB, endRssMB: pass[2].endRssMB, answered: pass[2].rows.filter((x) => x.ok).length }, rssAfterEachPair: pass[0].rows.map((x) => x.pair + ':' + x.rssMB), residentAfterEach: pass[0].rows.map((x) => String(x.resident)), failures: pass.flatMap((p) => p.rows.filter((x) => !x.ok)) };
  const grow = pass[2].endRssMB - pass[0].endRssMB; st.switching.growthBetweenPassesMB = grow; st.switching.growthPass2to3MB = pass[2].endRssMB - pass[1].endRssMB;
  need(name + ': all ' + pairs.length * 2 + ' translations while switching pairs answered', [0, 1, 2].every((k) => pass[k].rows.every((x) => x.ok)), st.switching.failures.slice(0, 2));
  if (name === 'marian') need('marian: never more than one model resident (reported after every pair)', pass.every((p) => p.rows.every((x) => typeof x.resident === 'string' && x.resident.split(',').length === 1)), st.switching.residentAfterEach.slice(0, 6));
  need(name + ': peak RSS during the switching stays under ' + limitPeakMB + ' MB', Math.max(pass[0].peakMB, pass[1].peakMB, pass[2].peakMB) < limitPeakMB, { peak: Math.max(pass[0].peakMB, pass[1].peakMB, pass[2].peakMB) });
  need(name + ': no accumulation (the third pass ends within 250 MB of the first)', grow < 250, { growMB: grow });
  // unload
  const f = await t.free(); await sleep(2000); const fm = await t.mem(); st.afterUnloadingEverything = { rssMB: rss(), marianResident: fm && fm.marian, bergamotModels: fm && fm.bergamot };
  // a model that fails to load leaves nothing resident and does not fall back to another engine
  if (name === 'marian') {
    const man = JSON.parse(fs.readFileSync(path.join(cache, 'marian-installed.json'), 'utf8')); const key = 'es-it', fl = Object.keys(man[key].files).find((x) => /decoder/.test(x) && /onnx$/.test(x)); const p0 = path.join(cache, fl), keep = fs.readFileSync(p0);
    await t.ask('w0', S.fr, 'fr', 'en'); fs.truncateSync(p0, 1000); const bad = await t.ask('bad', S.es, 'es', 'it'); const m1 = await t.mem(); fs.writeFileSync(p0, keep);
    st.failedLoad = { kind: bad.r && bad.r.kind, code: bad.r && bad.r.code, text: String(bad.r && bad.r.text).slice(0, 160), residentAfter: m1 && m1.marian, engineLabel: bad.r && bad.r.engine };
    need('marian: a damaged model gives an error (no other engine used) and leaves no broken model resident', bad.r && bad.r.kind === 'err' && !/bergamot|hymt3|online/i.test(String(bad.r.engine || '')) && m1 && m1.marian !== 'es-it', st.failedLoad);
    const again = await t.ask('again', S.es, 'es', 'it'); need('marian: after the file is restored the same pair loads and answers', again.r && again.r.kind === 'ok', again.r && String(again.r.text).slice(0, 40));
    // cancel in the middle of a long text, then another pair still works
    const long = Array(30).fill(S.en).join('\n'); t.send({ id: 'cx', text: long, src: 'en', tgt: 'fr' }); await sleep(600); t.send({ cancel: 'cx' }); const cr = await t.until((x) => x.id === 'cx' && (x.kind === 'ok' || x.kind === 'err'), 60000);
    const nxt = await t.ask('after-cancel', S.fr, 'fr', 'en'); const m2 = await t.mem(); st.cancel = { answer: cr && cr.kind + ':' + String(cr.text).slice(0, 20), nextPairOk: nxt.r && nxt.r.kind === 'ok', resident: m2 && m2.marian };
    need('marian: cancel stops the text and the next pair works', cr && cr.kind === 'err' && nxt.r && nxt.r.kind === 'ok', st.cancel);
  }
  await t.w.terminate(); save();
}
await engineTest('marian', path.join(base, 'marian'), MARIAN, 3500);
await engineTest('bergamot', path.join(base, 'bergamot'), DIRECT, 3500);
rep.ok = rep.fails.length === 0; save(); console.log(rep.ok ? 'MEMORY REAL: ALL PASSED' : 'FAILED: ' + rep.fails.join('; ')); process.exit(rep.ok ? 0 : 1);

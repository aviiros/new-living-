// Reads page images with the local AI model "Nuqta" (Arabic and English, Apache-2.0). Models download once, then work offline.
import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import * as E from './ai-engine.mjs';

import * as R from './ai-registry.mjs';
import { fileURLToPath } from 'node:url';
const SERVER = (process.env.LI_TEST === '1' && process.env.LI_OCR_SERVER) || fileURLToPath(new URL('./pp-ocr-server.mjs', import.meta.url)); // the override exists only for the automatic tests
const PROMPT = 'Extract all the text from this page as Markdown. Keep headings and tables.';
const post = (m) => parentPort.postMessage(m);
const why = (e) => String((e && e.message) || e || 'error').slice(0, 300);
let srv = null, starting = null, loading = false, last = null;
const cur = () => R.resolve(workerData.cache, 'ocr');
const isPP = () => cur().engine === 'ppocr';
// megabytes still to download for the active reader (the PaddleOCR files are about 50 MB in total; the person is asked only when it is large)
const needMB = () => { try { const m = cur(), d = R.llamaDir ? R.llamaDir(workerData.cache) : null; const base = m.engine === 'ppocr' ? R.ppBase() : m; let b = 0; if (base && base.files) { const dd = E.llamaDir(workerData.cache); for (const f of base.files) { if (!E.fileOk(path.join(dd, f.name), f.bytes)) b += f.bytes; } } else if (!R.have(workerData.cache, m)) b = (m.mb || 800) * 1048576; return Math.round(b / 1048576); } catch (e) { return 800; } };
const have = () => (isPP() || E.hasLlama(workerData.cache)) && R.have(workerData.cache, cur());
const keepLast = (s) => { if (s) last = Object.assign(s.stats(), { state: 'stopped', name: s.mname }); };

// Stopping while a reader is still loading must cancel the loading (download, program start) and must NOT start it again.
// epoch counts stops; startCtl is the cancel handle of the load in progress.
let epoch = 0, startCtl = null;
const cancelled = () => { const e = new Error('stopped'); e.cancelled = true; return e; };
const gone = (ctl) => { if (ctl.stopped) throw cancelled(); };
async function startPP(m, ctl) {
  const prog = (n) => post({ kind: 'prog', text: n + '%' });
  const base = Object.assign({ cache: workerData.cache }, R.ppBase());
  if (!R.have(workerData.cache, base)) await E.fetchModel(base, { pct: prog }, ctl);
  gone(ctl);
  if (!R.have(workerData.cache, m)) throw new Error('model files not found');
  if (!E.memOk(700)) throw new Error('not enough free memory right now (700 MB needed)');
  const spec = path.join(m.dir, 'ppocr-spec.json');
  fs.writeFileSync(spec, JSON.stringify(R.ppSpec(workerData.cache, m, E.threads())));
  loading = true;
  try {
    let s = null; // declared first: the exit callback can run before startServer returns (a stop during loading)
    s = await E.startServer(process.execPath, [SERVER, '--spec', spec], () => { if (srv === s) srv = null; }, { ctl, runner: workerData.runner || '', env: { ELECTRON_RUN_AS_NODE: '1' }, engine: 'PaddleOCR · ONNX Runtime', name: m.name, kind: 'ocr', cap: () => R.capOf(workerData.cache), idleMs: () => R.idleMsOf(workerData.cache), onIdle: (x) => { keepLast(x); if (srv === x) srv = null; } });
    if (ctl.stopped) { try { s.kill(); } catch (e) {} throw cancelled(); }
    s.mname = m.name; s.pp = true; srv = s; return s;
  } finally { loading = false; }
}
async function start() {
  if (srv) return srv;
  const ctl = startCtl = {};
  try { return await (isPP() ? startPP(cur(), ctl) : startBig(ctl)); }
  finally { if (startCtl === ctl) startCtl = null; }
}
async function startBig(ctl) {
  if (!E.ramOk(3.5)) throw new Error('not enough memory for the local AI model');
  const m = cur(), prog = (n) => post({ kind: 'prog', text: n + '%' });
  const exe = await E.ensureLlama(workerData.cache, prog, ctl); gone(ctl);
  if (!R.have(workerData.cache, m)) {
    if (!m.files) throw new Error('model file not found');
    await E.fetchModel(m, { pct: prog }, ctl);
  }
  gone(ctl);
  if (!E.memOk(1800)) throw new Error('not enough free memory right now (1800 MB needed)');
  const args = ['-m', m.model, '-t', String(E.threads()), '-c', '8192', '--image-max-tokens', '2048']; if (m.mm) args.push('--mmproj', m.mm);
  loading = true;
  try {
    let s = null; // declared first: the exit callback can run before startServer returns (a stop during loading)
    s = await E.startServer(exe, args, () => { if (srv === s) srv = null; }, { ctl, runner: workerData.runner || '', name: m.name, kind: 'ocr', cap: () => R.capOf(workerData.cache), idleMs: () => R.idleMsOf(workerData.cache), onIdle: (x) => { keepLast(x); if (srv === x) srv = null; } });
    if (ctl.stopped) { try { s.kill(); } catch (e) {} throw cancelled(); }
    s.mname = m.name; srv = s; return s;
  } finally { loading = false; }
}
// stop everything now: cancel a load in progress, then close the running reader
function stopAll() {
  epoch++;
  const c = startCtl; startCtl = null;
  if (c) { c.stopped = true; c.cancelled = true; try { if (c.abort) c.abort(); } catch (e) {} try { if (c.kill) c.kill(); } catch (e) {} }
  const s = srv; srv = null; if (s) { keepLast(s); s.kill(); }
  starting = null; // a request that comes after the stop starts a fresh load (it waits for the cancelled one to finish closing)
  return lastStart;
}
async function page(dataUrl, lang, rows) {
  const s = await begin();
  if (s.pp) {
    const png = Buffer.from(String(dataUrl).replace(/^data:[^,]*,/, ''), 'base64');
    const j = await s.work(async () => { const r = await fetch('http://127.0.0.1:' + s.port + '/ocr?lang=' + encodeURIComponent(lang || 'auto'), { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png }); if (!r.ok) throw new Error('reader http ' + r.status + ' ' + (await r.text()).slice(0, 120)); return r.json(); });
    s.lastInfo = { script: j.script, lines: j.lines, ms: j.ms };
    if (rows) return JSON.stringify({ w: j.w, h: j.h, rows: j.rows || [], script: j.script }); // line boxes, for the text layer of scanned PDFs
    return String(j.md || '').trim();
  }
  if (rows) return ''; // the big models give text only, no line boxes
  const body = { messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: dataUrl } }, { type: 'text', text: PROMPT }] }], temperature: 0, max_tokens: 4096 };
  const j = await s.work(async () => { const r = await fetch('http://127.0.0.1:' + s.port + '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); if (!r.ok) throw new Error('AI engine http ' + r.status); return r.json(); });
  return ((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '').trim();
}
const statsNow = () => (srv ? Object.assign(srv.stats(), { name: srv.mname }) : (loading || starting) ? { state: 'loading' } : (last || { state: 'stopped' }));
// one load at a time; a new load waits until a cancelled earlier one has finished closing
let lastStart = Promise.resolve();
function begin() {
  if (srv) return Promise.resolve(srv);
  if (!starting) { const p = lastStart.catch(() => {}).then(() => start()); starting = p; lastStart = p; const clr = () => { if (starting === p) starting = null; }; p.then(clr, clr); }
  return starting;
}
let chain = Promise.resolve();
const fail = (m, e) => post({ kind: 'err', id: m.id, text: e && e.cancelled ? 'stopped' : why(e) });
// work queued before a stop is dropped; work queued after it runs normally
const queue = (m, fn, okFn) => { const ep = epoch; chain = chain.then(() => { if (ep !== epoch) throw cancelled(); return fn(); }).then(okFn, (e) => fail(m, e)); };
parentPort.on('message', (m) => {
  if (m.kind === 'status') return post({ kind: 'status', id: m.id, needMB: needMB(), have: have(), ram: E.ramOk(isPP() ? 1.5 : 3.5), win: process.platform === 'win32' });
  if (m.kind === 'ctl') { if (m.ctl === 'pause' && srv) srv.pause(); else if (m.ctl === 'resume' && srv) srv.resume(); else if (m.ctl === 'unload') { if (srv && srv.busy) return post({ kind: 'ctl', id: m.id, busy: true }); const s = srv; srv = null; if (s) { keepLast(s); s.kill(); } } return post({ kind: 'ctl', id: m.id, stats: statsNow() }); }
  if (m.kind === 'stop') { const w = stopAll(); Promise.resolve(w).catch(() => {}).then(() => post({ kind: 'stopped', id: m.id })); return; }
  if (m.kind === 'prep') return queue(m, () => begin(), () => post({ kind: 'ok', id: m.id }));
  if (m.kind === 'page') queue(m, () => page(m.image, m.lang, !!m.rows), (t) => post({ kind: 'ok', id: m.id, text: t }));
});

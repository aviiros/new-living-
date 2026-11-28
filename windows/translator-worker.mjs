// Runs the translation models on this computer (no server). Each language pair is a small
// model (about 80 MB) that downloads on first use and is then read from disk, so it works offline.
import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import * as E from './ai-engine.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LANGS = ['ar', 'en', 'fr', 'es', 'it', 'id'];
let tf = null; const pipes = new Map();
const post = (id, kind, text, engine) => parentPort.postMessage({ id, kind, text: text == null ? '' : String(text), engine: engine || '' });
const why = (e) => String((e && e.message) || e || 'error').slice(0, 400);
// cancel support: the person (or the resource manager) can cancel one translation by its id
const cancelledIds = new Set(), live = new Map();
const cancelErr = () => { const e = new Error('cancelled'); e.cancelled = true; return e; };
const chk = (id) => { if (id && cancelledIds.has(id)) throw cancelErr(); };
process.on('unhandledRejection', (e) => { try { console.error('translator: unhandled', why(e)); } catch (x) {} });

async function lib() {
  if (!tf) { tf = await import('@huggingface/transformers'); tf.env.cacheDir = workerData.cache; tf.env.allowLocalModels = false; }
  return tf;
}
function pipe(a, b) {
  const k = a + '-' + b;
  if (!pipes.has(k)) {
    pipes.set(k, (async () => {
      const t = await lib(); post('', 'prep');
      let last = null;
      for (let n = 0; n < 3; n++) {
        try { const p = await t.pipeline('translation', 'Xenova/opus-mt-' + k, { dtype: 'q8' }); post('', 'ready'); return p; }
        catch (e) { last = e; await new Promise((r) => setTimeout(r, 1500 * (n + 1))); }
      }
      pipes.delete(k); last.load = true; throw last;
    })());
  }
  return pipes.get(k);
}
function pieces(text) {
  const sents = text.split(/(?<=[.!?؟…।])\s+/), out = []; let cur = '';
  for (const s of sents) { if (cur && (cur + ' ' + s).length > 420) { out.push(cur); cur = s; } else cur = cur ? cur + ' ' + s : s; }
  if (cur) out.push(cur);
  return out;
}
async function hop(text, a, b) {
  const p = await pipe(a, b), pre = a === 'en' && b === 'ar' ? '>>ara<< ' : '', out = [];
  for (const s of pieces(text)) {
    let t = '';
    for (const nb of [2, 1, 4]) { const r = await p(pre + s, { max_new_tokens: 400, num_beams: nb }); t = ((r && r[0] && r[0].translation_text) || '').trim(); if (t) break; }
    out.push(t || s);
  }
  return out.join(' ');
}
// ---- Bergamot (the engine behind Firefox's offline translation): small models (about 37 MB per direction), fast on a normal CPU.
// Models come from Mozilla's public model list, are saved once on this computer, and then work offline. Pairs without a direct
// model go through English. If Bergamot fails the Marian models below are tried; if both fail the person gets a clear error (no other engine is started silently).
let berg = null, bergBad = false, bergWhy = ''; const pairBad = new Map();
const MOZ = 'https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records', CDN = 'https://firefox-settings-attachments.cdn.mozilla.net/';
const verKey = (v) => { const m = /^(\d+)\.(\d+)(.*)$/.exec(String(v)); return m ? [+m[1], +m[2], m[3] ? 0 : 1] : [0, 0, 0]; };
const verCmp = (a, b) => { const x = verKey(a), y = verKey(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i] - x[i]; return 0; };
async function bergRegistry() {
  const file = path.join(workerData.cache, 'bergamot-registry.json');
  try {
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 25000);
    const r = await fetch(MOZ, { signal: ctl.signal }); clearTimeout(to);
    if (!r.ok) throw new Error('registry http ' + r.status);
    const recs = (await r.json()).data || [], by = {};
    for (const x of recs) {
      if (!LANGS.includes(x.fromLang) || !LANGS.includes(x.toLang) || !x.attachment || !['model', 'lex', 'vocab'].includes(x.fileType)) continue;
      const k = x.fromLang + x.toLang; ((by[k] = by[k] || {})[x.fileType] = by[k][x.fileType] || []).push(x);
    }
    const reg = {};
    for (const k of Object.keys(by)) {
      const g = by[k]; if (!g.model || !g.lex || !g.vocab) continue;
      const vers = [...new Set(g.model.map((x) => x.version))].filter((v) => g.lex.some((x) => x.version === v) && g.vocab.some((x) => x.version === v)).sort(verCmp);
      if (!vers.length) continue; reg[k] = {};
      for (const t of ['model', 'lex', 'vocab']) { const a = g[t].find((x) => x.version === vers[0]); reg[k][t] = { name: CDN + a.attachment.location, size: a.attachment.size, expectedSha256Hash: a.attachment.hash }; }
    }
    if (!Object.keys(reg).length) throw new Error('empty registry');
    try { fs.mkdirSync(workerData.cache, { recursive: true }); fs.writeFileSync(file, JSON.stringify(reg)); } catch (e) {}
    return reg;
  } catch (e) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (x) { throw e; }
  }
}
const ce = console.error.bind(console);
console.error = (...a) => { try { if (String(a[0]).indexOf('WASM Translation Worker error') >= 0) { bergBad = true; bergWhy = 'bergamot worker failed to start'; } } catch (e) {} ce(...a); };
function limit(p, ms, what) { let t; return Promise.race([p, new Promise((_, rj) => { t = setTimeout(() => { bergBad = true; bergWhy = what + ' timed out'; rj(new Error(what + ' timed out')); }, ms); })]).finally(() => clearTimeout(t)); }
async function bergamot() {
  if (bergBad) throw new Error(bergWhy || 'bergamot unavailable');
  if (!berg) berg = (async () => {
    try {
      post('', 'prep');
      // The package's worker file is written for CommonJS but the package is marked as a module, so Node refuses it.
      // Use a private copy where the worker folder is marked CommonJS.
      const srcDir = path.dirname(fileURLToPath(import.meta.resolve('@browsermt/bergamot-translator/translator.js')));
      const pkgDir = path.join(workerData.cache, 'bergamot-pkg2-' + (process.env.LI_BERG_V || '1'));
      if (!fs.existsSync(path.join(pkgDir, 'ok'))) {
        fs.rmSync(pkgDir, { recursive: true, force: true }); fs.mkdirSync(path.join(pkgDir, 'worker'), { recursive: true });
        fs.copyFileSync(path.join(srcDir, 'translator.js'), path.join(pkgDir, 'translator.js'));
        for (const f of fs.readdirSync(path.join(srcDir, 'worker'))) fs.copyFileSync(path.join(srcDir, 'worker', f), path.join(pkgDir, 'worker', f));
        // On Windows the package turns file:///D:/x into "/D:/x" and fails to read it; use the proper conversion.
        const wf = path.join(pkgDir, 'worker', 'translator-worker.js'); let ws = fs.readFileSync(wf, 'utf8');
        ws = ws.replace('await readFile(url.pathname)', "await readFile(require('node:url').fileURLToPath(url))"); fs.writeFileSync(wf, ws);
        fs.writeFileSync(path.join(pkgDir, 'package.json'), '{"type":"module"}');
        fs.writeFileSync(path.join(pkgDir, 'worker', 'package.json'), '{"type":"commonjs"}');
        fs.writeFileSync(path.join(pkgDir, 'ok'), '1');
      }
      const { BatchTranslator } = await import(pathToFileURL(path.join(pkgDir, 'translator.js')).href);
      const reg = await bergRegistry(), dir = path.join(workerData.cache, 'bergamot'); fs.mkdirSync(dir, { recursive: true });
      class Cached extends BatchTranslator {
        async fetch(url, checksum, extra) {
          const f = path.join(dir, crypto.createHash('sha1').update(url).digest('hex') + '.bin');
          try { const b = await fs.promises.readFile(f); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); } catch (e) { /* not saved yet */ }
          const buf = await super.fetch(url, checksum, extra);
          if (!buf || buf.byteLength < 1000) throw new Error('download failed');
          try { await fs.promises.writeFile(f + '.tmp', Buffer.from(buf)); E.renameSafe(f + '.tmp', f); } catch (e) { try { fs.rmSync(f + '.tmp', { force: true }); } catch (x) {} }
          return buf;
        }
      }
      const t = new Cached({ registryUrl: 'data:application/json,' + encodeURIComponent(JSON.stringify(reg)), pivotLanguage: 'en', workers: 2, batchSize: 8, downloadTimeout: 0, cacheSize: 0 });
      post('', 'ready'); return t;
    } catch (e) { bergBad = true; bergWhy = why(e); berg = null; throw e; }
  })();
  return berg;
}
async function viaBergamot(text, src, tgt, id) {
  const key = src + '>' + tgt, bad = pairBad.get(key); if (bad && Date.now() - bad < 120000) throw new Error('bergamot pair skipped');
  const t = await limit(bergamot(), 180000, 'bergamot load');
  try {
    const out = [];
    for (const part of text.split(/\n+/)) { if (!part.trim()) continue; chk(id); const r = await limit(t.translate({ from: src, to: tgt, text: part, html: false, qualityScores: false }), 60000, 'bergamot translate'); out.push(((r && r.target && r.target.text) || '').trim()); }
    const res = out.join('\n'); if (!res.trim()) throw new Error('empty'); return res;
  } catch (e) { pairBad.set(key, Date.now()); throw e; }
}
async function marian(text, src, tgt, id) { chk(id); return (src === 'en' || tgt === 'en') ? await hop(text, src, tgt) : await hop(await hop(text, src, 'en'), 'en', tgt); }
async function viaOnline(text, src, tgt, id) {
  const ctl = live.get(id) || new AbortController(), to = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch('https://translate.googleapis.com/translate_a/single?client=gtx&sl=' + src + '&tl=' + tgt + '&dt=t&ie=UTF-8&oe=UTF-8', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' }, body: 'q=' + encodeURIComponent(text), signal: ctl.signal });
    if (!r.ok) throw new Error('http ' + r.status);
    const j = await r.json(), out = (j[0] || []).map((x) => (x && x[0]) || '').join('').trim();
    if (!out) throw new Error('empty'); return out;
  } finally { clearTimeout(to); }
}

// ---------- Local AI translation (HY-MT 2, Tencent) for "high quality on this PC" ----------
// One small program (llama.cpp, about 25 MB) runs the model (about 1.1 GB). Both download once and then work offline.
// Every answer is checked. If the model cannot answer, the person gets a clear error: no other engine is started silently.
import * as R from './ai-registry.mjs';
const LNAME = { ar: 'Arabic', en: 'English', fr: 'French', es: 'Spanish', it: 'Italian', id: 'Indonesian' };
let ai = null, aiSrv = null, aiLoading = false, aiBad = false, aiWhy = '', aiLast = null, aiAcc = false, aiCtl = null, aiDying = Promise.resolve(), aiFam = '';
const pct = (n) => post('', 'prep', n + '%');
const runnerPath = () => workerData.runner || '';
// Starting, switching and stopping the engine happen one at a time (a switch can never overlap a start or a stop).
let lockP = Promise.resolve();
const withLock = (fn) => { const r = lockP.then(fn, fn); lockP = r.then(() => {}, () => {}); return r; };
async function aiStart(ctl) {
  // the base model (about 1.1 GB) needs a computer with about 4 GB of memory, the larger "more accurate" one about 6 GB
  const m = (aiAcc && R.resolveId(workerData.cache, R.ACC_ID)) || R.resolve(workerData.cache, 'translate');
  if (!E.ramOk(aiAcc ? 5.5 : 3.5)) throw new Error('not enough memory for the local AI model (needs about ' + (aiAcc ? 6 : 4) + ' GB)');
  await aiDying; // a previous engine that is being closed must be gone before the next one loads
  const stop = () => { if (ctl.stopped) throw cancelErr(); };
  stop(); post('', 'prep');
  if (!R.have(workerData.cache, m)) {
    if (!m.files) throw new Error('model file not found: ' + m.model);
    await E.fetchModel(m, { pct, phase: () => post('', 'prep', '...') }, ctl);
  }
  stop();
  const exe = await E.ensureLlama(workerData.cache, pct, ctl); stop();
  // do not load while the memory is short: a transient problem; the main program has already asked the reader (OCR) to step aside
  const need = Math.round((m.files ? (m.files[0].bytes || m.files[0].est) : 1100000000) / 1048576 * 1.15 + 250);
  let told = false;
  for (let i = 0; i < 90 && !E.memOk(need); i++) { stop(); if (i === 5 && !told) { told = true; post('', 'lowmem'); } await new Promise((r) => setTimeout(r, 2000)); }
  if (!E.memOk(need)) { const e = new Error('not enough free memory right now (' + need + ' MB needed)'); e.transient = true; throw e; }
  aiLoading = true;
  try {
    aiFam = /^plamo/.test(m.id || '') ? 'plamo' : '';
    let srv = null; // declared first: the exit callback can run before startServer returns
    srv = await E.startServer(exe, ['-m', m.model, '-t', String(E.threads()), '-c', aiFam ? '4096' : '2048'].concat(aiFam ? ['--jinja', '--no-prefill-assistant'] : []), () => { if (aiSrv === srv) { ai = null; aiSrv = null; } }, { ctl, runner: runnerPath(), name: m.name, kind: 'translate', cap: () => R.capOf(workerData.cache), idleMs: () => R.idleMsOf(workerData.cache), onIdle: (s) => { aiLast = Object.assign(s.stats(), { state: 'stopped', name: m.name }); if (aiSrv === s) { ai = null; aiSrv = null; } } });
    if (ctl.stopped) { try { srv.kill(); } catch (e) {} throw cancelErr(); }
    aiSrv = srv; srv.mname = m.name; post('', 'ready'); return srv;
  } finally { aiLoading = false; }
}
// Close the engine (or cancel its loading). Synchronous bookkeeping; the real closing is remembered in aiDying so the next start waits for it.
function aiStop() {
  const cur = ai, s = aiSrv, c = aiCtl; ai = null; aiSrv = null; aiCtl = null;
  if (c) { c.stopped = true; c.cancelled = true; try { if (c.abort) c.abort(); } catch (e) {} try { if (c.kill) c.kill(); } catch (e) {} }
  if (s) { aiLast = Object.assign(s.stats(), { state: 'stopped', name: s.mname }); const pr = s.proc; aiDying = Promise.all([aiDying, new Promise((ok) => { try { if (!pr || pr.exitCode !== null) return ok(); pr.once('exit', ok); setTimeout(ok, 5000); } catch (e) { ok(); } })]).then(() => {}); s.kill(); }
  else if (cur) aiDying = Promise.all([aiDying, cur.then((x) => { try { x.kill(); } catch (e) {} }, () => {})]).then(() => {});
}
function aiGet(acc) {
  acc = !!acc;
  return withLock(async () => {
    if (acc !== aiAcc) { // the person switched between the base and the larger model: unload one, load the other (never both)
      while (aiSrv && aiSrv.busy) await new Promise((r) => setTimeout(r, 300));
      aiStop(); aiAcc = acc; aiBad = false; aiWhy = '';
    }
    if (aiBad) throw new Error(aiWhy);
    if (!ai) {
      const ctl = aiCtl = {};
      const p = aiStart(ctl).catch((e) => { if (ai === p) ai = null; if (aiCtl === ctl) aiCtl = null; if (!e.transient && !e.cancelled) { aiBad = true; aiWhy = why(e); } throw e; });
      ai = p;
    }
    return ai;
  });
}
const aiStopLocked = () => withLock(async () => { aiStop(); });
function aiStats() { if (aiSrv) return Object.assign(aiSrv.stats(), { name: aiSrv.mname }); if (aiLoading || ai) return { state: 'loading' }; return aiLast || { state: 'stopped' }; }
// An answer is accepted only if it looks like a real translation of this text.
function aiOk(src, out, tgt) {
  const o = String(out || '').trim(); if (!o) return false;
  const ratio = o.length / Math.max(1, src.length); if (ratio < 0.25 || ratio > 4) return false;
  if (/[぀-ヿ㐀-鿿]/.test(o)) return false;
  if (/Translate the following|without additional explanation/i.test(o)) return false;
  const digits = (t) => (t.match(/[0-9٠-٩]+/g) || []).map((d) => d.replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 1632))).sort().join(',');
  if (digits(src) !== digits(o)) return false;
  if (tgt === 'ar' && !/[؀-ۿ]/.test(o) && /[A-Za-z]{4}/.test(src)) return false;
  return true;
}
async function viaAi(text, src, tgt, acc, id) {
  const srv = await aiGet(acc), port = srv.port;
  const out = [];
  for (const s of pieces(text)) {
    chk(id);
    let t = '';
    for (const temp of [0, 0.3]) {
      const body = aiFam === 'plamo' ? { messages: [{ role: 'user', content: s }], chat_template_kwargs: { target_lang: tgt }, temperature: temp, max_tokens: Math.min(1400, 80 + s.length * 3) } : { messages: [{ role: 'user', content: 'Translate the following segment into ' + LNAME[tgt] + ', without additional explanation.\n\n' + s }], temperature: temp, top_k: 20, top_p: 0.6, repeat_penalty: 1.05, max_tokens: Math.min(1500, s.length * 3 + 60) };
      const ac = live.get(id);
      let j; try { j = await srv.work(async () => { const r = await fetch('http://127.0.0.1:' + port + '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ac ? ac.signal : undefined }); if (!r.ok) throw new Error('AI engine http ' + r.status); return r.json(); }); }
      catch (e) { if (id && cancelledIds.has(id)) throw cancelErr(); throw e; }
      t = ((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '').trim();
      if (aiOk(s, t, tgt)) break; t = '';
    }
    if (!t) throw new Error('AI answer rejected by the safety check');
    out.push(t);
  }
  return out.join(' ');
}
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const queuedIds = new Set(), early = new Set();
const finish = (id) => { cancelledIds.delete(id); live.delete(id); };
// The internet is used only when the person turned it on (and only here). Returns true when it answered.
async function tryOnline(m) {
  const { id, text, src, tgt } = m;
  if (!LANGS.includes(src) || !LANGS.includes(tgt) || src === tgt) return false;
  live.set(id, new AbortController());
  try { const r = await viaOnline(text, src, tgt, id); if (cancelledIds.has(id)) { post(id, 'err', 'cancelled'); finish(id); return true; } post(id, 'ok', r, 'online'); finish(id); return true; }
  catch (e) { if (cancelledIds.has(id)) { post(id, 'err', 'cancelled'); finish(id); return true; } return false; /* no internet: the models on this computer answer */ }
}
async function go(m) {
  const { id, text, src, tgt } = m;
  queuedIds.delete(id); if (early.delete(id)) return finish(id); // already answered as cancelled while it was waiting
  if (!live.has(id)) live.set(id, new AbortController());
  try {
    if (!LANGS.includes(src) || !LANGS.includes(tgt)) return post(id, 'err', 'language ' + src + '>' + tgt);
    if (src === tgt) return post(id, 'ok', text);
    chk(id);
    let r = null, eng = '';
    if (m.hq) {
      // High quality: HY-MT 2 only. If it cannot answer, say why; do not start another engine.
      let last = null;
      for (let k = 0; k < 5; k++) {
        try { r = await viaAi(text, src, tgt, m.acc, id); eng = aiFam || 'hymt'; last = null; break; }
        catch (e) { last = e; if (e.cancelled || aiBad) break; if (k < 4) await sleep(3000 * (k + 1)); }
      }
      if (r == null) { if (last && last.cancelled) return post(id, 'err', 'cancelled'); return post(id, 'err', 'High quality translation failed: ' + why(last) + '. No other engine was used. You can try again or switch to Fast mode.'); }
    } else {
      // Fast: Bergamot, then Marian. If both fail the person is told exactly why (no NLLB or any other engine is started silently).
      const why1 = [];
      try { r = await viaBergamot(text, src, tgt, id); eng = 'bergamot'; } catch (e) { if (e.cancelled) return post(id, 'err', 'cancelled'); r = null; why1.push('Bergamot: ' + why(e)); }
      if (r == null || !String(r).trim()) {
        try { r = await marian(text, src, tgt, id); eng = 'marian (' + why1.join('; ') + ')'; } catch (e) { if (e.cancelled) return post(id, 'err', 'cancelled'); r = null; if (e && e.load) post('', 'nomodel', why(e)); why1.push('Marian: ' + why(e)); }
      }
      if (r == null || !String(r).trim()) return post(id, 'err', 'Fast translation ' + src + '>' + tgt + ' could not run. ' + why1.join(' | ') + '. No other engine was used. If this language pair was never used before, connect to the internet once so that its small model can be saved.');
    }
    post(id, 'ok', r, eng);
  } catch (e) { post(id, 'err', e && e.cancelled ? 'cancelled' : why(e)); }
  finally { finish(id); }
}
let chain = Promise.resolve();
const enqueue = (m) => { queuedIds.add(m.id); chain = chain.then(() => go(m)).catch((e) => { try { post(m.id, 'err', why(e)); } catch (x) {} }); };
parentPort.on('message', (m) => {
  if (m.ctl) { if (m.ctl === 'pause' && aiSrv) aiSrv.pause(); else if (m.ctl === 'resume' && aiSrv) aiSrv.resume(); else if (m.ctl === 'unload') { if (aiSrv && aiSrv.busy) return parentPort.postMessage({ kind: 'ctl', rid: m.rid, busy: true }); aiStopLocked().then(() => parentPort.postMessage({ kind: 'ctl', rid: m.rid, stats: aiStats() })); return; } parentPort.postMessage({ kind: 'ctl', rid: m.rid, stats: aiStats() }); return; }
  if (m.aistop) { aiStopLocked().then(() => { parentPort.postMessage({ kind: 'aistopped', rid: m.rid }); }); return; }
  if (m.cancel) { cancelledIds.add(m.cancel); if (queuedIds.has(m.cancel)) { early.add(m.cancel); queuedIds.delete(m.cancel); post(m.cancel, 'err', 'cancelled'); } const ac = live.get(m.cancel); if (ac) { try { ac.abort(); } catch (e) {} } return; }
  if (m.online && process.env.LI_SMOKE !== '1') { tryOnline(m).then((done) => { if (!done) enqueue(m); }, () => enqueue(m)); return; }
  enqueue(m);
});

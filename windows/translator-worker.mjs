// Runs the translation models on this computer (no server). Each language pair is a small
// model (about 80 MB) that downloads on first use and is then read from disk, so it works offline.
import { parentPort, workerData } from 'node:worker_threads';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import https from 'node:https';
import http from 'node:http';
import * as E from './ai-engine.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LANGS = ['ar', 'en', 'fr', 'es', 'it', 'id'];
let tf = null; const pipes = new Map();
const post = (id, kind, text, engine, extra) => parentPort.postMessage(Object.assign({ id, kind, text: text == null ? '' : String(text), engine: engine || '' }, extra || {}));
// an error with a machine-readable code (the window shows it in the person's own language) and details
const coded = (code, text, info) => { const e = new Error(text); e.code = code; e.info = info || {}; return e; };
const ROLE = workerData.role || 'main'; // 'main' = the translator the app talks to; 'engine' = the same file running inside the limited helper process (see fastHost)
const TEST = process.env.LI_TEST === '1'; // automatic tests only: stand-in model sources and a network guard. Never set in the real app.
if (TEST && process.env.LI_NONET === '1') { // any connection to another computer is refused and written to a log, so a test can prove none was tried
  const logNet = (w) => { try { if (process.env.LI_NET_LOG) fs.appendFileSync(process.env.LI_NET_LOG, w + '\n'); } catch (e) {} };
  const loop = (h) => !h || /^(127\.0\.0\.1|localhost|::1|\[::1\])(:|$)/.test(String(h));
  const f0 = globalThis.fetch; globalThis.fetch = (u, o) => { const h = (() => { try { return new URL(String(u && u.url || u)).host; } catch (e) { return ''; } })(); if (loop(h)) return f0(u, o); logNet('fetch ' + h); return Promise.reject(new Error('network blocked (test)')); };
  for (const m of [https, http]) for (const k of ['request', 'get']) { const o = m[k]; m[k] = function (a, b, c) { let h = ''; try { h = typeof a === 'string' ? new URL(a).host : (a && (a.host || a.hostname)) || ''; } catch (e) {} if (loop(h)) return o.apply(this, arguments); logNet(k + ' ' + h); throw new Error('network blocked (test)'); }; }
}
const why = (e) => String((e && e.message) || e || 'error').slice(0, 400);
// cancel support: the person (or the resource manager) can cancel one translation by its id
// Marian and Bergamot do their heavy computing (ONNX / WASM threads) in a SEPARATE process that starts under the CPU limiter, so the limit really covers them
// (before, they ran inside the app's own process, outside the limit). Tests use the in-process engines unless LI_FAST_PROC=1; LI_FAST_INPROC=1 forces the old way.
const FASTPROC = ROLE === 'main' && (TEST ? process.env.LI_FAST_PROC === '1' : process.env.LI_FAST_INPROC !== '1');
const cancelledIds = new Set(), live = new Map();
const cancelErr = () => { const e = new Error('cancelled'); e.cancelled = true; return e; };
const chk = (id) => { if (id && cancelledIds.has(id)) throw cancelErr(); };
process.on('unhandledRejection', (e) => { try { console.error('translator: unhandled', why(e)); } catch (x) {} });

async function lib() {
  if (!tf) {
    tf = await import(TEST && process.env.LI_TF_MODULE ? pathToFileURL(process.env.LI_TF_MODULE).href : '@huggingface/transformers');
    // The models live in <cache>/Xenova/opus-mt-xx-yy (installed once by the install flow). They are read as LOCAL models from there: transformers.js refuses
    // local_files_only:true while allowLocalModels is false (found by the real-engine test on Windows), so local models are on and localModelPath is the cache.
    // Normal translation never reaches the network: every normal load passes local_files_only (see pipe()).
    tf.env.cacheDir = workerData.cache; tf.env.allowLocalModels = true; tf.env.localModelPath = workerData.cache + path.sep;
  }
  return tf;
}
// ---- Marian (opus-mt) models that are verified to exist as Xenova/opus-mt-<from>-<to> (checked with the Hugging Face API on 2026-11-28 by scripts/pair-matrix.mjs).
// Every other direction has no Marian model; it is reached only by the deliberate route through English (both legs must exist).
const MARIAN_DIRECT = new Set(['ar>en', 'en>ar', 'fr>en', 'en>fr', 'es>en', 'en>es', 'it>en', 'en>it', 'id>en', 'en>id', 'fr>es', 'es>fr', 'es>it', 'it>fr', 'it>es']);
// the same for Bergamot, as approximate sizes in MB (the real sizes come from the model list after it was read); used only to tell the person what an install needs
const BERG_MB = { 'ar>en': 35, 'en>ar': 34, 'fr>en': 35, 'en>fr': 35, 'es>en': 35, 'en>es': 35, 'it>en': 35, 'en>it': 35, 'id>en': 21, 'en>id': 20 };
// The route of a direction: direct model, or deliberately through English (two models). null = no route with these models.
function legsFor(src, tgt, has) { if (has(src, tgt)) return [[src, tgt]]; if (src !== 'en' && tgt !== 'en' && has(src, 'en') && has('en', tgt)) return [[src, 'en'], ['en', tgt]]; return null; }
const MANIFEST = () => path.join(workerData.cache, 'marian-installed.json');
const readMan = () => { try { return JSON.parse(fs.readFileSync(MANIFEST(), 'utf8')) || {}; } catch (e) { return {}; } };
// the files the library saved for one model (found by name, so it does not depend on the library's folder layout)
function scanMarian(k) {
  const out = {}, root = workerData.cache, mark = '/opus-mt-' + k + '/';
  const walk = (d, depth) => { if (depth > 9) return; let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; } for (const e of ents) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p, depth + 1); else { const rel = '/' + path.relative(root, p).split(path.sep).join('/'); if (rel.indexOf(mark) >= 0) { try { out[rel.slice(1)] = fs.statSync(p).size; } catch (x) {} } } } };
  walk(root, 0); return out;
}
// installed = recorded at install time AND every recorded file is still there with the same size (a missing or cut-short file is reported, not loaded)
function marianState(a, b) {
  const k = a + '-' + b, rec = readMan()[k];
  if (!rec || !rec.files) return { ok: false, why: 'missing', mb: 80 };
  for (const f of Object.keys(rec.files)) { let sz = -1; try { sz = fs.statSync(path.join(workerData.cache, f)).size; } catch (e) {} if (sz !== rec.files[f]) return { ok: false, why: sz < 0 ? 'missing' : 'corrupt', file: f, mb: 80 }; }
  return { ok: true };
}
// Marian life cycle: ONE model is resident at a time (the real run on Windows showed 15 resident models using about 6.5 GB).
// Before another pair is loaded the resident one is released (dispose = the ONNX session and its buffers are freed). Pairs are used one at a time (mLock),
// so a model is never released while a translation is running with it. A failed load leaves nothing resident and is reported as an error: no other engine is tried here.
let mKey = '', mPipe = null, mLock = Promise.resolve();
async function marianRelease() {
  const p = mPipe; mPipe = null; mKey = ''; pipes.clear();
  if (p) { try { const q = await p; if (q && q.dispose) await q.dispose(); } catch (e) {} }
  if (global.gc) { try { global.gc(); } catch (e) {} }
}
function pipe(a, b) {
  const k = a + '-' + b;
  if (mKey === k && mPipe) return mPipe;
  const prev = mPipe;
  const next = (async () => {
    if (prev) await marianRelease(); // the previous pair first (freed before the new one is read)
    const st = marianState(a, b);
    if (!st.ok) throw coded(st.why === 'corrupt' ? 'corrupt' : 'missing', 'Marian model ' + a + '>' + b + (st.why === 'corrupt' ? ' is damaged or incomplete (' + st.file + ')' : ' is not installed'), { engine: 'marian', legs: [[a, b]] });
    const t = await lib(); post('', 'prep');
    try { const p = await t.pipeline('translation', 'Xenova/opus-mt-' + k, { dtype: 'q8', local_files_only: true }); post('', 'ready'); return p; } // local_files_only: this call can never use the network
    catch (e) { const m = why(e), miss = /local_files_only|not found locally/i.test(m); throw coded(miss ? 'missing' : 'corrupt', 'Marian model ' + a + '>' + b + (miss ? ' is not complete on this computer: ' : ' could not be loaded: ') + m, { engine: 'marian', legs: [[a, b]] }); }
  })();
  mKey = k; mPipe = next; pipes.set(k, next);
  next.catch(() => { if (mPipe === next) { mPipe = null; mKey = ''; pipes.clear(); } });
  return next;
}
// ---- the helper process for Marian and Bergamot (started on first use, under the CPU limiter; closed after HOST_IDLE_MS without use or when a translation is cancelled)
const HOST_IDLE_MS = Number(process.env.LI_HOST_IDLE_MS) || 600000;
let host = null, hostStarting = null;
async function getHost() {
  if (host) return host;
  if (!hostStarting) hostStarting = (async () => {
    const token = crypto.randomBytes(12).toString('hex'), dir = path.dirname(fileURLToPath(import.meta.url));
    const srv = await E.startServer(process.execPath, [path.join(dir, 'translator-proc.mjs')], () => { if (host === srv) host = null; }, {
      runner: workerData.runner || '', env: { ELECTRON_RUN_AS_NODE: '1', LI_TOKEN: token, LI_WD: JSON.stringify({ cache: workerData.cache, runner: '' }), LI_TEST: process.env.LI_TEST || '', LI_BERG_SRC: process.env.LI_BERG_SRC || '', LI_BERG_V: process.env.LI_BERG_V || '' },
      cap: () => R.capOf(workerData.cache), name: 'translate-fast', kind: 'translate', noVariant: true, engine: 'fast', idleMs: () => HOST_IDLE_MS, onIdle: () => { if (host && host.token === token) host = null; } });
    srv.token = token; host = srv; return srv;
  })().finally(() => { hostStarting = null; });
  return hostStarting;
}
export async function hostCall(pathname, body) { const h = await getHost(); const r = await fetch('http://127.0.0.1:' + h.port + pathname, { method: 'POST', headers: { 'x-token': h.token, 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }); return r.json(); }
async function remotePiece(kind, a, b, text, id) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const h = await getHost(); chk(id);
    const ac = live.get(id), stop = () => { try { h.kill(); } catch (e) {} if (host === h) host = null; }; // cancelled while the piece runs: the helper process is closed, which stops the computing at once
    if (ac) ac.signal.addEventListener('abort', stop, { once: true });
    try {
      const r = await h.work(() => fetch('http://127.0.0.1:' + h.port + '/piece', { method: 'POST', headers: { 'x-token': h.token, 'content-type': 'application/json' }, body: JSON.stringify({ kind, a, b, text }), signal: ac ? ac.signal : undefined }));
      const j = await r.json();
      if (j.ok) return j.text;
      throw j.code ? coded(j.code, j.text, j.info) : new Error(j.text || 'engine failed');
    } catch (e) {
      if (id && cancelledIds.has(id)) throw cancelErr();
      if (e && e.code && !/^ECONN|^UND_ERR/.test(String(e.code))) throw e;
      if (attempt === 0 && !(e && e.code === 'ETIMEDOUT')) { if (host === h) host = null; try { h.kill(); } catch (x) {} continue; } // the helper process stopped by itself: start it again once
      throw e;
    } finally { if (ac) ac.signal.removeEventListener('abort', stop); }
  }
}
// Installing one Marian model (only from the install request, never from translating): the one place where the library may use the network.
async function installMarian(a, b, onP) {
  const k = a + '-' + b, t = await lib();
  const p = await t.pipeline('translation', 'Xenova/opus-mt-' + k, { dtype: 'q8', local_files_only: false, progress_callback: (x) => { try { if (x && x.status === 'progress' && onP) onP(Math.round(x.progress || 0)); } catch (e) {} } });
  try { if (p && p.dispose) await p.dispose(); } catch (e) {}
  const files = scanMarian(k), names = Object.keys(files);
  if (names.length < 3 || !names.some((n) => /\.onnx$/.test(n) && files[n] > 1000000)) throw coded('corrupt', 'The downloaded Marian model ' + a + '>' + b + ' looks incomplete (' + names.length + ' files)', { engine: 'marian' });
  const man = readMan(); man[k] = { at: Date.now(), files }; const f = MANIFEST(), tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(man)); E.renameSafe(tmp, f);
}
function pieces(text) {
  const sents = text.split(/(?<=[.!?؟…।])\s+/), out = []; let cur = '';
  for (const s of sents) { if (cur && (cur + ' ' + s).length > 420) { out.push(cur); cur = s; } else cur = cur ? cur + ' ' + s : s; }
  if (cur) out.push(cur);
  return out;
}
function hop(text, a, b, id) { return hopRun(text, a, b, id); }
// one piece through the Marian model of this pair (one at a time: a model is never released while a piece is running with it)
async function marianPieceLocal(a, b, s) {
  const p = await pipe(a, b), pre = a === 'en' && b === 'ar' ? '>>ara<< ' : ''; let t = '';
  for (const nb of [2, 1, 4]) { const r = await p(pre + s, { max_new_tokens: 400, num_beams: nb }); t = ((r && r[0] && r[0].translation_text) || '').trim(); if (t) break; }
  return t;
}
function marianPieceLocked(a, b, s) { const run = mLock.then(() => marianPieceLocal(a, b, s)); mLock = run.catch(() => {}); return run; }
async function hopRun(text, a, b, id) {
  chk(id); const out = [];
  for (const s of pieces(text)) {
    chk(id); // cancel is honoured between pieces; a piece that is running in the helper process is stopped by closing that process (see remotePiece)
    const t = FASTPROC ? await remotePiece('marian', a, b, s, id) : await marianPieceLocked(a, b, s);
    out.push(t || s);
  }
  return out.join(' ');
}
// ---- Bergamot (the engine behind Firefox's offline translation): small models (about 20-35 MB per direction), fast on a normal CPU.
// OFFLINE FIRST. The list of models (the registry) and the model files are saved on this computer by the install request only
// (installBerg below). Normal translation and start-up read them from disk and never contact Mozilla: a missing file is reported, not downloaded.
let berg = null, bergBad = false, bergWhy = '';
const MOZ = (TEST && process.env.LI_MOZ_URL) || 'https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records?_limit=5000', CDN = 'https://firefox-settings-attachments.cdn.mozilla.net/';
const verKey = (v) => { const m = /^(\d+)\.(\d+)(.*)$/.exec(String(v)); return m ? [+m[1], +m[2], m[3] ? 0 : 1] : [0, 0, 0]; };
const verCmp = (a, b) => { const x = verKey(a), y = verKey(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return y[i] - x[i]; return 0; };
const REGFILE = () => path.join(workerData.cache, 'bergamot-registry.json');
const validReg = (r) => r && typeof r === 'object' && Object.keys(r).length > 0 && Object.keys(r).every((k) => ['model', 'lex', 'vocab'].every((t) => r[k] && r[k][t] && r[k][t].name && r[k][t].size > 0));
// the saved model list (no network): null when it was never saved or is damaged
function readReg() { try { const j = JSON.parse(fs.readFileSync(REGFILE(), 'utf8')), r = j && j.reg ? j.reg : j; return validReg(r) ? r : null; } catch (e) { return null; } }
// Reads Mozilla's list and saves it. Used only by the install request ("update the list").
async function fetchRegistry(signal) {
  let recs;
  try {
    const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 25000); if (signal) signal.addEventListener('abort', () => ctl.abort());
    try { const r = await fetch(MOZ, { signal: ctl.signal }); if (!r.ok) throw new Error('registry http ' + r.status); recs = (await r.json()).data || []; } finally { clearTimeout(to); }
  } catch (e) { throw coded('noreg', 'The model list could not be read (is there an internet connection?): ' + why(e), {}); }
  const by = {};
  for (const x of recs) {
    if (!LANGS.includes(x.fromLang) || !LANGS.includes(x.toLang) || !x.attachment || !['model', 'lex', 'vocab'].includes(x.fileType)) continue;
    const k = x.fromLang + x.toLang; ((by[k] = by[k] || {})[x.fileType] = by[k][x.fileType] || []).push(x);
  }
  const reg = {};
  for (const k of Object.keys(by)) {
    const g = by[k]; if (!g.model || !g.lex || !g.vocab) continue;
    const vers = [...new Set(g.model.map((x) => x.version))].filter((v) => g.lex.some((x) => x.version === v) && g.vocab.some((x) => x.version === v)).sort(verCmp);
    if (!vers.length) continue; reg[k] = {};
    for (const t of ['model', 'lex', 'vocab']) { const a = g[t].find((x) => x.version === vers[0]); reg[k][t] = { name: /^https?:/.test(a.attachment.location) ? a.attachment.location : CDN + a.attachment.location, size: a.attachment.size, expectedSha256Hash: a.attachment.hash }; }
  }
  if (!validReg(reg)) throw coded('noreg', 'The model list from Mozilla had no usable models', {});
  fs.mkdirSync(workerData.cache, { recursive: true }); const f = REGFILE(), tmp = f + '.tmp'; fs.writeFileSync(tmp, JSON.stringify({ v: 2, fetchedAt: Date.now(), reg })); E.renameSafe(tmp, f);
  return reg;
}
const bergDir = () => { const d = path.join(workerData.cache, 'bergamot'); fs.mkdirSync(d, { recursive: true }); return d; };
const bergFile = (url) => path.join(bergDir(), crypto.createHash('sha1').update(url).digest('hex') + '.bin');
const bergHas = (reg) => (a, b) => !!reg[a + b];
// what a route needs from this computer: the files that are not there (size checked here; the fingerprint is checked when the model is loaded)
function bergState(legs, reg) {
  const missing = []; let mb = 0;
  for (const [a, b] of legs) for (const t of ['model', 'lex', 'vocab']) { const e = reg[a + b][t]; let sz = -1; try { sz = fs.statSync(bergFile(e.name)).size; } catch (x) {} if (sz !== e.size) { missing.push({ leg: a + '>' + b, file: t, why: sz < 0 ? 'missing' : 'corrupt' }); mb += e.size / 1048576; } }
  return missing.length ? { ok: false, why: missing.some((m) => m.why === 'corrupt') ? 'corrupt' : 'missing', missing, mb: Math.ceil(mb) } : { ok: true };
}
const ce = console.error.bind(console);
console.error = (...a) => { try { if (String(a[0]).indexOf('WASM Translation Worker error') >= 0) { bergBad = true; bergWhy = 'bergamot worker failed to start'; } } catch (e) {} ce(...a); };
function limit(p, ms, what) { let t; return Promise.race([p, new Promise((_, rj) => { t = setTimeout(() => { bergBad = true; bergWhy = what + ' timed out'; rj(new Error(what + ' timed out')); }, ms); })]).finally(() => clearTimeout(t)); }
// The package never unloads a model, and the real run on Windows showed the WASM engine aborting ("Aborted()") after about four different models were loaded in one worker.
// So at most BERG_KEEP different models stay loaded; before a new one would exceed that, the idle engine is closed and started again (the model files are on disk, reloading takes about a second).
const BERG_KEEP = 3; let bergLoaded = new Set(), bergBusy = 0;
async function bergRecycle(key) {
  if (bergLoaded.has(key) || bergLoaded.size < BERG_KEEP) return;
  while (bergBusy > 0) await new Promise((r) => setTimeout(r, 50));
  const old = berg; berg = null; bergLoaded = new Set();
  try { const t = await old; await t.delete(); } catch (e) {}
}
async function bergRelease() { const old = berg; berg = null; bergLoaded = new Set(); try { const t = await old; if (t && t.delete) await t.delete(); } catch (e) {} }
async function bergamot() {
  if (bergBad) throw new Error(bergWhy || 'bergamot unavailable');
  if (!berg) berg = (async () => {
    try {
      post('', 'prep');
      // The package's worker file is written for CommonJS but the package is marked as a module, so Node refuses it.
      // Use a private copy where the worker folder is marked CommonJS.
      const srcDir = TEST && process.env.LI_BERG_SRC ? process.env.LI_BERG_SRC : path.dirname(fileURLToPath(import.meta.resolve('@browsermt/bergamot-translator/translator.js')));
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
      const { BatchTranslator, TranslatorBacking } = await import(pathToFileURL(path.join(pkgDir, 'translator.js')).href);
      // the saved list only: no request to Mozilla here (this is what makes start-up and offline translation instant)
      const reg = readReg(); if (!reg) throw coded('noreg', 'The list of translation models is not saved on this computer yet', {});
      // fetch() belongs to TranslatorBacking in the package (the real-engine test on Windows showed that overriding it on BatchTranslator was never used and the package went to Mozilla's server)
      class Cached extends TranslatorBacking {
        // Models are read from disk only. A missing file is an error that names it; a damaged one is deleted and reported. Nothing is downloaded here.
        async fetch(url, checksum, extra) {
          const f = bergFile(url); let b;
          try { b = await fs.promises.readFile(f); } catch (e) { throw coded('missing', 'A translation model file is not installed (' + path.basename(String(url)).slice(0, 60) + ')', { engine: 'bergamot' }); }
          if (b.length < 1000 || (checksum && crypto.createHash('sha256').update(b).digest('hex') !== String(checksum).toLowerCase())) { try { fs.rmSync(f, { force: true }); } catch (e) {} throw coded('corrupt', 'A translation model file was damaged and was removed (' + path.basename(String(url)).slice(0, 60) + '); install the language pair again', { engine: 'bergamot' }); }
          return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
        }
      }
      const opts = { registryUrl: 'data:application/json,' + encodeURIComponent(JSON.stringify(reg)), pivotLanguage: 'en', workers: 1, batchSize: 8, downloadTimeout: 0, cacheSize: 0 };
      const t = new BatchTranslator(opts, new Cached(opts));
      bergLoaded = new Set(); bergBusy = 0;
      post('', 'ready'); return t;
    } catch (e) { if (!(e && e.code)) { bergBad = true; bergWhy = why(e); } berg = null; throw e; }
  })();
  return berg;
}
// legs: [[from,to]] (direct) or [[from,'en'],['en',to]] (the deliberate route through English); each leg is translated with its own model
async function bergPieceLocal(a, b, part) {
  await bergRecycle(a + '>' + b);
  const t = await limit(bergamot(), 180000, 'bergamot load'); bergLoaded.add(a + '>' + b); bergBusy++;
  try { const r = await limit(t.translate({ from: a, to: b, text: part, html: false, qualityScores: false }), 60000, 'bergamot translate'); return ((r && r.target && r.target.text) || '').trim(); }
  finally { bergBusy--; }
}
async function viaBergamot(text, legs, id) {
  let cur = text;
  for (const [a, b] of legs) {
    const out = [];
    for (const part of cur.split(/\n+/)) { if (!part.trim()) continue; chk(id); out.push(FASTPROC ? await remotePiece('bergamot', a, b, part, id) : await bergPieceLocal(a, b, part)); }
    cur = out.join('\n'); if (!cur.trim()) throw new Error('empty result from the Bergamot model ' + a + '>' + b);
  }
  return cur;
}
// Install (the only place that downloads): the model list (if needed) and the files of one direction. Safe to repeat: finished files are kept.
async function installBerg(a, b, ctl, onP, refresh) {
  let reg = refresh ? await fetchRegistry().catch(() => readReg()) : readReg(); // updating the list is welcome but not required: a saved list is enough
  if (!reg) reg = await fetchRegistry();
  let legs = legsFor(a, b, bergHas(reg)); if (!legs) throw coded('nopair', 'Bergamot has no model for ' + a + '>' + b, { engine: 'bergamot', src: a, tgt: b });
  const todo = []; for (const [x, y] of legs) for (const t of ['model', 'lex', 'vocab']) todo.push([x, y, reg[x + y][t]]);
  const total = todo.reduce((n, d) => n + d[2].size, 0); let done = 0;
  for (const [x, y, e] of todo) {
    if (ctl.stopped) throw cancelErr();
    const dest = bergFile(e.name); let ok = false; try { ok = fs.statSync(dest).size === e.size; } catch (z) {}
    if (!ok) {
      await E.download(e.name, dest, (p) => { if (onP) onP(Math.round((done + e.size * p / 100) * 100 / total)); }, 0, ctl);
      if (e.expectedSha256Hash && (await E.sha256(dest)).toLowerCase() !== String(e.expectedSha256Hash).toLowerCase()) { try { fs.rmSync(dest, { force: true }); } catch (z) {} throw coded('corrupt', 'The downloaded file for ' + x + '>' + y + ' did not pass the check and was removed; try again', { engine: 'bergamot' }); }
    }
    done += e.size; if (onP) onP(Math.round(done * 100 / total));
  }
}
async function marian(text, legs, id) { let cur = text; for (const [a, b] of legs) cur = await hop(cur, a, b, id); return cur; }
async function viaOnline(text, src, tgt, id) {
  const ctl = live.get(id) || new AbortController(), to = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch('https://translate.googleapis.com/translate_a/single?client=gtx&sl=' + src + '&tl=' + tgt + '&dt=t&ie=UTF-8&oe=UTF-8', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' }, body: 'q=' + encodeURIComponent(text), signal: ctl.signal });
    if (!r.ok) throw new Error('http ' + r.status);
    const j = await r.json(), out = (j[0] || []).map((x) => (x && x[0]) || '').join('').trim();
    if (!out) throw new Error('empty'); return out;
  } finally { clearTimeout(to); }
}

// ---------- Local AI translation (Hy-MT3 1.8B Q4_K_M, Tencent) for "high quality on this PC" ----------
// One small program (llama.cpp, about 25 MB) runs the model (about 1.35 GB). Both download once and then work offline.
// Every answer is checked. If the model cannot answer, the person gets a clear error: no other engine is started silently.
import * as R from './ai-registry.mjs';
// Hy-MT3 asks for full language names (not codes) in its instruction
const LNAME = { ar: 'Arabic', en: 'English', fr: 'French', es: 'Spanish', it: 'Italian', id: 'Indonesian' };
// The documented instruction of the model card (English form). The model has no default system prompt, so none is sent.
export const hyPrompt = (tgt, s) => 'Translate the following text into ' + LNAME[tgt] + '. Note that you should only output the translated result without any additional explanation:\n\n' + s;
// Sampling documented for the 1.8B model: temperature 0.7, top_p 0.6, top_k 20, repetition penalty 1.05, max_tokens 4096
export const HY_SAMPLING = { temperature: 0.7, top_p: 0.6, top_k: 20, repeat_penalty: 1.05 };
const HY_CTX = Number(process.env.LI_HY_CTX) || 4096; // the model card allows 8192; 4096 is enough for the text pieces sent (see pieces) and keeps memory lower on an 8 GB PC
let ai = null, aiSrv = null, aiLoading = false, aiBad = false, aiWhy = '', aiLast = null, aiCtl = null, aiDying = Promise.resolve();
const pct = (n) => post('', 'prep', n + '%');
const runnerPath = () => workerData.runner || '';
// Starting, switching and stopping the engine happen one at a time (a switch can never overlap a start or a stop).
let lockP = Promise.resolve();
const withLock = (fn) => { const r = lockP.then(fn, fn); lockP = r.then(() => {}, () => {}); return r; };
async function aiStart(ctl) {
  // Hy-MT3 (about 1.35 GB) needs a computer with about 4 GB of memory
  const m = R.resolve(workerData.cache, 'translate');
  if (!E.ramOk(3.5)) throw new Error('not enough memory for the Hy-MT3 model (needs about 4 GB)');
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
    let srv = null; // declared first: the exit callback can run before startServer returns
    srv = await E.startServer(exe, ['-m', m.model, '-t', String(E.threads()), '-c', String(HY_CTX), '--jinja'], () => { if (aiSrv === srv) { ai = null; aiSrv = null; } }, { ctl, runner: runnerPath(), name: m.name, kind: 'translate', cap: () => R.capOf(workerData.cache), idleMs: () => R.idleMsOf(workerData.cache), onIdle: (s) => { aiLast = Object.assign(s.stats(), { state: 'stopped', name: m.name }); if (aiSrv === s) { ai = null; aiSrv = null; } } });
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
function aiGet() {
  return withLock(async () => {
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
async function viaAi(text, src, tgt, id) {
  const srv = await aiGet(), port = srv.port;
  const out = [];
  for (const s of pieces(text)) {
    chk(id);
    let t = '';
    for (const temp of [HY_SAMPLING.temperature, 0.3]) {
      const body = Object.assign({ messages: [{ role: 'user', content: hyPrompt(tgt, s) }] }, HY_SAMPLING, { temperature: temp, max_tokens: Math.min(4096, s.length * 3 + 80) });
      const ac = live.get(id);
      let j; try { j = await srv.work(async () => { const r = await fetch('http://127.0.0.1:' + port + '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ac ? ac.signal : undefined }); if (!r.ok) throw new Error('AI engine http ' + r.status); return r.json(); }); }
      catch (e) { if (id && cancelledIds.has(id)) throw cancelErr(); throw e; }
      t = ((j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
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
// What can run for a direction right now, and what is missing. Pure disk checks (no network, no model loading).
function fastPlan(src, tgt) {
  const reg = readReg(), opts = [];
  const bl = reg ? legsFor(src, tgt, bergHas(reg)) : null; if (bl) opts.push({ engine: 'bergamot', legs: bl, st: bergState(bl, reg) });
  const ml = legsFor(src, tgt, (a, b) => MARIAN_DIRECT.has(a + '>' + b)); if (ml) opts.push({ engine: 'marian', legs: ml, st: ml.reduce((acc, [a, b]) => { const x = marianState(a, b); return acc.ok ? (x.ok ? acc : Object.assign({ missing: [{ leg: a + '>' + b }] }, x)) : acc; }, { ok: true }) });
  const ready = opts.filter((o) => o.st.ok); if (ready.length) return { ready, opts };
  // nothing can run: say exactly what is wrong. Damaged files first (something is installed but unusable), then the Bergamot route (the preferred engine).
  const dmg = opts.find((o) => o.st.why === 'corrupt'), pref = dmg || opts.find((o) => o.engine === 'bergamot');
  if (!pref) { // no saved list covers this direction: the person must install it (the list is read then)
    const legs = legsFor(src, tgt, (a, b) => BERG_MB[a + '>' + b] != null) || [[src, tgt]], mb = legs.reduce((n, [a, b]) => n + (BERG_MB[a + '>' + b] || 35), 0);
    return { ready: [], opts, code: 'nopair', info: { src, tgt, engine: 'bergamot', legs, mb, list: !reg }, text: 'Offline translation ' + src + '>' + tgt + ' is not available: the translation models for this direction are not installed (about ' + mb + ' MB' + (reg ? '' : ', and the model list is not saved yet') + '). Install them from Local AI > Translation language packs while online.' };
  }
  const bad = pref.st.why === 'corrupt';
  return { ready: [], opts, code: bad ? 'corrupt' : 'nopair', info: { src, tgt, engine: pref.engine, legs: pref.legs, mb: pref.st.mb || 35, missing: pref.st.missing || [] }, text: (bad ? 'A model file for ' : 'The model for ') + src + '>' + tgt + ' (' + pref.engine + (pref.legs.length > 1 ? ', through English' : '') + ') is ' + (bad ? 'damaged or incomplete' : 'not installed') + (pref.st.missing ? ': ' + pref.st.missing.map((m) => m.leg + (m.file ? ' ' + m.file : '')).join(', ') : '') + '. ' + (bad ? 'Reinstall' : 'Install') + ' it from Local AI > Translation language packs while online.' };
}
// The language-pair table shown to the person and used by the tests: for every direction, what route each engine has and whether it is installed.
function pairInfo(a, b) {
  const reg = readReg(), o = { src: a, tgt: b, bergamot: null, marian: null, usable: null };
  const bl = reg ? legsFor(a, b, bergHas(reg)) : legsFor(a, b, (x, y) => BERG_MB[x + '>' + y] != null);
  if (bl) { const st = reg ? bergState(bl, reg) : { ok: false, mb: bl.reduce((n, [x, y]) => n + BERG_MB[x + '>' + y], 0) }; o.bergamot = { route: bl.length > 1 ? 'via-english' : 'direct', installed: !!st.ok, mb: st.ok ? 0 : st.mb, listSaved: !!reg }; }
  const ml = legsFor(a, b, (x, y) => MARIAN_DIRECT.has(x + '>' + y));
  if (ml) { const sts = ml.map(([x, y]) => marianState(x, y)); o.marian = { route: ml.length > 1 ? 'via-english' : 'direct', installed: sts.every((x) => x.ok), mb: sts.filter((x) => !x.ok).length * 80 }; }
  o.usable = o.bergamot && o.bergamot.installed ? 'bergamot' : o.marian && o.marian.installed ? 'marian' : null;
  return o;
}
const installCtl = new Map(); let installChain = Promise.resolve();
// One install request: all the directions of one language with English, both ways ("fr" = fr>en and en>fr), or one named direction.
function runInstall(m) {
  const { id } = m, ctl = { stopped: false }; installCtl.set(id, ctl);
  installChain = installChain.then(async () => {
    const pairs = m.pairs && m.pairs.length ? m.pairs : [[m.src, m.tgt]], engine = m.engine === 'marian' ? 'marian' : 'bergamot';
    try {
      for (const [a, b] of pairs) if (!LANGS.includes(a) || !LANGS.includes(b) || a === b) throw coded('langunsup', 'language ' + a + '>' + b + ' is not supported', { src: a, tgt: b });
      let i = 0;
      for (const [a, b] of pairs) {
        if (ctl.stopped) throw cancelErr();
        const onP = (p) => post(id, 'install', Math.round((i + p / 100) * 100 / pairs.length) + '%', '', { pair: a + '>' + b });
        if (engine === 'marian') { if (!MARIAN_DIRECT.has(a + '>' + b)) throw coded('nopair', 'Marian has no model for ' + a + '>' + b, { engine: 'marian', src: a, tgt: b }); await installMarian(a, b, onP); }
        else await installBerg(a, b, ctl, onP, !!m.refresh && i === 0);
        i++; if (mKey === a + '-' + b) mLock = mLock.then(marianRelease, marianRelease);
      }
      bergRelease(); // the loaded translator was built from the old list: build it again when needed
      post(id, 'installed', 'ok', engine);
    } catch (e) { post(id, 'installed', e && e.cancelled || (e && /paused/.test(String(e.message))) ? 'cancelled' : why(e), engine, { failed: true, code: e && e.code || 'installfail', info: e && e.info || {} }); }
    finally { installCtl.delete(id); }
  }).catch(() => {});
}
async function go(m) {
  const { id, text, src, tgt } = m;
  queuedIds.delete(id); if (early.delete(id)) return finish(id); // already answered as cancelled while it was waiting
  if (!live.has(id)) live.set(id, new AbortController());
  try {
    if (!LANGS.includes(src) || !LANGS.includes(tgt)) return post(id, 'err', 'language ' + src + '>' + tgt + ' is not supported', '', { code: 'langunsup', info: { src, tgt } });
    if (src === tgt) return post(id, 'ok', text);
    chk(id);
    let r = null, eng = '';
    if (m.hq) {
      // High quality: Hy-MT3 only. If it cannot answer, say why; do not start another model or engine.
      let last = null;
      for (let k = 0; k < 5; k++) {
        try { r = await viaAi(text, src, tgt, id); eng = 'hymt3'; last = null; break; }
        catch (e) { last = e; if (e.cancelled || aiBad) break; if (k < 4) await sleep(3000 * (k + 1)); }
      }
      if (r == null) { if (last && last.cancelled) return post(id, 'err', 'cancelled'); return post(id, 'err', 'High quality translation (Hy-MT3) failed: ' + why(last) + '. No other model or engine was used. You can try again or switch to Fast mode.', '', { code: 'hqfail', info: { why: why(last) } }); }
    } else {
      // Fast: Bergamot first, then Marian, each only when its model files are installed on this computer. Nothing is downloaded here.
      // If neither can run the person gets an exact message (which model is missing / damaged); no other engine is started.
      const pl = fastPlan(src, tgt);
      if (!pl.ready.length) return post(id, 'err', pl.text, '', { code: pl.code, info: pl.info });
      const fails = [];
      for (const o of pl.ready) {
        try { r = o.engine === 'bergamot' ? await viaBergamot(text, o.legs, id) : await marian(text, o.legs, id); eng = o.engine + (o.legs.length > 1 ? ' (via English)' : '') + (fails.length ? ' [' + fails.join('; ') + ']' : ''); break; }
        catch (e) { if (e.cancelled) return post(id, 'err', 'cancelled'); r = null; fails.push(o.engine + ': ' + why(e)); }
      }
      if (r == null || !String(r).trim()) return post(id, 'err', 'Fast translation ' + src + '>' + tgt + ' could not run. ' + fails.join(' | ') + '. No other engine was used. Open Local AI > Translation language packs and install (or reinstall) this pair while online.', '', { code: 'fastfail', info: { src, tgt, fails } });
    }
    post(id, 'ok', r, eng);
  } catch (e) { post(id, 'err', e && e.cancelled ? 'cancelled' : why(e)); }
  finally { finish(id); }
}
let chain = Promise.resolve();
const enqueue = (m) => { queuedIds.add(m.id); chain = chain.then(() => go(m)).catch((e) => { try { post(m.id, 'err', why(e)); } catch (x) {} }); };
parentPort.on('message', (m) => {
  if (m.piece) { // engine role: one piece for Marian or Bergamot
    (async () => { try { const t = m.piece.kind === 'marian' ? await marianPieceLocked(m.piece.a, m.piece.b, m.piece.text) : await bergPieceLocal(m.piece.a, m.piece.b, m.piece.text); parentPort.postMessage({ rid: m.rid, ok: true, text: t }); }
      catch (e) { parentPort.postMessage({ rid: m.rid, ok: false, code: (e && e.code) || '', text: why(e), info: (e && e.info) || {} }); } })(); return; }
  if (m.memreport && FASTPROC) { (async () => { const u = process.memoryUsage(); let h = null; try { h = host ? await hostCall('/mem') : null; } catch (e) {} parentPort.postMessage({ kind: 'memreport', rid: m.rid, rssMB: Math.round(u.rss / 1048576), host: h, hostRunning: !!host, marian: h ? h.marian : '', bergamot: h ? h.bergamot : 0, hostPid: host ? (host.cpid || host.proc.pid) : 0, hostStats: host ? host.stats() : null }); })(); return; }
  if (m.freemodels && FASTPROC) { (async () => { try { if (host) await hostCall('/free'); } catch (e) {} parentPort.postMessage({ kind: 'memfreed', rid: m.rid }); })(); return; }
  if (m.hostkill) { if (host) { try { host.kill(); } catch (e) {} host = null; } return; }
  if (m.memreport) { const u = process.memoryUsage(); parentPort.postMessage({ kind: 'memreport', rid: m.rid, rssMB: Math.round(u.rss / 1048576), heapMB: Math.round(u.heapUsed / 1048576), externalMB: Math.round(u.external / 1048576), marian: mKey, bergamot: bergLoaded.size }); return; }
  if (m.freemodels) { (async () => { try { await mLock; await marianRelease(); await bergRelease(); } catch (e) {} parentPort.postMessage({ kind: 'memfreed', rid: m.rid }); })(); return; }
  if (m.ctl) { if (m.ctl === 'pause' && aiSrv) aiSrv.pause(); else if (m.ctl === 'resume' && aiSrv) aiSrv.resume(); else if (m.ctl === 'unload') { if (aiSrv && aiSrv.busy) return parentPort.postMessage({ kind: 'ctl', rid: m.rid, busy: true }); aiStopLocked().then(() => parentPort.postMessage({ kind: 'ctl', rid: m.rid, stats: aiStats() })); return; } parentPort.postMessage({ kind: 'ctl', rid: m.rid, stats: aiStats() }); return; }
  if (m.aistop) { aiStopLocked().then(() => { parentPort.postMessage({ kind: 'aistopped', rid: m.rid }); }); return; }
  if (m.install) { runInstall(m); return; }
  if (m.pairs === 'info' || m.info) { const out = []; for (const a of LANGS) for (const b of LANGS) if (a !== b) out.push(pairInfo(a, b)); parentPort.postMessage({ kind: 'pairs', rid: m.rid, pairs: out, listSaved: !!readReg() }); return; }
  if (m.cancel) { const ic = installCtl.get(m.cancel); if (ic) { ic.stopped = true; if (ic.abort) { try { ic.abort(); } catch (e) {} } return; } cancelledIds.add(m.cancel); if (queuedIds.has(m.cancel)) { early.add(m.cancel); queuedIds.delete(m.cancel); post(m.cancel, 'err', 'cancelled'); } const ac = live.get(m.cancel); if (ac) { try { ac.abort(); } catch (e) {} } return; }
  if (m.online && process.env.LI_SMOKE !== '1') { tryOnline(m).then((done) => { if (!done) enqueue(m); }, () => enqueue(m)); return; }
  enqueue(m);
});

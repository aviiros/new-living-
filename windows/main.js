// Living Ideas — Windows (Electron) shell. The pages themselves are the same files the Android app uses.
const { app, BrowserWindow, protocol, net, ipcMain, shell, Notification, Tray, Menu, nativeImage, session, powerSaveBlocker } = require('electron');
const path = require('path'), url = require('url'), fs = require('fs'), os = require('os'), { Worker } = require('worker_threads');
const { dialog } = require('electron');

const ROOT = path.join(__dirname, 'app');
const ICON = path.join(__dirname, 'build', 'icon.png');
app.setAppUserModelId('com.livingideas.library');
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
if (!app.requestSingleInstanceLock()) { app.quit(); }

let win = null, tray = null, quitting = false, audioOn = false;
function showWin() { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); }

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 360, minHeight: 520, backgroundColor: '#f0e8d3', title: 'Living Ideas', icon: ICON, autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false }
  });
  win.setMenuBarVisibility(false);
  win.loadURL('app://local/index.html');
  win.webContents.setWindowOpenHandler(({ url: u }) => { if (/^(https?:|mailto:)/i.test(u)) shell.openExternal(u); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, u) => { if (!u.startsWith('app://')) { e.preventDefault(); if (/^https?:/i.test(u)) shell.openExternal(u); } });
  win.on('close', (e) => { if (!quitting && (timers.size || audioOn)) { e.preventDefault(); win.hide(); ensureTray(); } });
  win.on('closed', () => { win = null; });
}

app.on('second-instance', showWin);
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => { if ((!timers.size && !audioOn) || quitting) app.quit(); });

// true only when `f` is `root` itself or really inside it (compares whole path parts, case-insensitive on Windows)
function inside(root, f) { const r = path.relative(path.resolve(root), path.resolve(f)); return r === '' || (!r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r)); }
app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  reg().then((R) => { try { R.migrate(MODELS()); } catch (e) {} }, () => {}); // High Quality model setting -> Hy-MT3 (old model files are left alone)
  protocol.handle('app', (req) => {
    let p; try { p = decodeURIComponent(new URL(req.url).pathname); } catch (e) { return new Response('', { status: 400 }); }
    if (!p || p === '/') p = '/index.html';
    const f = path.normalize(path.join(ROOT, p));
    if (!inside(ROOT, f)) return new Response('', { status: 404 }); // a plain startsWith would also accept a sibling folder such as "<ROOT>-other"
    return net.fetch(url.pathToFileURL(f).toString());
  });
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(['notifications', 'fullscreen', 'clipboard-sanitized-write'].includes(perm)));
  createWindow();
});

// ---------- window ----------
ipcMain.handle('win:fs', () => { if (win) win.setFullScreen(!win.isFullScreen()); });
// reading aloud must go on when the screen turns off: stop the system from suspending the app while a voice is speaking
let awakeId = -1;
ipcMain.on('app:awake', (_e, on) => { try { if (on && awakeId < 0) awakeId = powerSaveBlocker.start('prevent-app-suspension'); else if (!on && awakeId >= 0) { powerSaveBlocker.stop(awakeId); awakeId = -1; } } catch (e) {} });
// audiobook playing: closing the window hides it to the tray and the audio keeps going (explicit Quit from the tray stops everything)
ipcMain.on('app:audio', (_e, on) => { audioOn = !!on; if (tray) tray.setToolTip(audioOn ? 'Living Ideas — ▶' : 'Living Ideas'); });
ipcMain.on('open-url', (_e, u) => { if (/^(https?:|mailto:)/i.test(String(u))) shell.openExternal(String(u)); });

// ---------- notifications (daily quote, reading reminder, goal reached) ----------
const timers = new Map();
function ensureTray() {
  if (tray) return;
  try {
    tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
    tray.setToolTip('Living Ideas');
    tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open · فتح', click: showWin }, { label: 'Play / Pause · تشغيل / إيقاف', click: () => { try { if (win) win.webContents.send('app:audiocmd', 'toggle'); } catch (e) {} } }, { label: 'Quit · خروج', click: () => { quitting = true; app.quit(); } }]));
    tray.on('click', showWin);
  } catch (e) {}
}
function clearN(id) { const t = timers.get(id); if (t) { clearTimeout(t); timers.delete(id); } }
function arm(n) {
  clearN(n.id);
  const s = n.schedule || {}; let at;
  if (s.on) { at = new Date(); at.setHours(+s.on.hour || 0, +s.on.minute || 0, 0, 0); if (at.getTime() <= Date.now() + 1000) at.setDate(at.getDate() + 1); }
  else at = new Date(s.at || Date.now());
  const delay = Math.max(0, at.getTime() - Date.now()); if (delay > 2147483000) return;
  timers.set(n.id, setTimeout(() => {
    timers.delete(n.id);
    try { const nt = new Notification({ title: n.title || 'Living Ideas', body: n.largeBody || n.body || '', icon: ICON }); nt.on('click', showWin); nt.show(); } catch (e) {}
    if (s.on) arm(n);
  }, delay));
}
ipcMain.on('ntf:cancel', (_e, ids) => { (ids || []).forEach(clearN); });
ipcMain.on('ntf:schedule', (_e, list) => { (list || []).forEach((n) => { if (n && typeof n.id === 'number') arm(n); }); });

// ---------- save the translated book as a PDF ----------
async function makePdf(html) {
  const tmp = path.join(os.tmpdir(), 'li-print-' + Date.now() + '.html'); fs.writeFileSync(tmp, html, 'utf8');
  const w = new BrowserWindow({ show: false, webPreferences: { sandbox: true, javascript: false } });
  try { await w.loadFile(tmp); return await w.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { marginType: 'default' } }); }
  finally { try { w.destroy(); } catch (e) {} try { fs.unlinkSync(tmp); } catch (e) {} }
}
ipcMain.on('pdf:print', async (_e, html, name) => {
  try {
    const pdf = await makePdf(String(html || ''));
    const r = await dialog.showSaveDialog(win, { defaultPath: String(name || 'book').replace(/[\\/:*?"<>|]+/g, ' ') + '.pdf', filters: [{ name: 'PDF', extensions: ['pdf'] }] });
    if (!r.canceled && r.filePath) fs.writeFileSync(r.filePath, pdf);
  } catch (e) { dialog.showErrorBox('Living Ideas', 'PDF: ' + String((e && e.message) || e)); }
});

// ---------- offline translation (models download once, then run on this PC) ----------
// The small helper program that keeps every AI engine under the CPU limit (Windows Job Object) and measures it. Without it the engines still run, only the limit is not enforced.
function RUNNER() { try { const p = app.isPackaged ? path.join(process.resourcesPath, 'li-runner.exe') : path.join(__dirname, 'native', 'li-runner.exe'); return fs.existsSync(p) ? p : ''; } catch (e) { return ''; } }
const ctlWait = new Map(); let ctlSeq = 0;
let worker = null; const pending = new Set();
let smokeSink = null;
function toUI(m) { if (smokeSink) smokeSink(m); if (win && !win.isDestroyed()) win.webContents.send('tr:ev', m); }
const diagWait = new Map();
function getWorker() {
  if (worker) return worker;
  const w = new Worker(path.join(__dirname, 'translator-worker.mjs'), { workerData: { cache: path.join(app.getPath('userData'), 'models'), runner: RUNNER() } });
  w.on('message', (m) => { if (m.id && diagWait.has(m.id) && (m.kind === 'ok' || m.kind === 'err')) { diagWait.get(m.id)(m); diagWait.delete(m.id); return; } if (m.kind === 'freeocr') return; /* the resource manager (below) already keeps OCR and high-quality translation apart */ if (m.kind === 'lowmem') { try { new Notification({ title: 'Living Ideas', body: 'الذاكرة ممتلئة: نموذج الترجمة ينتظر. أغلق برامج أخرى وسيكمل وحده · Memory is full: the translation model is waiting. Close other programs.', icon: ICON }).show(); } catch (e) {} return; } if (m.kind === 'ctl') { const f = ctlWait.get(m.rid); if (f) { ctlWait.delete(m.rid); f(m); } return; } if (m.kind === 'pairs') { const f = ctlWait.get(m.rid); if (f) { ctlWait.delete(m.rid); f(m); } return; } if (m.kind === 'ok' || m.kind === 'err') { pending.delete(m.id); hqDone(m.id); } toUI(m); });
  const dead = (why) => { if (worker === w) worker = null; toUI({ id: '', kind: 'nomodel', text: why }); pending.forEach((id) => toUI({ id, kind: 'err', text: why })); pending.clear(); hqRel.forEach((r) => { try { r(); } catch (e) {} }); hqRel.clear(); };
  w.on('error', (e) => dead(String((e && e.message) || e).slice(0, 90)));
  w.on('exit', (c) => { if (worker === w) dead('translator stopped (' + c + ')'); });
  worker = w; return w;
}
// The person's choices (kept by the program itself, not by a page): local AI translation is the default, the larger model and the internet are options
// hq = High Quality mode (off by default: Fast mode), acc = old setting, no longer used (Hy-MT3 is the only High Quality model), online = internet translation (off)
// write through a temporary file; the rename is retried / replaced by a copy if Windows holds the file for a moment; the temporary file never stays behind
function writeFileSafe(f, data) {
  const t = f + '.tmp'; fs.writeFileSync(t, data); let err = null;
  for (let i = 0; i < 4; i++) { try { fs.renameSync(t, f); return; } catch (e) { err = e; if (!['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) break; try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60 * (i + 1)); } catch (x) {} } }
  try { fs.copyFileSync(t, f); } catch (e) { throw err || e; } finally { try { fs.rmSync(t, { force: true }); } catch (e) {} }
}
const PREF_DEFAULT = { hq: false, acc: false, online: false, ocrAi: true };
const prefFile = () => path.join(app.getPath('userData'), 'prefs.json');
function prefs() {
  let r = {}; try { r = JSON.parse(fs.readFileSync(prefFile(), 'utf8')) || {}; } catch (e) {}
  // Older versions saved the High Quality toggle under the name 'acc'. Keep the person's choice as 'hq' and never carry it over as the larger-model choice.
  if (r.v !== 2) { if (r.acc) r.hq = true; delete r.acc; r.v = 2; }
  return Object.assign({}, PREF_DEFAULT, r);
}
ipcMain.on('pref:get', (e) => { e.returnValue = prefs(); });
ipcMain.on('pref:set', (_e, k, v) => { if (!(k in PREF_DEFAULT)) return; try { const p = prefs(); p[k] = !!v; p.v = 2; writeFileSafe(prefFile(), JSON.stringify(p)); } catch (e) {} });
ipcMain.on('tr:go', (_e, id, text, src, tgt, online, hq, acc) => {
  const send = () => { try { getWorker().postMessage({ id, text: String(text), src, tgt, online: !!online, hq: !!hq, acc: !!acc }); } catch (e) { pending.delete(id); hqDone(id); toUI({ id: '', kind: 'nomodel', text: String((e && e.message) || e).slice(0, 90) }); toUI({ id, kind: 'err', text: 'worker' }); } };
  pending.add(id);
  if (!hq) return send();
  // High quality (Hy-MT3) needs the memory that PaddleOCR uses: wait for the reader to finish and close it first
  const slot = { cancelled: false }; hqWait.set(id, slot);
  rmEnter('hq').then((rel) => { hqWait.delete(id); if (slot.cancelled) { rel(); pending.delete(id); toUI({ id, kind: 'err', text: 'cancelled' }); return; } hqRel.set(id, rel); send(); });
});
// install the translation models of a language (explicit action; the only place where translation models are downloaded)
ipcMain.on('tr:install', (_e, id, spec) => {
  const sp = spec || {}, LG = ['ar', 'en', 'fr', 'es', 'it', 'id'], pairs = [];
  (Array.isArray(sp.pairs) ? sp.pairs : []).forEach((p) => { if (Array.isArray(p) && LG.includes(p[0]) && LG.includes(p[1]) && p[0] !== p[1]) pairs.push([p[0], p[1]]); });
  if (!pairs.length) return toUI({ id, kind: 'installed', text: 'no valid language pair', failed: true, code: 'langunsup', info: {} });
  try { getWorker().postMessage({ install: true, id: String(id), pairs, engine: sp.engine === 'marian' ? 'marian' : 'bergamot', refresh: !!sp.refresh }); } catch (e) { toUI({ id, kind: 'installed', text: String((e && e.message) || e).slice(0, 200), failed: true, code: 'installfail', info: {} }); }
});
ipcMain.handle('tr:pairs', () => new Promise((ok) => { const rid = ++ctlSeq; ctlWait.set(rid, ok); try { getWorker().postMessage({ info: true, rid }); } catch (e) { ctlWait.delete(rid); return ok({ pairs: [] }); } setTimeout(() => { if (ctlWait.delete(rid)) ok({ pairs: [] }); }, 8000); }));
// cancel one translation: still waiting for the memory, or already running in the worker
ipcMain.on('tr:cancel', (_e, id) => { const slot = hqWait.get(id); if (slot) slot.cancelled = true; if (worker) { try { worker.postMessage({ cancel: id }); } catch (e) {} } });

// ---------- resource manager (minimal): the reader (PaddleOCR) and high-quality translation (Hy-MT3) never run together ----------
// On a PC with 8 GB of memory both do not fit. One "owner" at a time; work of the same kind may share. When the other kind asks, it waits for the running work
// to finish, the previous engine is closed (and we wait until it is closed), and only then the new work starts. Fast translation does not use this (it is small).
const RM = { owner: null, n: 0, q: [], pumping: false };
const hqRel = new Map(), hqWait = new Map();
function hqDone(id) { const r = hqRel.get(id); if (r) { hqRel.delete(id); try { r(); } catch (e) {} } }
// tag: lets a waiting request be withdrawn (rmCancel). join: a page of OCR work that is already going on may join the running OCR owner even when
// another kind is waiting in front (otherwise a long conversion would wait for a translation that waits for the conversion).
function rmEnter(kind, tag, join) { return new Promise((ok) => { RM.q.push({ kind, ok, tag: tag || '', join: !!join }); rmPump(); }); }
function rmCancel(tag) { const keep = []; for (const h of RM.q) { if (h.tag === tag) h.ok(Object.assign(() => {}, { cancelled: true })); else keep.push(h); } RM.q = keep; }
async function rmFree(kind) {
  try {
    if (kind === 'ocr') { if (ocrW) await Promise.race([ocrCall({ kind: 'stop' }), new Promise((r) => setTimeout(r, 15000))]); }
    else if (kind === 'hq') { if (worker) await trCtl('unload'); }
  } catch (e) {}
  await new Promise((r) => setTimeout(r, 300)); // let Windows take the closed program's memory back
}
async function rmPump() {
  if (RM.pumping) return; RM.pumping = true;
  try {
    for (let again = true; again;) {
      again = false;
      for (let i = 0; i < RM.q.length; i++) { const j = RM.q[i]; if (j.join && RM.owner === j.kind && RM.n > 0) { RM.q.splice(i, 1); RM.n++; let d = false; j.ok(() => { if (d) return; d = true; RM.n--; if (RM.n === 0) rmPump(); }); again = true; break; } }
    }
    while (RM.q.length) {
      const h = RM.q[0];
      if (RM.owner !== h.kind && RM.n > 0) break; // the other kind is still working: wait
      if (RM.owner !== h.kind) { const prev = RM.owner; RM.owner = h.kind; if (prev) await rmFree(prev); }
      RM.q.shift(); RM.n++; let done = false;
      h.ok(() => { if (done) return; done = true; RM.n--; if (RM.n === 0) rmPump(); });
    }
  } finally { RM.pumping = false; }
}
const rmRun = async (kind, fn, tag, join) => { const rel = await rmEnter(kind, tag, join); if (rel.cancelled) return { kind: 'err', text: 'stopped' }; try { return await fn(); } finally { rel(); } };
// ---------- long OCR conversions: one reservation for the whole conversion ----------
// Without it every page asks for the lease separately and a high-quality translation could slip in between two pages: the reader would be closed
// and loaded again for the next page, over and over. The conversion asks once (ai:ocr:begin) and keeps the reader; a waiting translation gets its turn
// after a bounded chunk (BATCH.pages pages or BATCH.ms), then the conversion queues again behind it. The reservation ends when the conversion
// ends or is cancelled (ai:ocr:end / ai:ocr:stop), when the window goes away, and by itself after BATCH.idle ms without a page (a crashed page cannot keep it).
const BATCH = { rel: null, since: 0, pages: 0, last: 0, timer: null, wc: null, nav: null, maxPages: 15, ms: 180000, idle: 90000 };
function batchEnd() {
  const r = BATCH.rel; BATCH.rel = null; clearInterval(BATCH.timer); BATCH.timer = null;
  if (BATCH.wc && BATCH.nav) { try { BATCH.wc.removeListener('did-start-navigation', BATCH.nav); BATCH.wc.removeListener('destroyed', batchEnd); } catch (e) {} } BATCH.wc = BATCH.nav = null;
  rmCancel('batch'); if (r) { try { r(); } catch (e) {} }
}
async function batchBegin(wc) {
  if (BATCH.rel) { BATCH.last = Date.now(); return { ok: true }; }
  const rel = await rmEnter('ocr', 'batch'); if (rel.cancelled) return { ok: false, text: 'stopped' };
  BATCH.rel = rel; BATCH.since = BATCH.last = Date.now(); BATCH.pages = 0; BATCH.wc = wc;
  BATCH.timer = setInterval(() => { if (Date.now() - BATCH.last > BATCH.idle) batchEnd(); }, 15000);
  if (wc) { BATCH.nav = (e) => { if (!e || e.isMainFrame !== false) batchEnd(); }; try { wc.on('did-start-navigation', BATCH.nav); wc.once('destroyed', batchEnd); } catch (e) {} }
  return { ok: true };
}
async function batchTurn() { // before every page of the conversion
  if (!BATCH.rel) return; BATCH.last = Date.now();
  if (RM.q.some((h) => h.kind === 'hq') && (BATCH.pages >= BATCH.maxPages || BATCH.last - BATCH.since >= BATCH.ms)) {
    const r = BATCH.rel; BATCH.rel = null; try { r(); } catch (e) {}
    const r2 = await rmEnter('ocr', 'batch'); if (r2.cancelled) return; BATCH.rel = r2; BATCH.since = BATCH.last = Date.now(); BATCH.pages = 0;
  }
  BATCH.pages++;
}
ipcMain.handle('ai:ocr:begin', (e) => batchBegin(e.sender));
ipcMain.handle('ai:ocr:end', () => { batchEnd(); return { ok: true }; });

// ---------- scanned pages / photos -> text with the local AI model (Arabic + English) ----------
let ocrW = null; const ocrWait = new Map(); let ocrSeq = 0;
function getOcr() {
  if (ocrW) return ocrW;
  const w = new Worker(path.join(__dirname, 'ocr-worker.mjs'), { workerData: { cache: path.join(app.getPath('userData'), 'models'), runner: RUNNER() } });
  w.on('message', (m) => { if (m.kind === 'prog') { if (win && !win.isDestroyed()) win.webContents.send('ai:prog', m.text); return; } const f = ocrWait.get(m.id); if (f) { ocrWait.delete(m.id); f(m); } });
  const dead = (why) => { if (ocrW === w) ocrW = null; ocrWait.forEach((f, id) => f({ kind: 'err', id, text: why })); ocrWait.clear(); };
  w.on('error', (e) => dead(String((e && e.message) || e).slice(0, 120))); w.on('exit', () => dead('stopped'));
  ocrW = w; return w;
}
function ocrCall(msg) {
  return new Promise((ok) => {
    const id = ++ocrSeq; ocrWait.set(id, ok);
    try { getOcr().postMessage(Object.assign({ id }, msg)); } catch (e) { ocrWait.delete(id); ok({ kind: 'err', id, text: String((e && e.message) || e) }); }
  });
}
ipcMain.handle('ai:ocr:status', () => ocrCall({ kind: 'status' }));
ipcMain.handle('ai:ocr:prep', () => rmRun('ocr', () => ocrCall({ kind: 'prep' })));
ipcMain.handle('ai:ocr:page', async (_e, image, lang) => { await batchTurn(); return rmRun('ocr', () => ocrCall({ kind: 'page', image: String(image), lang: lang ? String(lang) : '' }), 'ocrpage', true); });
ipcMain.handle('ai:ocr:lines', (_e, image, lang) => rmRun('ocr', () => ocrCall({ kind: 'page', image: String(image), lang: lang ? String(lang) : '', rows: true }), 'ocrpage', true));
// "Test translation": translates one sentence with the model in use and reports exactly what happened (which model, how long, or why it failed)
const diagCall = (id) => new Promise((ok) => { diagWait.set(id, ok); setTimeout(() => { if (diagWait.has(id)) { diagWait.delete(id); ok({ kind: 'err', text: 'no answer after 5 minutes' }); } }, 300000); try { getWorker().postMessage({ id, text: 'The book is on the table.', src: 'en', tgt: 'ar', online: false, hq: true }); } catch (e) { diagWait.delete(id); ok({ kind: 'err', text: String((e && e.message) || e) }); } });
ipcMain.handle('ai:diag', async () => { // always the High Quality model (Hy-MT3)
  const out = { ok: false };
  try {
    const R = await reg(), cache = MODELS(), m = R.resolve(cache, 'translate'), r = R.load(cache);
    out.active = r.active.translate; out.model = m.name || m.id; try { out.mb = Math.round(fs.statSync(m.model).size / 1048576); } catch (e) { out.mb = 0; }
    out.freeMB = Math.round(os.freemem() / 1048576); out.totalMB = Math.round(os.totalmem() / 1048576);
    const id = 'diag' + Date.now(), t0 = Date.now();
    const res = await rmRun('hq', () => diagCall(id));
    out.ms = Date.now() - t0; out.ok = res.kind === 'ok'; out.text = String(res.text || '').slice(0, 200); out.engine = String(res.eng || res.engine || '').slice(0, 120);
  } catch (e) { out.text = String((e && e.message) || e).slice(0, 200); }
  return out;
});
ipcMain.handle('ai:ocr:stop', () => { batchEnd(); rmCancel('ocrpage'); return ocrCall({ kind: 'stop' }); });


// ---------- the list of local AI models (catalog + added from this computer), settings, downloads, resources ----------
const MODELS = () => path.join(app.getPath('userData'), 'models');
let regMod = null, engMod = null;
async function reg() { return regMod || (regMod = await import('./ai-registry.mjs')); }
async function eng() { return engMod || (engMod = await import('./ai-engine.mjs')); }
function freeServers() { try { if (worker) worker.postMessage({ aistop: true }); } catch (e) {} ocrCall({ kind: 'stop' }); }
const nothing = { stats: { state: 'stopped' } };
function trCtl(ctl) { return new Promise((ok) => { if (!worker) return ok(nothing); const rid = ++ctlSeq; ctlWait.set(rid, ok); try { worker.postMessage({ ctl, rid }); } catch (e) { ctlWait.delete(rid); return ok(nothing); } setTimeout(() => { if (ctlWait.delete(rid)) ok(nothing); }, 4000); }); }
function ocrCtl(ctl) { if (!ocrW) return Promise.resolve(nothing); return Promise.race([ocrCall({ kind: 'ctl', ctl }), new Promise((r) => setTimeout(() => r(nothing), 4000))]); }
const dls = new Map(); // model id -> { state: 'downloading' | 'verifying' | 'paused' | 'error', pct, ctl, err }
const MB = (b) => Math.round(b / 1048576);
async function aiState() {
  const R = await reg(), E = await eng(), r = R.load(MODELS());
  const [t, o] = await Promise.all([trCtl('stats'), ocrCtl('stats')]);
  const models = R.all(MODELS()).map((m) => {
    const have = R.have(MODELS(), m.files ? m : Object.assign({}, m, { model: m.file, mm: m.mm || '' }));
    let mb = m.files ? MB(m.files.reduce((a, f) => a + (f.bytes || f.est || 0), 0)) : 0;
    if (!m.files) { try { mb = MB(fs.statSync(m.file).size) + (m.mm ? MB(fs.statSync(m.mm).size) : 0); } catch (e) {} }
    const d = dls.get(m.id);
    return { id: m.id, engine: m.engine || '', kind: m.kind, name: m.name, quant: m.quant || '', version: m.version || '', builtin: !!m.builtin, custom: !!m.custom, tested: !!m.tested, mb, ramMB: m.ramMB || 0, langs: m.langs || null, license: m.license || '', licenseNote: m.licenseNote || '', repo: m.repo || '', have, active: r.active[m.kind] === m.id, dl: d ? { state: d.state, pct: d.pct, err: d.err || '' } : null };
  });
  return { models, stats: { translate: t.stats, ocr: o.stats }, settings: r.settings, sys: { cores: os.cpus().length, ramMB: MB(os.totalmem()), freeMB: MB(os.freemem()), limiter: !!RUNNER(), engine: E.hasLlama(MODELS()), build: E.BUILD } };
}
async function aiSelect(kind, id) {
  const R = await reg(), r = R.load(MODELS());
  if (!R.all(MODELS()).some((m) => m.kind === kind && m.id === id)) return { ok: false };
  r.active[kind] = id; R.save(MODELS(), r); freeServers(); return { ok: true };
}
async function aiSet(p) {
  const R = await reg(), r = R.load(MODELS()), s = r.settings;
  if (p && p.idleMin != null) { const v = Number(p.idleMin); if (v >= 0 && v <= 600) s.idleMin = v; }
  if (p && (p.cpu === 'auto' || p.cpu === 'light')) s.cpu = p.cpu;
  R.save(MODELS(), r); return { ok: true, settings: s };
}
async function aiUnload() { const [t, o] = await Promise.all([trCtl('unload'), ocrCtl('unload')]); return { ok: true, busy: !!(t.busy || o.busy) }; }
async function aiDl(id) {
  const R = await reg(), E = await eng(), m = R.all(MODELS()).find((x) => x.id === id);
  if (!m || !m.files) return { ok: false };
  const cur = dls.get(id); if (cur && (cur.state === 'downloading' || cur.state === 'verifying')) return { ok: true };
  const d = { state: 'downloading', pct: 0, ctl: {}, err: '' }; dls.set(id, d);
  E.fetchModel(Object.assign({}, m, { cache: MODELS() }), { pct: (n) => { d.pct = n; }, phase: () => { d.state = 'verifying'; } }, d.ctl).then(() => { dls.delete(id); }, (e) => { if (d.ctl.stopped) { d.state = 'paused'; } else { d.state = 'error'; d.err = String((e && e.message) || e).slice(0, 160); } });
  return { ok: true };
}
async function aiDlPause(id) { const d = dls.get(id); if (d && d.ctl) { d.ctl.stopped = true; if (d.ctl.abort) d.ctl.abort(); d.state = 'paused'; } return { ok: true }; } // stopped is set first: it also works when the request has not started yet
async function aiDlCancel(id) {
  const R = await reg(), E = await eng(), m = R.all(MODELS()).find((x) => x.id === id), d = dls.get(id);
  if (d && d.ctl) { d.ctl.stopped = true; if (d.ctl.abort) { try { d.ctl.abort(); } catch (e) {} } }
  dls.delete(id);
  if (m && m.files) for (const f of m.files) { try { fs.rmSync(path.join(E.llamaDir(MODELS()), f.name + '.part'), { force: true }); } catch (e) {} }
  return { ok: true };
}
async function aiVerify(id) {
  const R = await reg(), E = await eng(), m = R.all(MODELS()).find((x) => x.id === id);
  if (!m || !m.files) return { ok: false };
  const d = { state: 'verifying', pct: 0, ctl: {}, err: '' }; dls.set(id, d); let bad = false;
  try {
    for (const f of m.files) { const p = path.join(E.llamaDir(MODELS()), f.name); if (!E.fileOk(p, f.bytes) || (f.sha256 && !E.shaOk(await E.sha256(p), f.sha256))) { bad = true; try { fs.rmSync(p, { force: true }); fs.rmSync(p + '.ok', { force: true }); } catch (e) {} } else if (m.mark) { try { fs.writeFileSync(p + '.ok', JSON.stringify({ bytes: fs.statSync(p).size, at: Date.now() })); } catch (e) {} } }
  } finally { dls.delete(id); }
  if (bad) freeServers();
  return { ok: !bad, bad };
}
const isGguf = (f) => { try { const fd = fs.openSync(f, 'r'), b = Buffer.alloc(4); fs.readSync(fd, b, 0, 4, 0); fs.closeSync(fd); return b.toString('latin1') === 'GGUF' && fs.statSync(f).size > 20 * 1048576; } catch (e) { return false; } };
// Register a model file that already exists on this computer: checked, test-loaded, never copied.
async function addModel(kind, f, mm) { return rmRun(kind === 'ocr' ? 'ocr' : 'hq', () => addModel0(kind, f, mm)); }
async function addModel0(kind, f, mm) {
  const R = await reg(), E = await eng();
  if (!isGguf(f) || (kind === 'ocr' && !isGguf(mm))) return { ok: false, text: 'badfile' };
  freeServers();
  const exe = await E.ensureLlama(MODELS());
  const args = ['-m', f, '-t', '2', '-c', '1024']; if (kind === 'ocr') args.push('--mmproj', mm);
  let srv; try { srv = await E.startServer(exe, args, null, { runner: RUNNER(), cap: () => R.capOf(MODELS()), name: 'test' }); } catch (e) { return { ok: false, text: 'cannotload' }; }
  srv.kill();
  const r = R.load(MODELS()), id = 'c' + Date.now().toString(36);
  r.custom.push({ id, kind, name: path.basename(f).replace(/\.gguf$/i, ''), file: f, mm: kind === 'ocr' ? mm : '', mb: 0 }); r.active[kind] = id; R.save(MODELS(), r);
  return { ok: true, id };
}
// Add PaddleOCR model folders from this computer (a recognizer, and a detector if it came with one). Each folder holds inference.onnx and inference.yml.
function ppFolder(dir) {
  try {
    const names = fs.readdirSync(dir), onnx = names.find((n) => n.toLowerCase() === 'inference.onnx') || names.find((n) => /\.onnx$/i.test(n)), yml = names.find((n) => n.toLowerCase() === 'inference.yml') || names.find((n) => /\.ya?ml$/i.test(n));
    if (!onnx || !yml) return null;
    const o = path.join(dir, onnx), y = path.join(dir, yml); if (fs.statSync(o).size < 500000) return null;
    const b = Buffer.alloc(2); const fd = fs.openSync(o, 'r'); fs.readSync(fd, b, 0, 2, 0); fs.closeSync(fd); if (b[0] !== 0x08 && b[0] !== 0x0a) return null; // an ONNX file starts like a protobuf message
    const YAML = require('yaml'), c = YAML.parse(fs.readFileSync(y, 'utf8')) || {}, pp = c.PostProcess || {};
    const det = /DBPostProcess/i.test(String(pp.name || '')), dict = Array.isArray(pp.character_dict) ? pp.character_dict : [];
    if (!det && !dict.length) return null;
    return { dir, onnx: o, yml: y, det, name: String((c.Global && c.Global.model_name) || path.basename(dir)), arabic: dict.filter((ch) => /[\u0600-\u06ff]/.test(ch)).length > dict.length * 0.1 };
  } catch (e) { return null; }
}
async function aiAddPP(paths) { return rmRun('ocr', () => aiAddPP0(paths)); }
async function aiAddPP0(paths) {
  try {
    const R = await reg(), E = await eng();
    let list = paths;
    if (!list) { const pick = await dialog.showOpenDialog(win, { title: 'Choose the PaddleOCR model folder(s): the recognizer, and the detector if you have it', properties: ['openDirectory', 'multiSelections'] }); if (pick.canceled || !pick.filePaths.length) return { ok: false, cancel: true }; list = pick.filePaths; }
    const fs_ = list.map(ppFolder); if (fs_.some((x) => !x)) return { ok: false, text: 'badfolder' };
    const rec = fs_.find((x) => !x.det), det = fs_.find((x) => x.det);
    if (!rec || fs_.filter((x) => !x.det).length > 1 || fs_.filter((x) => x.det).length > 1) return { ok: false, text: 'badfolder' };
    freeServers();
    const base = Object.assign({ cache: MODELS() }, R.ppBase());
    if (!R.have(MODELS(), base)) await E.fetchModel(base, {});
    const entry = { id: 'p' + Date.now().toString(36), kind: 'ocr', engine: 'ppocr', name: 'PaddleOCR: ' + rec.name, version: '', script: rec.arabic ? 'arabic' : 'latin', file: rec.onnx, rec: rec.onnx, recYml: rec.yml, det: det ? det.onnx : '', detYml: det ? det.yml : '', mm: '', langs: { ar: rec.arabic, en: true, latin: !rec.arabic }, ramMB: 900, custom: true, builtin: false };
    // really load it (the reader process starts only if every file loads)
    const spec = path.join(E.llamaDir(MODELS()), 'ppocr-test.json'); fs.writeFileSync(spec, JSON.stringify(R.ppSpec(MODELS(), entry, 2)));
    let srv; try { srv = await E.startServer(process.execPath, [path.join(__dirname, 'pp-ocr-server.mjs'), '--spec', spec], null, { runner: RUNNER(), env: { ELECTRON_RUN_AS_NODE: '1' }, cap: () => R.capOf(MODELS()), name: 'test', kind: 'ocr', noVariant: true }); } catch (e) { return { ok: false, text: 'cannotload' }; }
    srv.kill();
    const r = R.load(MODELS()); r.custom.push(entry); r.active.ocr = entry.id; R.save(MODELS(), r);
    return { ok: true, id: entry.id };
  } catch (e) { return { ok: false, text: String((e && e.message) || e).slice(0, 120) }; }
}
async function aiAdd(kind) {
  if (kind !== 'ocr') return { ok: false, text: 'hq-fixed' }; // High Quality translation uses Hy-MT3 only: no other translation model can be added
  try {
    const pick = async (title) => { const r = await dialog.showOpenDialog(win, { title, properties: ['openFile'], filters: [{ name: 'GGUF model', extensions: ['gguf'] }] }); return r.canceled || !r.filePaths[0] ? null : r.filePaths[0]; };
    const isOcr = kind === 'ocr';
    const f = await pick(isOcr ? 'Choose the reading model file (.gguf)' : 'Choose the translation model file (.gguf)'); if (!f) return { ok: false, cancel: true };
    let mm = ''; if (isOcr) { mm = await pick('Choose its vision file (mmproj .gguf)'); if (!mm) return { ok: false, cancel: true }; }
    return await addModel(kind, f, mm);
  } catch (e) { return { ok: false, text: String((e && e.message) || e).slice(0, 120) }; }
}
// Remove from the list; downloaded files of catalog models are deleted (the UI asks first), files the person added are never deleted.
async function aiRemove(id) {
  const R = await reg(), E = await eng(), r = R.load(MODELS()), m = R.all(MODELS()).find((x) => x.id === id); if (!m) return { ok: false };
  freeServers(); await aiDlCancel(id);
  if (m.files) {
    const d = E.llamaDir(MODELS());
    for (const f of m.files) {
      const shared = R.CATALOG.some((o) => o.id !== id && o.files.some((x) => x.name === f.name) && E.fileOk(path.join(d, o.files[0].name), o.files[0].bytes));
      if (!shared) { try { fs.rmSync(path.join(d, f.name + '.ok'), { force: true }); } catch (e) {} for (let i = 0; i < 20; i++) { try { fs.rmSync(path.join(d, f.name), { force: true }); } catch (e) {} if (!fs.existsSync(path.join(d, f.name))) break; await new Promise((r) => setTimeout(r, 500)); } }
    }
  } else r.custom = r.custom.filter((x) => x.id !== id);
  Object.keys(r.active).forEach((k) => { if (r.active[k] === id) r.active[k] = k === 'translate' ? 'hymt3' : 'ppocr'; });
  R.save(MODELS(), r); return { ok: true };
}
// Older High Quality model files (HY-MT 1.5 / HY-MT 2 / PLaMo): listed, and deleted ONLY when the person asks and Hy-MT3 is installed and checked.
ipcMain.handle('ai:legacy', async () => { const R = await reg(), m = R.resolveId(MODELS(), R.HQ_ID); return { have3: R.have(MODELS(), m), files: R.legacyFound(MODELS()) }; });
ipcMain.handle('ai:legacyclean', async () => {
  const R = await reg(), E = await eng(), m = R.resolveId(MODELS(), R.HQ_ID);
  if (!R.have(MODELS(), m)) return { ok: false, text: 'hymt3-missing' };
  const f = m.files[0], p = path.join(E.llamaDir(MODELS()), f.name); if (!E.shaOk(await E.sha256(p), f.sha256)) return { ok: false, text: 'hymt3-bad' }; // re-check right before deleting anything
  let n = 0; for (const x of R.legacyFound(MODELS())) { try { fs.rmSync(path.join(E.llamaDir(MODELS()), x.name), { force: true }); n++; } catch (e) {} }
  return { ok: true, n };
});
ipcMain.handle('ai:list', async () => (await aiState()).models);
ipcMain.handle('ai:state', () => aiState());
ipcMain.handle('ai:select', (_e, k, id) => aiSelect(k, id));
ipcMain.handle('ai:set', (_e, p) => aiSet(p));
ipcMain.handle('ai:unload', () => aiUnload());
ipcMain.handle('ai:pause', (_e, k) => (k === 'ocr' ? ocrCtl('pause') : trCtl('pause')).then(() => ({ ok: true })));
ipcMain.handle('ai:resume', (_e, k) => (k === 'ocr' ? ocrCtl('resume') : trCtl('resume')).then(() => ({ ok: true })));
ipcMain.handle('ai:dl', (_e, id) => aiDl(String(id)));
ipcMain.handle('ai:dlpause', (_e, id) => aiDlPause(String(id)));
ipcMain.handle('ai:dlcancel', (_e, id) => aiDlCancel(String(id)));
ipcMain.handle('ai:verify', (_e, id) => aiVerify(String(id)));
ipcMain.handle('ai:add', (_e, k) => aiAdd(k));
ipcMain.handle('ai:addpp', () => aiAddPP());
ipcMain.handle('ai:remove', (_e, id) => aiRemove(String(id)));

// ---------- self-test used by the build server only (LI_SMOKE=1): opens the app, translates a few sentences, writes a report, exits ----------
if (process.env.LI_SMOKE) {
  const fs = require('fs'), out = process.env.LI_SMOKE_OUT || 'smoke.json', res = { app: [], translate: [] };
  const done = (ok) => { res.ok = ok; try { fs.writeFileSync(out, JSON.stringify(res, null, 1)); } catch (e) {} app.exit(ok ? 0 : 1); };
  setTimeout(() => { res.timeout = true; done(false); }, 56 * 60 * 1000);
  app.whenReady().then(() => {
    const waiters = {}; smokeSink = (m) => { if (m.id && waiters[m.id]) { waiters[m.id](m); delete waiters[m.id]; } else if (!m.id) res.app.push('event:' + m.kind + (m.text ? ' ' + m.text : '')); };
    const ask = (id, text, src, tgt) => new Promise((ok) => { waiters[id] = ok; getWorker().postMessage({ id, text, src, tgt }); });
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    (async () => {
      await wait(1500); while (!win) await wait(500);
      await new Promise((r) => { if (!win.webContents.isLoading()) r(); else win.webContents.once('did-finish-load', r); });
      await wait(5000);
      const info = await win.webContents.executeJavaScript("(async()=>{const s=await window.api.state();return {books:s.books.length,desk:!!window.liDesk,platform:window.api.platform,pdfjs:(await fetch('/pdfjs/pdf.min.js')).status}})()");
      res.info = info;
      await aiSelect('translate', 'hymt3');
      const jobs = [['\u0645\u0631\u062d\u0628\u0627 \u0628\u0643\u0645 \u0641\u064a \u0647\u0630\u0627 \u0627\u0644\u0643\u062a\u0627\u0628 \u0627\u0644\u062c\u0645\u064a\u0644.', 'ar', 'en'], ['Reading is a conversation across time.', 'en', 'ar'], ['Reading is a conversation across time.', 'en', 'id'], ['Le livre est sur la table.', 'fr', 'ar']];
      let ok = info.desk && info.platform === 'win32' && info.pdfjs === 200, n = 0; // info.books is only reported: the fresh test profile has no book (the old check 'books > 0' made every CI self-test end with ok:false)
      for (const [text, src, tgt] of jobs) {
        const t0 = Date.now(), m = await ask('s' + (++n), text, src, tgt), good = m.kind === 'err' && /not installed|not available/i.test(String(m.text || '')) && !m.engine; // Fast mode with no pack installed: a clear "not installed" error, no silent other engine (real Hy-MT3 answers are tested below, in res.hq)
        res.translate.push({ pair: src + '>' + tgt, kind: m.kind, text: m.text, engine: m.engine, sec: Math.round((Date.now() - t0) / 1000) }); if (!good) ok = false;
      }
      // Local AI engine check (downloads the model once on the build server). Reported, but a network hiccup there does not fail the build.
      try {
        const hqAsk = (id, text, src, tgt, acc) => new Promise((ok) => { waiters[id] = ok; getWorker().postMessage({ id, text, src, tgt, hq: true, acc: !!acc }); });
        res.hq = [];
        for (const [text, src, tgt] of [['Reading is the road to knowledge, and knowledge is the road to freedom.', 'en', 'ar'], ['\u0627\u0644\u0643\u062a\u0627\u0628 \u0627\u0644\u062c\u064a\u062f \u0635\u062f\u064a\u0642 \u0644\u0627 \u064a\u062e\u0648\u0646.', 'ar', 'en']]) {
          const t0 = Date.now(), m = await hqAsk('h' + res.hq.length, text, src, tgt);
          res.hq.push({ pair: src + '>' + tgt, kind: m.kind, text: m.text, engine: m.engine, sec: Math.round((Date.now() - t0) / 1000) });
        }
      } catch (e) { res.hqError = String(e && e.message || e); }
      // Local AI reader check: draw an Arabic page in the app, send it through the same path the import uses. Reported, not required.
      try {
        const t0 = Date.now();
        res.ocr = await win.webContents.executeJavaScript(`(async()=>{const D=window.liDesk;const cv=document.createElement('canvas');cv.width=1000;cv.height=700;const c=cv.getContext('2d');c.fillStyle='#fff';c.fillRect(0,0,1000,700);c.fillStyle='#000';c.direction='rtl';c.textAlign='right';c.font='bold 44px Tahoma, Arial';c.fillText('\u0627\u0644\u0641\u0635\u0644 \u0627\u0644\u0623\u0648\u0644: \u0627\u0644\u0639\u0642\u0644 \u0648\u0627\u0644\u0625\u0631\u0627\u062f\u0629',940,100);c.font='30px Tahoma, Arial';c.fillText('\u064a\u0631\u0649 \u0634\u0648\u0628\u0646\u0647\u0627\u0648\u0631 \u0623\u0646 \u0627\u0644\u0639\u0627\u0644\u0645 \u0647\u0648 \u062a\u0645\u062b\u0644\u064a\u060c \u0648\u0623\u0646 \u0627\u0644\u0625\u0631\u0627\u062f\u0629 \u0647\u064a \u0627\u0644\u062c\u0648\u0647\u0631 \u0627\u0644\u062e\u0641\u064a.',940,200);const st=await D.ocrStatus();const pr=await D.ocrPrep();const r=await D.ocrPage(cv.toDataURL('image/png'));return {status:st,prep:pr.kind+(pr.text||''),kind:r.kind,text:r.text};})()`);
        res.ocr.sec = Math.round((Date.now() - t0) / 1000);
      } catch (e) { res.ocrError = String(e && e.message || e); }
      try {
        const hqAsk2 = (id, text, src, tgt) => new Promise((ok2) => { waiters[id] = ok2; getWorker().postMessage({ id, text, src, tgt, hq: true }); });
        const extra = await require('./smoke-extra.js')({ res, win, wait, hqAsk: hqAsk2, runner: RUNNER, reg, eng, models: MODELS, addModel, api: { aiAddPP, aiState, aiSet, aiUnload, aiDl, aiDlPause, aiVerify, aiSelect, aiRemove } });
        if (!extra) ok = false;
      } catch (e) { res.extraError = String((e && e.stack) || e); ok = false; }
      try { const pdf = await makePdf('<!doctype html><meta charset="utf-8"><body dir="rtl" style="font:16px Tahoma"><h1>ترجمة تجريبية</h1><p>' + 'هذه فقرة عربية للتأكد من إنشاء ملف PDF صحيح. '.repeat(40) + '</p>'); res.pdf = { bytes: pdf.length, header: pdf.slice(0, 5).toString() }; if (!(pdf.length > 3000 && res.pdf.header === '%PDF-')) ok = false; } catch (e) { res.pdf = { error: String(e) }; ok = false; }
      done(ok);
    })().catch((e) => { res.error = String((e && e.stack) || e); done(false); });
  });
}

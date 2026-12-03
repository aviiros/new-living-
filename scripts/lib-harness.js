// Shared by the UI tests: the library page in desktop Chromium with the Android platform script and a stubbed native bridge.
const { chromium } = require('playwright'); const http = require('http'), fs = require('fs'), path = require('path');
const W = path.join(__dirname, '..');
exports.start = async function (opt) {
  opt = opt || {}; const root = require('os').tmpdir() + '/libh-' + process.pid + '-' + Math.random().toString(36).slice(2, 7);
  fs.cpSync(W + '/web-src', root, { recursive: true }); fs.mkdirSync(root + '/lib', { recursive: true }); fs.copyFileSync(W + '/node_modules/jszip/dist/jszip.min.js', root + '/lib/jszip.min.js'); fs.copyFileSync(W + '/platform/platform-android.js', root + '/platform-android.js');
  const pre = '<script src="lib/jszip.min.js"></script><script src="formats.js"></script><script src="pdfgeo.js"></script><script src="ar-fix.js"></script><script src="tts-prep.js"></script><script src="convert.js"></script><script src="platform-android.js"></script><script src="i18n.js"></script>';
  fs.writeFileSync(root + '/index.html', fs.readFileSync(W + '/web-src/library.html', 'utf8').replace('<script src="i18n.js"></script>', pre));
  const types = { html: 'text/html', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json', wasm: 'application/wasm', png: 'image/png', svg: 'image/svg+xml', ttf: 'font/ttf' };
  const srv = http.createServer((q, r) => { let u = decodeURIComponent(q.url.split('?')[0]); if (u === '/') u = '/index.html'; fs.readFile(path.join(root, u), (e, b) => { if (e) { r.writeHead(404); r.end(); return } r.writeHead(200, { 'content-type': types[path.extname(u).slice(1)] || 'application/octet-stream' }); r.end(b) }) }).listen(0);
  const br = await chromium.launch(), pg = await br.newPage({ viewport: opt.viewport || { width: 420, height: 900 } }), errs = []; pg.on('console',m=>{if(/li-ft/.test(m.text()))console.log('CONSOLE',m.text())});pg.on('pageerror', (e) => errs.push(String(e)));
  await pg.addInitScript(() => { window.LiNative = { speakBatch() {}, ttsCmd() {}, translate() {}, keepAlive() {}, audioSession() {}, online() { return false }, setOnline() {}, packs() { setTimeout(() => window.__liPacks(['ar', 'en']), 30) }, sleepTimer() {}, sleepLeft() { return 0 } }; });
  await pg.goto('http://127.0.0.1:' + srv.address().port + '/index.html'); await pg.waitForTimeout(opt.wait || 2500);
  return { pg, errs, root, close: async () => { await br.close(); srv.close(); } };
};

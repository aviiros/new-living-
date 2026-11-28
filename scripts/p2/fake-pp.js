// Stand-in for pp-ocr-server.mjs (tests only): becomes ready after LI_FAKE_DELAY ms; logs start/stop.
const http = require('http'), fs = require('fs');
const a = process.argv, i = a.indexOf('--port'), port = Number(a[i + 1]), log = process.env.LI_FAKE_LOG, delay = Number(process.env.LI_FAKE_DELAY || 0);
const L = (t) => { if (log) fs.appendFileSync(log, JSON.stringify({ t, pid: process.pid, at: Date.now() }) + '\n'); };
L('start'); process.on('SIGTERM', () => { L('stop'); process.exit(0); });
let ready = false; setTimeout(() => { ready = true; L('ready'); }, delay);
http.createServer((q, r) => { if (q.url.startsWith('/health')) { r.writeHead(ready ? 200 : 503); return r.end(); } q.resume(); q.on('end', () => { r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(JSON.stringify({ md: 'text', lines: 1, script: 'latin', ms: 1, w: 1, h: 1, rows: [] })); }); }).listen(port, '127.0.0.1');

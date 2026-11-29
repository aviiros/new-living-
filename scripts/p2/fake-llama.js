#!/usr/bin/env node
// Stand-in for llama-server.exe (tests only): same command line, /health and /v1/chat/completions. Logs start/stop with timestamps.
const http = require('http'), fs = require('fs');
const a = process.argv, arg = (k) => { const i = a.indexOf(k); return i > 0 ? a[i + 1] : ''; };
const port = Number(arg('--port')), model = arg('-m').split(/[\\/]/).pop(), log = process.env.LI_FAKE_LOG, delay = Number(process.env.LI_FAKE_DELAY || 0), resp = Number(process.env.LI_FAKE_RESP || 0);
const L = (t, x) => { if (log) fs.appendFileSync(log, JSON.stringify(Object.assign({ t, pid: process.pid, model, at: Date.now() }, x || {})) + '\n'); };
L('start', { args: a.slice(2) });
process.on('SIGTERM', () => { L('stop'); process.exit(0); });
let ready = false; setTimeout(() => { ready = true; L('ready'); }, delay);
http.createServer((q, r) => {
  if (q.url === '/health') { r.writeHead(ready ? 200 : 503); return r.end(); }
  let b = ''; q.on('data', (d) => b += d); q.on('end', () => { try { L('req', { body: JSON.parse(b) }); } catch (e) {} setTimeout(() => { r.writeHead(200, { 'Content-Type': 'application/json' }); r.end(JSON.stringify({ choices: [{ message: { content: 'مرحبا بالعالم' } }] })); }, resp); });
}).listen(port, '127.0.0.1');

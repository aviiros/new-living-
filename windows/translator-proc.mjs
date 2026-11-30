// Helper process for the Fast-mode engines (Marian and Bergamot). It is started by translator-worker.mjs through li-runner, i.e. inside the
// Windows Job Object that limits CPU, and answers on localhost only:
//   GET /health     POST /piece {kind,a,b,text} -> {ok,text} | {ok:false,code,text,info}     POST /mem     POST /free
// Every request needs the secret from LI_TOKEN. The real work is done by the same translator-worker.mjs file, started here with role "engine"
// (the engines live in a worker thread of THIS process, so the job limit covers all of their threads).
import http from 'node:http';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';

const arg = (k) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : ''; };
const port = Number(arg('port')), token = process.env.LI_TOKEN || '';
let wd = {}; try { wd = JSON.parse(process.env.LI_WD || '{}'); } catch (e) {}
const w = new Worker(path.join(path.dirname(fileURLToPath(import.meta.url)), 'translator-worker.mjs'), { workerData: Object.assign({}, wd, { role: 'engine' }) });
const waiting = new Map(); let seq = 0, dead = false;
w.on('message', (m) => { if (m && m.rid && waiting.has(m.rid)) { waiting.get(m.rid)(m); waiting.delete(m.rid); } });
const fail = (why) => { dead = true; for (const f of waiting.values()) f({ ok: false, code: 'engdead', text: why, info: {} }); waiting.clear(); setTimeout(() => process.exit(1), 200); };
w.on('error', (e) => fail('engine thread failed: ' + String((e && e.message) || e).slice(0, 200)));
w.on('exit', () => { if (!dead) fail('engine thread stopped'); });
const ask = (msg, ms) => new Promise((res) => { const rid = 'r' + (++seq); const to = setTimeout(() => { waiting.delete(rid); res({ ok: false, code: 'enghang', text: 'the engine did not answer in time', info: {} }); }, ms); waiting.set(rid, (m) => { clearTimeout(to); res(m); }); w.postMessage(Object.assign({ rid }, msg)); });
const readBody = (req) => new Promise((res) => { let b = ''; req.on('data', (d) => { b += d; if (b.length > 4e6) req.destroy(); }); req.on('end', () => res(b)); });
http.createServer(async (req, res) => {
  const send = (o, c = 200) => { res.writeHead(c, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  try {
    if (req.url === '/health') return send({ ok: true });
    if (req.headers['x-token'] !== token || !token) return send({ ok: false, text: 'denied' }, 403);
    const body = JSON.parse((await readBody(req)) || '{}');
    if (req.url === '/piece') return send(await ask({ piece: body }, 240000));
    if (req.url === '/mem') { const r = await ask({ memreport: true }, 20000); return send(r); }
    if (req.url === '/free') { await ask({ freemodels: true }, 30000); return send({ ok: true }); }
    send({ ok: false, text: 'unknown' }, 404);
  } catch (e) { send({ ok: false, text: String((e && e.message) || e).slice(0, 200) }, 500); }
}).listen(port, '127.0.0.1');

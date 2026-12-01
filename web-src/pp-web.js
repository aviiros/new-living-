/* Page reader with the PaddleOCR models, inside the page (Android): ONNX Runtime Web (WebAssembly), no server and no Python.
   PP-OCRv6 small (Latin scripts) + PP-OCRv5 mobile (Arabic). About 44 MB, downloaded once and kept on the phone (Cache Storage).
   window.liPP = { have(), prep(onProgress), page(canvas, lang) -> Promise<markdown>, stop() }                                   */
(function () {
  var HF = 'https://huggingface.co/PaddlePaddle/', VER = 'li-pp-v1';
  var F = {
    det6: ['PP-OCRv6_small_det_onnx', 9880512], rec6: ['PP-OCRv6_small_rec_onnx', 21159378],
    det5: ['PP-OCRv5_mobile_det_onnx', 4826518], recar: ['arabic_PP-OCRv5_mobile_rec_onnx', 7998947]
  };
  var Y = { det6: 'PP-OCRv6_small_det_onnx', rec6: 'PP-OCRv6_small_rec_onnx', det5: 'PP-OCRv5_mobile_det_onnx', recar: 'arabic_PP-OCRv5_mobile_rec_onnx' };
  var SPEC = { autoDet: 'latin' /* auto mode finds the lines once, with the Latin-pack detector (CI: small and degraded Arabic text is found far better than with the Arabic-pack one) */, pipelines: { latin: { det: 'det6', detYml: 'det6', rec: 'rec6', recYml: 'rec6' }, arabic: { det: 'det5', detYml: 'det5', rec: 'recar', recYml: 'recar', reverse: true } } };
  var ort = null, core = null, reader = null, sessions = {}, confs = {}, charsC = {}, buffers = {}, chain = Promise.resolve();
  function url(k, f) { return HF + F[k][0] + '/resolve/main/' + f; }
  function cache() { return (window.caches && caches.open) ? caches.open(VER) : Promise.reject(new Error('no-cache')); }
  // minimal reader of the parts of a PaddleOCR inference.yml that the reader needs (settings and the character list)
  function parseYml(t) {
    var out = { PostProcess: {} }, lines = String(t).replace(/\r/g, '').split('\n'), inPP = false, inDict = false, P = out.PostProcess;
    var unq = function (v) {
      v = v.trim();
      if (v[0] === "'" && v[v.length - 1] === "'" && v.length >= 2) return v.slice(1, -1).replace(/''/g, "'");
      if (v[0] === '"' && v[v.length - 1] === '"' && v.length >= 2) { try { return JSON.parse(v); } catch (e) { return v.slice(1, -1); } }
      return v;
    };
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i]; if (!l.trim()) continue;
      if (/^\S/.test(l)) { inPP = /^PostProcess\s*:/.test(l); inDict = false; continue; }
      if (!inPP) continue;
      var m = /^\s+([A-Za-z_]+)\s*:\s*(.*)$/.exec(l);
      if (m && !/^\s*-/.test(l)) {
        inDict = m[1] === 'character_dict'; if (inDict) { P.character_dict = []; continue; }
        var v = m[2].trim(); if (v !== '' && !isNaN(Number(v))) P[m[1]] = Number(v); else if (v !== '') P[m[1]] = unq(v);
        continue;
      }
      if (inDict) { var d = /^[ \t]*- ?(.*)$/.exec(l); if (d) P.character_dict.push(d[1].length && !d[1].trim() ? d[1] : unq(d[1])); }
    }
    return out;
  }
  function fetchTo(k, f, bytes, onP) {
    return cache().then(function (c) {
      var u = url(k, f);
      return c.match(u).then(function (hit) {
        if (hit) return hit.arrayBuffer();
        return fetch(u).then(function (r) {
          if (!r.ok) throw new Error('http ' + r.status);
          var total = Number(r.headers.get('content-length')) || bytes, got = 0, parts = [], rd = r.body && r.body.getReader ? r.body.getReader() : null;
          if (!rd) return r.arrayBuffer();
          var pump = function () { return rd.read().then(function (x) { if (x.done) return; parts.push(x.value); got += x.value.length; if (onP) onP(got, total); return pump(); }); };
          return pump().then(function () {
            var buf = new Uint8Array(got), o = 0; parts.forEach(function (p) { buf.set(p, o); o += p.length; });
            if (bytes && buf.length !== bytes) throw new Error('size ' + buf.length + ' != ' + bytes);
            return c.put(u, new Response(buf.buffer.slice(0), { headers: { 'content-length': String(buf.length) } })).then(function () { return buf.buffer; });
          });
        });
      });
    });
  }
  function have() {
    return cache().then(function (c) {
      return Promise.all(Object.keys(F).reduce(function (a, k) { return a.concat([c.match(url(k, 'inference.onnx')), c.match(url(k, 'inference.yml'))]); }, [])).then(function (r) { return r.every(Boolean); });
    }).catch(function () { return false; });
  }
  function prep(onP) {
    var keys = Object.keys(F), total = keys.reduce(function (s, k) { return s + F[k][1]; }, 0), done = 0;
    var next = function (i) {
      if (i >= keys.length) return Promise.resolve();
      var k = keys[i], base = done;
      return fetchTo(k, 'inference.yml', 0).then(function (t) { confs[k] = parseYml(new TextDecoder().decode(t)); })
        .then(function () { return fetchTo(k, 'inference.onnx', F[k][1], function (g) { if (onP) onP(Math.min(99, Math.round((base + g) / total * 100))); }); })
        .then(function (b) { buffers[k] = b; done += F[k][1]; return next(i + 1); });
    };
    return next(0).then(function () { return init(); });
  }
  function loadScript(src) { return new Promise(function (ok, no) { var s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = function () { no(new Error('script ' + src)); }; document.head.appendChild(s); }); }
  function init() {
    if (reader) return Promise.resolve();
    var base = (window.__ppBase || 'ort/');
    return (window.ort ? Promise.resolve() : loadScript(base + 'ort.wasm.min.js')).then(function () {
      ort = window.ort; ort.env.wasm.wasmPaths = new URL(base, document.baseURI).href; ort.env.wasm.numThreads = 1; ort.env.wasm.proxy = true; /* inference in a worker: the page never freezes */
      return import(new URL('pp-core.mjs', document.baseURI).href);
    }).then(function (m) {
      core = m;
      var ensure = function (k) { return buffers[k] ? Promise.resolve() : Promise.all([fetchTo(k, 'inference.onnx', F[k][1]), fetchTo(k, 'inference.yml', 0)]).then(function (r) { buffers[k] = r[0]; confs[k] = parseYml(new TextDecoder().decode(r[1])); }); };
      return Promise.all(Object.keys(F).map(ensure)).then(function () {
        reader = core.makeReader({
          Tensor: ort.Tensor,
          session: function (k) { return sessions[k] || (sessions[k] = ort.InferenceSession.create(buffers[k], { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }).catch(function (e) { if (!ort.env.wasm.proxy) throw e; ort.env.wasm.proxy = false; return ort.InferenceSession.create(buffers[k], { executionProviders: ['wasm'], graphOptimizationLevel: 'all' }); })); },
          chars: function (k) { return charsC[k] || (charsC[k] = core.charsOf(confs[k])); },
          conf: function (k) { return confs[k].PostProcess || {}; }
        });
      });
    });
  }
  var optX = null, last = null; // measuring only (scripts/test-pp-web.js): extra reader settings and the numbers of the last page
  // The picture for the reader: the page clean-up leaves a grey page as one byte per pixel (cv.__gray): no full-size RGBA copy is made for it.
  function image(cv) {
    if (cv.__gray && cv.__gray.length === cv.width * cv.height) return { w: cv.width, h: cv.height, gray: cv.__gray };
    var d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height); return { w: cv.width, h: cv.height, data: d.data };
  }
  // canvas (any size) -> markdown text, pages one after the other
  function page(cv, lang) {
    var run = function () {
      return init().then(function () {
        return reader(image(cv), lang || 'auto', optX ? Object.assign({}, SPEC, optX) : SPEC);
      }).then(function (r) { last = { ms: r.ms, dets: r.dets, recLines: r.recLines, recovered: r.recovered, lines: r.lines, script: r.script, w: r.w, h: r.h }; return r.md; });
    };
    var p = chain.then(run, run); chain = p.catch(function () {}); return p;
  }
  // the same, but the lines with their boxes: {w, h, rows:[{t, b:[x0,y0,x1,y1]}]}
  function lines(cv, lang) {
    var run = function () {
      return init().then(function () {
        return reader(image(cv), lang || 'auto', optX ? Object.assign({}, SPEC, optX) : SPEC);
      }).then(function (r) { return { w: r.w, h: r.h, rows: r.rows || [], script: r.script }; });
    };
    var p = chain.then(run, run); chain = p.catch(function () {}); return p;
  }
  // Stop queues behind any page being processed (never tears down a session mid-inference), then releases every ONNX session.
  var stopCount = 0;
  function stop() {
    var run = function () {
      var ss = sessions; sessions = {}; reader = null; buffers = {}; stopCount++;
      return Promise.all(Object.keys(ss).map(function (k) {
        return Promise.resolve(ss[k]).then(function (se) { return se && se.release ? se.release() : null; }).catch(function (e) { try { console.warn('ONNX release ' + k + ': ' + e); } catch (x) {} });
      }));
    };
    var p = chain.then(run, run); chain = p.catch(function () {}); return p;
  }
  window.liPP = { have: have, prep: prep, page: page, lines: lines, stop: stop, _stats: function () { return { sessions: Object.keys(sessions).length, stops: stopCount, buffers: Object.keys(buffers).length }; }, parseYml: parseYml, _F: F, _Y: Y, _set: function (o) { optX = o; }, _last: function () { return last; } };
})();

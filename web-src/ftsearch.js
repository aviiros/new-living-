/* Living Ideas: local full-text search engine (offline, no server).
   - Indexes the text of HTML / converted books once, in IndexedDB database "li-ft" (separate from the library data).
   - Dedupes identical content by text hash.
   - Search = tiny per-book vocabulary filter first, then a paragraph scan of only the candidate books.
   - Arabic is normalised only for matching (diacritics, tatweel, alef/ya/ta-marbuta variants); the original text is what is displayed. */
(function () {
  'use strict';
  var DB = null, REC = {}, LRU = [], VOC = null, busy = false, queue = [], listeners = [];
  var DIAC = /[ً-ٰٟـۖ-ۭ]/g;
  function norm(s) {
    s = String(s == null ? '' : s).toLowerCase();
    try { s = s.normalize('NFD').replace(/[̀-ͯ]/g, ''); } catch (e) {}
    return s.replace(DIAC, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/[ک]/g, 'ك').replace(/[ی]/g, 'ي')
      .replace(/[٠-٩]/g, function (c) { return String(c.charCodeAt(0) - 0x660); });
  }
  function hash(s) { var h = 5381, i = s.length; while (i) h = (h * 33) ^ s.charCodeAt(--i); return (h >>> 0).toString(36) + ':' + s.length; }
  // ---- storage ----
  function open() {
    if (DB) return DB;
    DB = new Promise(function (ok, no) {
      var r = indexedDB.open('li-ft', 1);
      r.onupgradeneeded = function () { var d = r.result; d.createObjectStore('c'); d.createObjectStore('v'); d.createObjectStore('m'); };
      r.onsuccess = function () { ok(r.result); }; r.onerror = function () { no(r.error); };
    });
    return DB;
  }
  function op(store, mode, fn) { return open().then(function (db) { return new Promise(function (ok, no) { var t = db.transaction(store, mode), s = t.objectStore(store), out = fn(s); t.oncomplete = function () { ok(out && typeof IDBRequest !== 'undefined' && out instanceof IDBRequest ? out.result : out); }; t.onerror = function () { no(t.error); }; t.onabort = function () { no(t.error); }; }); }); }
  function all(store) { return open().then(function (db) { return new Promise(function (ok, no) { var out = {}, r = db.transaction(store, 'readonly').objectStore(store).openCursor(); r.onsuccess = function () { var c = r.result; if (c) { out[c.key] = c.value; c.continue(); } else ok(out); }; r.onerror = function () { no(r.error); }; }); }); }
  // ---- extraction ----
  var BLOCK = 'p,li,blockquote,h1,h2,h3,h4,h5,h6,td,th,pre,dd,dt,figcaption,div';
  function extract(html, isTpl) {
    html = String(html).replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, ' ').replace(/(<img[^>]*?)\ssrc=(["'])data:[^"']*\2/gi, '$1');
    var doc = new DOMParser().parseFromString(html, 'text/html'), body = doc.body || doc.documentElement, paras = [], sec = [], secs = [], curLabel = '', curSec = -1, lastId = null, nl = 0;
    var els = body.querySelectorAll(BLOCK);
    for (var i = 0; i < els.length; i++) {
      var e = els[i];
      if (e.tagName === 'DIV' && e.querySelector(BLOCK)) continue;           // only leaf blocks
      if (e.closest('nav,#toc-list,[hidden],.li-ui')) continue;
      var t = (e.textContent || '').replace(/^\s+|\s+$/g, '');
      if (t.length < 2) continue;
      if (/^H[1-6]$/.test(e.tagName)) { curLabel = t.replace(/\s+/g, ' ').slice(0, 90); curSec = -1; }
      var idEl = e.id ? e : e.closest('[id]'), sid = idEl ? idEl.id : '';
      if (curSec < 0 || (isTpl && sid && sid !== lastId)) { secs.push({ id: sid || '', l: curLabel }); curSec = secs.length - 1; lastId = sid; }
      paras.push(t.slice(0, 6000)); sec.push(curSec); nl += t.length;
    }
    var ar = 0, la = 0, samp = paras.slice(0, 60).join(' ').slice(0, 6000); for (var k = 0; k < samp.length; k++) { var c = samp.charCodeAt(k); if (c >= 0x600 && c <= 0x6FF) ar++; else if ((c >= 65 && c <= 90) || (c >= 97 && c <= 122) || (c >= 0xC0 && c <= 0x24F)) la++; }
    return { paras: paras, sec: sec, secs: secs, n: nl, lang: ar > la ? 'ar' : 'la' };
  }
  function vocabOf(paras) { var seen = {}, out = [], re = /[^\s\u0000-/:-@[-`{-¿ -⁯،؛؟«»]+/g; paras.forEach(function (p) { var m, n = norm(p); while ((m = re.exec(n))) { var w = m[0]; if (w.length > 1 && w.length < 30 && !seen[w]) { seen[w] = 1; out.push(w); } } }); return ' ' + out.join(' '); }
  // ---- index maintenance ----
  function emit(st) { listeners.forEach(function (f) { try { f(st); } catch (e) {} }); }
  function on(f) { listeners.push(f); }
  function sigOf(b) { return (b.hash || '') + '|' + (b.bytes || 0) + '|' + (b.words || 0) + '|' + (b.tpl ? 1 : 0); }
  function indexable(b) { return (b.format === 'html' || b.format === 'epub') && !b.hidden; }
  function indexOne(b, getHtml) {
    return getHtml(b.id).then(function (html) {
      if (!html) throw new Error('empty');
      var x = extract(html, !!b.tpl), th = hash(x.paras.join('\n'));
      return op('c', 'readonly', function (s) { return s.get(th); }).then(function (have) {
        var w = have ? Promise.resolve() : op('c', 'readwrite', function (s) { s.put({ paras: x.paras, sec: x.sec, secs: x.secs, n: x.n, lang: x.lang }, th); }).then(function () { return op('v', 'readwrite', function (s) { s.put(vocabOf(x.paras), th); }); });
        return w.then(function () { return op('m', 'readwrite', function (s) { s.put({ sig: sigOf(b), th: th, lang: x.lang, n: x.n, tpl: !!b.tpl, t: Date.now() }, b.id); }); });
      });
    });
  }
  // sync(books, getHtml): index new/changed books, forget deleted ones, GC orphaned content. Safe to call often:
  // one worker drains a queue that every call refreshes, so overlapping calls never double-index or drop work.
  var idleP = null, getH = null, totalNow = 0, doneNow = 0;
  function work() {
    return new Promise(function (resolve) {
      var step = function () {
        var b = queue.shift();
        if (!b) { busy = false; VOC = null; emit({ state: 'ready', total: totalNow, done: totalNow }); return resolve(); }
        emit({ state: 'indexing', total: totalNow, done: doneNow, title: b.title });
        indexOne(b, getH).catch(function (e) { try { console.warn('li-ft index failed', b.id, e && e.message); } catch (x) {} }).then(function () { doneNow++; VOC = null; setTimeout(step, 30); });
      };
      step();
    });
  }
  function sync(books, getHtml) {
    var want = {}; books.forEach(function (b) { if (indexable(b)) want[b.id] = b; });
    getH = getHtml;
    return all('m').then(function (m) {
      var todo = [], gone = [];
      Object.keys(want).forEach(function (id) { if (!m[id] || m[id].sig !== sigOf(want[id])) todo.push(want[id]); });
      Object.keys(m).forEach(function (id) { if (!want[id]) gone.push(id); });
      totalNow = Object.keys(want).length; doneNow = totalNow - todo.length;
      var del = gone.length ? op('m', 'readwrite', function (s) { gone.forEach(function (id) { s.delete(id); }); }).then(gc) : Promise.resolve();
      return del.then(function () {
        queue = todo;
        if (!todo.length && !busy) { emit({ state: 'ready', total: totalNow, done: totalNow }); return { total: totalNow, todo: 0 }; }
        if (!busy) { busy = true; idleP = work(); }
        return idleP.then(function () { return { total: totalNow, todo: 0 }; });
      });
    });
  }
  function gc() { return all('m').then(function (m) { var used = {}; Object.keys(m).forEach(function (k) { used[m[k].th] = 1; }); return open().then(function (db) { return new Promise(function (ok) { var t = db.transaction(['c', 'v'], 'readwrite'), r = t.objectStore('c').openKeyCursor(); r.onsuccess = function () { var c = r.result; if (c) { if (!used[c.key]) { t.objectStore('c').delete(c.key); t.objectStore('v').delete(c.key); delete REC[c.key]; } c.continue(); } }; t.oncomplete = ok; t.onerror = ok; }); }); }); }
  function status() { return all('m').then(function (m) { return { books: Object.keys(m).length }; }); }
  // ---- search ----
  function loadRec(th) {
    if (REC[th]) { LRU = LRU.filter(function (k) { return k !== th; }); LRU.push(th); return Promise.resolve(REC[th]); }
    return op('c', 'readonly', function (s) { return s.get(th); }).then(function (r) { if (!r) return null; r.nn = r.paras.map(norm); REC[th] = r; LRU.push(th); while (LRU.length > 5) delete REC[LRU.shift()]; return r; });
  }
  function termRe(t) {   // regex that finds an (accent / hamza / diacritic-insensitive) term in the ORIGINAL text, for highlighting
    var cls = { 'ا': '[اأإآٱ]', 'ي': '[يىئی]', 'ه': '[هة]', 'و': '[وؤ]', 'ك': '[كک]' };
    var lat = { a: 'aàáâãäå', e: 'eèéêë', i: 'iìíîï', o: 'oòóôõö', u: 'uùúûü', c: 'cç', n: 'nñ' };
    var out = '', ign = '[ً-ٰٟـ̀-ͯ]*';
    for (var i = 0; i < t.length; i++) { var ch = t[i]; out += (cls[ch] || (lat[ch] ? '[' + lat[ch] + ch.toUpperCase() + ']' : ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))) + ign; }
    return out;
  }
  function parseQ(q) { var phrase = /^"(.+)"$/.exec(q.trim()), terms = norm(phrase ? phrase[1] : q).split(/[\s،,;:!?()\[\]{}"«»]+/).filter(function (t) { return t.length > 0; }).slice(0, 8); return { terms: terms, phrase: !!phrase && terms.length > 1, text: phrase ? norm(phrase[1]).replace(/\s+/g, ' ').trim() : '' }; }
  function loadVoc() { if (VOC) return Promise.resolve(VOC); return all('v').then(function (v) { return (VOC = v); }); }
  // search(q, {books:[book...] (already filtered by the UI), limit, perBook, onPart})
  function search(q, o) {
    o = o || {}; var P = parseQ(q), limit = o.limit || 250, perBook = o.perBook || 25, t0 = Date.now();
    if (!P.terms.length || (P.terms.length === 1 && P.terms[0].length < 2)) return Promise.resolve({ results: [], ms: 0, books: 0, scanned: 0 });
    return Promise.all([all('m'), loadVoc()]).then(function (a) {
      var m = a[0], voc = a[1], cand = [];
      (o.books || []).forEach(function (b) { var e = m[b.id]; if (!e) return; var v = voc[e.th] || ''; var okAll = P.terms.every(function (t) { return v.indexOf(t) >= 0; }); if (okAll) cand.push({ b: b, e: e }); });
      var tq = norm(q); cand.sort(function (x, y) { var sx = norm(x.b.title + ' ' + x.b.author).indexOf(tq) >= 0 ? 0 : 1, sy = norm(y.b.title + ' ' + y.b.author).indexOf(tq) >= 0 ? 0 : 1; return sx - sy; });
      var out = [], scanned = 0, i = 0, seenTh = {};
      var next = function () {
        if (i >= cand.length || out.length >= limit) return { results: out, ms: Date.now() - t0, books: cand.length, scanned: scanned };
        var c = cand[i++]; if (seenTh[c.e.th + c.b.id]) return next();
        return loadRec(c.e.th).then(function (r) {
          if (r) {
            scanned++; var hits = 0, tot = r.nn.length, acc = 0;
            for (var p = 0; p < tot && hits < perBook && out.length < limit; p++) {
              var n = r.nn[p], ok = true, pos = -1;
              if (P.phrase) { pos = n.replace(/\s+/g, ' ').indexOf(P.text); ok = pos >= 0; pos = ok ? n.indexOf(P.terms[0]) : -1; } else { for (var k = 0; k < P.terms.length; k++) { var ix = n.indexOf(P.terms[k]); if (ix < 0) { ok = false; break; } if (k === 0) pos = ix; } }
              if (ok) { hits++; out.push({ bid: c.b.id, b: c.b, th: c.e.th, pi: p, para: r.paras[p], label: (r.secs[r.sec[p]] || {}).l || '', secId: (r.secs[r.sec[p]] || {}).id || '', pct: tot > 1 ? Math.round(p / (tot - 1) * 1000) / 10 : 0, lang: c.e.lang, terms: P.terms, tpl: !!c.b.tpl }); }
            }
          }
          return next();
        });
      };
      return next();
    });
  }
  // build highlighted snippet pieces from the original paragraph
  function snippet(res, width) {
    width = width || 90; var p = res.para.replace(/\s+/g, ' '), best = -1, bl = 0;
    res.terms.forEach(function (t) { var m = new RegExp(termRe(t), 'i').exec(p); if (m && (best < 0 || m.index < best)) { best = m.index; bl = m[0].length; } });
    if (best < 0) best = 0;
    var s = Math.max(0, best - width), e = Math.min(p.length, best + bl + width), cut = p.slice(s, e), pieces = [], re = new RegExp('(' + res.terms.map(termRe).join('|') + ')', 'gi'), last = 0, m;
    while ((m = re.exec(cut)) && m[0].length) { if (m.index > last) pieces.push([cut.slice(last, m.index), 0]); pieces.push([m[0], 1]); last = m.index + m[0].length; }
    if (last < cut.length) pieces.push([cut.slice(last), 0]);
    return { pre: s > 0, post: e < p.length, pieces: pieces };
  }
  // the "go" object the library hands to openBook so the reader lands on the exact passage
  function target(res) {
    if (res.tpl && res.secId) return { section: res.secId };
    var p = res.para, best = -1; res.terms.forEach(function (t) { var m = new RegExp(termRe(t), 'i').exec(p); if (m && (best < 0 || m.index < best)) best = m.index; }); if (best < 0) best = 0;
    var q = p.slice(best, best + 70).replace(/\s+$/, '');
    return { annot: { id: 'sr', type: 'sr', quote: q, prefix: '', pct: res.pct } };
  }
  window.LiFT = { norm: norm, extract: extract, sync: sync, search: search, snippet: snippet, target: target, on: on, status: status, _hash: hash, _vocab: vocabOf };
})();

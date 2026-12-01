/* Text preparation and voice choice for reading aloud (Arabic first). One helper for the in-book reader (dock.js) and the audiobook player of PDFs.
   window.liTtsPrep = { prepare(text), chunks(text, max), lang(text, fallback), pickVoice(voices, lang, saved), rank(voice, lang) } */
(function (root) {
  var AR_L = /[ء-يٮ-ۓۺ-ۿݐ-ݿ]/g, LA_L = /[A-Za-zÀ-ɏ]/g;
  // Clean the text so the voice does not stumble: presentation forms -> real letters, no tatweel / Quranic marks / invisible characters,
  // tidy punctuation spacing, repeated marks collapsed.
  function prepare(t) {
    t = String(t == null ? '' : t).normalize('NFKC');
    t = t.replace(/[­​-‏‪-‮⁦-⁩﻿]/g, '')       // soft hyphen, zero-width and direction marks
      .replace(/[ـۖ-ۭ]/g, '')                                              // tatweel, Quranic annotation signs
      .replace(/([A-Za-zÀ-ɏ])-\s*\n\s*([a-zà-ɏ])/g, '$1$2')           // hyphenated line break inside a Latin word
      .replace(/[ \t  - ]+/g, ' ')
      .replace(/\s*\n\s*/g, '\n')
      .replace(/([.!?؟۔…،؛,;:])\1{1,}/g, function (m, c) { return c === '.' && m.length >= 3 ? '…' : c; })  // "!!!" -> "!", "..." -> "…"
      .replace(/[\*_=~#]{3,}|[-–—]{3,}|[•·▪■□●○◦]{1,}/g, ' ')                  // rules and bullet marks
      .replace(/\s+([.!?؟۔…،؛,;:])/g, '$1')                                // no space before punctuation
      .replace(/([!?\u061F\u06D4\u2026\u060C\u061B;])(?=[^\s\d"'\u00BB)\]\u2026.!?\u061F\u060C\u061B])/g, '$1 ')   // a space after it
      .replace(/\.(?=[^\sA-Za-z0-9"'\u00BB)\]\u2026.!?\u061F\u060C\u061B])/g, '. ')   // a full stop before Arabic text; not inside 3.14 or www.site.com
      .replace(/ {2,}/g, ' ').trim();
    // a line that ends without any mark is a sentence boundary for the voice (headings, list items): give it a full stop
    t = t.replace(/([^\s.!?\u061F\u06D4\u2026\u060C\u061B,;:\u201D"\u00BB)\]])\n(?=\S)/g, '$1.\n');
    AR_L.lastIndex = 0;
    return t.replace(/\n/g, ' ').replace(/ {2,}/g, ' ').trim();
  }
  var END = /[.!?؟۔…]/;
  // Sentences, then pieces of at most `max` characters (soft cut at an Arabic or Latin comma/semicolon, else a space). A full stop inside a number
  // (3.14), an address (a.b.com) or after a single letter / common abbreviation is not a boundary.
  function chunks(t, max) {
    max = max || 220; t = prepare(t); var s = [], i = 0, st = 0, n = t.length;
    for (; i < n; i++) {
      var c = t[i]; if (!END.test(c)) continue;
      var j = i; while (j + 1 < n && (END.test(t[j + 1]) || /["'»)\]”]/.test(t[j + 1]))) j++;
      var nx = t[j + 1];
      if (c === '.' && j === i) {
        if (/\d/.test(t[i - 1] || '') && /\d/.test(nx || '')) continue;                    // 3.14
        if (nx && !/\s/.test(nx)) continue;                                                  // a.b.com
        var w = (t.slice(st, i).match(/(\S+)$/) || [''])[0].toLowerCase();
        if (/^(mr|mrs|ms|dr|prof|sr|jr|st|vs|etc|no|fig|vol|pp|p|e\.g|i\.e|د|أ|م)$/.test(w) || /^[a-zء-ي]$/.test(w)) continue; // Dr. / a. / د.
      }
      if (nx && !/\s/.test(nx) && j === i && !/[.!?؟۔…]/.test(nx)) continue;
      s.push(t.slice(st, j + 1).trim()); st = j + 1; i = j;
    }
    if (t.slice(st).trim()) s.push(t.slice(st).trim());
    var out = [], cur = '';
    var push = function (x) { x = x.trim(); if (x) out.push(x); };
    s.forEach(function (x) {
      while (x.length > max) {                                                               // long sentence: cut at a comma first
        var seg = x.slice(0, max), cut = Math.max(seg.lastIndexOf('،'), seg.lastIndexOf(','), seg.lastIndexOf('؛'), seg.lastIndexOf(';'), seg.lastIndexOf(':'));
        if (cut < max * 0.4) cut = seg.lastIndexOf(' '); if (cut < max * 0.3) cut = max - 1;
        if (cur) { push(cur); cur = ''; } push(x.slice(0, cut + 1)); x = x.slice(cut + 1).trim();
      }
      if (cur && (cur + ' ' + x).length > max) { push(cur); cur = x; } else cur = cur ? cur + ' ' + x : x;
    });
    push(cur);
    return out.filter(function (x) { return /[A-Za-z0-9À-ɏ؀-ۿ]/.test(x); });
  }
  // Language of a piece of text: Arabic when at least a third of its letters are Arabic; otherwise the book's own Latin language.
  function lang(t, fallback) {
    t = String(t || ''); var a = (t.match(AR_L) || []).length, l = (t.match(LA_L) || []).length, fb = String(fallback || 'en').slice(0, 2).toLowerCase();
    if (a + l === 0) return fb;
    if (a / (a + l) >= 0.34) return 'ar';
    return fb === 'ar' ? 'en' : fb;
  }
  // Voice order for a language: the person's saved voice, then an offline voice (the app works without internet), then a better-quality one, then the usual region.
  var REG = { ar: ['ar-sa', 'ar-eg', 'ar-xa', 'ar-ae'], en: ['en-us', 'en-gb'], fr: ['fr-fr'], es: ['es-es', 'es-us'], it: ['it-it'], id: ['id-id'] };
  function rank(v, lg) {
    var n = (v.name || '').toLowerCase(), l = (v.lang || '').toLowerCase().replace('_', '-'), sc = 0;
    if (v.localService === true || /local|offline/.test(n)) sc += 4;
    if (/network|online/.test(n) && v.localService !== true) sc -= 1;
    if (/enhanced|premium|natural|neural|wavenet/.test(n)) sc += 2;
    var r = (REG[lg] || []).indexOf(l); if (r >= 0) sc += 1 - r * 0.1;
    return sc;
  }
  function pickVoice(voices, lg, saved) {
    var vs = (voices || []).filter(function (v) { return (v.lang || '').toLowerCase().replace('_', '-').indexOf(lg) === 0; }); if (!vs.length) return null;
    var s = saved && vs.filter(function (v) { return v.name === saved; })[0]; if (s) return s;
    return vs.map(function (v, i) { return [v, rank(v, lg), i]; }).sort(function (a, b) { return b[1] - a[1] || a[2] - b[2]; })[0][0];
  }
  root.liTtsPrep = { prepare: prepare, chunks: chunks, lang: lang, pickVoice: pickVoice, rank: rank };
})(typeof window !== 'undefined' ? window : globalThis);

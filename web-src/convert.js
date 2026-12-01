/* Living Ideas — turn Word (.docx) and PDF files into reflowable HTML books.
   Uses the same page shell as EPUB books, so every reader feature (notes, highlights, themes,
   text size, contents, translation) works on the result. */
(function () {
  var F = window.__FMT; if (!F) return;
  var esc = F.esc, isArabic = F.isArabic, shell = F.shell;
  var NS_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

  // =====================================================================  DOCX
  function kids(el, name) { var o = []; for (var n = el && el.firstElementChild; n; n = n.nextElementSibling) if (!name || n.localName === name) o.push(n); return o; }
  function kid(el, name) { return kids(el, name)[0] || null; }
  function wattr(el, name) { if (!el) return null; return el.getAttributeNS(NS_W, name) || el.getAttribute('w:' + name); }
  function rattr(el, name) { if (!el) return null; for (var i = 0; i < el.attributes.length; i++) if (el.attributes[i].localName === name && /relationships/.test(el.attributes[i].namespaceURI || '')) return el.attributes[i].value; return el.getAttribute('r:' + name); }
  function on(el) { if (!el) return false; var v = wattr(el, 'val'); return !(v === '0' || v === 'false' || v === 'off' || v === 'none'); }

  function docxToHtml(buf, name) {
    var zip, rels = {}, nums = {}, styles = {}, foot = {}, images = {}, imgCount = 0;
    var parse = function (s) { return s ? new DOMParser().parseFromString(s, 'application/xml') : null; };
    return JSZip.loadAsync(buf).then(function (z) {
      zip = z; if (!zip.file('word/document.xml')) throw new Error('nodoc');
      var rd = function (n) { return zip.file(n) ? zip.file(n).async('string') : Promise.resolve(''); };
      return Promise.all([rd('word/document.xml'), rd('word/_rels/document.xml.rels'), rd('word/numbering.xml'), rd('word/styles.xml'), rd('docProps/core.xml'), rd('word/footnotes.xml')]);
    }).then(function (r) {
      var doc = parse(r[0]), relDoc = parse(r[1]), numDoc = parse(r[2]), styDoc = parse(r[3]), core = parse(r[4]), fnDoc = parse(r[5]);
      if (!doc || doc.getElementsByTagName('parsererror').length) throw new Error('bad');
      if (relDoc) kids(relDoc.documentElement, 'Relationship').forEach(function (e) { rels[e.getAttribute('Id')] = { t: e.getAttribute('Target'), m: e.getAttribute('TargetMode') }; });
      if (styDoc) kids(styDoc.documentElement, 'style').forEach(function (s) {
        var id = wattr(s, 'styleId'), nm = kid(s, 'name'), ppr = kid(s, 'pPr'), ol = ppr && kid(ppr, 'outlineLvl');
        styles[id] = { name: (nm && wattr(nm, 'val') || '').toLowerCase(), outline: ol ? +wattr(ol, 'val') : null, based: (kid(s, 'basedOn') && wattr(kid(s, 'basedOn'), 'val')) || null };
      });
      if (numDoc) {
        var abs = {}; kids(numDoc.documentElement, 'abstractNum').forEach(function (a) { var lv = {}; kids(a, 'lvl').forEach(function (l) { var f = kid(l, 'numFmt'); lv[wattr(l, 'ilvl')] = f ? wattr(f, 'val') : 'decimal'; }); abs[wattr(a, 'abstractNumId')] = lv; });
        kids(numDoc.documentElement, 'num').forEach(function (n) { var a = kid(n, 'abstractNumId'); nums[wattr(n, 'numId')] = a ? abs[wattr(a, 'val')] || {} : {}; });
      }
      var fnList = [];
      var fnText = function (id) { return foot[id] || ''; };
      // footnotes
      var fnProm = Promise.resolve();
      var ctx = { footRefs: [] };
      if (fnDoc) kids(fnDoc.documentElement, 'footnote').forEach(function (f) { var id = wattr(f, 'id'); if (+id > 0) foot[id] = kids(f, 'p').map(function (p) { return textOf(p); }).join(' ').trim(); });

      function textOf(p) { var s = ''; (function walk(n) { for (var c = n.firstElementChild; c; c = c.nextElementSibling) { if (c.localName === 't') s += c.textContent; else if (c.localName === 'tab') s += ' '; else if (c.localName !== 'instrText' && c.localName !== 'del') walk(c); } })(p); return s; }

      function styleLevel(id) {
        var guard = 0; while (id && styles[id] && guard++ < 8) { var s = styles[id]; var m = /^heading\s*(\d)/.exec(s.name) || /^(title)$/.exec(s.name); if (m) return m[1] === 'title' ? 1 : Math.min(+m[1], 4); if (/^subtitle$/.test(s.name)) return 2; if (s.outline != null && s.outline < 4) return s.outline + 1; id = s.based; }
        return 0;
      }
      function imgHtml(blip) {
        var rid = rattr(blip, 'embed'), rel = rels[rid]; if (!rel) return '';
        var path = 'word/' + rel.t.replace(/^\//, '').replace(/^word\//, ''); var key = 'IMG' + (imgCount++);
        images[key] = zip.file(path) ? zip.file(path).async('blob').then(F.typedImage).then(function (t) { return t && t.blob.size < 6e6 ? F.toDataURL(t.blob) : ''; }).catch(function () { return ''; }) : Promise.resolve('');
        return '<!--' + key + '-->';
      }
      function runsHtml(p) {
        var out = '', pending = null;
        var flush = function () { if (pending) { out += wrap(pending.t, pending.f); pending = null; } };
        var wrap = function (t, f) { if (!t) return ''; var h = esc(t).replace(/\t/g, ' '); if (f.sup) h = '<sup>' + h + '</sup>'; else if (f.sub) h = '<sub>' + h + '</sub>'; if (f.b) h = '<strong>' + h + '</strong>'; if (f.i) h = '<em>' + h + '</em>'; if (f.u) h = '<u>' + h + '</u>'; if (f.s) h = '<s>' + h + '</s>'; return h; };
        var add = function (t, f) { var k = [f.b, f.i, f.u, f.s, f.sup, f.sub].join(); if (pending && pending.k === k) pending.t += t; else { flush(); pending = { t: t, f: f, k: k }; } };
        (function walk(n, link) {
          for (var c = n.firstElementChild; c; c = c.nextElementSibling) {
            var ln = c.localName;
            if (ln === 'r') {
              var rpr = kid(c, 'rPr'), f = { b: rpr && on(kid(rpr, 'b')), i: rpr && on(kid(rpr, 'i')), u: rpr && on(kid(rpr, 'u')), s: rpr && on(kid(rpr, 'strike')) };
              var va = rpr && kid(rpr, 'vertAlign'); if (va) { var v = wattr(va, 'val'); f.sup = v === 'superscript'; f.sub = v === 'subscript'; }
              kids(c).forEach(function (x) {
                var xn = x.localName;
                if (xn === 't') add(x.textContent, f);
                else if (xn === 'tab') add(' ', f);
                else if (xn === 'br') { if (wattr(x, 'type') !== 'page') { flush(); out += '<br>'; } }
                else if (xn === 'footnoteReference') { var id = wattr(x, 'id'); if (foot[id]) { ctx.footRefs.push(id); flush(); out += '<sup><a href="#fn' + id + '" id="fr' + id + '">[' + ctx.footRefs.length + ']</a></sup>'; } }
                else if (xn === 'drawing' || xn === 'pict') { var bl = x.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/main', 'blip')[0]; if (bl) { flush(); out += imgHtml(bl); } }
              });
            } else if (ln === 'hyperlink') {
              var rid = rattr(c, 'id'), tgt = rid && rels[rid] && rels[rid].m === 'External' ? rels[rid].t : '';
              flush(); var before = out; out = ''; walk(c); flush(); var inner = out; out = before + (inner && /^(https?:|mailto:)/i.test(tgt) ? '<a href="' + esc(tgt) + '">' + inner + '</a>' : inner);
            } else if (ln === 'ins' || ln === 'smartTag' || ln === 'fldSimple' || ln === 'sdt' || ln === 'sdtContent' || ln === 'customXml') walk(c);
          }
        })(p);
        flush(); return out;
      }

      var blocks = [], listStack = [];
      var closeLists = function () { while (listStack.length) blocks.push('</' + listStack.pop().tag + '>'); };
      function para(p, inCell) {
        var ppr = kid(p, 'pPr'), sid = ppr && kid(ppr, 'pStyle') ? wattr(kid(ppr, 'pStyle'), 'val') : null;
        var lvl = styleLevel(sid), ol = ppr && kid(ppr, 'outlineLvl'); if (!lvl && ol) lvl = Math.min(+wattr(ol, 'val') + 1, 4);
        var h = runsHtml(p), plain = textOf(p).trim(), rtl = ppr && kid(ppr, 'bidi') && on(kid(ppr, 'bidi'));
        var num = ppr && kid(ppr, 'numPr'), dir = rtl ? ' dir="rtl"' : ' dir="auto"';
        if (!plain && !/<!--IMG|<br>/.test(h)) return inCell ? '' : (closeLists(), '');
        if (inCell) return '<span' + dir + '>' + h + '</span>';
        if (lvl && plain && plain.length < 300) { closeLists(); var l = Math.min(lvl, 3) + (lvl >= 1 ? 0 : 0); return '<h' + l + dir + (styles[sid] && /^title$/.test(styles[sid].name) ? ' class="doc-title"' : '') + ' data-lv="' + lvl + '">' + h.replace(/<\/?strong>/g, '') + '</h' + l + '>'; }
        if (num && kid(num, 'numId') && wattr(kid(num, 'numId'), 'val') !== '0') {
          var nid = wattr(kid(num, 'numId'), 'val'), il = kid(num, 'ilvl') ? +wattr(kid(num, 'ilvl'), 'val') : 0, fmt = (nums[nid] || {})[il] || 'decimal', tag = fmt === 'bullet' ? 'ul' : 'ol';
          while (listStack.length > il + 1) blocks.push('</' + listStack.pop().tag + '>');
          while (listStack.length < il + 1) { listStack.push({ tag: tag }); blocks.push('<' + tag + '>'); }
          return '<li' + dir + '>' + h + '</li>';
        }
        closeLists();
        var q = styles[sid] && /quote/.test(styles[sid].name);
        return (q ? '<blockquote' : '<p') + dir + '>' + h + (q ? '</blockquote>' : '</p>');
      }
      function table(t) {
        closeLists(); var rows = kids(t, 'tr').map(function (tr) {
          return '<tr>' + kids(tr, 'tc').map(function (tc) {
            var pr = kid(tc, 'tcPr'), gs = pr && kid(pr, 'gridSpan'), span = gs ? ' colspan="' + wattr(gs, 'val') + '"' : '';
            var inner = []; kids(tc).forEach(function (x) { if (x.localName === 'p') { var s = para(x, true); if (s) inner.push(s); } else if (x.localName === 'tbl') inner.push('[table]'); });
            return '<td' + span + '>' + inner.join('<br>') + '</td>';
          }).join('') + '</tr>';
        }).join('');
        return '<div class="li-tbl"><table>' + rows + '</table></div>';
      }
      var body = kid(doc.documentElement, 'body');
      (function walkBody(n) {
        kids(n).forEach(function (c) {
          var ln = c.localName;
          if (ln === 'p') { var s = para(c, false); if (s) blocks.push(s); }
          else if (ln === 'tbl') blocks.push(table(c));
          else if (ln === 'sdt') { var sc = kid(c, 'sdtContent'); if (sc) walkBody(sc); }
        });
      })(body);
      closeLists();
      var keys = Object.keys(images);
      return Promise.all(keys.map(function (k) { return images[k]; })).then(function (vals) {
        var map = {}; keys.forEach(function (k, i) { map[k] = vals[i]; });
        var html = blocks.join('\n').replace(/<!--(IMG\d+)-->/g, function (all, k) { return map[k] ? '<img src="' + map[k] + '" alt="">' : ''; });
        // footnotes at the end
        if (ctx.footRefs.length) {
          var title = '';
          html += '\n<h2 dir="auto" data-lv="2">__FN__</h2>\n<ol class="fn">' + ctx.footRefs.map(function (id) { return '<li id="fn' + id + '" dir="auto">' + esc(fnText(id)) + ' <a href="#fr' + id + '">↩</a></li>'; }).join('') + '</ol>';
        }
        var tmeta = core && core.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/', 'title')[0], cmeta = core && core.getElementsByTagNameNS('http://purl.org/dc/elements/1.1/', 'creator')[0];
        var sample = html.replace(/<[^>]+>/g, ' ').slice(0, 6000), rtl = isArabic(sample);
        html = html.replace('__FN__', rtl ? 'الهوامش' : 'Notes');
        var title = (tmeta && tmeta.textContent.trim()) || '', first = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html);
        if (!title && first) title = first[1].replace(/<[^>]+>/g, '').trim();
        if (!title) title = String(name || '').replace(/\.[^.]+$/, '');
        return { html: finishBook(title, (cmeta && cmeta.textContent.trim()) || '', rtl, html), title: title, author: (cmeta && cmeta.textContent.trim()) || '', cover: null };
      });
    });
  }

  // Split flat HTML into chapters (at the top-level headings) and wrap it in the book shell.
  function finishBook(title, author, rtl, flatHtml, kind) { return bookPage(title, author, rtl, splitChapters(flatHtml), kind || 'DOCX'); }
  // ---- the finished book page: title page, contents, chapters, previous/next, responsive typography ----
  var BOOK_CSS = ':root{--ink:#1c2b33;--paper:#fbf7ec;--mute:rgba(90,84,66,.78);--line:rgba(130,112,80,.32);--acc:#a85a38}' +
    '*{box-sizing:border-box}html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}' +
    'body{margin:0;background:var(--paper);color:var(--ink);font-family:"Noto Naskh Arabic","Amiri","Traditional Arabic","Iowan Old Style","Palatino Linotype",Georgia,serif;font-size:clamp(17px,calc(15px + .55vw),21px);line-height:1.95;overflow-wrap:break-word;word-break:normal;text-rendering:optimizeLegibility}' +
    '.bk{max-width:42rem;margin:0 auto;padding:0 clamp(16px,5vw,36px)}' +
    '.bk-title{min-height:92vh;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;padding:12vh 0 8vh;border-bottom:1px solid var(--line)}' +
    '.bk-orn{width:64px;height:1px;background:var(--acc);margin:0 auto 26px;position:relative}.bk-orn:after{content:"";position:absolute;left:50%;top:-4px;width:9px;height:9px;margin-left:-4px;background:var(--acc);transform:rotate(45deg)}' +
    '.bk-title h1{font-size:clamp(1.9rem,6.4vw,3rem);line-height:1.3;margin:0 0 .5em;font-weight:700;text-wrap:balance}' +
    '.bk-by{font-size:1.2em;color:var(--acc);margin:0 0 1.2em}.bk-meta{font-size:.82em;opacity:.7;margin:0 0 2.2em}' +
    '.bk-go{display:inline-block;padding:.65em 2em;border:1px solid var(--acc);border-radius:999px;color:var(--acc);text-decoration:none;font-weight:700;font-size:.95em}.bk-go:active{opacity:.7}' +
    '.bk-toc{padding:44px 0 20px;border-bottom:1px solid var(--line)}.bk-toc h2{text-align:center;font-size:1.35em;margin:0 0 1em}' +
    '.bk-toc ol{list-style:none;margin:0;padding:0;counter-reset:c}.bk-toc li{counter-increment:c;border-bottom:1px dashed var(--line)}' +
    '.bk-toc a{display:flex;gap:.8em;align-items:baseline;padding:.55em .2em;color:inherit;text-decoration:none;font-size:.95em;line-height:1.6}.bk-toc a:before{content:counter(c);min-width:2em;text-align:center;opacity:.55;font-size:.85em}.bk-toc a:hover{color:var(--acc)}' +
    '.epub-ch{padding:54px 0 30px;border-bottom:1px solid var(--line);scroll-margin-top:12px}.epub-ch:last-of-type{border-bottom:0}' +
    '.bk-k{text-align:center;font-size:.78em;letter-spacing:.14em;text-transform:uppercase;color:var(--acc);margin:0 0 .6em;font-family:system-ui,"Segoe UI",sans-serif}' +
    'h1,h2,h3,h4{line-height:1.45;font-weight:700;text-wrap:balance}' +
    '.epub-ch>h1:first-child,.epub-ch>h2:first-child{text-align:center;font-size:1.75em;margin:.2em 0 1.1em}.epub-ch>h1:first-child:after,.epub-ch>h2:first-child:after{content:"";display:block;width:48px;height:1px;background:var(--acc);margin:.6em auto 0}' +
    'h1{font-size:1.6em;margin:1.6em 0 .6em}h2{font-size:1.35em;margin:1.7em 0 .5em}h3{font-size:1.15em;margin:1.5em 0 .4em}h4{font-size:1em;margin:1.3em 0 .3em}' +
    'p{margin:0 0 1.05em;text-align:justify;hyphens:auto;-webkit-hyphens:auto;orphans:3;widows:3}[dir=ltr] p+p{text-indent:0}' +
    'ul,ol{margin:0 0 1.1em;padding-inline-start:1.6em}li{margin:.25em 0}li>p{margin:0}' +
    'blockquote{margin:1.2em 0;padding:.2em 1.1em;border-inline-start:3px solid var(--acc);opacity:.92}' +
    'img,svg,video{max-width:100%;height:auto;display:block;margin:1.2em auto;border-radius:4px}figure{margin:1.2em 0}figcaption{text-align:center;font-size:.85em;opacity:.75}' +
    'pre,code{font-family:ui-monospace,Consolas,monospace;font-size:.85em;direction:ltr;text-align:left}pre{overflow:auto;padding:.8em 1em;border:1px solid var(--line);border-radius:8px;white-space:pre-wrap}' +
    'a{color:var(--acc)}hr{border:0;border-top:1px solid var(--line);margin:2em 0}' +
    '.bk-nav{display:flex;justify-content:space-between;gap:12px;margin:2.2em 0 0;padding-top:1.1em;border-top:1px solid var(--line);font-size:.88em;font-family:system-ui,"Segoe UI",Tahoma,sans-serif}' +
    '.bk-nav a{color:inherit;text-decoration:none;padding:.5em .9em;border:1px solid var(--line);border-radius:10px;max-width:46%;line-height:1.4;overflow:hidden;text-overflow:ellipsis}.bk-nav a:hover{border-color:var(--acc);color:var(--acc)}.bk-nav .up{margin:0 auto}' +
    '@media(max-width:520px){p{text-align:start}.bk-title{min-height:86vh}.epub-ch{padding-top:40px}}' +
    '@media print{.bk-title,.epub-ch{min-height:0;border:0;page-break-after:always}.bk-nav,.bk-go{display:none}body{font-size:12pt}}';
  function plainOf(h) { return String(h || '').replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;|&quot;/g, "'").replace(/\s+/g, ' ').trim(); }
  function bookPage(title, author, rtl, parts, kind) {
    var ar = !!rtl, T = function (a, e) { return ar ? a : e; }, N = function (n) { return ar ? String(n).replace(/\d/g, function (d) { return '٠١٢٣٤٥٦٧٨٩'[d]; }) : String(n); };
    var heads = parts.map(function (p, i) { var m = /<h[1-3][^>]*>([\s\S]*?)<\/h[1-3]>/i.exec(p); var t = m ? plainOf(m[1]) : ''; return t && t.length < 140 ? t : T('القسم ', 'Part ') + N(i + 1); });
    var words = plainOf(parts.join(' ')).split(' ').length, mins = Math.max(1, Math.round(words / (ar ? 180 : 230)));
    var h = ['<main class="bk">'];
    h.push('<header class="bk-title"><div class="bk-orn"></div><h1 dir="auto">' + esc(title) + '</h1>' + (author ? '<p class="bk-by" dir="auto">' + esc(author) + '</p>' : '') +
      '<p class="bk-meta">' + esc(kind) + ' · ' + N(parts.length) + ' ' + T(parts.length === 1 ? 'قسم' : 'أقسام', parts.length === 1 ? 'section' : 'sections') + ' · ' + T('نحو ', '~') + N(mins) + ' ' + T('دقيقة قراءة', 'min read') + '</p>' +
      '<a class="bk-go" href="#' + (parts.length > 1 ? 'toc' : 'ch1') + '">' + T('ابدأ القراءة', 'Start reading') + '</a></header>');
    if (parts.length > 1) h.push('<nav class="bk-toc" id="toc" aria-label="' + T('المحتويات', 'Contents') + '"><h2>' + T('المحتويات', 'Contents') + '</h2><ol>' + heads.map(function (t, i) { return '<li><a href="#ch' + (i + 1) + '" dir="auto">' + esc(t) + '</a></li>'; }).join('') + '</ol></nav>');
    parts.forEach(function (p, i) {
      var nav = '';
      if (parts.length > 1) nav = '<div class="bk-nav">' + (i > 0 ? '<a href="#ch' + i + '" dir="auto">' + (ar ? '→ ' : '← ') + esc(heads[i - 1]) + '</a>' : '<span></span>') + '<a class="up" href="#toc">' + T('المحتويات', 'Contents') + '</a>' + (i + 1 < parts.length ? '<a href="#ch' + (i + 2) + '" dir="auto">' + esc(heads[i + 1]) + (ar ? ' ←' : ' →') + '</a>' : '<span></span>') + '</div>';
      h.push('<section class="epub-ch" id="ch' + (i + 1) + '">' + p + nav + '</section>');
    });
    h.push('</main>');
    return shell(title, author, ar ? 'ar' : 'en', rtl, h.join('\n') + '<style>.li-tbl{overflow-x:auto;margin:1.2em 0;-webkit-overflow-scrolling:touch}.li-tbl table{border-collapse:collapse;width:100%;font-size:.88em;line-height:1.55}.li-tbl td,.li-tbl th{border:1px solid var(--line);padding:.4em .65em;vertical-align:top;text-align:start}.li-tbl th{font-weight:700;background:rgba(130,112,80,.1)}</style>', BOOK_CSS);
  }
  function splitChapters(html) {
    var re = /<h1(?![^>]*doc-title)[ >]/g, idx = [], m; while ((m = re.exec(html))) idx.push(m.index);
    var lvl = 'h1';
    if (idx.length < 2) { re = /<h2[ >]/g; idx = []; while ((m = re.exec(html))) idx.push(m.index); lvl = 'h2'; }
    if (idx.length < 2 || idx.length > 400) return [html];
    var out = [], pre = html.slice(0, idx[0]); if (pre.replace(/<[^>]+>/g, '').trim()) out.push(pre);
    idx.forEach(function (s, i) { out.push(html.slice(s, i + 1 < idx.length ? idx[i + 1] : html.length)); });
    return out;
  }

  // =====================================================================  PDF
  var pdfLib = null;
  // Workers loaded straight from a custom scheme (the Windows app) can silently fail, which makes pdf.js work on the page itself and freeze it. A blob copy always works.
  function blobUrl(path) { return fetch(path).then(function (r) { if (!r.ok) throw new Error('x'); return r.text(); }).then(function (t) { return URL.createObjectURL(new Blob([t], { type: 'text/javascript' })); }).catch(function () { return ''; }); }
  function loadPdfJs() {
    if (pdfLib) return Promise.resolve(pdfLib);
    if (window['pdfjs-dist/build/pdf']) { pdfLib = window['pdfjs-dist/build/pdf']; return Promise.resolve(pdfLib); }
    return new Promise(function (res, rej) {
      var s = document.createElement('script'); s.src = 'pdfjs/pdf.min.js'; s.onload = function () { pdfLib = window['pdfjs-dist/build/pdf']; pdfLib.GlobalWorkerOptions.workerSrc = 'pdfjs/pdf.worker.min.js'; blobUrl('pdfjs/pdf.worker.min.js').then(function (u) { if (u) pdfLib.GlobalWorkerOptions.workerSrc = u; res(pdfLib); }); }; s.onerror = function () { rej(new Error('pdfjs')); }; document.head.appendChild(s);
    });
  }
  var G = window.__PDFGEO, median = G.median, pageLines = G.pageLines, readingOrder = G.readingOrder;

  // ================= OCR: scanned / photographed pages -> text (works offline) =================
  var absUrl = function (u) { return new URL(u, location.href).href; };
  function loadTess() {
    if (window.Tesseract) return Promise.resolve();
    return new Promise(function (res, rej) { var sc = document.createElement('script'); sc.src = 'ocr/tesseract.min.js'; sc.onload = res; sc.onerror = function () { rej(new Error('ocr-missing')); }; document.head.appendChild(sc); });
  }
  function makeWorker(langs, onP) {
    return loadTess().then(function () { return blobUrl('ocr/worker.min.js'); }).then(function (wu) {
      return window.Tesseract.createWorker(langs, 1, { workerPath: wu || absUrl('ocr/worker.min.js'), corePath: absUrl('ocr/'), langPath: absUrl('ocr/lang/'), gzip: true, workerBlobURL: false, logger: function (m) { if (onP && m && m.status === 'recognizing text') onP(m.progress || 0); } });
    });
  }
  // Removes light watermarks, stamps and paper texture, keeping only the dark text.
  // Gentle page clean-up for the PaddleOCR reader (it likes grey pages): flatten uneven shading and stretch the contrast. No hard black/white cut.
  // ---- keeps the screen responsive: heavy pixel loops run in short slices
  function nextTick() { return new Promise(function (r) { setTimeout(r, 0); }); }
  function slices(total, fn) { // fn(a, b) over [0,total) in slices of about 12 ms
    return new Promise(function (res, rej) {
      var i = 0, step = Math.max(1, Math.round(total / 40));
      (function run() { var t0 = Date.now(); try { while (i < total && Date.now() - t0 < 12) { var e = Math.min(total, i + step); fn(i, e); i = e; } } catch (x) { rej(x); return; } if (i >= total) res(); else setTimeout(run, 0); })();
    });
  }
  // Is the rendered page really empty? Conservative on purpose: the paper level is the commonest brightness; a pixel counts as ink when it
  // differs from it by more than 8 levels (faint or small text still does), and the page is blank only when almost no pixel does.
  function isBlankCanvas(cv) {
    return new Promise(function (res) {
      try {
        var w = cv.width, h = cv.height, ctx = cv.getContext('2d'), hist = new Uint32Array(256), band = 64, bands = Math.ceil(h / band), n = w * h;
        if (!w || !h) return res(false);
        var lumAt = function (d, i) { return (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0; };
        slices(bands, function (a, b) { for (var k = a; k < b; k++) { var y0 = k * band, hh = Math.min(band, h - y0), d = ctx.getImageData(0, y0, w, hh).data; for (var i = 0; i < d.length; i += 16) hist[lumAt(d, i)]++; } }).then(function () {
          var bg = 0, m = 0; for (var v = 0; v < 256; v++) if (hist[v] > m) { m = hist[v]; bg = v; }
          // paper level = the most common brightness, then the brightest of its near neighbours (smooth shading)
          var ink = 0, limit = Math.max(40, Math.round(n * 0.00003));
          return slices(bands, function (a, b) { if (ink > limit) return; for (var k = a; k < b; k++) { var y0 = k * band, hh = Math.min(band, h - y0), d = ctx.getImageData(0, y0, w, hh).data; for (var i = 0; i < d.length; i += 4) { var df = lumAt(d, i) - bg; if (df > 8 || df < -8) ink++; } } }).then(function () { res(ink <= limit); });
        }).catch(function () { res(false); });
      } catch (e) { res(false); }
    });
  }
  window.liBlank = isBlankCanvas;
  window.liPrep = { enhance: enhanceAsync, scale: function (cv, side) { return scaleCv(cv, side || OCR_SIDE); }, side: function () { return OCR_SIDE; } }; // for the tests
  // Same clean-up as enhanceCanvas (paper-level flattening + contrast stretch), but in short slices so the page view never freezes.
  // opt.gray (Android reader): the cleaned page is NOT written back to the canvas; it stays as one byte per pixel in cv.__gray and the reader takes it from there
  // (no canvas rewrite, no second full-size RGBA copy). Without it the canvas is rewritten as before (Windows sends the canvas as PNG).
  function enhanceAsync(cv, opt) {
    var w = cv.width, h = cv.height, n = w * h, ctx, lum, hh = new Uint32Array(256), band = 64, bands = Math.ceil(h / band), keep = !!(opt && opt.gray);
    try { ctx = cv.getContext('2d'); lum = new Uint8Array(n); } catch (e) { return Promise.resolve(cv); }
    var B = Math.max(16, Math.round(Math.max(w, h) / 48)), gw = Math.ceil(w / B), gh = Math.ceil(h / B), g = new Float32Array(gw * gh);
    return slices(bands, function (a, b) { for (var k = a; k < b; k++) { var y0 = k * band, rows = Math.min(band, h - y0), d = ctx.getImageData(0, y0, w, rows).data, o = y0 * w; for (var i = 0, j = 0; i < d.length; i += 4, j++) lum[o + j] = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0; } })
    .then(function () {
      return slices(gh, function (a, b) { for (var y = a; y < b; y++) for (var x = 0; x < gw; x++) {
        var hist = new Uint32Array(256), cnt = 0, yy, xx; for (yy = y * B; yy < Math.min(h, y * B + B); yy += 2) for (xx = x * B; xx < Math.min(w, x * B + B); xx += 2) { hist[lum[yy * w + xx]]++; cnt++; }
        var acc = 0, lv = 255, tgt = cnt * 0.15; for (var k = 0; k < 256; k++) { acc += hist[k]; if (acc >= cnt - tgt) { lv = k; break; } } g[y * gw + x] = Math.max(60, lv);
      } });
    }).then(function () {
      // paper-level flattening in place (each pixel only reads its own old value, so no second buffer is needed)
      return slices(h, function (a, b) { for (var y = a; y < b; y++) { var fy = Math.min(gh - 1, Math.max(0, (y + 0.5) / B - 0.5)), y0 = fy | 0, y1 = Math.min(gh - 1, y0 + 1), ty = fy - y0;
        for (var x = 0; x < w; x++) { var fx = Math.min(gw - 1, Math.max(0, (x + 0.5) / B - 0.5)), x0 = fx | 0, x1 = Math.min(gw - 1, x0 + 1), tx = fx - x0;
          var bg = (g[y0 * gw + x0] * (1 - tx) + g[y0 * gw + x1] * tx) * (1 - ty) + (g[y1 * gw + x0] * (1 - tx) + g[y1 * gw + x1] * tx) * ty;
          var v = Math.min(255, lum[y * w + x] * 255 / bg) | 0; lum[y * w + x] = v; hh[v]++; } } });
    }).then(function () {
      var lo = 0, hi = 255, a2 = 0, i; for (i = 0; i < 256; i++) { a2 += hh[i]; if (a2 >= n * 0.005) { lo = i; break; } } a2 = 0; for (i = 255; i >= 0; i--) { a2 += hh[i]; if (a2 >= n * 0.30) { hi = i; break; } }
      if (hi - lo < 40) return cv; var sc = 255 / (hi - lo);
      if (keep) { // contrast stretch in place, result stays as grey bytes
        return slices(bands, function (a, b) { var e = Math.min(n, b * band * w); for (var q = a * band * w; q < e; q++) { var v2 = (lum[q] - lo) * sc; lum[q] = v2 < 0 ? 0 : v2 > 255 ? 255 : v2 | 0; } }).then(function () { cv.__gray = lum; return cv; });
      }
      return slices(bands, function (a, b) { for (var k = a; k < b; k++) { var y0 = k * band, rows = Math.min(band, h - y0), im = ctx.createImageData(w, rows), d = im.data, o = y0 * w; for (var i2 = 0, j = 0; i2 < d.length; i2 += 4, j++) { var q = Math.max(0, Math.min(255, (lum[o + j] - lo) * sc)) | 0; d[i2] = d[i2 + 1] = d[i2 + 2] = q; d[i2 + 3] = 255; } ctx.putImageData(im, 0, y0); } }).then(function () { return cv; });
    }).catch(function () { return cv; });
  }
  function enhanceCanvas(cv) {
    try {
      var w = cv.width, h = cv.height, ctx = cv.getContext('2d'), im = ctx.getImageData(0, 0, w, h), d = im.data, n = w * h, lum = new Uint8Array(n), i, j;
      for (i = 0, j = 0; j < n; i += 4, j++) lum[j] = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0;
      var B = Math.max(16, Math.round(Math.max(w, h) / 48)), gw = Math.ceil(w / B), gh = Math.ceil(h / B), g = new Float32Array(gw * gh), x, y;
      for (y = 0; y < gh; y++) for (x = 0; x < gw; x++) { // paper level of each block: a high percentile (text is dark, so the brightest pixels are the paper)
        var hist = new Uint32Array(256), cnt = 0, yy, xx; for (yy = y * B; yy < Math.min(h, y * B + B); yy += 2) for (xx = x * B; xx < Math.min(w, x * B + B); xx += 2) { hist[lum[yy * w + xx]]++; cnt++; }
        var acc = 0, lv = 255, tgt = cnt * 0.15; for (var k = 0; k < 256; k++) { acc += hist[k]; if (acc >= cnt - tgt) { lv = k; break; } } g[y * gw + x] = Math.max(60, lv);
      }
      var out = new Uint8Array(n), hh = new Uint32Array(256);
      for (y = 0; y < h; y++) { var fy = Math.min(gh - 1, Math.max(0, (y + 0.5) / B - 0.5)), y0 = fy | 0, y1 = Math.min(gh - 1, y0 + 1), ty = fy - y0;
        for (x = 0; x < w; x++) { var fx = Math.min(gw - 1, Math.max(0, (x + 0.5) / B - 0.5)), x0 = fx | 0, x1 = Math.min(gw - 1, x0 + 1), tx = fx - x0;
          var bg = (g[y0 * gw + x0] * (1 - tx) + g[y0 * gw + x1] * tx) * (1 - ty) + (g[y1 * gw + x0] * (1 - tx) + g[y1 * gw + x1] * tx) * ty;
          var v = Math.min(255, lum[y * w + x] * 255 / bg) | 0; out[y * w + x] = v; hh[v]++; } }
      var lo = 0, hi = 255, a2 = 0; for (i = 0; i < 256; i++) { a2 += hh[i]; if (a2 >= n * 0.005) { lo = i; break; } } a2 = 0; for (i = 255; i >= 0; i--) { a2 += hh[i]; if (a2 >= n * 0.30) { hi = i; break; } }
      if (hi - lo < 40) return cv; var sc = 255 / (hi - lo);
      for (i = 0, j = 0; j < n; i += 4, j++) { var q = Math.max(0, Math.min(255, (out[j] - lo) * sc)) | 0; d[i] = d[i + 1] = d[i + 2] = q; d[i + 3] = 255; }
      ctx.putImageData(im, 0, 0);
    } catch (e) { /* keep the page as it is */ }
    return cv;
  }
  function cleanCanvas(cv) {
    var w = cv.width, h = cv.height, ctx = cv.getContext('2d'), im = ctx.getImageData(0, 0, w, h), d = im.data, n = w * h, lum = new Uint8Array(n), hist = new Array(256).fill(0), i, j;
    for (i = 0, j = 0; j < n; i += 4, j++) { var l = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000 | 0; lum[j] = l; hist[l]++; }
    // three-class Otsu: dark text | watermark / shading | paper
    var P = new Array(257).fill(0), S = new Array(257).fill(0); for (i = 0; i < 256; i++) { P[i + 1] = P[i] + hist[i]; S[i + 1] = S[i] + i * hist[i]; }
    var tot = P[256], mt = S[256] / tot, best = -1, t1 = 90, t2 = 190;
    var cls = function (a, b) { var wgt = P[b] - P[a]; if (!wgt) return 0; var m = (S[b] - S[a]) / wgt; return wgt * (m - mt) * (m - mt); };
    for (var a = 20; a < 200; a += 2) for (var b = a + 12; b < 250; b += 2) { var v = cls(0, a) + cls(a, b) + cls(b, 256); if (v > best) { best = v; t1 = a; t2 = b; } }
    var T = Math.max(100, Math.min(175, Math.round(t1 + (t2 - t1) * 0.5)));
    for (i = 0, j = 0; j < n; i += 4, j++) {
      var mx = Math.max(d[i], d[i + 1], d[i + 2]), mn = Math.min(d[i], d[i + 1], d[i + 2]), dark = lum[j] < T && !(mx - mn > 50 && lum[j] > 60);
      var vv = dark ? 0 : 255; d[i] = d[i + 1] = d[i + 2] = vv; d[i + 3] = 255;
    }
    ctx.putImageData(im, 0, 0); return cv;
  }
  function drawBitmap(bm, maxSide) {
    var sc = Math.min(1.6, maxSide / Math.max(bm.width, bm.height)), cv = document.createElement('canvas'); cv.width = Math.max(1, Math.round(bm.width * sc)); cv.height = Math.max(1, Math.round(bm.height * sc));
    var c = cv.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, cv.width, cv.height); c.drawImage(bm, 0, 0, cv.width, cv.height); return cv;
  }
  function blobBitmap(b) { return (window.createImageBitmap ? createImageBitmap(b, { imageOrientation: 'from-image' }).catch(function () { return createImageBitmap(b); }) : Promise.reject(new Error('nobitmap'))); }
  var arRe = /[؀-ۿ]/g, laRe = /[A-Za-z]/g;
  // One recognised page -> paragraphs [{t, big}]
  function pageParas(data) {
    var out = [], lines = [];
    var blocks = data && data.blocks;
    if (blocks && blocks.length) {
      blocks.forEach(function (bk) { (bk.paragraphs || []).forEach(function (pa) {
        var ls = (pa.lines || []).map(function (ln) { var bb = ln.bbox || {}; return { t: String(ln.text || '').replace(/\s+/g, ' ').trim(), h: (bb.y1 || 0) - (bb.y0 || 0) }; }).filter(function (x) { return x.t; });
        if (ls.length) { out.push({ ls: ls }); ls.forEach(function (x) { if (x.h > 0) lines.push(x.h); }); }
      }); });
    }
    if (!out.length) { String((data && data.text) || '').split(/\n\s*\n/).forEach(function (blk) { var ls = blk.split('\n').map(function (t) { return { t: t.replace(/\s+/g, ' ').trim(), h: 0 }; }).filter(function (x) { return x.t; }); if (ls.length) out.push({ ls: ls }); }); }
    var med = median(lines) || 0;
    return out.map(function (pa) {
      var txt = '', hs = pa.ls.map(function (x) { return x.h; }).filter(Boolean);
      pa.ls.forEach(function (x, i) { if (!i) txt = x.t; else if (/[A-Za-z]-$/.test(txt) && /^[a-z]/.test(x.t)) txt = txt.slice(0, -1) + x.t; else txt += ' ' + x.t; });
      var ph = median(hs) || 0;
      return { t: txt.trim(), big: !!(med && ph && ph > med * 1.3 && pa.ls.length <= 3 && txt.length < 120) };
    }).filter(function (x) { var L = (x.t.match(arRe) || []).length + (x.t.match(laRe) || []).length; return L >= 2 && !/^[\d\s.\-–—]+$/.test(x.t); });
  }
  function ocrBuild(pagesParas) {
    var items = [], last = null;
    pagesParas.forEach(function (pp, pi) {
      pp.forEach(function (x, k) {
        var txt = String(x.t || '').normalize('NFKC').replace(/[|¦]+/g, ' ').replace(/\s+/g, ' ').trim(); if (!txt) return;
        if (x.big) { items.push({ txt: txt, head: true, lvl: 2, page: pi + 1 }); last = null; return; }
        if (last && k === 0 && !/[.!?؟:…"”»)\]]$/.test(last.txt) && !last.head) { last.txt += ' ' + txt; return; }
        last = { txt: txt, page: pi + 1 }; items.push(last);
      });
    });
    return { items: items, text: items.map(function (o) { return o.txt; }).join('\n'), firstHeading: (items.filter(function (o) { return o.head; })[0] || {}).txt || '', outline: [] };
  }
  // Picks the OCR language pack from the first recognised page (Arabic letters, or common words of each Latin language).
  var STOP = { eng: /\b(the|and|of|to|is|that|with|for|are|was)\b/gi, fra: /\b(le|la|les|des|est|une|et|que|pour|dans|qui)\b/gi, spa: /\b(el|los|las|del|una|que|por|con|para|es|se)\b/gi, ita: /\b(il|gli|della|che|per|con|una|sono|non|di|le)\b/gi, ind: /\b(yang|dan|di|ini|itu|dengan|untuk|dari|pada|adalah)\b/gi };
  function detectLang(tx) {
    if (!tx || tx.length < 60) return '';
    var a = (tx.match(arRe) || []).length, l = (tx.match(laRe) || []).length;
    if (a > l) return 'ara+eng';
    var best = 'eng', bs = -1; Object.keys(STOP).forEach(function (k) { var c = (tx.match(STOP[k]) || []).length; if (c > bs) { bs = c; best = k; } });
    return bs >= 3 ? (best === 'eng' ? 'eng' : best + '+eng') : 'ara+eng+fra+spa+ita+ind';
  }
  // ---- Local AI reading (Windows only): the Nuqta model reads Arabic and English pages much more accurately than the built-in reader ----
  function aiAvail() { var D = window.liDesk; return !!(D && D.ocrPage && D.ocrStatus); }
  // Android: the same PaddleOCR models run inside the page (pp-web.js, ONNX Runtime Web)
  function webAvail() { return !window.liDesk && !!(window.liPP && window.WebAssembly); }
  function whyMsg(e) { var m = e && (e.message || e.name) ? String(e.message || e.name) : String(e || ''); return m.replace(/\s+/g, ' ').slice(0, 160); }
  // The slower built-in reader (Tesseract) is used only when the person says so explicitly; it is never a silent substitute.
  // __liAsk(title, body, yesLabel, noLabel): the buttons were empty because no labels were passed
  function askYN(t, b, y, n) { return window.__liAsk(t, b, y || TT('نعم', 'Yes'), n || TT('لا', 'No')); }
  function askFallback(reasonAr, reasonEn) {
    var ask = window.__liAsk ? askYN(TT('القارئ الأدق غير متاح', 'The accurate reader is not available'), TT('قارئ الصفحات الأدق (PaddleOCR) لن يُستخدم: ' + reasonAr + '. هل تريد المتابعة بالقارئ الاحتياطي؟ هو أبطأ كثيرًا وأقل دقة.', 'The accurate page reader (PaddleOCR) will not be used: ' + reasonEn + '. Continue with the backup reader? It is much slower and less accurate.')) : Promise.resolve(false);
    return ask.then(function (yes) { if (!yes) { var e = new Error('cancel'); e.liAsked = true; throw e; } return false; });
  }
  function webGate(onP, noAsk) {
    var off = false; try { off = localStorage.getItem('li-ai-ocr2') === '0'; } catch (e) {}
    window.liOcrWhy = '';
    if (off) { window.liOcrWhy = TT('قراءة النص بالنموذج الدقيق مغلقة في الإعدادات', 'Accurate text reading is switched off in Settings'); return noAsk ? Promise.resolve(false) : askFallback('أُوقفت من الإعدادات', 'it is switched off in Settings'); }
    return window.liPP.have().then(function (h) {
      if (h) return window.liPP.prep().then(function () { return true; });
      var ask = window.__liAsk ? askYN(TT('قراءة أدق للنص', 'More accurate text reading'), TT('لقراءة الصفحات الممسوحة بدقة أعلى يلزم تنزيل نموذج صغير (نحو 44 ميجا) مرة واحدة، ثم يعمل دون إنترنت. هل تريد تنزيله الآن؟', 'To read scanned pages accurately a small model (about 44 MB) must be downloaded once, then it works offline. Download it now?')) : Promise.resolve(false);
      return ask.then(function (yes) {
        if (!yes) { window.liOcrWhy = TT('لم يُنزَّل نموذج القراءة', 'The reading model was not downloaded'); return noAsk ? false : askFallback('لم تنزّل النموذج', 'the model was not downloaded'); }
        if (onP) onP(1, TT('جارٍ تنزيل نموذج القراءة (مرة واحدة)…', 'Downloading the reading model (one time)…'));
        return window.liPP.prep(function (pc) { if (onP) onP(1, TT('جارٍ تنزيل نموذج القراءة (مرة واحدة) ', 'Downloading the reading model (one time) ') + pc + '%'); }).then(function () { return true; });
      });
    }).catch(function (e) {
      if (e && e.liAsked) throw e;
      var m = TT('تعذّر تشغيل محرك قراءة الصفحات (PaddleOCR): ', 'Could not start the page-reading engine (PaddleOCR): ') + whyMsg(e);
      window.liOcrWhy = m; try { console.error('[li-ocr] ' + m); } catch (x) {}
      var er = new Error(m); er.liOcrEngine = true; throw er;
    });
  }
  var OCR_SIDE = 1600; // the page picture given to the Android reader (was 1700, after the clean-up)
  function scaleCv(cv, maxSide) { var sc = Math.min(1, maxSide / Math.max(cv.width, cv.height)); if (sc >= 1) return cv; var c = document.createElement('canvas'); c.width = Math.round(cv.width * sc); c.height = Math.round(cv.height * sc); var g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high'; g.drawImage(cv, 0, 0, c.width, c.height); return c; }
  function aiGate(onP, noAsk) {
    if (webAvail()) return webGate(onP, noAsk);
    if (!aiAvail()) return Promise.resolve(false);
    // 'li-ai-ocr2': the person's own switch (default on). The older key 'li-ai-ocr' is ignored: it may have been set to off by an early "no" to a big download.
    // Windows: when PaddleOCR cannot be used the person is told why and asked; the backup reader (Tesseract) is never started silently.
    var off = false; try { off = localStorage.getItem('li-ai-ocr2') === '0'; } catch (e) {}
    window.liOcrWhy = '';
    var D = window.liDesk, fb = function (ar, en) { window.liOcrWhy = TT(ar, en); return noAsk ? false : askFallback(ar, en); };
    if (off) return Promise.resolve(fb('أُوقفت من الإعدادات', 'it is switched off in Settings'));
    return D.ocrStatus().then(function (st) {
      if (!st || !st.win) return fb('غير متاح على هذا الجهاز', 'it is not available on this computer');
      if (!st.ram) return fb('الذاكرة الحرة لا تكفي الآن', 'there is not enough free memory right now');
      if (st.have) return true;
      // the models are saved once, only after the person agrees
      var ask = window.__liAsk ? askYN(TT('قراءة أدق بالذكاء الاصطناعي', 'More accurate reading with local AI'), TT('لقراءة النص من الصور والملفات الممسوحة بدقة أعلى يلزم تنزيل نموذج القراءة (PaddleOCR، نحو ' + (st.needMB || 50) + ' ميجا) مرة واحدة، ثم يعمل دون إنترنت. هل تريد تنزيله الآن؟', 'To read scanned pages accurately the reading model (PaddleOCR, about ' + (st.needMB || 50) + ' MB) must be downloaded once, then it works offline. Download it now?')) : Promise.resolve(false);
      return ask.then(function (yes) {
        if (!yes) return fb('لم تنزّل النموذج', 'the model was not downloaded');
        if (onP) onP(1, TT('جارٍ تنزيل موديل القراءة (مرة واحدة)…', 'Downloading the reading model (one time)…'));
        try { D.onAiProg && D.onAiProg(function (t) { if (onP) onP(1, TT('جارٍ تنزيل موديل القراءة (مرة واحدة) ', 'Downloading the reading model (one time) ') + t); }); } catch (e) {}
        return D.ocrPrep().then(function (r) { return r && r.kind === 'ok' ? true : fb('تعذّر تحميل النموذج' + (r && r.text ? ' (' + String(r.text).slice(0, 80) + ')' : ''), 'the model could not be loaded' + (r && r.text ? ' (' + String(r.text).slice(0, 80) + ')' : '')); });
      });
    }).catch(function (e) { if (e && e.liAsked) throw e; return fb('تعذّر فحص قارئ الصفحات: ' + whyMsg(e), 'the page reader could not be checked: ' + whyMsg(e)); });
  }
  // Lines of a scanned page with their place on it (fractions of the page), for the text layer of a PDF opened as it is.
  // Uses the same local reader and the same page clean-up as the conversion. Returns null when no reader is available.
  var linesGate = null, linesFailAt = 0;
  window.liOcrLines = function (cv) {
    // A failed attempt (model not ready, temporary error) must not disable the reader for good: the gate is dropped and tried again,
    // at most once every 15 seconds so a missing model is not hammered page after page.
    if (!linesGate) {
      if (linesFailAt && Date.now() - linesFailAt < 15000) return Promise.resolve(null);
      linesGate = aiGate(null, true).catch(function (e) { window.liOcrWhy = whyMsg(e); return false; }).then(function (ok) { if (!ok) { linesFailAt = Date.now(); linesGate = null; } else linesFailAt = 0; return ok; });
    }
    return linesGate.then(function (ok) {
      if (!ok) return null;
      var load = window.liArFix ? window.liArFix.load() : Promise.resolve();
      var web = webAvail();
      // Android: shrink first, clean up the smaller picture (fewer pixels to touch); the grey result goes straight to the reader
      return load.then(function () { if (!web) return enhanceAsync(cv); var sc = scaleCv(cv, OCR_SIDE); return enhanceAsync(sc, { gray: true }).then(function (e2) { e2.__own = sc !== cv; return e2; }); }).then(function (ecv) {
        var job = web ? window.liPP.lines(ecv, 'auto').then(function (r) { if (ecv.__own) ecv.width = ecv.height = 1; ecv.__gray = null; return r; }, function (e) { if (ecv.__own) ecv.width = ecv.height = 1; ecv.__gray = null; throw e; })
          : canvasPngAsync(ecv, 2400).then(function (png) { return window.liDesk.ocrLines(png, 'auto'); }).then(function (r) { if (!r || r.kind !== 'ok' || !r.text) return null; try { return JSON.parse(r.text); } catch (e) { return null; } });
        return job.then(function (r) {
          if (!r || !r.rows || !r.w) return null;
          return { script: r.script, rows: r.rows.map(function (x) { var b = x.b, t = window.liArFix && r.script === 'arabic' ? window.liArFix.fix(x.t) : x.t; return { t: t, x: b[0] / r.w, y: b[1] / r.h, w: (b[2] - b[0]) / r.w, h: (b[3] - b[1]) / r.h }; }) };
        });
      });
    }).catch(function (e) { window.liOcrWhy = whyMsg(e); try { console.error('[li-ocr] ' + window.liOcrWhy); } catch (x) {} linesFailAt = Date.now(); linesGate = null; return null; });
  };
  // The model answers in Markdown (# headings, paragraphs, sometimes an HTML table) -> paragraphs [{t, big}]
  function mdParas(md) {
    var out = [], s = String(md || '').replace(/\r/g, '');
    s = s.replace(/<tr[^>]*>([\s\S]*?)<\/tr>/gi, function (m, row) { var cells = []; row.replace(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi, function (x, c) { cells.push(c.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()); return ''; }); return '\n\n' + cells.filter(Boolean).join(' | ') + '\n\n'; });
    s = s.replace(/<\/?(table|thead|tbody|md|br)[^>]*>/gi, '\n');
    s.split(/\n\s*\n/).forEach(function (blk) {
      var lines = blk.split('\n').map(function (l) { return l.trim(); }).filter(function (l) { return l && !/^\|?[\s:\-|]+\|?$/.test(l); });
      lines.forEach(function (l, i) {
        var h = /^(#{1,6})\s+(.*)$/.exec(l);
        if (h) { out.push({ t: h[2].replace(/[*_`]+/g, '').trim(), big: true }); lines[i] = null; }
      });
      var rest = lines.filter(Boolean).map(function (l) { return l.replace(/^\|\s*|\s*\|$/g, '').replace(/\s*\|\s*/g, ' | ').replace(/[*_`]+/g, ''); });
      if (rest.length) out.push({ t: rest.join(' ').replace(/\s+/g, ' ').trim(), big: false });
    });
    return out.filter(function (x) { var L = (x.t.match(arRe) || []).length + (x.t.match(laRe) || []).length; return L >= 2 && !/^[\d\u0660-\u0669\u06f0-\u06f9\s.\-–—]+$/.test(x.t); });
  }
  function canvasPng(cv, maxSide) {
    var sc = Math.min(1, maxSide / Math.max(cv.width, cv.height)), c = cv;
    if (sc < 1) { c = document.createElement('canvas'); c.width = Math.round(cv.width * sc); c.height = Math.round(cv.height * sc); var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(cv, 0, 0, c.width, c.height); }
    return c.toDataURL('image/png');
  }
  // the same picture as canvasPng but encoded off the main thread (toBlob), so a large page does not freeze the window while it is turned into a PNG
  function canvasPngAsync(cv, maxSide) {
    var sc = Math.min(1, maxSide / Math.max(cv.width, cv.height)), c = cv;
    if (sc < 1) { c = document.createElement('canvas'); c.width = Math.round(cv.width * sc); c.height = Math.round(cv.height * sc); var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(cv, 0, 0, c.width, c.height); }
    return new Promise(function (ok, no) {
      if (!c.toBlob) { ok(c.toDataURL('image/png')); return; }
      c.toBlob(function (b) { if (!b) { no(new Error('could not encode the page picture')); return; } var fr = new FileReader(); fr.onload = function () { ok(String(fr.result)); }; fr.onerror = function () { no(new Error('could not read the page picture')); }; fr.readAsDataURL(b); }, 'image/png');
    });
  }
  // pages: array of {canvas()} producers. Returns built structure. onP(pct,label)
  // Time left from the page times of this run. The first page is never counted (it includes the engine's cold start and compilation),
  // nothing is shown before 4 warmed-up pages, and the middle value of the last 8 is used so one slow page does not swing the estimate.
  function etaText(durs, pend) {
    var d = durs.slice(1); if (d.length < 4 || pend <= 0) return '';
    d = d.slice(-8).sort(function (a, b) { return a - b; });
    var med = d[Math.floor(d.length / 2)], left = Math.max(1, Math.round(med * pend / 60000));
    return ' · ' + TT('متبقي نحو ' + left + ' دقيقة', '~' + left + ' min left');
  }
  function ocrRun(count, getCanvas, onP, cx) {
    var t0 = Date.now(), all = [], worker = null, langs = 'ara+eng+fra+spa+ita+ind', done = 0, useAI = false;
    // Android: a live notification keeps the app working while the screen is off or another app is open
    var onP0 = onP, kaT = 0, N0 = window.LiNative, kaOn = false;
    onP = function (p, l) { try { if (N0 && N0.keepAlive && Date.now() - kaT > 1500) { kaT = Date.now(); kaOn = true; N0.keepAlive(true, TT('جارٍ تحويل الكتاب', 'Converting the book') + ' · ' + (p || 0) + '%', String(l || '').replace(/ · .*$/, ''), p || 0); } } catch (e) {} if (onP0) onP0(p, l); };
    var kaOff = function () { if (kaOn && N0 && N0.keepAlive) { kaOn = false; try { N0.keepAlive(false, '', '', 0); } catch (e) {} } };
    var durs = [], pend = count, eta = function () { return etaText(durs, pend); };
    var label = function (i) { return TT('جارٍ قراءة النص من الصفحة ' + i + ' من ' + count, 'Reading text from page ' + i + ' of ' + count) + (aiAvail() ? ' · ' + (useAI ? 'PaddleOCR' : 'Tesseract') : '') + eta(); };
    var ensureWorker = function () { return worker ? Promise.resolve() : makeWorker(langs).then(function (w) { worker = w; }); };
    var tessPage = function (i, cv) {
      return ensureWorker().then(function () { cleanCanvas(cv); return worker.recognize(cv, {}, { blocks: true, text: true }); }).then(function (r) {
        cv.width = cv.height = 1;
        var pp = pageParas(r.data); all.push(pp); done++;
        if (i === 1 && count > 1) {
          var nl = detectLang(pp.map(function (x) { return x.t; }).join(' '));
          if (nl && nl !== langs) { langs = nl; return worker.terminate().then(function () { return makeWorker(nl); }).then(function (w) { worker = w; }); }
        }
      });
    };
    // pages already read are kept, so a stopped or interrupted conversion of the same file continues where it stopped
    var rkey = cx && cx.key ? 'li-ocrp:' + cx.key : '', saved = {};
    if (rkey) { try { saved = JSON.parse(localStorage.getItem(rkey) || '{}') || {}; } catch (e) { saved = {}; } }
    var lastKeep = 0, dirty = false;
    var flushKeep = function () { if (!rkey || !dirty) return; dirty = false; lastKeep = Date.now(); try { localStorage.setItem(rkey, JSON.stringify(saved)); } catch (e) { /* storage full: continue without saving */ } };
    // written at most every few seconds: rewriting the whole saved set after every page makes long books slower and slower (and freezes the screen)
    var keep = function (i) { if (!rkey || !all.length) return; saved[i] = all[all.length - 1]; dirty = true; if (Date.now() - lastKeep > 5000) flushKeep(); };
    var step = function (i) {
      if (i > count) return Promise.resolve();
      if (cx && cx.stop) return Promise.reject(new Error('cancel'));
      if (saved[i]) { all.push(saved[i]); done++; pend = Math.max(0, pend - 1); return step(i + 1); }
      var tPage = Date.now(), pendLeft = 0; for (var q = i; q <= count; q++) if (!saved[q]) pendLeft++; pend = pendLeft;
      if (onP) onP(Math.round((i - 1) / count * 95), label(i));
      var blankPg = false;
      return getCanvas(i).then(function (cv) {
        return isBlankCanvas(cv).then(function (bl) { if (bl) { blankPg = true; cv.width = cv.height = 1; all.push([]); done++; return null; } return cv; });
      }).then(function (cv) {
        if (!cv) return;
        if (!useAI) return tessPage(i, cv);
        if (webAvail()) {
          // shrink to the reader's size first (the big canvas is released at once), then clean up the smaller picture; the grey result goes straight to the reader
          var c2 = scaleCv(cv, OCR_SIDE); if (c2 !== cv) cv.width = cv.height = 1;
          return enhanceAsync(c2, { gray: true }).then(function (ecv) {
          var once = function () { return window.liPP.page(ecv, 'auto'); };
          return once().catch(function () { return once(); }).then(function (md) { ecv.__gray = null; ecv.width = ecv.height = 1; return { kind: 'ok', text: md }; }, function (e) { ecv.__gray = null; ecv.width = ecv.height = 1; return { kind: 'err', why: whyMsg(e) }; }).then(handleAi(i));
          });
        }
        // Windows: the clean-up runs in slices (the window stays responsive) and the PNG is encoded off the main thread
        return enhanceAsync(cv).then(function (ecv) { return canvasPngAsync(ecv, 2400).then(function (png) { ecv.width = ecv.height = 1; if (cv !== ecv) cv.width = cv.height = 1; return png; }); })
          .then(function (png) { if (cx && cx.stop) throw new Error('cancel'); return window.liDesk.ocrPage(png); }).then(handleAi(i));
      }).then(function () { if (!blankPg) durs.push(Date.now() - tPage); keep(i); return step(i + 1); });
    };
    var handleAi = function (i) {
      return function (r) {
          if (r && r.kind === 'ok' && r.text) { var pp = mdParas(r.text); if (window.liArFix) pp.forEach(function (x) { x.t = window.liArFix.fix(x.t); }); all.push(pp); done++; return; }
          // PaddleOCR failed on this page (after one retry): stop and say why. The pages already read are saved, so it can be resumed.
          // No silent switch to the slower reader.
          if (webAvail()) { var m = TT('فشلت قراءة الصفحة ' + i + ' بمحرك PaddleOCR', 'PaddleOCR failed on page ' + i) + (r && r.why ? ': ' + r.why : '') + TT('. التقدم محفوظ، أعد المحاولة لتكمل من حيث توقفت.', '. Progress is saved; try again to resume.'); try { console.error('[li-ocr] ' + m); } catch (x) {} var er = new Error(m); er.liOcrEngine = true; throw er; }
          // Windows: PaddleOCR failed on this page. Stopping (the person pressed stop) is not a failure. Otherwise the person is told and decides; Tesseract starts only after "yes".
          if (cx && cx.stop) throw new Error('cancel');
          var wh = r && (r.text || r.why) ? String(r.text || r.why).replace(/\s+/g, ' ').slice(0, 120) : '';
          return askFallback('فشلت قراءة الصفحة ' + i + ' بمحرك PaddleOCR' + (wh ? ' (' + wh + ')' : ''), 'PaddleOCR failed on page ' + i + (wh ? ' (' + wh + ')' : '')).then(function () { useAI = false; return getCanvas(i).then(function (cv2) { return tessPage(i, cv2); }); });
      };
    };
    var fin = function () { flushKeep(); kaOff(); var p = worker ? worker.terminate().catch(function () {}) : Promise.resolve(); if (aiAvail()) { try { window.liDesk.ocrEnd && window.liDesk.ocrEnd(); } catch (e) {} try { window.liDesk.ocrStop(); } catch (e) {} } if (webAvail()) try { window.liPP.stop(); } catch (e) {} return p; };
    return aiGate(onP).then(function (ok) { useAI = ok; if (ok && aiAvail() && window.liDesk.ocrBegin) { return window.liDesk.ocrBegin().then(function () { return ok; }, function () { return ok; }); } return ok; }).then(function (ok) { return ok && window.liArFix ? window.liArFix.load().then(function () { return step(1); }) : step(1); }).then(fin, function (e) { try { fin(); } catch (x) {} throw e; }).then(function () { return ocrBuild(all); }).then(function (r) { if (rkey) { try { localStorage.removeItem(rkey); } catch (e) {} } return r; });
  }
  var TT = function (a, e) { try { if (typeof window.T === 'function') return window.T(a, e); } catch (x) {} return EN() ? e : a; };
  var EN = function () { try { return typeof LANG !== 'undefined' && LANG !== 'ar'; } catch (e) { return false; } };
  function ocrPdf(doc, name, onP, cx) {
    cx = cx || {}; cx.key = 'pdf|' + String(name || '') + '|' + doc.numPages;
    return ocrRun(doc.numPages, function (i) {
      return doc.getPage(i).then(function (pg) {
        var v1 = pg.getViewport({ scale: 1 }), sc = Math.min(3, 2300 / Math.max(v1.width, v1.height)), vp = pg.getViewport({ scale: sc }), cv = document.createElement('canvas');
        cv.width = Math.floor(vp.width); cv.height = Math.floor(vp.height);
        var c = cv.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, cv.width, cv.height);
        return pg.render({ canvasContext: c, viewport: vp }).promise.then(function () { pg.cleanup(); return cv; });
      });
    }, onP, cx);
  }
  // OCR only the listed page numbers of a mixed PDF (resume key includes the list, so a resumed run matches).
  function ocrPdfPages(doc, name, list, onP, cx) {
    cx = cx || {}; cx.key = 'pdfm|' + String(name || '') + '|' + doc.numPages + '|' + list.length + ':' + list[0] + '-' + list[list.length - 1];
    return ocrRun(list.length, function (i) {
      return doc.getPage(list[i - 1]).then(function (pg) {
        var v1 = pg.getViewport({ scale: 1 }), sc = Math.min(3, 2300 / Math.max(v1.width, v1.height)), vp = pg.getViewport({ scale: sc }), cv = document.createElement('canvas');
        cv.width = Math.floor(vp.width); cv.height = Math.floor(vp.height);
        var c = cv.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, cv.width, cv.height);
        return pg.render({ canvasContext: c, viewport: vp }).promise.then(function () { pg.cleanup(); return cv; });
      });
    }, onP, cx);
  }
  // Photos / images (camera or gallery) -> book
  function imagesToHtml(files, name, onP, cx) {
    var list = [].slice.call(files); cx = cx || {}; cx.key = 'img|' + list.map(function (f) { return (f.name || '') + ':' + (f.size || 0); }).join(',').slice(0, 300);
    return ocrRun(list.length, function (i) { return blobBitmap(list[i - 1]).then(function (bm) { var cv = drawBitmap(bm, 2400); try { bm.close(); } catch (e) {} return cv; }); }, onP, cx).then(function (built) {
      if (!built.items.length) throw new Error('noText');
      var rtl = isArabic(built.text.slice(0, 6000)), title = String(name || '').replace(/\.[^.]+$/, '') || built.firstHeading || 'Scan';
      return blobBitmap(list[0]).then(function (bm) { var cv = drawBitmap(bm, 520); try { bm.close(); } catch (e) {} return new Promise(function (res) { cv.toBlob(function (b) { res(b ? { ext: 'jpg', blob: b } : null); }, 'image/jpeg', 0.82); }); }).catch(function () { return null; }).then(function (cv) {
        return { html: finishPdfBook(title, '', rtl, built), title: title, author: '', cover: cv };
      });
    });
  }

  function pdfToHtml(buf, name, onProgress, opts) {
    opts = opts || {};
    return loadPdfJs().then(function (lib) {
      return lib.getDocument({ data: new Uint8Array(buf.slice(0)), cMapUrl: 'pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: 'pdfjs/standard_fonts/' }).promise.then(function (doc) {
        var n = doc.numPages, pages = [], chars = 0, meta = {};
        var step = function (i) {
          if (i > n) return Promise.resolve();
          if (opts.cancel && opts.cancel.stop) return Promise.reject(new Error('cancel'));
          if (i % 3 === 0) return new Promise(function (r) { setTimeout(r, 0); }).then(function () { return stepIn(i); });
          return stepIn(i);
        };
        var stepIn = function (i) {
          return doc.getPage(i).then(function (pg) {
            var vp = pg.getViewport({ scale: 1 });
            return pg.getTextContent().then(function (tc) {
              var segs = pageLines(tc.items, vp.width, vp.height), pc = 0; segs.forEach(function (s) { pc += s.chars; }); chars += pc;
              pages.push({ i: i, w: vp.width, h: vp.height, segs: segs, chars: pc }); if (onProgress && !opts.ocr) onProgress(Math.round(i / n * 90));
              pg.cleanup(); return step(i + 1);
            });
          });
        };
        return step(1).then(function () {
          if (chars < Math.min(n, 10) * 40) {
            if (!opts.ocr) { var e = new Error('scanned'); e.pages = n; throw e; }
            return doc.getMetadata().catch(function () { return null; }).then(function (mm) {
              return ocrPdf(doc, name, onProgress, opts.cancel).then(function (built) {
                if (!built.items.length) throw new Error('noText');
                var meta2 = (mm && mm.info) || {}, rtl = isArabic(built.text.slice(0, 6000));
                var title = (meta2.Title && /\S/.test(meta2.Title) && meta2.Title.length < 160 ? meta2.Title.trim() : '') || String(name || '').replace(/\.[^.]+$/, '');
                return coverBlob(doc).then(function (cv) { return { html: finishPdfBook(title, (meta2.Author || '').trim(), rtl, built), title: title, author: (meta2.Author || '').trim(), cover: cv, ocr: true }; });
              });
            });
          }
          // Mixed document: each page is classified on its own. Pages with a real text layer are read directly; only pages without one go to OCR.
          var blank = pages.filter(function (p) { return p.chars < 15; }).map(function (p) { return p.i; });
          var withText = pages.filter(function (p) { return p.chars >= 15; });
          var mixedOcr = (blank.length && opts.ocr && withText.length) ? function (built0, r) {
            return ocrPdfPages(doc, name, blank, onProgress, opts.cancel).then(function (ob) {
              var items = built0.items.concat(ob.items.map(function (it) { it.page = blank[it.page - 1]; return it; }));
              items = items.map(function (it, ix) { return { it: it, ix: ix }; }).sort(function (a, b) { return (a.it.page - b.it.page) || (a.ix - b.ix); }).map(function (x) { return x.it; });
              return { items: items, text: items.map(function (o) { return o.txt; }).join('\n'), firstHeading: built0.firstHeading, outline: built0.outline };
            });
          } : null;
          if (blank.length && withText.length && !opts.ocr) { var em = new Error('mixed'); em.pages = n; em.blank = blank.length; throw em; }
          return Promise.all([doc.getMetadata().catch(function () { return null; }), outlineStarts(doc)]).then(function (r) {
            meta = (r[0] && r[0].info) || {};
            var built = buildFromPages(withText.length === pages.length ? pages : withText, r[1]);
            return (mixedOcr ? mixedOcr(built, r) : Promise.resolve(built)).then(function (built) { return afterBuilt(built, r); });
          });
          function afterBuilt(built, r) {
            var rtl = isArabic(built.text.slice(0, 6000));
            var title = (meta.Title && /\S/.test(meta.Title) && meta.Title.length < 160 ? meta.Title.trim() : '') || built.firstHeading || String(name || '').replace(/\.[^.]+$/, '');
            var author = (meta.Author || '').trim();
            return coverBlob(doc).then(function (cv) {
              return { html: finishPdfBook(title, author, rtl, built), title: title, author: author, cover: cv, mixed: blank.length || 0 };
            });
          }
        });
      });
    });
  }
  function coverBlob(doc) {
    return doc.getPage(1).then(function (pg) {
      var vp = pg.getViewport({ scale: 0.7 }), c = document.createElement('canvas'); c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      return pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise.then(function () { return new Promise(function (res) { c.toBlob(function (b) { res(b ? { ext: 'jpg', blob: b } : null); }, 'image/jpeg', 0.8); }); });
    }).catch(function () { return null; });
  }
  // Page index for each top-level outline entry (empty when the PDF has no outline).
  function outlineStarts(doc) {
    return doc.getOutline().then(function (ol) {
      if (!ol || ol.length < 2) return [];
      var out = [];
      return ol.reduce(function (p, it) {
        return p.then(function () {
          var d = it.dest; var get = typeof d === 'string' ? doc.getDestination(d) : Promise.resolve(d);
          return get.then(function (dd) { if (!dd) return; return doc.getPageIndex(dd[0]).then(function (ix) { out.push({ page: ix + 1, title: String(it.title || '').trim() }); }); }).catch(function () {});
        });
      }, Promise.resolve()).then(function () { out.sort(function (a, b) { return a.page - b.page; }); return out.filter(function (o, i) { return o.title && (!i || o.page !== out[i - 1].page || o.title !== out[i - 1].title); }); });
    }).catch(function () { return []; });
  }

  function buildFromPages(pages, outline) {
    var st = G.bodyStats(pages), body = st.body, pitch = st.pitch;
    // running headers / footers
    var freq = {}, norm = function (t) { return t.replace(/\d+/g, '#').replace(/\s+/g, ' ').toLowerCase().slice(0, 80); };
    pages.forEach(function (p) { var seen = {}; p.segs.forEach(function (s) { if (s.y > p.h * 0.9 || s.y < p.h * 0.1) { var k = norm(s.txt); if (!seen[k]) { seen[k] = 1; freq[k] = (freq[k] || 0) + 1; } } }); });
    var minRep = Math.max(3, Math.round(pages.length * 0.3)), out = [];
    pages.forEach(function (p) {
      var segs = p.segs.filter(function (s) {
        var edge = s.y > p.h * 0.9 || s.y < p.h * 0.1;
        if (edge && pages.length >= 4 && freq[norm(s.txt)] >= minRep) return false;
        if (edge && /^[\-–—\s]*(\d{1,4}|[ivxlc]{1,6}|page\s+\d+|صفحة\s+\d+)[\-–—\s]*$/i.test(s.txt)) return false;
        return true;
      });
      G.paragraphs(segs, p.w, p.h, body, pitch).forEach(function (it) {
        it.page = p.i; var prev = out[out.length - 1];
        if (it.cont && prev && !prev.head && !prev.li && !it.head && !it.li && !/[.!?؟:”"»)\]]$/.test(prev.txt)) prev.txt = /[A-Za-z]-$/.test(prev.txt) && /^[a-z]/.test(it.txt) ? prev.txt.slice(0, -1) + it.txt : prev.txt + ' ' + it.txt;   // the sentence continues from the previous column or page
        else out.push(it);
      });
    });
    return { items: out, text: out.map(function (o) { return o.txt; }).join('\n'), firstHeading: (out.filter(function (o) { return o.head; })[0] || {}).txt || '', outline: outline };
  }

  function finishPdfBook(title, author, rtl, built) {
    var parts = [], cur = [], chapStarts = {};
    var items = built.items, ol = built.outline || [];
    if (ol.length >= 2) ol.forEach(function (o) { chapStarts[o.page] = chapStarts[o.page] || o.title; });
    var html = [], open = null, listOpen = false;
    var closeList = function () { if (listOpen) { cur.push('</ul>'); listOpen = false; } };
    var newChapter = function (title) { closeList(); if (cur.length) parts.push(cur.join('\n')); cur = []; if (title) cur.push('<h1 dir="auto" data-lv="1">' + esc(title) + '</h1>'); };
    var started = {}, hasTop = items.some(function (i) { return i.head && i.lvl === 1; });
    items.forEach(function (it) {
      if (ol.length >= 2 && chapStarts[it.page] && !started[it.page]) {
        started[it.page] = 1;
        var t = chapStarts[it.page], tn = t.toLowerCase().replace(/\s+/g, ' ');
        if (it.head && it.txt.toLowerCase().replace(/\s+/g, ' ').indexOf(tn.slice(0, 12)) === 0) { newChapter(''); } else newChapter(t);
      } else if (ol.length < 2 && it.head && it.lvl === (hasTop ? 1 : 2) && cur.length) { newChapter(''); }
      if (it.head) { closeList(); var l = Math.min(Math.max(it.lvl, 1), 3); cur.push('<h' + l + ' dir="auto" data-lv="' + l + '">' + esc(it.txt) + '</h' + l + '>'); }
      else if (it.li) { if (!listOpen) { cur.push('<ul>'); listOpen = true; } cur.push('<li dir="auto">' + esc(it.txt.replace(/^([•●▪◦‣·\-–—*]|\(?\d{1,2}[.)]|[a-z][.)])\s+/, '')) + '</li>'); }
      else { closeList(); cur.push('<p dir="auto">' + esc(it.txt) + '</p>'); }
    });
    closeList(); if (cur.length) parts.push(cur.join('\n'));
    if (parts.length === 1 && items.length > 60) { var chunks = [], para = parts[0].split('\n'), sz = Math.ceil(para.length / Math.ceil(para.length / 40)); for (var i = 0; i < para.length; i += sz) chunks.push(para.slice(i, i + sz).join('\n')); parts = chunks; }
    return bookPage(title, author, rtl, parts, 'PDF');
  }

  F.docxToHtml = docxToHtml; F.pdfToHtml = pdfToHtml; F.imagesToHtml = imagesToHtml; F.isBlank = isBlankCanvas; F._eta = etaText; F._ocr = { mdParas: mdParas, cleanCanvas: cleanCanvas, pageParas: pageParas, ocrBuild: ocrBuild }; F.IMG = /\.(jpe?g|png|webp|bmp)$/i; F.EXT2 = /\.(docx)$/i;
})();

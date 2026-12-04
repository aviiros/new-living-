/* Living Ideas: Quote Studio rendering engine (offline, Canvas 2D only: no image model, no network).
   LiQuote.render(opts) -> Promise<HTMLCanvasElement>   (1080x1350 portrait or 1080x1080 square)
   Eight templates, three font families, alignment/size controls, palettes (template / app theme / swatches),
   optional cover, source line (title, author, chapter/page) and optional Living Ideas branding. Arabic is laid out RTL. */
(function () {
  'use strict';
  var AR_RE = /[؀-ۿ]/;
  var FONTS = {
    serif: { n: ['أدبي', 'Literary'], f: '"EB Garamond", Amiri, Georgia, serif', ar: 'Amiri, "EB Garamond", serif' },
    amiri: { n: ['أميري', 'Amiri'], f: 'Amiri, "EB Garamond", serif', ar: 'Amiri, serif' },
    sans: { n: ['عصري', 'Modern'], f: '"Plex UI","Segoe UI",Tahoma,sans-serif', ar: '"Plex UI","Segoe UI",Tahoma,sans-serif' }
  };
  // palette: bg, bg2 (gradient end), ink, mute, acc, card (translucent panel), dark (bool)
  var TPL = [
    { id: 'editorial', n: ['تحريري عصري', 'Modern editorial'], p: { bg: '#fbf8f1', bg2: '#fbf8f1', ink: '#1b2430', mute: '#6a7280', acc: '#c3562f', card: '#ffffff' }, font: 'serif' },
    { id: 'classic', n: ['أدبي كلاسيكي', 'Literary classic'], p: { bg: '#f3ead7', bg2: '#eadcc0', ink: '#2a1f16', mute: '#78664f', acc: '#9a6a2f', card: '#fbf5e8' }, font: 'amiri' },
    { id: 'botanical', n: ['نباتي', 'Botanical'], p: { bg: '#e9f0e3', bg2: '#d6e4cd', ink: '#1f3024', mute: '#587058', acc: '#4f7a52', card: '#f6faf2' }, font: 'serif' },
    { id: 'minimal', n: ['طباعة بسيطة', 'Minimal typography'], p: { bg: '#ffffff', bg2: '#ffffff', ink: '#111111', mute: '#777777', acc: '#111111', card: '#ffffff' }, font: 'sans' },
    { id: 'abstract', n: ['تجريدي فني', 'Abstract artistic'], p: { bg: '#fdf1ea', bg2: '#e8e4fb', ink: '#2a2340', mute: '#6f6788', acc: '#e0653f', card: '#ffffff' }, font: 'serif' },
    { id: 'soft', n: ['ناعم أنثوي', 'Soft feminine'], p: { bg: '#fde9e6', bg2: '#f6dff0', ink: '#4a2a38', mute: '#8c6573', acc: '#c75d82', card: '#fff8f6' }, font: 'serif' },
    { id: 'dark', n: ['داكن فاخر', 'Premium dark'], p: { bg: '#0f1626', bg2: '#1a2442', ink: '#f2ead7', mute: '#a7b0c7', acc: '#d4b46a', card: '#141c33', dark: true }, font: 'serif' },
    { id: 'fluent', n: ['عصري بروح Fluent', 'Fluent-inspired'], p: { bg: '#dbe8fb', bg2: '#efe3fb', ink: '#17233a', mute: '#566480', acc: '#2f6fe0', card: '#ffffff' }, font: 'sans' }
  ];
  var SWATCHES = [['#fbf8f1', '#fbf8f1'], ['#e9f0e3', '#d6e4cd'], ['#fde9e6', '#f6dff0'], ['#dbe8fb', '#efe3fb'], ['#f6efe0', '#ead9b8'], ['#0f1626', '#1a2442'], ['#1f2a24', '#2d3d33'], ['#2a1722', '#4a2338']];
  function lum(h) { var m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(h || ''); if (!m) return 1; var c = [1, 2, 3].map(function (i) { var v = parseInt(m[i], 16) / 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2]; }
  function isDark(h) { return lum(h) < .22; }
  function loadFonts() { return Promise.all(['700 40px Amiri', '400 40px Amiri', '400 40px "EB Garamond"', '700 40px "EB Garamond"', '400 40px "Plex UI"', '600 40px "Plex UI"'].map(function (f) { try { return document.fonts.load(f, 'Aaأب'); } catch (e) { return Promise.resolve(); } })).catch(function () { }); }
  function grad(x, W, H, a, b, ang) { var g = ang === 'v' ? x.createLinearGradient(0, 0, 0, H) : x.createLinearGradient(0, 0, W, H); g.addColorStop(0, a); g.addColorStop(1, b); return g; }
  function rr(x, X, Y, w, h, r) { x.beginPath(); if (x.roundRect) x.roundRect(X, Y, w, h, r); else x.rect(X, Y, w, h); }
  function alpha(c, a) { var m = /^#?([\da-f]{2})([\da-f]{2})([\da-f]{2})$/i.exec(c || ''); return m ? 'rgba(' + parseInt(m[1], 16) + ',' + parseInt(m[2], 16) + ',' + parseInt(m[3], 16) + ',' + a + ')' : c; }
  // ---- decorative illustrations (vector paths, no bitmaps) ----
  function leaf(x, cx, cy, len, ang, col, a) { x.save(); x.translate(cx, cy); x.rotate(ang); x.globalAlpha = a; x.fillStyle = col; x.beginPath(); x.moveTo(0, 0); x.bezierCurveTo(len * .35, -len * .28, len * .85, -len * .2, len, 0); x.bezierCurveTo(len * .85, len * .2, len * .35, len * .28, 0, 0); x.fill(); x.globalAlpha = a * 1.6; x.strokeStyle = col; x.lineWidth = 2; x.beginPath(); x.moveTo(0, 0); x.lineTo(len * .92, 0); x.stroke(); x.restore(); }
  function sprig(x, bx, by, ang, len, col, a, flip) { x.save(); x.translate(bx, by); x.rotate(ang); x.globalAlpha = a; x.strokeStyle = col; x.lineWidth = 3; x.beginPath(); x.moveTo(0, 0); x.bezierCurveTo(len * .3, -len * .1 * flip, len * .6, len * .1 * flip, len, 0); x.stroke(); x.globalAlpha = 1; for (var i = 1; i <= 6; i++) { var t = i / 7, px = len * t, py = Math.sin(t * 3) * len * .03 * flip; leaf(x, px, py, len * .22 * (1 - t * .4), -flip * .9, col, a * .8); leaf(x, px, py, len * .2 * (1 - t * .4), flip * .9 + Math.PI * (flip > 0 ? 0 : 0), col, a * .6); } x.restore(); }
  function corner(x, X, Y, s, col, sx, sy) { x.save(); x.translate(X, Y); x.scale(sx, sy); x.strokeStyle = col; x.lineWidth = 2.5; x.beginPath(); x.moveTo(0, s); x.lineTo(0, 14); x.quadraticCurveTo(0, 0, 14, 0); x.lineTo(s, 0); x.stroke(); x.beginPath(); x.arc(22, 22, 5, 0, Math.PI * 2); x.stroke(); x.restore(); }
  // ---- text layout ----
  function wrap(x, text, font, maxW) { x.font = font; var out = [], paras = String(text).split(/\n+/); paras.forEach(function (p) { var ws = p.split(/\s+/).filter(Boolean), cur = ''; ws.forEach(function (w) { var t = cur ? cur + ' ' + w : w; if (x.measureText(t).width > maxW && cur) { out.push(cur); cur = w; } else cur = t; }); if (cur) out.push(cur); }); return out; }
  function fitText(x, text, fam, weight, box, o, ar) {
    var start = Math.round((ar ? 70 : 66) * (o.size || 1)), lhK = ar ? 1.85 : 1.5, size, lines, lh;
    for (size = Math.max(26, start); size >= 22; size -= 2) { lh = size * lhK; lines = wrap(x, text, weight + ' ' + size + 'px ' + fam, box.w); if (lines.length * lh <= box.h) break; }
    var maxL = Math.max(1, Math.floor(box.h / lh)); if (lines.length > maxL) { lines = lines.slice(0, maxL); lines[maxL - 1] = lines[maxL - 1].replace(/\s*\S*$/, '') + '…'; }
    return { lines: lines, size: size, lh: lh, h: lines.length * lh };
  }
  function drawLines(x, L, box, align, ar, fam, weight, col, valign) {
    var al = align === 'auto' ? (box.align || 'center') : align; x.direction = ar ? 'rtl' : 'ltr'; x.fillStyle = col; x.font = weight + ' ' + L.size + 'px ' + fam; x.textBaseline = 'alphabetic';
    var y = box.y + (valign === 'top' ? 0 : (box.h - L.h) / 2) + L.size * .82, px, ta;
    if (al === 'center') { px = box.x + box.w / 2; ta = 'center'; } else { var right = (al === 'end') === !ar ? true : (al === 'start' && ar); if (al === 'start') right = ar; else right = !ar; px = right ? box.x + box.w : box.x; ta = right ? 'right' : 'left'; }
    x.textAlign = ta; L.lines.forEach(function (l, i) { x.fillText(l, px, y + i * L.lh); }); return { top: y - L.size * .82, bottom: y - L.size * .82 + L.h, al: al, ta: ta };
  }
  function srcBlock(x, o, P, ar, X, Y, W, al, fam) {  // title / author / where. returns height used
    var lines = [], t = o.title || '', a = o.author || '', w = o.where || '';
    if (o.showSource === false) return 0;
    var y = Y, ta = al === 'center' ? 'center' : ((al === 'start') === !ar ? 'left' : 'right'); var px = ta === 'center' ? X + W / 2 : ta === 'left' ? X : X + W; x.textAlign = ta;
    function line(txt, f, col, h) { if (!txt) return; var r = AR_RE.test(txt); x.direction = r ? 'rtl' : 'ltr'; x.font = f; x.fillStyle = col; var s = txt; while (s.length > 3 && x.measureText(s).width > W) s = s.slice(0, -2); if (s !== txt) s += '…'; x.fillText(s, px, y + h * .8); y += h; }
    line(t, '700 38px ' + (AR_RE.test(t) ? FONTS.amiri.f : fam), P.ink, 52); line(a, '400 31px ' + (AR_RE.test(a) ? FONTS.amiri.f : fam), P.mute, 44); line(w, '400 26px ' + fam, P.mute, 40);
    return y - Y;
  }
  function brand(x, o, P, W, H, ar, en, by) {
    if (o.brand === false) return; x.save(); x.textAlign = 'center'; x.direction = 'ltr'; x.globalAlpha = .85; x.fillStyle = P.mute; x.font = '600 22px "Plex UI","Segoe UI",sans-serif'; try { x.letterSpacing = '6px'; } catch (e) { } x.fillText('LIVING IDEAS', W / 2 + 3, H - (by || 52)); try { x.letterSpacing = '0px'; } catch (e) { } x.restore();
  }
  // ---- templates: draw background + decoration, return text box + footer anchor ----
  var T = {
    editorial: function (x, W, H, P, o) { x.fillStyle = grad(x, W, H, P.bg, P.bg2, 'v'); x.fillRect(0, 0, W, H); x.fillStyle = P.acc; x.fillRect(80, 90, 120, 10); x.globalAlpha = .08; x.fillStyle = P.ink; for (var i = 0; i < 6; i++) x.fillRect(80, 160 + i * 6, W - 160, 1); x.globalAlpha = 1; x.fillStyle = alpha(P.acc, .14); x.fillRect(W - 230, 0, 150, 170);
      return { box: { x: 90, y: 230, w: W - 180, h: H - 600, align: 'start' }, valign: 'top', mark: { ch: '“', x: 80, y: 220, size: 220, col: alpha(P.acc, .9), left: true }, foot: { x: 90, y: H - 330, w: W - 180, al: 'start' } }; },
    classic: function (x, W, H, P, o) { x.fillStyle = grad(x, W, H, P.bg, P.bg2, 'v'); x.fillRect(0, 0, W, H); x.strokeStyle = P.acc; x.globalAlpha = .7; x.lineWidth = 2; x.strokeRect(50, 50, W - 100, H - 100); x.globalAlpha = .3; x.strokeRect(64, 64, W - 128, H - 128); x.globalAlpha = .8; corner(x, 78, 78, 70, P.acc, 1, 1); corner(x, W - 78, 78, 70, P.acc, -1, 1); corner(x, 78, H - 78, 70, P.acc, 1, -1); corner(x, W - 78, H - 78, 70, P.acc, -1, -1); x.globalAlpha = 1;
      return { box: { x: 140, y: 250, w: W - 280, h: H - 620, align: 'center' }, mark: { ch: '“', x: W / 2, y: 250, size: 200, col: alpha(P.acc, .9) }, foot: { x: 140, y: H - 350, w: W - 280, al: 'center' }, rule: true, brandY: 100 }; },
    botanical: function (x, W, H, P, o) { x.fillStyle = grad(x, W, H, P.bg, P.bg2); x.fillRect(0, 0, W, H); sprig(x, -20, 150, .55, 520, P.acc, .22, 1); sprig(x, W + 20, H - 120, Math.PI + .5, 560, P.acc, .22, 1); x.globalAlpha = .12; x.fillStyle = P.acc; x.beginPath(); x.arc(W - 90, 130, 150, 0, 7); x.fill(); x.globalAlpha = 1;
      return { box: { x: 130, y: 260, w: W - 260, h: H - 640, align: 'center' }, mark: { ch: '“', x: W / 2, y: 250, size: 190, col: alpha(P.acc, .85) }, foot: { x: 130, y: H - 350, w: W - 260, al: 'center' }, rule: true }; },
    minimal: function (x, W, H, P, o) { x.fillStyle = grad(x, W, H, P.bg, P.bg2, 'v'); x.fillRect(0, 0, W, H); x.fillStyle = P.acc; x.fillRect(90, 110, 64, 8);
      return { box: { x: 90, y: 190, w: W - 180, h: H - 540, align: 'start' }, valign: 'top', weight: 600, foot: { x: 90, y: H - 320, w: W - 180, al: 'start' } }; },
    abstract: function (x, W, H, P, o) { x.fillStyle = grad(x, W, H, P.bg, P.bg2); x.fillRect(0, 0, W, H); var cs = [[.8, .15, 300, P.acc, .22], [.12, .72, 260, '#6d5be0', .16], [.9, .85, 200, '#f2b134', .2]]; cs.forEach(function (c) { x.globalAlpha = c[4]; x.fillStyle = c[3]; x.beginPath(); x.arc(W * c[0], H * c[1], c[2], 0, 7); x.fill(); }); x.globalAlpha = .35; x.strokeStyle = P.ink; x.lineWidth = 2; x.beginPath(); x.arc(W * .22, H * .2, 120, .3, 4.2); x.stroke(); x.beginPath(); x.arc(W * .78, H * .8, 150, 3.4, 6.8); x.stroke(); x.globalAlpha = 1;
      x.fillStyle = alpha(P.card, .86); rr(x, 70, 200, W - 140, H - 480, 36); x.fill();
      return { box: { x: 130, y: 250, w: W - 260, h: H - 600, align: 'center' }, foot: { x: 110, y: H - 255, w: W - 220, al: 'center' }, rule: false, footDark: true }; },
    soft: function (x, W, H, P, o) { x.fillStyle = grad(x, W, H, P.bg, P.bg2); x.fillRect(0, 0, W, H); x.globalAlpha = .45; x.fillStyle = '#ffffff'; x.beginPath(); x.arc(W * .85, H * .1, 220, 0, 7); x.fill(); x.beginPath(); x.arc(W * .1, H * .92, 180, 0, 7); x.fill(); x.globalAlpha = 1; x.fillStyle = alpha(P.card, .78); rr(x, 70, 150, W - 140, H - 330, 56); x.fill(); x.strokeStyle = alpha(P.acc, .35); x.lineWidth = 2; rr(x, 70, 150, W - 140, H - 330, 56); x.stroke();
      x.fillStyle = P.acc; x.globalAlpha = .9; for (var i = 0; i < 3; i++) { x.beginPath(); x.arc(W / 2 + (i - 1) * 28, 205, 7, 0, 7); x.fill(); } x.globalAlpha = 1;
      return { box: { x: 140, y: 260, w: W - 280, h: H - 600, align: 'center' }, foot: { x: 120, y: H - 300, w: W - 240, al: 'center' }, footDark: true, italic: true }; },
    dark: function (x, W, H, P, o) { x.fillStyle = grad(x, W, H, P.bg, P.bg2, 'v'); x.fillRect(0, 0, W, H); x.globalAlpha = .9; x.strokeStyle = P.acc; x.lineWidth = 2; rr(x, 56, 56, W - 112, H - 112, 6); x.stroke(); x.globalAlpha = .3; rr(x, 74, 74, W - 148, H - 148, 4); x.stroke(); x.globalAlpha = .08; x.fillStyle = P.acc; x.beginPath(); x.arc(W / 2, H * .38, 330, 0, 7); x.fill(); x.globalAlpha = 1;
      return { box: { x: 140, y: 260, w: W - 280, h: H - 620, align: 'center' }, mark: { ch: '“', x: W / 2, y: 250, size: 200, col: P.acc }, foot: { x: 140, y: H - 350, w: W - 280, al: 'center' }, rule: true, brandY: 100 }; },
    fluent: function (x, W, H, P, o) { x.fillStyle = grad(x, W, H, P.bg, P.bg2); x.fillRect(0, 0, W, H); x.globalAlpha = .5; x.fillStyle = '#ffffff'; x.beginPath(); x.arc(W * .15, H * .12, 260, 0, 7); x.fill(); x.globalAlpha = .35; x.fillStyle = P.acc; x.beginPath(); x.arc(W * .9, H * .9, 300, 0, 7); x.fill(); x.globalAlpha = 1;
      x.save(); x.shadowColor = 'rgba(30,50,90,.18)'; x.shadowBlur = 50; x.shadowOffsetY = 20; x.fillStyle = alpha(P.card, .88); rr(x, 70, 140, W - 140, H - 300, 44); x.fill(); x.restore(); x.fillStyle = P.acc; rr(x, 120, 190, 70, 14, 7); x.fill();
      return { box: { x: 130, y: 250, w: W - 260, h: H - 600, align: 'start' }, valign: 'top', foot: { x: 130, y: H - 335, w: W - 260, al: 'start' }, footDark: true }; }
  };
  function palette(o) {
    var t = TPL.filter(function (z) { return z.id === o.template; })[0] || TPL[0], p = Object.assign({}, t.p);
    if (o.palette === 'app' && o.app) { p = { bg: o.app.bg, bg2: o.app.bg2 || o.app.bg, ink: o.app.ink, mute: o.app.mute, acc: o.app.acc, card: o.app.card || o.app.bg, dark: isDark(o.app.bg) }; }
    else if (o.swatch != null && SWATCHES[o.swatch]) { var s = SWATCHES[o.swatch], d = isDark(s[0]); p.bg = s[0]; p.bg2 = s[1]; p.dark = d; p.ink = d ? '#f2ead7' : (t.p.dark ? '#1b2430' : t.p.ink); p.mute = d ? '#b4bccf' : (t.p.dark ? '#667' : t.p.mute); p.card = d ? alpha(s[0], .85) : '#ffffff'; if (d && !isDark(t.p.acc || '#000')) { } if (d && isDark(p.acc)) p.acc = '#d4b46a'; }
    return { t: t, p: p };
  }
  function render(o) {
    o = Object.assign({ template: 'editorial', format: 'portrait', align: 'auto', size: 1, brand: true, showSource: true, showCover: false, palette: 'template', text: '' }, o || {});
    var W = 1080, H = o.format === 'square' ? 1080 : 1350, cv = document.createElement('canvas'); cv.width = W; cv.height = H; var x = cv.getContext('2d'), pal = palette(o), P = pal.p;
    return loadFonts().then(function () {
      var text = String(o.text || '').replace(/[ \t]+/g, ' ').trim(), ar = AR_RE.test(text), en = !!o.en;
      var fk = o.font && FONTS[o.font] ? o.font : pal.t.font, fam = ar ? FONTS[fk].ar : FONTS[fk].f;
      var lay = T[pal.t.id](x, W, H, P, o);
      var box = Object.assign({}, lay.box); if (o.format === 'square') { box.h = Math.max(260, box.h - 270); lay.foot.y = H - (lay.foot.al === 'center' ? 300 : 280); }
      var weight = lay.weight || (fk === 'sans' ? 500 : 400); var ink = (lay.footDark || !P.dark) ? P.ink : P.ink; if (lay.footDark && P.dark) ink = P.ink;
      var showCover = !!(o.showCover && o.coverImg), cw = 150, ch = 220;
      if (showCover) { box.h -= 0; }
      if (ar) lay.italic = false;
      var L = fitText(x, text, fam, (lay.italic ? 'italic ' : '') + weight, box, o, ar);
      var used = drawLines(x, L, box, o.align, ar, fam, (lay.italic ? 'italic ' : '') + weight, ink, lay.valign);
      if (lay.mark) { x.save(); x.direction = 'ltr'; x.fillStyle = lay.mark.col; x.font = '700 ' + lay.mark.size + 'px Amiri, serif'; x.textAlign = lay.mark.left ? 'left' : 'center'; x.fillText(ar ? '”' : lay.mark.ch, lay.mark.x, Math.min(lay.mark.y + 80, used.top + 40)); x.restore(); }
      var f = lay.foot, al = o.align === 'auto' ? f.al : o.align; var fy = Math.max(used.bottom + 30, f.y);
      if (lay.rule) { x.globalAlpha = .6; x.fillStyle = P.acc; if (al === 'center') x.fillRect(W / 2 - 50, fy - 18, 100, 3); else x.fillRect(f.x, fy - 18, 100, 3); x.globalAlpha = 1; }
      var sx = f.x, sw = f.w;
      if (showCover) { var cx = al === 'center' ? W / 2 - cw / 2 : (((al === 'start') === !ar) ? f.x : f.x + f.w - cw); var cy = Math.min(fy + 6, H - ch - 120); x.save(); x.shadowColor = 'rgba(0,0,0,.35)'; x.shadowBlur = 24; x.shadowOffsetY = 10; rr(x, cx, cy, cw, ch, 8); x.fillStyle = '#ddd'; x.fill(); x.restore(); x.save(); rr(x, cx, cy, cw, ch, 8); x.clip(); try { x.drawImage(o.coverImg, cx, cy, cw, ch); } catch (e) { } x.restore(); if (al !== 'center') { sw = f.w - cw - 30; if ((al === 'start') === !ar) sx = f.x + cw + 30; } else { fy = cy + ch + 24; } }
      srcBlock(x, o, P, ar, sx, fy, sw, al, fam); brand(x, o, P, W, H, ar, en, lay.brandY);
      return cv;
    });
  }
  window.LiQuote = { render: render, TEMPLATES: TPL, FONTS: FONTS, SWATCHES: SWATCHES, isDark: isDark };
})();

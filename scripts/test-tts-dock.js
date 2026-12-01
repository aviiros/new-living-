// In-book reading aloud (web-src/dock.js) with the shared text preparation (tts-prep.js): which text, language and voice reach the speech engine.
// A stand-in speech engine records the utterances (the phone's real engine is not available here).
const { chromium } = require('playwright'); const fs = require('fs'); const R = __dirname + '/..';
(async () => {
  const br = await chromium.launch(), fail = []; const ck = (n, c, x) => { console.log(c ? 'ok  ' : 'FAIL', n, x || ''); if (!c) fail.push(n); };
  const pg = await br.newPage({ viewport: { width: 420, height: 800 } }); const errs = []; pg.on('pageerror', (e) => errs.push(String(e)));
  await pg.setContent('<!doctype html><html lang="ar"><body><p>مرحبا   بكم !!! في  الكتاب ،الجديد .هل أنت جاهز ؟؟</p><p>This is an English quotation inside the book.</p><p>قيمة π هي 3.14 تقريبا، ثم ذهب د. أحمد إلى السوق.</p></body></html>');
  await pg.addScriptTag({ content: `window.__sp=[];window.__vs=[{name:'ar-net',lang:'ar-XA',localService:false},{name:'ar-local',lang:'ar-SA',localService:true},{name:'en-local',lang:'en-US',localService:true}];
    window.SpeechSynthesisUtterance=function(t){this.text=t};
    Object.defineProperty(window,'speechSynthesis',{value:{getVoices:function(){return window.__vs},speak:function(u){window.__sp.push({t:u.text,lang:u.lang,v:u.voice&&u.voice.name});setTimeout(function(){u.onstart&&u.onstart();u.onend&&u.onend()},5)},cancel:function(){},pause:function(){},resume:function(){},speaking:false},configurable:true});` });
  await pg.addScriptTag({ content: 'window.__LI={ui:"ar",id:"t"};' });
  await pg.addScriptTag({ content: fs.readFileSync(R + '/web-src/tts-prep.js', 'utf8') });
  await pg.addScriptTag({ content: fs.readFileSync(R + '/web-src/dock.js', 'utf8') }); await pg.waitForTimeout(600);
  await pg.click('#dkL'); await pg.waitForTimeout(300);
  const had = await pg.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('p')); const g = getSelection(); g.removeAllRanges(); g.addRange(r); const b = document.querySelector('[data-a="sprev"]'); if (b) { b.click(); return true; } return false; });
  await pg.waitForTimeout(1200); const sp = await pg.evaluate(() => window.__sp);
  ck('listen button found', had); console.log(JSON.stringify(sp));
  ck('Arabic text is cleaned before it is spoken', sp.some((x) => x.t === 'مرحبا بكم! في الكتاب، الجديد. هل أنت جاهز؟' || x.t.startsWith('مرحبا بكم!')));
  ck('Arabic uses the offline Arabic voice', sp.filter((x) => /[؀-ۿ]/.test(x.t)).every((x) => x.v === 'ar-local'));
  ck('the English paragraph is spoken with the English voice', sp.filter((x) => /English/.test(x.t)).every((x) => x.v === 'en-local'));
  ck('no cut inside 3.14 or after د.', !sp.some((x) => /3\.$/.test(x.t) || /د\.$/.test(x.t)));
  ck('no page errors', errs.length === 0, errs.join(' | '));
  console.log(fail.length ? 'FAIL: ' + fail.join(', ') : 'PASS'); await br.close(); process.exit(fail.length ? 1 : 0);
})();

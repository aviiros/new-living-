// Global full-text search test: real Chromium + real IndexedDB, books stored through the library's own file store.
const H=require('./lib-harness.js'),{seed}=require('./lib-seed.js');
let fail=0;const ok=(c,m)=>{if(!c){fail++;console.log('FAIL',m)}else console.log('ok  ',m)};
const para=(a,n)=>Array.from({length:n},(_,i)=>a(i)).join('\n');
const AR_HTML='<html><body><h1>الفصل الأول</h1>'+para(i=>`<p>في البدء كانت الكلمة، والتأمُّل في الحياة يبدأ من الداخل رقم ${i}.</p>`,30)+'<h1>الفصل الثاني</h1><p>إنَّ الحكمة ضالة المؤمن أنّى وجدها فهو أحق بها، ومَن طلبَ العُلا سهرَ الليالي.</p>'+para(i=>`<p>فقرة عادية رقم ${i} بلا كلمات خاصة.</p>`,40)+'</body></html>';
const EN_HTML='<html><body><h1>Chapter One</h1>'+para(i=>`<p>It is a truth universally acknowledged, number ${i}.</p>`,30)+'<h1>Chapter Two</h1><p>A wholly unique sentence about the Zeppelin over Café Müller appears here.</p>'+para(i=>`<p>Plain filler paragraph ${i}.</p>`,40)+'</body></html>';
const TPL_HTML='<html><body><div id="li-orig-data"></div>'+'<section id="sec-a"><h2>Part A</h2><p>Nothing special in part A.</p></section><section id="sec-b"><h2>Part B</h2><p>The quokka lives only in part B of this template book.</p></section></body></html>';
(async()=>{
 const h=await H.start({viewport:{width:420,height:900}});const pg=h.pg;
 await pg.evaluate(()=>{const s=document.getElementById('splash');if(s)s.remove()});
 await seed(pg);
 // store the books' html in the library's own file store (same path the reader uses)
 await pg.evaluate(async([A,E,T])=>{const l=await window.api.state();
   const put=(id,html)=>new Promise((res,rej)=>{const r=indexedDB.open('livingideas-library',1);r.onsuccess=()=>{const t=r.result.transaction('files','readwrite');t.objectStore('files').put(new Blob([html],{type:'text/html'}),id+'/index.html');t.oncomplete=res;t.onerror=rej}});
   await put('b1',A);await put('b2',E);await put('b4',T);
   const b4=l.books.find(b=>b.id==='b4');b4.tpl=true;b4.format='html';await window.__liSet({})},[AR_HTML,EN_HTML,TPL_HTML]);
 // first sync indexes only html/epub books that really have content; the rest (no file) are skipped quietly
 await pg.evaluate(async()=>{await window.LiFT.sync((await window.api.state()).books,window.api.bookHtml)});
 await pg.waitForFunction(()=>new Promise(r=>window.LiFT.status().then(s=>r(s.books>=3))),null,{timeout:20000});
 const st=await pg.evaluate(()=>window.LiFT.status());ok(st.books>=3,`index built (${st.books} books)`);
 const S=(q,o)=>pg.evaluate(async([q,o])=>{const b=(await window.api.state()).books.filter(x=>x.format==='html'||x.format==='epub');const t=performance.now();const r=await window.LiFT.search(q,Object.assign({books:b},o||{}));return {n:r.results.length,books:[...new Set(r.results.map(x=>x.bid))],ms:performance.now()-t,first:r.results[0]&&{para:r.results[0].para.slice(0,60),label:r.results[0].label,pct:r.results[0].pct,tgt:window.LiFT.target(r.results[0]),sn:window.LiFT.snippet(r.results[0]).pieces}}},[q,o]);
 let r=await S('التامل');ok(r.n>=25&&r.books.join()==='b1','Arabic: undiacritised query finds diacritised text (التأمُّل)');
 ok(r.first&&r.first.sn.some(p=>p[1]&&/التأمُّل/.test(p[0])),'highlight shows the ORIGINAL text with its diacritics');
 r=await S('الحكمه ضاله');ok(r.n===1&&r.books[0]==='b1','Arabic: ة/ه and variants normalised, multi-word AND');ok(r.first.label==='الفصل الثاني','result shows its chapter');
 r=await S('العلا سهر');ok(r.n===1,'Arabic hamza/alef/diacritics inside a phrase');
 r=await S('zeppelin cafe muller');ok(r.n===1&&r.books[0]==='b2','Latin: case and accents ignored (Café Müller)');
 r=await S('"universally acknowledged"');ok(r.n>=25&&r.books[0]==='b2','phrase search in quotes');
 r=await S('"acknowledged universally"');ok(r.n===0,'phrase order is respected');
 r=await S('quokka');ok(r.n===1&&r.books[0]==='b4'&&r.first.tgt.section==='sec-b','template book: result carries its section id');
 r=await S('zeppelin');ok(r.first.tgt.annot&&r.first.tgt.annot.quote.startsWith('Zeppelin')&&r.first.tgt.annot.type==='sr','generic book: result carries an exact quote for the reader to locate');
 r=await S('كلمة_غير_موجودة_أبدا');ok(r.n===0,'no false hits');
 const books=await pg.evaluate(async()=>(await window.api.state()).books.filter(x=>x.id==='b2'));r=await S('truth',{books});ok(r.books.join()==='b2','book filter limits the search');
 const perf=await S('الحياة');ok(perf.ms<400,`fast (${perf.ms.toFixed(0)} ms in Chromium, 3 small books; NOT a device measurement)`);
 // offline: no network is used; index lives in its own IndexedDB
 ok(await pg.evaluate(()=>new Promise(r=>{const q=indexedDB.open('li-ft');q.onsuccess=()=>{r([...q.result.objectStoreNames].sort().join())}})) ==='c,m,v','index stored locally in IndexedDB (li-ft)');
 // exact navigation through the real UI -> openBook receives the target
 await pg.evaluate(()=>{window.__opened=null;});
 await pg.evaluate(()=>document.querySelector('#nav [data-v=ft]').click());
 await pg.fill('#ftq','zeppelin');await pg.waitForSelector('.ftr');
 ok(await pg.evaluate(()=>document.querySelectorAll('.ftr mark').length)>=1,'UI shows highlighted snippets');
 ok(await pg.evaluate(()=>/Chapter Two/.test(document.querySelector('.ftw').textContent)),'UI shows chapter and position');
 await pg.fill('#ftq','التامل');await pg.waitForFunction(()=>document.querySelectorAll('.ftr').length>=1);
 await pg.selectOption('#ftl','la');await pg.waitForTimeout(400);ok(await pg.evaluate(()=>document.querySelectorAll('.ftr').length)===0,'language filter (Latin) hides Arabic results');await pg.selectOption('#ftl','');
 await pg.selectOption('#ftb','b2');await pg.fill('#ftq','truth');await pg.waitForFunction(()=>{const m=document.querySelector('.fts mark');return m&&/truth/i.test(m.textContent)});ok(await pg.evaluate(()=>document.querySelectorAll('#ftres .fth').length===1),'book filter in the UI');

 // exact navigation in the REAL reader code (reader.js) for a generic book: land on the matching paragraph
 {const fs=require('fs');const rd=fs.readFileSync(__dirname+'/../web-src/reader.js','utf8');
  const long='<html><body><h1>Chapter One</h1>'+Array.from({length:120},(_,i)=>`<p style="margin:0 0 30px">Filler paragraph ${i} with ordinary words only.</p>`).join('')+'<p id="the-one">A wholly unique sentence about the Zeppelin over Café Müller appears here.</p>'+Array.from({length:80},(_,i)=>`<p style="margin:0 0 30px">Tail paragraph ${i}.</p>`).join('')+'</body></html>';
  const bk=await pg.context().browser().newPage();await bk.setContent(long);await bk.evaluate(()=>{window.__LI={lang:'en'}});await bk.addScriptTag({content:rd});
  const tgt=await pg.evaluate(async html=>{const x=window.LiFT.extract(html,false);const hit={bid:'x',para:x.paras.find(p=>/Zeppelin/.test(p)),terms:['zeppelin'],pct:50,tpl:false,secId:''};return window.LiFT.target(hit)},long);
  await bk.evaluate(t=>{postMessage({liCmd:'init',annots:[],prefs:{},pct:0},'*');setTimeout(()=>postMessage({liCmd:'goto',annot:t.annot},'*'),700)},tgt);
  await bk.waitForTimeout(5000);
  const at=await bk.evaluate(()=>{const e=document.elementFromPoint(innerWidth/2,innerHeight/2);return e&&e.closest('p')?e.closest('p').id||e.closest('p').textContent.slice(0,40):'?'});
  ok(at==='the-one','real reader scrolls to the exact matching paragraph (landed on: '+at+')');await bk.close();}
 // update: edit -> re-indexed; delete -> forgotten
 await pg.evaluate(async()=>{const put=(id,html)=>new Promise((res)=>{const r=indexedDB.open('livingideas-library',1);r.onsuccess=()=>{const t=r.result.transaction('files','readwrite');t.objectStore('files').put(new Blob([html],{type:'text/html'}),id+'/index.html');t.oncomplete=res}});await put('b2','<html><body><h1>New</h1><p>Completely different narwhal text.</p></body></html>');const l=await window.api.state();l.books.find(b=>b.id==='b2').hash='changed';});
 await pg.evaluate(async()=>{await window.LiFT.sync((await window.api.state()).books,window.api.bookHtml)});await pg.waitForTimeout(1500);
 r=await S('narwhal');ok(r.n===1,'modified book is re-indexed');r=await S('zeppelin');ok(r.n===0,'old content of the modified book is gone');
 await pg.evaluate(async()=>{const l=await window.api.state();l.books=l.books.filter(b=>b.id!=='b1');await window.LiFT.sync(l.books,window.api.bookHtml)});await pg.waitForTimeout(800);
 const m=await pg.evaluate(()=>new Promise(r=>{const q=indexedDB.open('li-ft');q.onsuccess=()=>{const t=q.result.transaction('m');const g=t.objectStore('m').getAllKeys();g.onsuccess=()=>r(g.result)}}));ok(!m.includes('b1'),'deleted book removed from the index');
 // dedupe: identical content shares one record
 await pg.evaluate(async()=>{const l=await window.api.state();const put=(id,html)=>new Promise((res)=>{const r=indexedDB.open('livingideas-library',1);r.onsuccess=()=>{const t=r.result.transaction('files','readwrite');t.objectStore('files').put(new Blob([html],{type:'text/html'}),id+'/index.html');t.oncomplete=res}});await put('b7','<html><body><p>Same words twice in two books.</p></body></html>');await put('b8','<html><body><p>Same words twice in two books.</p></body></html>');await window.LiFT.sync(l.books.filter(b=>b.id!=='b1'),window.api.bookHtml)});await pg.waitForTimeout(1200);
 const c=await pg.evaluate(()=>new Promise(r=>{const q=indexedDB.open('li-ft');q.onsuccess=()=>{const g=q.result.transaction('c').objectStore('c').count();g.onsuccess=()=>r(g.result)}}));
 const mm=await pg.evaluate(()=>new Promise(r=>{const q=indexedDB.open('li-ft');q.onsuccess=()=>{const g=q.result.transaction('m').objectStore('m').getAll();g.onsuccess=()=>r(g.result.map(x=>x.th))}}));
 ok(new Set(mm).size<mm.length,'identical content is stored once (shared record)');
 ok(!h.errs.length,'no page errors '+JSON.stringify(h.errs.slice(0,3)));
 await h.close();console.log(fail?'FAILED '+fail:'full-text search: all checks passed');process.exit(fail?1:0);
})();

// Bookmarks hub test: reuses real stored records (HTML-template ext, generic/PDF annots, audio), no data rewrite.
const H=require('./lib-harness.js'),{seed}=require('./lib-seed.js');
let fail=0;const ok=(c,m)=>{if(!c){fail++;console.log('FAIL',m)}else console.log('ok  ',m)};
(async()=>{
 const h=await H.start({viewport:{width:420,height:900}});const pg=h.pg;
 await pg.evaluate(()=>{const s=document.getElementById('splash');if(s)s.remove()});
 await seed(pg);
 // existing records of every kind
 await pg.evaluate(async()=>{const l=await window.api.state(),B=id=>l.books.find(b=>b.id===id),N=Date.now(),D=864e5;
  B('b1').ext={progress:62,highlights:[{id:'h1',text:'hl text',section:'s1',date:'2026-11-01'}],notes:[{id:'n1',kind:'note',selectedText:'sel',body:'my note',section:'s2'}],bookmarks:[{id:'m1',text:'التأمل في الحياة يبدأ من الداخل',section:'s3',sectionLabel:'الفصل الثالث',date:'2026-11-20'},{id:'m2',text:'second',section:'s4',sectionLabel:'Chapter 4',date:'2026-12-01'}]};
  B('b2').annots=[{id:'a1',type:'bm',quote:'It is a truth universally acknowledged',prefix:'',pct:12.5,date:'2026-11-10'},{id:'a2',type:'hl',quote:'highlight not bookmark',pct:20,date:'2026-11-11'},{id:'a3',type:'note',quote:'q',note:'n',pct:30,date:'2026-11-12'}];
  B('b3').annots=[{id:'p1',type:'bm',page:7,pct:5,quote:'Page 7',date:N-2*D},{id:'p2',type:'bm',page:30,pct:40,quote:'Page 30',date:N-40*D}];
  B('b6').audio={pos:600,dur:20000,bm:[{t:125,note:'intro',date:'2026-11-05'}]};
  await __liSet({});});
 const before=await pg.evaluate(async()=>JSON.stringify((await window.api.state()).books.map(b=>[b.id,b.ext,b.annots,b.audio])));
 await pg.evaluate(()=>{document.querySelector('#nav [data-v=bm]').click()});
 const n=()=>pg.evaluate(()=>document.querySelectorAll('#bmlist .bmc').length);
 ok(await n()===6,`all bookmarks of all formats listed once (got ${await n()}; expect 2 ext + 1 annot + 2 pdf + 1 audio, highlights/notes excluded)`);
 ok(await pg.evaluate(()=>document.querySelector('#bmcount').textContent.length>0),'count line');
 ok(await pg.evaluate(()=>[...document.querySelectorAll('#bmlist .bmc')].every(c=>c.querySelector('.cv')&&c.querySelector('.bmt b')&&c.querySelector('.bmw'))),'each card has cover, title and location/date');
 ok(await pg.evaluate(()=>[...document.querySelectorAll('#bmlist .bmc q')].every(q=>!/^Page \d+$/.test(q.textContent))),'"Page n" filler is not shown as a text preview');
 // search (Arabic normalisation) / book filter / date / sort
 await pg.fill('#bmq','التامل في الحياه');ok(await n()===1,'Arabic search ignores hamza/diacritic variants');
 await pg.fill('#bmq','');await pg.fill('#bmq','pride');ok(await n()===1,'search by book title');await pg.fill('#bmq','');
 await pg.selectOption('#bmb','b1');ok(await n()===2,'filter by book');await pg.selectOption('#bmb','');
 await pg.selectOption('#bmd','7');ok(await n()>=1&&await n()<6,'filter by date');await pg.selectOption('#bmd','all');
 await pg.selectOption('#bms','old');const first=await pg.evaluate(()=>window.__bmShown[0].ts);await pg.selectOption('#bms','new');const last=await pg.evaluate(()=>window.__bmShown[0].ts);ok(last>first,'sort newest/oldest');
 await pg.selectOption('#bms','book');ok(await n()===6,'sort by book');
 // tags
 await pg.evaluate(()=>{const m=window.__bmShown[0];document.querySelector('[data-bmtag="0"]').click()});
 await pg.fill('#bmTagIn','favorite');await pg.press('#bmTagIn','Enter');await pg.click('#bmTagOk');await pg.waitForTimeout(300);
 ok(await pg.evaluate(()=>document.querySelectorAll('#bmlist .bmtags span').length)>=1,'tag saved and shown');
 ok(await pg.evaluate(()=>!!document.querySelector('#bmt')),'tag filter appears');
 await pg.selectOption('#bmt','favorite');ok(await n()===1,'filter by tag');await pg.selectOption('#bmt','');
 // navigation: opens the right book with the exact saved position
 const nav=await pg.evaluate(()=>{let got=[];const o=window.openBook;return window.__bmShown.map(m=>({id:m.b.id,go:m.x.go}))});
 ok(nav.some(x=>x.id==='b1'&&x.go.section==='s3')&&nav.some(x=>x.id==='b2'&&x.go.annot&&x.go.annot.id==='a1')&&nav.some(x=>x.id==='b3'&&x.go.annot&&x.go.annot.page===7),'each bookmark carries its book and exact position');
 // remove: only the bookmark (annot) goes; book, highlights, notes stay
 const idx=await pg.evaluate(()=>window.__bmShown.findIndex(m=>m.b.id==='b2'));
 await pg.click(`[data-bmd="${idx}"]`);await pg.waitForTimeout(300);
 const aft=await pg.evaluate(async()=>{const l=await window.api.state();const b=l.books.find(x=>x.id==='b2');return {n:l.books.length,an:b.annots.map(a=>a.id)}});
 ok(aft.n===8&&aft.an.join()==='a2,a3','removing a bookmark keeps the book, its highlight and its note');
 ok(await n()===5,'list updated after removal');
 ok(await pg.evaluate(()=>[...document.querySelectorAll('#bmlist .bmc')].filter(c=>c.querySelector('.bmro')).length)===3,'template/audio bookmarks (stored inside their book) show "remove inside the book"');
 // nothing else rewritten
 const after=await pg.evaluate(async()=>JSON.stringify((await window.api.state()).books.map(b=>[b.id,b.ext,b.annots,b.audio])));
 const bj=JSON.parse(before),aj=JSON.parse(after);ok(bj.every((r,i)=>r[0]===aj[i][0]&&JSON.stringify(r[1])===JSON.stringify(aj[i][1])&&JSON.stringify(r[3])===JSON.stringify(aj[i][3])),'ext data and audio data untouched');
 // home card + count
 await pg.evaluate(()=>document.querySelector('#nav [data-v=home]').click());
 ok(await pg.evaluate(()=>{const c=document.querySelector('.b-bmk');return !!c&&c.dataset.v==='bm'&&/5|٥/.test(c.textContent)}),'home card shows count and links to the hub');
 // empty hub
 await pg.evaluate(async()=>{const l=await window.api.state();l.books.forEach(b=>{b.annots=[];if(b.ext)b.ext.bookmarks=[];if(b.audio)b.audio.bm=[]});await __liSet({});document.querySelector('#nav [data-v=bm]').click()});
 ok(await pg.evaluate(()=>/\b0|٠|No bookmarks|لا توجد/.test(document.querySelector('#bmlist').textContent)),'empty state');
 ok(!h.errs.length,'no page errors '+JSON.stringify(h.errs.slice(0,3)));
 await h.close();console.log(fail?'FAILED '+fail:'bookmarks hub: all checks passed');process.exit(fail?1:0);
})();

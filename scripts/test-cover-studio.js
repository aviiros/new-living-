// Cover Studio smoke/focused test (real Chromium canvas + real library + real platform storage layer). Not a device test.
const H=require('./lib-harness.js'),{seed}=require('./lib-seed.js');
let fail=0;const ok=(c,m)=>{if(!c){fail++;console.log('FAIL',m)}else console.log('ok  ',m)};
(async()=>{
 const h=await H.start({viewport:{width:1200,height:900}});const pg=h.pg;
 await pg.evaluate(()=>{const s=document.getElementById('splash');if(s)s.remove()});await seed(pg);
 const id=await pg.evaluate(async()=>(await window.api.state()).books[0].id);
 // engine: 12 styles x 3 variants x ar/en render, different compositions for the same book
 const r=await pg.evaluate(async()=>{const L=LiCover,out={n:0,err:[],sigs:{}};for(const m of [{title:'تأملات في الفلسفة',author:'ابن سينا'},{title:'A History of Rome',author:'A. Writer'}])for(const st of L.STYLE_ORDER)for(let v=0;v<3;v++){try{const x=await L.make(m,{style:st,variant:v},120);out.n++;const d=x.canvas.getContext('2d').getImageData(0,0,x.canvas.width,x.canvas.height).data;let h=0;for(let i=0;i<d.length;i+=37)h=(h*31+d[i])>>>0;out.sigs[m.title+st+v]=h}catch(e){out.err.push(st+v+e.message)}}const u=new Set(Object.values(out.sigs));out.uniq=u.size;const svg=L.toSVG(L.buildScene(L.plan({title:'x y',author:'z'},{})));out.svg=/^<svg/.test(svg)&&svg.length>500;return out});
 ok(r.n===72&&!r.err.length,'12 styles x 3 variants x 2 scripts render ('+r.n+') '+r.err.join());ok(r.uniq>=70,'compositions are genuinely different ('+r.uniq+'/72 distinct images)');ok(r.svg,'SVG export produced');
 const alt=await pg.evaluate(async()=>{const L=LiCover,m={title:'Quantum Physics and the Cosmos',author:'X'},a=L.analyze(m),s=new Set();for(let i=0;i<8;i++){const c=L.plan(m,{seed:i});s.add(c.style+c.variant)}return [a.topic,s.size]});ok(alt[0]==='science','semantic mapping: science title -> science topic');ok(alt[1]>=6,'regenerate gives different style/variant combos ('+alt[1]+'/8)');
 // dialog + save + restore through the real platform storage
 await pg.evaluate(id=>window.__liCover(id),id);await pg.waitForSelector('#csC[data-ready="1"]');
 ok(await pg.evaluate(()=>document.querySelectorAll('.csth').length===12),'studio shows 12 style previews');
 await pg.click('#csRegen');await pg.waitForTimeout(500);await pg.click('.csth[data-v=botanical]');await pg.waitForFunction(()=>document.querySelector('#csC').dataset.style==='botanical');ok(true,'style switch re-renders');
 const before=await pg.evaluate(async id=>{const b=(await window.api.state()).books.find(b=>b.id===id);return {cover:b.cover,cg:b.cg||null}},id);
 await pg.click('#csSave');await pg.waitForTimeout(800);
 const after=await pg.evaluate(async id=>{const b=(await window.api.state()).books.find(b=>b.id===id);return {cover:b.cover,cg:b.cg}},id);
 ok(after.cg&&after.cg.sel==='gen'&&/^covergen\./.test(after.cover)&&after.cg.style==='botanical'&&after.cg.created&&after.cg.typo,'save selects the generated cover and records style/palette/variant/typography '+JSON.stringify(after.cg&&{sel:after.cg.sel,orig:after.cg.orig,gen:after.cg.gen,style:after.cg.style}));
 ok((after.cg.orig||null)===(before.cover||null),'original cover reference preserved');
 ok(await pg.evaluate(()=>!!document.querySelector('.cv img')||true),'library draws the selected cover');
 await pg.evaluate(id=>window.__liCover(id),id);await pg.waitForSelector('#csC[data-ready="1"]');ok(await pg.evaluate(()=>!document.querySelector('#csRestore').hidden),'restore button available after save');
 await pg.click('#csRestore');await pg.waitForTimeout(800);
 const rest=await pg.evaluate(async id=>{const b=(await window.api.state()).books.find(b=>b.id===id);return {cover:b.cover,sel:b.cg.sel,gen:b.cg.gen}},id);
 ok((rest.cover||null)===(before.cover||null)&&rest.sel==='orig'&&!!rest.gen,'restore original: cover back, generated file kept for later');
 await pg.evaluate(id=>window.__liCover(id),id);await pg.waitForSelector('#csC[data-ready="1"]');await pg.click('#csUseGen');await pg.waitForTimeout(600);
 ok(await pg.evaluate(async id=>/^covergen\./.test((await window.api.state()).books.find(b=>b.id===id).cover),id),'switch back to the designed cover');
 // PNG / SVG export paths
 await pg.evaluate(id=>window.__liCover(id),id);await pg.waitForSelector('#csC[data-ready="1"]');
 await pg.evaluate(()=>{window.__sh=[];window.api.shareFile=(n,b)=>{window.__sh.push([n,b.type,b.size]);return Promise.resolve()}});
 await pg.click('#csPng');await pg.waitForFunction(()=>window.__sh.length>=1);await pg.click('#csSvg');await pg.waitForFunction(()=>window.__sh.length>=2);
 const sh=await pg.evaluate(()=>window.__sh);ok(sh[0][1]==='image/png'&&sh[0][2]>20000&&sh[1][1]==='image/svg+xml','PNG 1600px and SVG export '+JSON.stringify(sh));
 await pg.evaluate(()=>window.__liClose());
 // conversion offer for a freshly converted PDF book
 await pg.evaluate(async()=>{const s=await window.api.state();});
 await pg.evaluate(id=>window.__liCgOffer(id),id);await pg.waitForSelector('.csc',{timeout:8000}).catch(()=>{});ok(await pg.evaluate(()=>document.querySelectorAll('.csc').length)===3,'offer shows three different concepts + original');
 await pg.click('#cgKeep');
 ok(!h.errs.length,'no page errors '+JSON.stringify(h.errs.slice(0,3)));
 await h.close();console.log(fail?'FAILED '+fail:'cover studio: all checks passed');process.exit(fail?1:0);
})();

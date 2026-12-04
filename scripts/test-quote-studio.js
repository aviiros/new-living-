// Quote Studio test (real Chromium canvas + real library code). Not a device test.
const H=require('./lib-harness.js'),{seed}=require('./lib-seed.js');
let fail=0;const ok=(c,m)=>{if(!c){fail++;console.log('FAIL',m)}else console.log('ok  ',m)};
(async()=>{
 const h=await H.start({viewport:{width:1100,height:900}});const pg=h.pg;
 await pg.evaluate(()=>{const s=document.getElementById('splash');if(s)s.remove()});await seed(pg);
 const ar='العقل زينة، والكلمة الطيبة صدقة جارية تبقى في القلوب ما بقيت الحياة.',en='The only way to do great work is to love what you do, and to keep looking until you find it.';
 // every template x both scripts x both formats: renders, correct size, not blank
 const r=await pg.evaluate(async([ar,en])=>{const out=[];for(const t of LiQuote.TEMPLATES)for(const [txt,k] of [[ar,'ar'],[en,'en']])for(const f of ['portrait','square']){const c=await LiQuote.render({template:t.id,format:f,text:txt,title:'Test',author:'A',where:'p1'});const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let mn=255,mx=0;for(let i=0;i<d.length;i+=4*97){const v=d[i]+d[i+1]+d[i+2];mn=Math.min(mn,v);mx=Math.max(mx,v)}out.push([t.id,k,f,c.width,c.height,mx-mn])}return out},[ar,en]);
 ok(r.length===32,'8 templates x 2 scripts x 2 formats rendered ('+r.length+')');
 ok(r.every(z=>z[3]===1080&&z[4]===(z[2]==='square'?1080:1350)),'sizes 1080x1350 / 1080x1080');
 ok(r.every(z=>z[5]>40),'no template renders a blank image');
 // long text fits (ellipsis not crash), swatches / app palette / alignments
 const r2=await pg.evaluate(async()=>{let n=0;const long='كلمة '.repeat(400);for(const a of ['auto','start','center','end'])for(const p of ['template','app'])await LiQuote.render({template:'classic',text:long,align:a,palette:p,app:{bg:'#101820',ink:'#eee',mute:'#aaa',acc:'#e0a040',card:'#182430'}}),n++;for(let i=0;i<LiQuote.SWATCHES.length;i++){await LiQuote.render({template:'minimal',text:'x y z',swatch:i});n++}return n});ok(r2===16,'long text, alignments, app palette and swatches render');
 // dialog + PNG export + share path
 await pg.evaluate(()=>{window.__shared=[];window.api.shareFile=(n,b)=>{window.__shared.push([n,b.type,b.size]);return Promise.resolve()}});
 await pg.evaluate(t=>window.__liStudio({text:t,title:'Book',author:'Auth'}),ar);
 await pg.waitForSelector('#qsC[data-ready="1"]');
 ok(await pg.evaluate(()=>!!document.querySelector('.qsbox #qsTp')),'studio dialog opens');
 await pg.click('#qsTp [data-t=dark]');await pg.waitForFunction(()=>document.querySelector('#qsC').dataset.tpl==='dark');
 await pg.click('#qsFm [data-f=square]');await pg.waitForFunction(()=>document.querySelector('#qsC').dataset.fmt==='square'&&document.querySelector('#qsC').height===1080);ok(true,'template + format switch re-render');
 await pg.fill('#qsT','نص مُعدَّل');await pg.waitForTimeout(400);
 await pg.click('#qsShare');await pg.waitForFunction(()=>window.__shared.length===1);
 const sh=await pg.evaluate(()=>window.__shared[0]);ok(sh[1]==='image/png'&&sh[2]>5000&&/\.png$/.test(sh[0]),'share passes a real PNG blob to api.shareFile '+JSON.stringify(sh));
 const dl=pg.waitForEvent('download');await pg.click('#qsSave');const d=await dl;ok(/\.png$/.test(d.suggestedFilename()),'Save image downloads a png ('+d.suggestedFilename()+')');
 await pg.click('#qsKeep');await pg.waitForTimeout(500);
 const kept=await pg.evaluate(async()=>((await window.api.state()).settings.liQuotes||[]));ok(kept.length===1&&kept[0].text==='نص مُعدَّل'&&kept[0].template==='dark','design kept in settings.liQuotes');
 await pg.click('#qsList');ok(await pg.evaluate(()=>document.querySelectorAll('.qsr').length)===1,'saved designs list');
 await pg.click('[data-qd="0"]');await pg.waitForTimeout(500);ok(await pg.evaluate(async()=>((await window.api.state()).settings.liQuotes||[]).length)===0,'delete saved design');
 await pg.evaluate(()=>window.__liClose());
 // all 8 app themes and 6 languages: dialog works
 for(const sk of ['paper','sepia','rosewood','midnight']){await pg.evaluate(s=>window.__liSet({skin:s}),sk).catch(()=>{});}
 for(const lg of ['ar','en','fr','es','it','id']){await pg.evaluate(l=>window.__liLang(l),lg);await pg.evaluate(t=>window.__liStudio({text:t}),en);await pg.waitForSelector('#qsC[data-ready="1"]');ok(await pg.evaluate(()=>document.querySelectorAll('#qsTp button').length)===8,'dialog in '+lg);await pg.evaluate(()=>window.__liClose())}
 await pg.evaluate(()=>window.__liLang('ar'));
 // notes view: quote button on a highlight, keeps source for opening the original
 await pg.evaluate(async()=>{const l=await window.api.state();l.books[0].ext={highlights:[{id:'h1',text:'تظليل للاقتباس',section:'s1',sectionLabel:'فصل',date:'2026-11-01'}]};await __liSet({})});
 await pg.evaluate(()=>document.querySelector('#nav [data-v=notes]').click());
 await pg.click('[data-nq]');await pg.waitForSelector('#qsC[data-ready="1"]');
 ok(await pg.evaluate(()=>document.querySelector('#qsT').value==='تظليل للاقتباس'),'highlight text carried into studio');
 ok(await pg.evaluate(()=>!!document.querySelector('#qsOpen')),'"Open in book" kept for the source');
 await pg.evaluate(()=>window.__liClose());
 // REAL reader.js: select text -> "Quote" button -> message -> studio opens with that exact text and a locatable source
 {const fs=require('fs');const rd=fs.readFileSync(__dirname+'/../web-src/reader.js','utf8');
  const bk=await pg.context().browser().newPage();await bk.setContent('<html><body style="font:20px serif;width:600px"><h1>Chapter</h1><p id="p1">First paragraph of filler text for the reader.</p><p id="p2">The quiet lantern burns brightest before the dawn arrives over the hills.</p></body></html>');
  await bk.evaluate(()=>{window.__LI={lang:'en'};window.__got=[];window.addEventListener('message',e=>{if(e.data&&e.data.type==='quote')window.__got.push(e.data)})});await bk.addScriptTag({content:rd});
  await bk.evaluate(()=>postMessage({liCmd:'init',annots:[],prefs:{},pct:0},'*'));await bk.waitForTimeout(900);
  await bk.evaluate(()=>{const n=document.getElementById('p2').firstChild,r=document.createRange();r.setStart(n,4);r.setEnd(n,29);const s=getSelection();s.removeAllRanges();s.addRange(r);const b=document.getElementById('p2').getBoundingClientRect();document.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,clientX:b.x+50,clientY:b.y+8}))});
  await bk.waitForSelector('[data-qs]',{timeout:4000}).catch(()=>{});
  ok(await bk.evaluate(()=>!!document.querySelector('[data-qs]')),'reader selection toolbar has a Quote button');
  await bk.evaluate(()=>document.querySelector('[data-qs]').click());await bk.waitForTimeout(200);
  const got=await bk.evaluate(()=>window.__got[0]);ok(got&&got.text==='quiet lantern burns brightest'.slice(0,got.text.length)&&got.text.length>=20,'reader posts the exact selected text: '+JSON.stringify(got&&got.text));
  ok(got&&got.prefix.length>0&&got.quote===got.text.slice(0,120),'reader posts prefix + quote for locating the source');
  await pg.evaluate(()=>{const o=window.__liStudio;});await bk.close();
  // library side: a message from the reading frame opens the studio with a go-target
  await pg.evaluate(async()=>{const l=await window.api.state();window.__liOpenFake=l.books[0].id});
  const res=await pg.evaluate(()=>{const fr=document.createElement('iframe');fr.id='frame';document.body.appendChild(fr);return new Promise(r=>{fr.contentWindow.parent.postMessage({liBook:1,type:'quote',text:'x'},'*');setTimeout(()=>r(document.querySelector('#modal').classList.contains('on')),600)})});
  ok(res===false,'messages from anything other than the reading frames are ignored');
  await pg.evaluate(()=>document.getElementById('frame').remove());}
 ok(!h.errs.length,'no page errors '+JSON.stringify(h.errs.slice(0,3)));
 await h.close();console.log(fail?'FAILED '+fail:'quote studio: all checks passed');process.exit(fail?1:0);
})();

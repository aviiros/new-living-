// Phase 3 test: Bento home + redesigned library. Real Chromium, stubbed native bridge (not a device test).
const H=require('./lib-harness.js'),{seed}=require('./lib-seed.js');
const SK=['paper','midnight','botanical','pure','sepia','rosewood','lavender','romantic'],LG=['ar','en','fr','es','it','id'];
const VP=[[320,640],[360,740],[420,900],[820,1100],[1280,800]];
let fail=0;const ok=(c,m)=>{if(!c){fail++;console.log('FAIL',m)}};
(async()=>{
 const h=await H.start({viewport:{width:420,height:900}});const pg=h.pg;
 await pg.evaluate(()=>{const s=document.getElementById('splash');if(s)s.remove()});
 await seed(pg);
 await pg.evaluate(async()=>{await __liSet({motion:'reduced',view:'grid'});document.getElementById('nav').querySelector('[data-v=home]').click()});
 const probe=()=>pg.evaluate(()=>{
  const rgb=v=>{const e=document.createElement('i');e.style.color=v;document.body.appendChild(e);const c=getComputedStyle(e).color.match(/\d+/g).map(Number);e.remove();return c};
  const L=c=>{const f=c.map(v=>{v/=255;return v<=.03928?v/12.92:Math.pow((v+.055)/1.055,2.4)});return .2126*f[0]+.7152*f[1]+.0722*f[2]};
  const cr=(a,b)=>{const x=L(a),y=L(b);return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)};
  const bg=sel=>{let e=document.querySelector(sel);while(e){const c=getComputedStyle(e).backgroundColor;if(c&&!/rgba\(0, 0, 0, 0\)/.test(c)&&c!=='transparent'){const m=c.match(/[\d.]+/g).map(Number);if(m.length<4||m[3]>.9)return m.slice(0,3)}e=e.parentElement}return [255,255,255]};
  const col=sel=>rgb(getComputedStyle(document.querySelector(sel)).color);
  const out={ow:document.documentElement.scrollWidth>innerWidth+1||document.body.scrollWidth>innerWidth+1};
  const items=[['.b-hero h2','.b-hero'],['.b-hero .a','.b-hero'],['.b-goal h3','.b-goal'],['.b-year .big small','.b-year'],['.ut b','.ut'],['.ut small','.ut'],['.thought q','.thought'],['.b-wel h2','.b-wel'],['.b-strip .sub','.b-strip']];
  out.cr=items.map(([t,b])=>{const e=document.querySelector(t);if(!e)return [t,99];return [t,cr(col(t),bg(b))]});
  // every bento card stays inside the viewport and nothing overlaps its neighbour
  const cards=[...document.querySelectorAll('.bento>.bt,.bento>.thought,.bento>.b-utils,.bento>.b-strip')].map(e=>e.getBoundingClientRect());
  out.inside=cards.every(r=>r.left>=-1&&r.right<=innerWidth+1);
  let ov=0;for(let i=0;i<cards.length;i++)for(let j=i+1;j<cards.length;j++){const a=cards[i],b=cards[j];if(a.left<b.right-2&&b.left<a.right-2&&a.top<b.bottom-2&&b.top<a.bottom-2)ov++}
  out.overlap=ov;out.cols=getComputedStyle(document.querySelector('.bento')).gridTemplateColumns.split(' ').length;
  out.dir=document.documentElement.dir;out.cards=cards.length;return out});
 for(const [w,hh] of VP){
  await pg.setViewportSize({width:w,height:hh});
  for(const lg of LG){
   for(const sk of SK){
    await pg.evaluate(async([lg,sk])=>{__liLangNP(lg);await __liSet({skin:sk,theme:'light'})},[lg,sk]);
    const r=await probe();const tag=`${w}px ${lg} ${sk}`;
    ok(!r.ow,`no overflow ${tag}`);ok(r.inside,`cards inside viewport ${tag}`);ok(r.overlap===0,`no overlapping cards ${tag}`);
    ok(r.dir===(lg==='ar'?'rtl':'ltr'),`dir ${tag}`);
    ok(r.cards>=8,`bento cards present ${tag}`);r.cr.forEach(([t,c])=>{ok(c!==99,`element exists ${t} ${tag}`);const need=/small|\.a$|\.ut small|h3/.test(t)?4.3:4.5;ok(c>=need,`contrast ${t} ${c.toFixed?c.toFixed(1):c} ${tag}`)});
   }
  }
  const r=await probe();ok(w<761?r.cols===2:w<1000?r.cols===4:r.cols===6,`bento columns at ${w}px = ${r.cols}`);
 }
 // functions: shortcuts, quote actions, view toggle, seg switching, hero open
 await pg.setViewportSize({width:420,height:900});await pg.evaluate(async()=>{__liLangNP('en');await __liSet({skin:'paper'})});
 await pg.click('#home [data-uq=notes]');ok(await pg.evaluate(()=>document.getElementById('notes').style.display)==='flex','Notes shortcut opens notes');
 await pg.evaluate(()=>document.querySelector('#nav [data-v=home]').click());
 await pg.click('#home [data-uq=hl]');ok(await pg.evaluate(()=>{const t=document.querySelector('#notes .tab.on');return !!t&&t.dataset.nt==='hl'}),'Highlights shortcut opens the highlights tab');
 await pg.evaluate(()=>document.querySelector('#nav [data-v=home]').click());
 await pg.click('#home [data-uq=au]');ok((await pg.evaluate(()=>document.getElementById('title').textContent)).length>0&&await pg.evaluate(()=>document.querySelectorAll('#grid .tile').length)===1,'Audio shortcut lists the audiobook only');
 await pg.evaluate(()=>document.querySelector('#nav [data-v=home]').click());
 ok(await pg.evaluate(()=>!!document.getElementById('thought')&&['tSave','tShare','tNext','tAdd','tList'].every(i=>document.getElementById(i))),'quote card keeps all its actions');
 await pg.click('#hvl');ok(await pg.evaluate(()=>document.querySelectorAll('#home .hlist .lrow').length)>0,'home list view works');await pg.click('#hvg');ok(await pg.evaluate(()=>document.querySelectorAll('#home .hs-row .tile').length)>0,'home grid view works');
 await pg.evaluate(()=>document.querySelector('#nav [data-v=all]').click());
 ok(await pg.evaluate(()=>document.querySelectorAll('#seg .lsg').length)>=4,'library switcher shows collections');
 ok(await pg.evaluate(()=>document.querySelectorAll('#grid .tile').length)===8,'all 8 books listed');
 await pg.click('#seg [data-v=fin]');ok(await pg.evaluate(()=>document.querySelectorAll('#grid .tile').length)===1,'switcher: finished = 1 book');
 await pg.click('#seg [data-v=want]');ok(await pg.evaluate(()=>document.querySelectorAll('#grid .tile').length)===2,'switcher: want to read = 2');
 await pg.click('#seg [data-v=all]');
 ok(await pg.evaluate(()=>document.querySelectorAll('#grid .cv .cvp').length)>=3,'progress shown on covers');
 ok(await pg.evaluate(()=>!!document.getElementById('sort')&&!!document.getElementById('size')&&!!document.getElementById('vg')&&!!document.getElementById('vl')),'sort, size and view controls kept');
 await pg.click('#vl');ok(await pg.evaluate(()=>document.querySelectorAll('#list .lrow').length)===8,'list view shows 8 rows');await pg.click('#vg');
 // library layout in every theme/language
 for(const [w,hh] of [[360,740],[1280,800]]){await pg.setViewportSize({width:w,height:hh});
  for(const lg of LG)for(const sk of SK){await pg.evaluate(async([lg,sk])=>{__liLangNP(lg);await __liSet({skin:sk,theme:'light'})},[lg,sk]);
   const r=await pg.evaluate(()=>({ow:document.documentElement.scrollWidth>innerWidth+1,sg:document.getElementById('seg').scrollWidth,bad:[...document.querySelectorAll('#grid .tile')].some(t=>{const r=t.getBoundingClientRect();return r.right>innerWidth+1||r.left<-1})}));
   ok(!r.ow&&!r.bad,`library no overflow ${w}px ${lg} ${sk}`)}}
 // empty library still shows a friendly home
 await pg.evaluate(async()=>{const l=await window.api.state();l.books.length=0;await __liSet({});document.querySelector('#nav [data-v=home]').click()});
 ok(await pg.evaluate(()=>!!document.getElementById('hAdd')),'empty home offers Add Book');
 ok(!h.errs.length,'no page errors '+JSON.stringify(h.errs.slice(0,3)));
 await h.close();console.log(fail?'FAILED '+fail:'home/library: all checks passed');process.exit(fail?1:0);
})();

// Phase 1 test: eight themes x six languages, picker preview/cancel/apply, contrast, no page errors.
// Real Chromium engine with stubbed native bridge (not a device test).
const H=require('./lib-harness.js');const fs=require('fs');
const SK=['paper','midnight','botanical','pure','sepia','rosewood','lavender','romantic'],LG=['ar','en','fr','es','it','id'];
let fail=0;const ok=(c,m)=>{if(!c){fail++;console.log('FAIL',m)}};
(async()=>{
 for(const vp of [{width:420,height:900},{width:1200,height:800}]){
  const h=await H.start({viewport:vp});const pg=h.pg;
  await pg.evaluate(()=>{const s=document.getElementById('splash');if(s)s.remove()});
  for(const lg of LG){
   for(const sk of SK){
    const r=await pg.evaluate(async([sk,lg])=>{
      __liLangNP(lg);await __liSet({skin:sk,theme:'light'});
      const cs=getComputedStyle(document.documentElement),rgb=v=>{const e=document.createElement('i');e.style.color=v;document.body.appendChild(e);const c=getComputedStyle(e).color.match(/\d+/g).map(Number);e.remove();return c};
      const L=c=>{const f=c.map(v=>{v/=255;return v<=.03928?v/12.92:Math.pow((v+.055)/1.055,2.4)});return .2126*f[0]+.7152*f[1]+.0722*f[2]};
      const cr=(a,b)=>{const x=L(rgb(a)),y=L(rgb(b));return (Math.max(x,y)+.05)/(Math.min(x,y)+.05)};
      const g=n=>cs.getPropertyValue(n).trim();
      return {skin:document.documentElement.dataset.skin,t:document.documentElement.dataset.t,dir:document.documentElement.dir,
        text:cr(g('--text'),g('--bg')),mute:cr(g('--mute'),g('--bg')),muteCard:cr(g('--mute'),g('--card')),btn:cr(g('--on-acc'),g('--acc')),
        font:getComputedStyle(document.body).fontFamily.slice(0,9),hs:document.documentElement.scrollWidth>innerWidth+1}
    },[sk,lg]);
    ok(r.skin===sk,`skin attr ${sk}`);ok((sk==='midnight')===(r.t==='dark'),`dark flag ${sk}`);
    ok(r.text>=7,`text contrast ${sk} ${r.text.toFixed(1)}`);ok(r.mute>=4.5&&r.muteCard>=4.2,`muted contrast ${sk} ${r.mute.toFixed(1)}/${r.muteCard.toFixed(1)}`);
    ok(r.btn>=4.5,`accent button contrast ${sk} ${r.btn.toFixed(1)}`);ok(!r.hs,`horizontal scroll ${sk}/${lg}`);
    ok(r.dir===(lg==='ar'?'rtl':'ltr'),`dir ${lg}`);ok(/Plex UI/.test(r.font),'UI font');
   }
   if(process.env.SHOTS&&vp.width<500&&['ar','fr'].includes(lg))for(const sk of SK){await pg.evaluate(async([sk,lg])=>{__liLangNP(lg);await __liSet({skin:sk})},[sk,lg]);await pg.waitForTimeout(150);await pg.screenshot({path:`${process.env.SHOTS}/${sk}-${lg}.png`})}
  }
  // picker: preview -> cancel -> unchanged; preview -> apply -> persisted; modal close reverts
  await pg.evaluate(async()=>{__liLangNP('en');await __liSet({skin:'paper',theme:'light'});__liSkinDlg()});
  await pg.click('.skin-b[data-k=rosewood]');
  ok(await pg.evaluate(()=>document.documentElement.dataset.skin)==='rosewood','preview applies live');
  ok(await pg.evaluate(async()=>(await window.api.state()).settings.skin)==='paper','preview not saved');
  await pg.click('#skNo');ok(await pg.evaluate(()=>document.documentElement.dataset.skin)==='paper','cancel reverts');
  await pg.evaluate(()=>__liSkinDlg());await pg.click('.skin-b[data-k=lavender]');await pg.evaluate(()=>__liClose());
  ok(await pg.evaluate(()=>document.documentElement.dataset.skin)==='paper','closing reverts preview');
  await pg.evaluate(()=>__liSkinDlg());await pg.click('.skin-b[data-k=sepia]');await pg.click('#skOk');await pg.waitForTimeout(200);
  ok(await pg.evaluate(async()=>(await window.api.state()).settings.skin)==='sepia','apply persisted');
  ok(await pg.evaluate(()=>document.documentElement.dataset.skin)==='sepia','apply visible');
  // unknown stored skin falls back safely
  await pg.evaluate(async()=>{await __liSet({skin:'nope'})});ok(await pg.evaluate(()=>document.documentElement.dataset.skin)==='paper','unknown skin -> paper');
  // paper keeps auto dark behaviour
  await pg.evaluate(async()=>{await __liSet({skin:'paper',theme:'dark'})});ok(await pg.evaluate(()=>document.documentElement.dataset.t)==='dark','paper dark still works');
  ok(!h.errs.length,'page errors '+JSON.stringify(h.errs.slice(0,3)));
  await h.close();
 }
 console.log(fail?'FAILED '+fail:'skins: all checks passed');process.exit(fail?1:0);
})();

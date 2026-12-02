// Phase 2 test: motion modes, emblem animation rules, theme in PDF viewer / audiobook player frames.
// Real Chromium with stubbed native bridge. NOT a device test; no real-device performance is measured here.
const H=require('./lib-harness.js');const fs=require('fs'),path=require('path');
const W=path.join(__dirname,'..','web-src');
const SK=['paper','midnight','botanical','pure','sepia','rosewood','lavender','romantic'];
let fail=0;const ok=(c,m)=>{if(!c){fail++;console.log('FAIL',m)}else console.log('ok  ',m)};
const player=lang=>fs.readFileSync(W+'/player.html','utf8').replace(/__LANG__/g,lang).replace(/__TITLE__/g,'T').replace(/__AUTHOR__/g,'A').replace(/__ID__/g,'x').replace(/__file/g,'f.mp3').replace(/__HASCOVER__/g,'0').replace(/__cover/g,'c');
const pdfv=lang=>fs.readFileSync(W+'/pdfviewer.html','utf8').replace('<script src="book://__ID__/__pdfjs/pdf.min.js"></script>','<script>window["pdfjs-dist/build/pdf"]={GlobalWorkerOptions:{},getDocument:function(){return{promise:new Promise(function(){})}}}</script>').replace(/__LANG__/g,lang).replace(/__TITLE__/g,'T').replace(/__ID__/g,'x');
(async()=>{
 const h=await H.start({viewport:{width:420,height:900}});const pg=h.pg;
 await pg.evaluate(()=>{const s=document.getElementById('splash');if(s)s.remove()});
 // ---- motion modes on dialogs: exactly one animation, right name, short ----
 const exp={gentle:'li-fade',fluid:'li-sheet',dynamic:'li-sheet',reduced:'none'};
 for(const m of Object.keys(exp)){
  await pg.evaluate(async m=>{await __liSet({motion:m});__liSettingsDlg()},m);
  const r=await pg.evaluate(()=>{const b=document.getElementById('box'),cs=getComputedStyle(b);return{n:cs.animationName,d:parseFloat(cs.animationDuration),cnt:b.getAnimations().length,attr:document.documentElement.dataset.motion}});
  ok(r.attr===m,`data-motion=${m}`);ok(r.n===exp[m],`dialog animation ${m}: ${r.n}`);ok(r.cnt<=1,`no duplicate dialog animation ${m} (${r.cnt})`);ok(r.d<=.4,`dialog duration short ${m} ${r.d}s`);
  await pg.evaluate(()=>__liClose());
 }
 // desktop width uses the non-sheet kinds
 await pg.setViewportSize({width:1200,height:800});
 const dexp={gentle:'li-fade',fluid:'li-rise',dynamic:'li-pop',reduced:'none'};
 for(const m of Object.keys(dexp)){await pg.evaluate(async m=>{await __liSet({motion:m});__liSettingsDlg()},m);
  const n=await pg.evaluate(()=>getComputedStyle(document.getElementById('box')).animationName);ok(n===dexp[m],`desktop dialog ${m}: ${n}`);await pg.evaluate(()=>__liClose())}
 // swapping dialog content while open: only a fade, no new sheet animation
 await pg.evaluate(async()=>{await __liSet({motion:'dynamic'});__liSettingsDlg();__liSkinDlg()});
 ok(await pg.evaluate(()=>getComputedStyle(document.getElementById('box')).animationName)==='li-fade','settings -> theme dialog swap is a plain fade');
 await pg.evaluate(()=>__liClose());
 // ---- section transitions ----
 await pg.evaluate(async()=>{await __liSet({motion:'fluid'})});
 await pg.click('#nav [data-v=all]');
 let st=await pg.evaluate(()=>{const e=['home','notes','grid','list','empty'].map(i=>document.getElementById(i)).filter(e=>e.classList.contains('mo-run'));return e.length});
 ok(st>=1,'switching section starts one transition');
 await pg.waitForTimeout(500);
 ok(await pg.evaluate(()=>document.querySelectorAll('.mo-run').length)===0,'transition class cleans itself (nothing left transformed)');
 await pg.evaluate(async()=>{await __liSet({motion:'reduced'})});await pg.click('#nav [data-v=want]');
 console.log(await pg.evaluate(()=>[...document.querySelectorAll('.mo-run')].map(e=>e.id+':'+getComputedStyle(e).animationName+':'+document.documentElement.dataset.motion)));
 ok(await pg.evaluate(()=>[...document.querySelectorAll('.mo-run')].every(e=>getComputedStyle(e).animationName==='none')),'reduced: no section animation');
 // typing a search does not replay transitions
 await pg.evaluate(async()=>{await __liSet({motion:'dynamic'})});await pg.click('#nav [data-v=all]');await pg.waitForTimeout(500);
 await pg.fill('#sb','abc');ok(await pg.evaluate(()=>document.querySelectorAll('.mo-run').length)===0,'typing in search does not retrigger');
 await pg.fill('#sb','');
 // ---- emblem ----
 await pg.evaluate(async()=>{await __liSet({motion:'gentle'});document.getElementById('dHome')&&document.getElementById('dHome').click()});
 await pg.click('#nav [data-v=home]').catch(()=>{});
 const em=()=>pg.evaluate(()=>{const c=getComputedStyle(document.querySelector('main'),'::before');return{n:c.animationName,ps:c.animationPlayState,op:c.opacity,pe:c.pointerEvents,z:c.zIndex,f:c.filter}});
 let e=await em();ok(e.n==='li-float'&&e.ps==='running','emblem animates on home');ok(e.pe==='none'&&e.z==='-1'&&e.f==='none','emblem is behind content, non-interactive, no filters');
 await pg.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'))});
 e=await em();ok(e.ps==='paused','emblem pauses when app hidden');
 await pg.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>false});document.dispatchEvent(new Event('visibilitychange'))});
 e=await em();ok(e.ps==='running','emblem resumes when visible');
 await pg.evaluate(async()=>{await __liSet({motion:'reduced'})});e=await em();ok(e.n==='none','emblem still under reduced motion');
 await pg.evaluate(async()=>{await __liSet({motion:'gentle'})});await pg.click('#nav [data-v=all]');e=await em();ok(e.n==='none','emblem static outside home');
 await pg.click('#nav [data-v=home]');
 // texts above emblem: main content is stacked over it
 ok(await pg.evaluate(()=>{const m=document.querySelector('main');return getComputedStyle(m).isolation==='isolate'}),'content isolated above emblem');
 // ---- persistence across restart ----
 await pg.evaluate(async()=>{await __liSet({motion:'dynamic',skin:'rosewood'})});
 console.log('stored',JSON.stringify(await pg.evaluate(async()=>{const s=await window.api.state();return [s.settings.motion,s.settings.skin]})));
 await pg.waitForTimeout(700);await pg.reload();await pg.waitForTimeout(2500);
 ok(await pg.evaluate(()=>document.documentElement.dataset.motion)==='dynamic','motion persists after restart');
 ok(await pg.evaluate(()=>document.documentElement.dataset.skin)==='rosewood','theme persists after restart');
 await pg.evaluate(()=>{const s=document.getElementById('splash');if(s)s.remove()});
 // ---- theme in the PDF viewer and audiobook player frames ----
 for(const [name,html] of [['player',player],['pdfviewer',pdfv]]){
  for(const lang of ['ar','en']){
   await pg.evaluate(async([h])=>{document.getElementById('reader').classList.add('on');document.getElementById('frame').removeAttribute('src');document.getElementById('frame').srcdoc=h},[html(lang)]);
   await pg.waitForTimeout(500);
   for(const sk of SK){
    await pg.evaluate(async sk=>{await __liSet({skin:sk,theme:'light'})},sk);await pg.waitForTimeout(80);
    const par=await pg.evaluate(()=>{const c=getComputedStyle(document.documentElement);return{bg:c.getPropertyValue('--bg').trim(),bg2:c.getPropertyValue('--bg2').trim(),acc:c.getPropertyValue('--acc').trim()}});
    const fr=pg.frames().find(f=>f!==pg.mainFrame()&&f.parentFrame());
    const got=await fr.evaluate(()=>{const rs=getComputedStyle(document.documentElement),b=getComputedStyle(document.body);const e=document.createElement('i');document.body.appendChild(e);return{ac:rs.getPropertyValue('--ac').trim(),bg:rs.getPropertyValue('--bg').trim(),bodyBg:b.backgroundColor,dir:document.documentElement.dir,ow:document.documentElement.scrollWidth>innerWidth+1}});
    const want=name==='player'?par.bg:par.bg2;
    const rgb=await pg.evaluate(c=>{const e=document.createElement('i');e.style.color=c;document.body.appendChild(e);const r=getComputedStyle(e).color;e.remove();return r},want);
    if(!(got.ac===par.acc&&got.bodyBg===rgb))console.log(name,lang,sk,got,par,rgb);
    ok(got.ac===par.acc&&got.bodyBg===rgb,`${name} ${lang} follows theme ${sk}`);ok(!got.ow,`${name} ${lang} ${sk} no overflow`);
    if(sk==='paper')ok(got.dir===(lang==='ar'?'rtl':'ltr'),`${name} dir ${lang}`);
   }
  }
 }
 // PDF page rendering colours untouched by the theme
 ok(await (async()=>{const fr=pg.frames().find(f=>f!==pg.mainFrame()&&f.parentFrame());return fr.evaluate(()=>{const s=[...document.styleSheets].map(x=>[...x.cssRules].map(r=>r.cssText).join('')).join('');return /\.pg\s*\{[^}]*background:\s*(#fff|rgb\(255, 255, 255\))/.test(s)})})(),'PDF page paper stays white (theme only changes the interface)');
 // theme switching while navigating: no errors
 await pg.evaluate(()=>document.getElementById('reader').classList.remove('on'));
 for(const sk of SK){await pg.evaluate(async sk=>{await __liSet({skin:sk});},sk);await pg.click('#nav [data-v=all]');await pg.click('#nav [data-v=home]')}
 ok(!(await pg.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1)),'no horizontal overflow');
 ok(!h.errs.length,'no page errors '+JSON.stringify(h.errs.slice(0,3)));
 await h.close();console.log(fail?'FAILED '+fail:'motion: all checks passed');process.exit(fail?1:0);
})();

import fs from 'fs';import zlib from 'zlib';
await import(''+new URL('../web-src',import.meta.url).pathname+'/ar-fix.js');
const set=new Set(zlib.gunzipSync(fs.readFileSync(''+new URL('../web-src',import.meta.url).pathname+'/ar-words.txt.gz')).toString().split('\n'));
const F=globalThis.liArFixMake(set);
const words=[...set].filter(w=>w.length>=5&&w.length<=9);
// corruption test: swap one letter with a look-alike
const G=['بتثني','جحخ','دذ','رز','سش','صض','طظ','عغ','فق'];let rec=0,tot=0,wrong=0,same=0;
let seed=7;const rnd=()=>(seed=(seed*1103515245+12345)&0x7fffffff)/0x7fffffff;
for(let n=0;n<4000;n++){const w=words[Math.floor(rnd()*words.length)];const pos=[...w].map((c,i)=>[c,i]).filter(([c])=>G.some(g=>g.includes(c)));if(!pos.length)continue;
 const [c,i]=pos[Math.floor(rnd()*pos.length)];const g=G.find(g=>g.includes(c)).replace(c,'');const bad=w.slice(0,i)+g[Math.floor(rnd()*g.length)]+w.slice(i+1);
 if(set.has(bad)||F.known(bad)){same++;continue}tot++;const f=F.fix(bad);if(f===w)rec++;else if(f!==bad)wrong++;}
console.log({tot,recovered:rec,changedWrong:wrong,leftAlone:tot-rec-wrong,skippedBecauseStillValidWord:same});
// clean text: how many real words get changed?
const clean='الحياة جميلة والعلم نور هذه المدرسة الكبيرة مرحبا بكم في الكتاب الجديد الذي كتبه المؤلف عن تاريخ الحضارة الإسلامية وأثرها في العالم';
console.log(F.fix(clean)===clean?'clean text unchanged':F.fix(clean));

// ---- alignment (tatweel, superscript alef, marks): the swap must land on the right letter of the ORIGINAL word
let bad = 0; const check = (c, m) => { if (!c) { bad++; console.log('FAIL', m); } else console.log('ok  ', m); };
const TAT = 'ـ';
let cases = 0, good = 0, goodTat = 0, casesTat = 0;
for (const w of words) {
  const pos = [...w].map((c, i) => [c, i]).filter(([c]) => G.some(g => g.includes(c)));
  if (!pos.length) continue; const [c, i] = pos[0]; const alt = G.find(g => g.includes(c)).replace(c, '')[0];
  const badw = w.slice(0, i) + alt + w.slice(i + 1); if (set.has(badw) || F.known(badw)) continue;
  if (F.fix(badw) !== w) continue;                       // only words this checker can repair at all
  if (cases >= 300) break; cases++;
  // tatweel before and after the damaged letter: the repair must still hit the same letter and keep the tatweel
  const withT = badw.slice(0, i) + TAT + badw.slice(i, i + 1) + TAT + badw.slice(i + 1), want = w.slice(0, i) + TAT + w[i] + TAT + w.slice(i + 1);
  casesTat++; if (F.fix(withT) === want) goodTat++;
  // tatweel at the very start / end
  if (F.fix(TAT + badw) === TAT + w) good++;
}
check(casesTat > 100 && goodTat === casesTat, `tatweel around the damaged letter: ${goodTat}/${casesTat} repaired on the right letter, tatweel kept`);
check(good === cases, `tatweel at the start: ${good}/${cases}`);
const sample = [...words].find(w => { const p = [...w].findIndex(c => G.some(g => g.includes(c))); if (p < 0) return false; const a = G.find(g => g.includes(w[p])).replace(w[p], '')[0]; const b = w.slice(0, p) + a + w.slice(p + 1); return !set.has(b) && !F.known(b) && F.fix(b) === w; });
const sp = [...sample].findIndex(c => G.some(g => g.includes(c))), sb = sample.slice(0, sp) + G.find(g => g.includes(sample[sp])).replace(sample[sp], '')[0] + sample.slice(sp + 1);
check(F.fix(sb) === sample, 'plain damaged word is repaired');
check(F.fix(sb.slice(0, 1) + 'َ' + sb.slice(1)) === sb.slice(0, 1) + 'َ' + sb.slice(1), 'a word with a mark (fatha) is left alone');
check(F.fix(sb.slice(0, 1) + 'ٰ' + sb.slice(1)) === sb.slice(0, 1) + 'ٰ' + sb.slice(1), 'a word with a superscript alef is left alone (and is not split in two)');
check(F.fix('هٰذا') === 'هٰذا' && F.fix('الرحمٰن') === 'الرحمٰن', 'words with a superscript alef are unchanged');
check(F.fix(sb + ' ' + sb) === sample + ' ' + sample, 'two damaged words in a line are both repaired');
check(F.fix(TAT) === TAT && F.fix('ـــ') === 'ـــ' && F.fix('') === '', 'tatweel alone / empty text are unchanged');
check(F.fix('abc ' + sb + ' 123') === 'abc ' + sample + ' 123', 'Latin text and digits around the word are untouched');
console.log(bad ? bad + ' FAILED' : 'ALL ARFIX CHECKS OK'); if (bad) process.exit(1);

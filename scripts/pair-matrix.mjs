// Builds the language-pair matrix from the REAL sources (needs internet): Mozilla's Bergamot model list and Hugging Face's Xenova/opus-mt models.
// Usage: node scripts/pair-matrix.mjs [out.json]   (the app's installer uses the same rules; see windows/translator-worker.mjs)
import fs from 'node:fs';
const LANGS = ['ar', 'en', 'fr', 'es', 'it', 'id'];
const MOZ = 'https://firefox.settings.services.mozilla.com/v1/buckets/main/collections/translations-models/records?_limit=5000';
const out = { when: new Date().toISOString(), bergamot: {}, marian: {}, errors: [] };
try {
  const r = await fetch(MOZ); if (!r.ok) throw new Error('registry http ' + r.status);
  const recs = (await r.json()).data || [], by = {};
  for (const x of recs) {
    if (!LANGS.includes(x.fromLang) || !LANGS.includes(x.toLang) || !x.attachment) continue;
    const k = x.fromLang + '>' + x.toLang; ((by[k] = by[k] || {})[x.fileType] = by[k][x.fileType] || []).push({ v: x.version, size: x.attachment.size, st: x.status || '', name: x.name });
  }
  for (const k of Object.keys(by)) { const g = by[k], ok = ['model', 'lex', 'vocab'].every((t) => g[t] && g[t].length); out.bergamot[k] = { complete: ok, versions: [...new Set((g.model || []).map((x) => x.v))], bytes: ['model', 'lex', 'vocab'].reduce((a, t) => a + ((g[t] && g[t][0] && g[t][0].size) || 0), 0), status: [...new Set((g.model || []).map((x) => x.st))] }; }
  out.bergamotRecordCount = recs.length;
} catch (e) { out.errors.push('bergamot: ' + e.message); }
for (const a of LANGS) for (const b of LANGS) {
  if (a === b) continue; const id = 'Xenova/opus-mt-' + a + '-' + b;
  try {
    const r = await fetch('https://huggingface.co/api/models/' + id);
    if (r.status === 404) { out.marian[a + '>' + b] = { exists: false }; continue; }
    if (!r.ok) { out.marian[a + '>' + b] = { error: 'http ' + r.status }; continue; }
    const j = await r.json(), files = (j.siblings || []).map((s) => s.rfilename);
    const need = ['onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx', 'config.json', 'tokenizer.json'];
    out.marian[a + '>' + b] = { exists: true, q8Complete: need.every((f) => files.includes(f)), missing: need.filter((f) => !files.includes(f)) };
  } catch (e) { out.marian[a + '>' + b] = { error: e.message }; }
}
const rows = ['src>tgt | bergamot (direct) | marian q8 (direct)'];
for (const a of LANGS) for (const b of LANGS) { if (a === b) continue; const k = a + '>' + b, g = out.bergamot[k], m = out.marian[k]; rows.push(k + ' | ' + (g ? (g.complete ? 'yes v' + g.versions.join('/') + ' ' + Math.round(g.bytes / 1048576) + 'MB' : 'INCOMPLETE') : 'no') + ' | ' + (m ? (m.exists ? (m.q8Complete ? 'yes' : 'exists but missing ' + m.missing.join(',')) : m.error || 'no') : '?')); }
console.log(rows.join('\n')); console.log('errors:', JSON.stringify(out.errors));
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(out, null, 1));

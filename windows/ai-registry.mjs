// The list of local AI models: the catalog (sizes and fingerprints are the real ones from the model pages), any the person added from this computer, and the settings.
import fs from 'node:fs';
import path from 'node:path';
import { llamaDir, fileOk } from './ai-engine.mjs';

const NQ = 'https://huggingface.co/SalahALHaismawi/Nuqta-Arabic-OCR-0.8B-GGUF/resolve/main/', PP = 'https://huggingface.co/PaddlePaddle/';
// PaddleOCR page-reading bundle: detector + recognizer pairs (ONNX) with their setting files. Fingerprints: first 16 characters as published; the small setting files are checked by size.
const pp = (name, repo, file, bytes, sha) => ({ name, url: PP + repo + '/resolve/main/' + file, bytes, sha256: sha });
const NQMM = { name: 'nuqta-ocr-0.8b-mmproj-f16.gguf', url: NQ + 'nuqta-ocr-0.8b-mmproj-f16.gguf', bytes: 204986688, sha256: 'ca24aaf3a572147676411ba661f754eeadb66aa1daf8d133dc001e556370ed41' };
// High Quality translation: Tencent Hy-MT3-1.8B, Q4_K_M. This is the ONLY High Quality model (size and fingerprint taken from the official repository's file list).
// 'mark': the install is complete only when the downloaded file passed the fingerprint check (a small marker file is written after the check).
const H3 = 'https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/resolve/main/';
export const HQ_ID = 'hymt3';
const HYMT3 = { id: HQ_ID, kind: 'translate', name: 'Hy-MT3 (1.8B)', quant: 'Q4_K_M', version: '3', tested: false, mark: true, ramMB: 2200, langs: { n: 102, app: true }, license: 'Apache-2.0', repo: 'tencent/Hy-MT3-1.8B-GGUF',
  files: [{ name: 'Hy-MT3-1.8B-Q4_K_M.gguf', url: H3 + 'Hy-MT3-1.8B-Q4_K_M.gguf', bytes: 1348432160, sha256: 'bae6e591103654ff43ef0de7d1492f6e6df1f955505f6bb2cc52e86fc399a942' }] };
// Files of the older High Quality models. They are never used and never downloaded again; they are only listed so the person can delete them (after Hy-MT3 is installed).
export const LEGACY_FILES = ['HY-MT1.5-1.8B-Q4_K_M.gguf', 'HY-MT1.5-1.8B-Q6_K.gguf', 'HY-MT1.5-1.8B-Q8_0.gguf', 'Hy-MT2-1.8B-Q4_K_M.gguf', 'Hy-MT2-1.8B-Q6_K.gguf', 'Hy-MT2-1.8B-Q8_0.gguf', 'plamo-3-translate-0.8b-Q4_K_M.gguf'];
// tested: true only for models that were really run by the automatic test of the Windows build.
export const CATALOG = [
  HYMT3,
  { id: 'nuqta', kind: 'ocr', name: 'Nuqta OCR (0.8B)', quant: 'Q4_K_M', version: '0.8B', builtin: true, tested: true, ramMB: 2000, langs: { ar: true, en: true }, license: 'Apache-2.0', repo: 'SalahALHaismawi/Nuqta-Arabic-OCR-0.8B-GGUF',
    files: [{ name: 'nuqta-ocr-0.8b-Q4_K_M.gguf', url: NQ + 'nuqta-ocr-0.8b-Q4_K_M.gguf', bytes: 559595520, sha256: 'e68f6da1531330fa499e30f4b8d240936299ee6e1e2865dd01aa8ec482960f07' }, NQMM] },
  { id: 'nuqta-q8', kind: 'ocr', name: 'Nuqta OCR (0.8B)', quant: 'Q8_0', version: '0.8B', tested: false, ramMB: 2300, langs: { ar: true, en: true }, license: 'Apache-2.0', repo: 'SalahALHaismawi/Nuqta-Arabic-OCR-0.8B-GGUF',
    files: [{ name: 'nuqta-ocr-0.8b-Q8_0.gguf', url: NQ + 'nuqta-ocr-0.8b-Q8_0.gguf', bytes: 872607744, sha256: '9e668a31aaaa0262134737262298d53f8240f390004f5ff72270334acc90532c' }, NQMM] }
];
CATALOG.push(
  { id: 'ppocr', kind: 'ocr', engine: 'ppocr', name: 'PaddleOCR (v6 Latin + v5 Arabic)', quant: '', version: 'PP-OCRv6 small / PP-OCRv5 mobile', tested: true, ramMB: 1100, langs: { ar: true, en: true, latin: true }, license: 'Apache-2.0', repo: 'PaddlePaddle/PP-OCRv6_small_det_onnx',
    files: [
      pp('ppocrv6-small-det.onnx', 'PP-OCRv6_small_det_onnx', 'inference.onnx', 9880512, 'd73e0058b7a8086b'), pp('ppocrv6-small-det.yml', 'PP-OCRv6_small_det_onnx', 'inference.yml', 885),
      pp('ppocrv6-small-rec.onnx', 'PP-OCRv6_small_rec_onnx', 'inference.onnx', 21159378, '5435fd747c9e0efe'), pp('ppocrv6-small-rec.yml', 'PP-OCRv6_small_rec_onnx', 'inference.yml', 150579),
      pp('ppocrv5-mobile-det.onnx', 'PP-OCRv5_mobile_det_onnx', 'inference.onnx', 4826518, 'a431985659dc9219'), pp('ppocrv5-mobile-det.yml', 'PP-OCRv5_mobile_det_onnx', 'inference.yml', 903),
      pp('ppocrv5-arabic-rec.onnx', 'arabic_PP-OCRv5_mobile_rec_onnx', 'inference.onnx', 7998947, '799113ebf267fbe7'), pp('ppocrv5-arabic-rec.yml', 'arabic_PP-OCRv5_mobile_rec_onnx', 'inference.yml', 6165),
      pp('ppocrv5-latin-rec.onnx', 'latin_PP-OCRv5_mobile_rec_onnx', 'inference.onnx', 8042023, '7888113072263cb4'), pp('ppocrv5-latin-rec.yml', 'latin_PP-OCRv5_mobile_rec_onnx', 'inference.yml', 6817)
    ] }
);
export const BUILTIN = CATALOG.filter((m) => m.builtin);
const DEFAULTS = { idleMin: 5, cpu: 'auto' };
const regFile = (cache) => path.join(llamaDir(cache), 'registry.json');
// The High Quality translation model is always Hy-MT3. Older choices saved by earlier versions (HY-MT 1.5, HY-MT 2, PLaMo, a model added by hand) are moved to it.
const defTr = () => HQ_ID;
export function load(cache) {
  let r = {}; try { r = JSON.parse(fs.readFileSync(regFile(cache), 'utf8')) || {}; } catch (e) {}
  const active = Object.assign({ translate: defTr(cache), ocr: 'ppocr' }, r.active || {});
  active.translate = HQ_ID;
  return { active, custom: (Array.isArray(r.custom) ? r.custom : []).filter((c) => c && c.kind !== 'translate'), settings: Object.assign({}, DEFAULTS, r.settings || {}), mig: r.mig || 0 };
}
// Run once at start: write the migrated file (version 3 = Hy-MT3 is the only High Quality model). Returns what changed. Old model files are NOT touched.
export function migrate(cache) {
  let raw = {}, had = false; try { raw = JSON.parse(fs.readFileSync(regFile(cache), 'utf8')) || {}; had = true; } catch (e) {}
  const was = (raw.active && raw.active.translate) || '', dropped = (Array.isArray(raw.custom) ? raw.custom : []).filter((c) => c && c.kind === 'translate').length;
  if (had && raw.mig >= 3 && was === HQ_ID && !dropped) return { changed: false };
  const r = load(cache); r.mig = 3; save(cache, r);
  return { changed: true, from: was || '', droppedCustom: dropped };
}
export function save(cache, r) { fs.writeFileSync(regFile(cache), JSON.stringify(r, null, 1)); }
export function settings(cache) { return load(cache).settings; }
// CPU percentage limit for the engines: 70 normally, 50 in the light mode.
export function capOf(cache) { return settings(cache).cpu === 'light' ? 50 : 70; }
export function idleMsOf(cache) { const m = Number(settings(cache).idleMin); return m > 0 ? m * 60000 : 0; }
export function all(cache) { return CATALOG.concat(load(cache).custom.map((c) => Object.assign({ builtin: false, custom: true }, c))); }
// The model to use for a task: { id, name, model (full path), mm (full path or ''), files, builtin, cache }
export function resolveId(cache, id) {
  const m = all(cache).find((x) => x.id === id); if (!m) return null; const d = llamaDir(cache);
  return Object.assign({}, m, { cache, model: m.files ? path.join(d, m.files[0].name) : m.file, mm: m.files && m.files[1] ? path.join(d, m.files[1].name) : (m.mm || '') });
}
export function resolve(cache, kind) {
  const r = load(cache), list = all(cache).filter((m) => m.kind === kind);
  // translation: Hy-MT3 only. If it is not on this computer the caller reports it (no other model is substituted).
  let m = kind === 'translate' ? list.find((x) => x.id === HQ_ID) : (list.find((x) => x.id === r.active[kind]) || list[0]); const d = llamaDir(cache);
  if (m.engine === 'ppocr' && !m.files) return Object.assign({}, m, { cache, model: m.file, mm: '', dir: d });
  if (m.engine === 'ppocr' && m.files) return Object.assign({}, m, { cache, model: path.join(d, m.files[0].name), mm: '', dir: d });
  if (m.files) return Object.assign({}, m, { cache, model: path.join(d, m.files[0].name), mm: m.files[1] ? path.join(d, m.files[1].name) : '' });
  return Object.assign({}, m, { cache, model: m.file, mm: m.mm || '' });
}
// PaddleOCR: the files of the built-in bundle, and the spec the reader process starts from (a model added from this computer replaces the recognizer, and the detector if it came with one, of its script)
export const ppBase = () => CATALOG.find((m) => m.id === 'ppocr');
export function ppSpec(cache, m, threads) {
  const d = llamaDir(cache), f = (n) => path.join(d, n);
  const sp = { threads: Math.max(1, threads || 2), pipelines: {
    latin: { det: f('ppocrv6-small-det.onnx'), detYml: f('ppocrv6-small-det.yml'), rec: f('ppocrv6-small-rec.onnx'), recYml: f('ppocrv6-small-rec.yml') },
    latin5: { det: f('ppocrv5-mobile-det.onnx'), detYml: f('ppocrv5-mobile-det.yml'), rec: f('ppocrv5-latin-rec.onnx'), recYml: f('ppocrv5-latin-rec.yml') },
    arabic: { det: f('ppocrv5-mobile-det.onnx'), detYml: f('ppocrv5-mobile-det.yml'), rec: f('ppocrv5-arabic-rec.onnx'), recYml: f('ppocrv5-arabic-rec.yml'), reverse: true } } };
  if (m && m.custom && m.engine === 'ppocr') { const k = m.script === 'arabic' ? 'arabic' : 'latin', p = sp.pipelines[k]; p.rec = m.rec; p.recYml = m.recYml; if (m.det) { p.det = m.det; p.detYml = m.detYml; } if (k === 'latin') sp.pipelines.latin5 = p; }
  return sp;
}
export function have(cache, m) {
  try {
    if (m.engine === 'ppocr' && !m.files) return [m.rec, m.recYml, m.det, m.detYml].filter(Boolean).every((x) => fileOk(x)) && have(cache, ppBase());
    if (m.files) { const d = llamaDir(cache); return m.files.every((f) => fileOk(path.join(d, f.name), f.bytes) && (!m.mark || marked(path.join(d, f.name), f.bytes))); }
    return fileOk(m.model) && (!m.mm || fileOk(m.mm));
  } catch (e) { return false; }
}

// the marker written after a file passed its fingerprint check: { bytes }. A file without it (stopped between the move and the check) is not counted as installed.
export const markFile = (file) => file + '.ok';
export function marked(file, bytes) { try { const j = JSON.parse(fs.readFileSync(markFile(file), 'utf8')); return !!j && j.bytes === (bytes || j.bytes) && fs.statSync(file).size === j.bytes; } catch (e) { return false; } }
export function setMark(file) { fs.writeFileSync(markFile(file), JSON.stringify({ bytes: fs.statSync(file).size, at: Date.now() })); }
export function clearMark(file) { try { fs.rmSync(markFile(file), { force: true }); } catch (e) {} }
// Older High Quality model files that are still on this computer: [{ name, mb }]
export function legacyFound(cache) { const d = llamaDir(cache), out = []; for (const n of LEGACY_FILES) { try { const st = fs.statSync(path.join(d, n)); if (st.isFile()) out.push({ name: n, mb: Math.round(st.size / 1048576) }); } catch (e) {} } return out; }

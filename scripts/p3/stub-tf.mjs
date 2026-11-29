// STAND-IN for @huggingface/transformers (tests only): keeps the same rules for local_files_only and the cache folder, but has no real model.
import fs from 'node:fs'; import path from 'node:path';
export const env = {};
const log = (o) => { if (process.env.LI_TF_LOG) fs.appendFileSync(process.env.LI_TF_LOG, JSON.stringify(o) + '\n'); };
export async function pipeline(task, id, opts) {
  const cfg = path.join(env.cacheDir, id, 'config.json');
  log({ ev: 'pipeline', id, lfo: !!opts.local_files_only });
  if (opts.local_files_only) {
    if (!fs.existsSync(cfg)) throw new Error('`local_files_only=true` or `env.allowRemoteModels=false` and file was not found locally at "' + cfg + '".');
    for (const f of ['onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx']) if (!fs.existsSync(path.join(env.cacheDir, id, f))) throw new Error('`local_files_only=true` and file was not found locally at "' + f + '".');
  } else { // "download": copy from the stand-in remote
    const remote = path.join(process.env.LI_TF_REMOTE, id); if (!fs.existsSync(remote)) throw new Error('Could not locate file: "' + id + '" (404)');
    log({ ev: 'download', id });
    const cp = (d, o) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const s = path.join(d, e.name), t = path.join(o, e.name); if (e.isDirectory()) { fs.mkdirSync(t, { recursive: true }); cp(s, t); } else { fs.mkdirSync(o, { recursive: true }); fs.copyFileSync(s, t); if (opts.progress_callback) opts.progress_callback({ status: 'progress', progress: 100 }); } } };
    cp(remote, path.join(env.cacheDir, id));
  }
  const p = async (text) => [{ translation_text: 'marian:' + text }]; p.dispose = async () => {}; return p;
}

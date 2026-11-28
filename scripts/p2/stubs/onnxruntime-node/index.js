const fs = require('fs');
exports.Tensor = function (t, d, s) { this.data = d; this.dims = s; };
exports.InferenceSession = { create: async (f) => { if (process.env.LI_ORT_LOG) fs.appendFileSync(process.env.LI_ORT_LOG, require('path').basename(f) + '\n'); return { inputNames: ['x'], outputNames: ['y'], run: async () => { throw new Error('stand-in runtime: stop here'); } }; } };

// STAND-IN for @browsermt/bergamot-translator (tests only). Same shape as the real package (checked against 0.4.9): the model files are read through
// backing.fetch(url, checksum), and BatchTranslator takes (options, backing). The original fetch() would use the network, so here it always fails.
export class TranslatorBacking {
  constructor(o) { this.o = o; }
  async fetch(url) { throw new Error('Could not fetch ' + url + ' (the original download code must never run)'); }
}
export class BatchTranslator {
  async delete() {}
  constructor(o, backing) { this.o = o; this.backing = backing || new TranslatorBacking(o); this.reg = JSON.parse(decodeURIComponent(o.registryUrl.split(',').slice(1).join(','))); }
  async translate({ from, to, text }) {
    const e = this.reg[from + to]; if (!e) throw new Error('no model for ' + from + to);
    for (const t of ['model', 'lex', 'vocab']) await this.backing.fetch(e[t].name, e[t].expectedSha256Hash);
    return { target: { text: '[bergamot ' + from + '>' + to + '] ' + text } };
  }
}

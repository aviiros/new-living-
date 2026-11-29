// STAND-IN for @browsermt/bergamot-translator (tests only). It reads the three model files of a pair through this.fetch() like the real one, then answers with a marked text.
export class BatchTranslator {
  constructor(o) { this.o = o; this.reg = JSON.parse(decodeURIComponent(o.registryUrl.split(',').slice(1).join(','))); }
  async fetch() { throw new Error('the original download code must never run'); }
  async translate({ from, to, text }) {
    const e = this.reg[from + to]; if (!e) throw new Error('no model for ' + from + to);
    for (const t of ['model', 'lex', 'vocab']) await this.fetch(e[t].name, e[t].expectedSha256Hash);
    return { target: { text: '[bergamot ' + from + '>' + to + '] ' + text } };
  }
}

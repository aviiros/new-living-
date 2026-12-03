// Seeds a realistic demo library into the harness page (test/screenshot use only).
exports.seed = async function (pg, lang) {
  await pg.evaluate(async () => {
    const l = await window.api.state(), now = Date.now(), D = 864e5;
    const B = [
      ['b1', 'html', 'التأملات', 'ماركوس أوريليوس', 62, 0.1],
      ['b2', 'epub', 'Pride and Prejudice', 'Jane Austen', 34, 1],
      ['b3', 'pdf', 'الأمير', 'نيكولو مكيافيللي', 8, 2],
      ['b4', 'html', 'The Republic', 'Plato', 100, 6],
      ['b5', 'epub', 'ثلاثية غرناطة', 'رضوى عاشور', 0, 3],
      ['b6', 'audio', 'The Odyssey (audio)', 'Homer', 12, 4],
      ['b7', 'html', 'Walden', 'Henry David Thoreau', 0, 5],
      ['b8', 'epub', 'مقدمة ابن خلدون', 'ابن خلدون', 21, 7],
    ];
    l.books.length = 0;
    B.forEach((x, i) => l.books.push({ id: x[0], format: x[1], title: x[2], author: x[3], progress: x[4], finished: x[4] === 100, words: 60000, added: now - x[5] * D, lastRead: x[4] > 0 ? now - x[5] * D / 2 : 0, want: i === 4 || i === 6, rating: i === 3 ? 4 : 0, audio: x[1] === 'audio' ? { pos: 600, dur: 20000 } : undefined }));
    l.goals.days[new Date().toISOString().slice(0, 10)] = 1500;
  });
  await pg.evaluate(async () => { await window.__liSet({}); });
};

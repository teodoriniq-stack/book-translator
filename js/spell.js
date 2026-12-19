// Български правопис без заявки към Gemini: речникът на BG Office / LibreOffice (папка dict/).
// Зарежда се чак при първата проверка на превод. Само казва дали думата е позната — нищо не сменя.
const Spell = (() => {
  let words = null, rules = null, extra = new Set(), maxEnd = 0, loading = null;

  // .dic: „дума/ФЛАГОВЕ“; .aff: „SFX флаг махни добави .“ (окончания)
  function parse(dic, aff) {
    const W = new Map(), R = new Map(); let max = 0;
    for (const line of dic.split(/\r?\n/).slice(1)) {
      if (!line) continue;
      const i = line.indexOf('/'), w = i < 0 ? line : line.slice(0, i);
      W.set(w, (W.get(w) || '') + (i < 0 ? '' : line.slice(i + 1)));
    }
    for (const line of aff.split(/\r?\n/)) {
      const f = line.trim().split(/\s+/);
      if (f[0] !== 'SFX' || f.length < 5) continue;
      const strip = f[2] === '0' ? '' : f[2], end = f[3] === '0' ? '' : f[3];
      if (!R.has(end)) R.set(end, []);
      R.get(end).push([f[1], strip]);
      max = Math.max(max, end.length);
    }
    words = W; rules = R; maxEnd = max;
  }
  // true, ако речникът е готов; при липса на интернет проверката просто минава без него
  function load() {
    if (words) return Promise.resolve(true);
    if (!loading) {
      const get = (f) => fetch('dict/' + f + '?v=202612191700').then((r) => { if (!r.ok) throw new Error(f + ': ' + r.status); return r.text(); });
      loading = Promise.all([get('bg_BG.dic.txt'), get('bg_BG.aff.txt'), get('extra.txt')]).then(([d, a, x]) => { parse(d, a); extra = new Set(x.split(/\s+/).filter(Boolean)); return true; })
        .catch((e) => { console.warn('Речник:', e); loading = null; return false; });
    }
    return loading;
  }

  function simple(w) {
    if (words.has(w)) return true;
    for (let n = 0; n <= maxEnd && n < w.length; n++) {
      const list = rules.get(n ? w.slice(-n) : '');
      if (!list) continue;
      const stem = n ? w.slice(0, -n) : w;
      for (const [flag, strip] of list) { const fl = words.get(stem + strip); if (fl && fl.includes(flag)) return true; }
    }
    return false;
  }
  // сложни думи: „полузаспал“, „самопрезрение“, „тъмнозлатен“ = позната част + позната дума
  function known(word) {
    const w = word.toLowerCase().replace(/ѝ/g, 'й').replace(/^(?:най|по)-/, '');
    if (simple(w) || extra.has(w) || simple(w[0].toUpperCase() + w.slice(1))) return true;
    const p = w.match(/^(?:полу|само|не|свръх|ново|микро|анти|авто|супер|мега|мини|псевдо|едно|дву|много|високо|ниско|широко)(?=\p{L}{4})/u);
    if (p && (simple(w.slice(p[0].length)) || extra.has(w.slice(p[0].length)))) return true;
    // цвят/вид + о + дума: „гълъбовосива“, „кобалтовосиня“
    for (let i = 4; i <= w.length - 4; i++) if (w[i - 1] === 'о' && /^\p{L}+$/u.test(w) && simple(w.slice(i)) && ['', 'а', 'и', 'я'].some((e) => simple(w.slice(0, i - 1) + e) || simple(w.slice(0, i)))) if (i >= 5) return true;
    return false;
  }
  // най-близката позната дума на една буква разлика (пропусната, излишна, сменена или разменена)
  const ABC = 'абвгдежзийклмнопрстуфхцчшщъьюя';
  function suggest(word) {
    const w = word.toLowerCase(), out = new Set();
    for (let i = 0; i <= w.length; i++) {
      const a = w.slice(0, i), b = w.slice(i), tryIt = (x) => { if (x.length > 2 && x !== w && (simple(x) || extra.has(x))) out.add(x); };
      if (b) tryIt(a + b.slice(1));
      if (b.length > 1) tryIt(a + b[1] + b[0] + b.slice(2));
      for (const c of ABC) { if (b) tryIt(a + c + b.slice(1)); tryIt(a + c + b); }
    }
    return [...out].slice(0, 3);
  }
  return { load, ready: () => !!words, known, suggest, parse };
})();

// Автоматична корекция на пунктуацията по българските правила.
const Punct = (() => {
  function fixText(s) {
    s = s.replace(/\.\.\./g, '…')
      .replace(/“/g, '„').replace(/”/g, '“')
      .replace(/«/g, '„').replace(/»/g, '“');
    s = s.replace(/([,;!?])(?=\p{L}|"\p{L})/gu, '$1 ')   // интервал след запетая и т.н.
      .replace(/ [-–](?=\p{L})/gu, ' — ');
    // прави кавички " -> „ … “
    s = s.replace(/"/g, (m, i) => {
      const prev = s[i - 1];
      const isOpen = i === 0 || /[\s(—–\-[„]/.test(prev);
      return isOpen ? '„' : '“';
    });
    s = s.replace(/ [-–] /g, ' — ')               // тире между думи
      .replace(/([^\s—–-])[  ]+([,.;:!?])/g, '$1$2') // без интервал преди препинателен знак
      .replace(/—(?=\p{L})/gu, '— ')
      .replace(/(\p{L})—/gu, '$1 —')
      .replace(/[  ]{2,}/g, ' ');
    return s;
  }
  // Несъществуващи думи, които моделът е измислял -> правилната дума (с всички окончания)
  const BAD_WORDS = [['постанал', 'станал'], ['утишвайки', 'успокоявайки'], ['напряжени(?=е|я)', 'напрежени'], ['напряжен(?!ие|ия)', 'напрегнат']];
  const M = '(?:<\\/?t\\d+>)*'; // маркери за форматиране между думите
  // „с“ -> „със“ пред с/з, „в“ -> „във“ пред в/ф; познатите измислени думи -> правилните
  function polish(str) {
    if (!str) return str;
    let s = str
      .replace(new RegExp('(?<![\\p{L}\\d])([сС])( +' + M + ')(?=[сСзЗ])', 'gu'), (m, c, sp) => (c === 'С' ? 'Със' : 'със') + sp)
      .replace(new RegExp('(?<![\\p{L}\\d])([вВ])( +' + M + ')(?=[вВфФ])', 'gu'), (m, c, sp) => (c === 'В' ? 'Във' : 'във') + sp);
    // „не„ -> „не“ (моделът понякога затваря с отваряща кавичка)
    s = s.replace(/„([^“„”"]{1,120})„(?=[\s.,!?;:—…<]|$)/g, '„$1“');
    for (const [bad, good] of BAD_WORDS) {
      s = s.replace(new RegExp('(?<!\\p{L})' + bad, 'giu'), (m) => (m[0] === m[0].toUpperCase() ? good[0].toUpperCase() + good.slice(1) : good));
    }
    return s;
  }
  function fix(str) {
    if (!str) return str;
    str = polish(str);
    let out = str.split(Book.MARK_RE).map((part, i) => (i % 2 ? part : fixText(part))).join('');
    // реплика в началото на абзац -> "— "
    out = out.replace(/^((?:<t\d+>)*)\s*[-–―—]\s*/, '$1— ');
    return out.trim();
  }
  return { fix, polish };
})();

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
  function fix(str) {
    if (!str) return str;
    let out = str.split(Book.MARK_RE).map((part, i) => (i % 2 ? part : fixText(part))).join('');
    // реплика в началото на абзац -> "— "
    out = out.replace(/^((?:<t\d+>)*)\s*[-–―—]\s*/, '$1— ');
    return out.trim();
  }
  return { fix };
})();

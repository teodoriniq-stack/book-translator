// Проверка на превода без заявки към Gemini (не харчи лимит).
// Търси същото, което намерихме при ръчния преглед на „Жарта на вечния пламък“:
// разместени абзаци, думи на латиница, повторени думи, руски букви, грешен род на разказвача,
// имена и термини, писани по различни начини. Съмнителните абзаци се отбелязват с ⚠ за редактора.
const Checker = (() => {
  const TAG = '🔍 ';
  const L = '[\\p{L}]';
  const strip = (s) => Book.stripMarks(s || '');
  const CLITICS = new Set(['си', 'ми', 'ти', 'те', 'го', 'ги', 'му', 'ѝ', 'ни', 'ви', 'се', 'да', 'не', 'по', 'то', 'ли']);

  function lev(a, b) {
    if (Math.abs(a.length - b.length) > 3) return 9;
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  }

  // колко не си пасват оригинал и превод (дължина, реплика, въпрос, възклицание)
  function misfit(en, bg) {
    let d = Math.abs(Math.log((bg.length + 30) / (en.length * 1.05 + 30)));
    if (/^[“"‘]/.test(en) !== /^[—–-]/.test(bg)) d += 0.7;
    if (/\?/.test(en) !== /\?/.test(bg)) d += 0.3;
    if (/!/.test(en) !== /!/.test(bg)) d += 0.2;
    return d;
  }

  // разказвачът на глава: заглавието е името му (напр. DIEM, LUTHER)
  function narratorGender(p, title) {
    const t = (title || '').trim().toLowerCase();
    if (!t || t.length > 30) return null;
    for (const c of (p.analysis && p.analysis.characters) || []) {
      const first = (c.name || '').split(' ')[0].toLowerCase();
      if (first && (t === first || t === (c.name || '').toLowerCase()) && /^(male|female)$/.test(c.gender)) return c.gender;
    }
    return null;
  }
  const MASC = /(?<!\p{L})(бях|съм|бъда)\s+(сам|готов|сигурен|\p{L}{2,}(?:ен|ан|ял|ал|ил|ел|ъл|ул|ол))(?!\p{L})/u;
  const FEM = /(?<!\p{L})(бях|съм|бъда)\s+(сама|готова|сигурна|\p{L}{2,}(?:на|ла))(?!\p{L})/u;
  const NOT_ADJ = new Set(['един', 'една', 'жена', 'страна', 'стена', 'цена', 'смяна', 'вина', 'тишина', 'сила', 'зала', 'глава', 'земя',
    'свидетел', 'приятел', 'учител', 'родител', 'пазител', 'спасител', 'предател', 'капан', 'тиран', 'план', 'великан', 'пленник']);
  const SKIP_DOC = /copyright|contents|acknowledg|about the author|съдържание|also by/i;
  const narration = (bg) => (/^[—–-]/.test(bg) ? '' : bg.split(/\s[—–]\s/)[0]);

  function allowedLatin(p) {
    const ok = new Set();
    const addAll = (s) => s.split(/\s+/).forEach((w) => { const x = w.toLowerCase(); ok.add(x); ok.add(x.replace(/'/g, "’")); ok.add(x.replace(/’/g, "'")); });
    for (const c of (p.analysis && p.analysis.characters) || []) if (c.bg && /[A-Za-z]/.test(c.bg)) addAll(c.bg);
    // имена от речника, оставени нарочно на английски (барове, марки: „Dizzy Dagger“, „Cort“)
    for (const t of Glossary.over(p.analysis && p.analysis.terms)) if (t.bg && /[A-Za-z]/.test(t.bg)) addAll(t.bg);
    return ok;
  }

  // мерки: в оригинала фут/инч/ярд/миля (като мярка, не „feet“ = крака), без метри
  const NUM_EN = 'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|hundred|thousand|few|several|couple of|half an?|an?|another|\\d+';
  const UNIT_EN = new RegExp(`\\b(?:inch|inches|miles)\\b|\\b(?:${NUM_EN})(?: and a half)?[ -](?:foot|feet|yards?|miles?)\\b(?! (?:on|in front of the other))|\\b(?:feet|yards) (?:away|from|ahead|behind|apart|tall|high|wide|long|deep|of)\\b`, 'i');
  const METRIC_EN = /met(?:er|re)s?\b/i;
  const METRIC_BG = /(?<!\p{L})(?:санти|мили|кило)?мет(?:ър|ъра|ра|ри|рите|рът)(?!\p{L})/iu;
  // учтиво обръщение към един човек
  const ONE = /(?<!\p{L})(?:госпожице|господине|госпожо|детективе|докторе|инспекторе|съдия|сър|мадам|милорд|милейди|(?:господин|господар|детектив|доктор|д-р|г-н)ю? [А-Я]\p{L}+)(?!\p{L})/iu;
  const MANY = /(?<!\p{L})(?:всички|всеки|двама(?:та)?|две(?:те)?|трима(?:та)?|някои|някой|никой|никоя|кой|коя|кои|един|една|много|малко|половината|част|повечето|хора като|господа|дами|приятели|деца)(?: ли)?(?: от)? (?:вас|вие|ви)|(?<!\p{L})(?:вас|вие|ви) (?:всички|двама|двете|трима|хората)|(?<!\p{L})(?:господа|дами)(?!\p{L})/iu;
  // „вие“ след/пред „се“ е глагол („ми се вие свят“, „пътеката се вие“), не „вие“ към човек
  const YOU_LOW = /(?<!\p{L})(?:ви|вас|(?<!се )вие(?! се)|ваш(?:ия|ият|ата|а|ето|е|ите|и)?)(?!\p{L})/gu;
  // книгата пише ли „Ви“ с главна (поне 30% от случаите)
  function politeCaps(p) {
    let up = 0, low = 0;
    for (const b of p.blocks) { const t = strip(b.tr); if (!/^[—–-]/.test(t) && !/ — /.test(t)) continue; up += (t.match(/(?<=\p{Ll} |, )(?:Ви|Вас|Вие|Ваш\p{Ll}*)(?!\p{L})/gu) || []).length; low += (t.match(YOU_LOW) || []).length; }
    return up >= 5 && up >= (up + low) * 0.3;
  }
  const speechOf = (t) => t.split(/\s—\s|^—\s/).filter((_, i) => i % 2).join(' ');
  // „на метър от нея“ при „three feet from her“ -> „на три фута от нея“: само когато мерките в двата текста са равен брой
  // и числото е ясно; всичко друго остава за ⚠
  const EN_NUM = { a: 1, an: 1, one: 1, two: 'два', three: 'три', four: 'четири', five: 'пет', six: 'шест', seven: 'седем', eight: 'осем', nine: 'девет', ten: 'десет', eleven: 'единайсет', twelve: 'дванайсет',
    fifteen: 'петнайсет', twenty: 'двайсет', thirty: 'трийсет', forty: 'четирийсет', fifty: 'петдесет', sixty: 'шейсет', hundred: 'сто', few: 'няколко', several: 'няколко' };
  const EN_UNIT = { inch: ['инч', 'инча', 'инчове'], inches: ['инч', 'инча', 'инчове'], foot: ['фут', 'фута', 'няколко фута'], feet: ['фут', 'фута', 'няколко фута'],
    yard: ['ярд', 'ярда', 'няколко ярда'], yards: ['ярд', 'ярда', 'няколко ярда'], mile: ['миля', 'мили', 'мили'], miles: ['миля', 'мили', 'мили'] };
  const BG_NUM = '(?:\\d+(?:[.,]\\d+)?|еди?н(?:-едничък|-единствен)?|една|едно|половин|два|две|три|четири|пет|шест|седем|осем|девет|десет|единайсет|дванайсет|петнайсет|двайсет|двадесет|трийсет|тридесет|четирийсет|петдесет|сто|двеста|триста|няколко|десетина|петнайсетина|двайсетина|трийсетина|стотина)';
  const BG_M = new RegExp(`(?<![\\p{L}-])(?:((?:${BG_NUM}(?:-| или | до | или дори ))?${BG_NUM}(?: и половина)?) )?((?:санти|мили|кило)?мет(?:ър(?:-два| и половина)?|ра|ри))(?!\\p{L})`, 'giu');
  function backToImperial(en, t) {
    if (METRIC_EN.test(en) || !UNIT_EN.test(en) || !METRIC_BG.test(t)) return t;
    const E = [];
    for (const m of en.matchAll(/(?:([\w-]+) )?(?:([\w-]+)[ -])?\b(inch|inches|foot|feet|yards?|miles?)\b( of the| on)?/gi)) {
      const unit = m[3].toLowerCase(), num = (m[2] || m[1] || '').toLowerCase(), prev = m[2] ? (m[1] || '').toLowerCase() : '';
      const measure = /^(?:inch|inches|miles?)$/.test(unit) || num in EN_NUM || /^\d+$/.test(num) || /^(?:away|from|ahead|behind|apart|tall|high|wide|long|deep|in front)\b/.test(en.slice(m.index + m[0].length).trim());
      if (!measure || (unit === 'foot' && m[4])) continue;
      if (/^(?:her|his|my|their|bare|both)$/.test(num)) { if (/^(?:foot|feet)$/.test(unit)) continue; }
      const tail = /^[- ](?:and a half|and-a-half|(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|\d+)(?![a-z]))/i.test(en.slice(m.index + m[0].length)); // „five-foot-eight“
      const compound = tail || /^(?:to|or)$/.test(prev) || num.includes('-') || (prev in EN_NUM && !/^(?:an?|few)$/.test(prev) && num !== 'few') || /^(?:half|another|hundreds|thousand|fraction|couple|and|of)$/.test(num);
      E.push({ unit, n: /^\d+$/.test(num) ? num : EN_NUM[num], bad: compound && !(num === 'hundred' && /^(?:an?|one)?$/.test(prev)) });
    }
    const B = [...t.matchAll(BG_M)];
    const all = (t.match(/(?<!\p{L})(?:санти|мили|кило)?мет(?:ър|ъра|ра|ри|рите|рът)(?!\p{L})/giu) || []).length;
    if (!E.length || E.length !== B.length || B.length !== all || E.some((e) => e.bad)) return t;
    // непознато число пред мярката („шестнайсет километра“) -> остава за преглед
    if (B.some((m) => /(?:найсет|надесет|десет|стотин|ста|хиляди|хиляда) $/i.test(t.slice(0, m.index)))) return t;
    let k = 0;
    return t.replace(BG_M, (m, num, metre) => {
      const e = E[k++], [sg, pl, some] = EN_UNIT[e.unit];
      const r = e.n === 1 ? (/^един|^една/i.test(num || '') && /^(?:еди?н|една)/i.test(num) ? num.replace(/^една/i, 'един') + ' ' + sg : sg)
        : !e.n && /^(?:inch|foot|yard|mile)$/.test(e.unit) ? sg // „each inch“, „a single foot“
        : e.n ? e.n + ' ' + pl : (/^няколко/i.test(num || '') ? num + ' ' + pl : some);
      const out = e.unit.startsWith('mile') ? r.replace(/^един /, 'една ').replace(/^два /, 'две ') : r;
      return m[0] === m[0].toUpperCase() && /\p{L}/u.test(m[0]) ? out[0].toUpperCase() + out.slice(1) : out;
    }).replace(/(?<!\p{L})(д)об(?:ър|ри) (?=(?:два|три|четири|пет|шест|седем|осем|девет|десет)\p{L}* (?:инча|фута|ярда|мили))/giu, (m, d) => (d === 'Д' ? 'Цели ' : 'цели '));
  }
  // Термини, които речникът пише с главна буква („Имперец“, „Лечител“): в някои глави моделът ги пише с малка.
  // Само ако книгата ги пише с главна поне 4 пъти по-често.
  function capTerms(p) {
    const out = [];
    for (const t of Glossary.over(p.analysis && p.analysis.terms)) {
      if (!/^[A-Z][a-z]{2,}$/.test(t.en || '') || !/^[А-Я][а-яѝ]{4,}$/.test(t.bg || '')) continue;
      // титлите („Господар“, „Главна господарка“) имат отделна проверка по-долу; „Обикновен“, „Елитен“ са и обикновени думи
      if (t.bg.length < 6 || /^Господар/.test(t.bg) || /(?:ен|ни|на|ски|ска)$/.test(t.bg)) continue;
      // само окончания за член, число и обръщение: „лумноски“, „емарионци“ от „Лумнос“, „Емарион“ са с малка
      const base = /ец$/.test(t.bg) ? t.bg.slice(1, -2) + '(?:ец(?:а|ът|о)?|ци(?:те)?)'
        : /[аяое]$/.test(t.bg) ? t.bg.slice(1, -1) + '(?:а|я|о|е|и|та|ята|то|ите|ове|овете)'
        : t.bg.slice(1) + '(?:а|я|ът|ят|и|ите|о|ю|е|ове|овете)?';
      const bg = new RegExp(`(?<![\\p{L}-])([${t.bg[0]}${t.bg[0].toLowerCase()}])(${base})(?!\\p{L})`, 'gu');
      const en = new RegExp(`(?<![A-Za-z])${t.en}(?:s|es)?(?![a-z])`, 'g'), low = new RegExp(`(?<![A-Za-z])${t.en.toLowerCase()}(?:s|es)?(?![a-z])`);
      let up = 0, lo = 0;
      for (const b of p.blocks) { if (!b.tr || !(b.plain || '').match(en)) continue; for (const m of strip(b.tr).matchAll(bg)) { if (m[1] === t.bg[0]) up++; else lo++; } }
      if (lo && up >= 4 && up >= lo * 4) out.push({ bg, en, low });
    }
    return out;
  }
  // заглавието на книгата, останало на английски („Fearful“ в „За авторката“ и в менюто)
  function titlePair(p) {
    const short = (s) => (s || '').split(/[:(]/)[0].trim();
    const en = short(p.meta && p.meta.title), bg = short(p.analysis && p.analysis.title_bg);
    return /^[A-Z][A-Za-z’' ]{3,}$/.test(en) && /^[А-Я]/.test(bg) && !/[A-Za-z]/.test(bg) ? { re: new RegExp(`(?<![A-Za-z])${en}(?![A-Za-z])`, 'g'), bg } : null;
  }
  // поправки, за които трябва и оригиналът
  function withSource(b, t, capYou, caps = [], title = null) {
    const en = b.plain || '';
    for (const c of caps) {
      const n = (en.match(c.en) || []).length;
      // броят в двата текста да е равен, за да не се пипне обикновена дума („арената“ до „Арената“)
      if (n && !c.low.test(en) && (strip(t).match(c.bg) || []).length === n) t = t.replace(c.bg, (m, a, rest) => a.toUpperCase() + rest);
    }
    if (title && !/copyright|trademark|©|www\.|https?:/i.test(en.replace(/@\S+|\S+\.com\S*/g, '')) && title.re.test(en)) { title.re.lastIndex = 0; t = t.replace(title.re, title.bg); }
    if (title) title.re.lastIndex = 0;
    // „If only he could tap into it.“ -> „Де да можеше…“ (само когато няма главно изречение „…, щеше да…“)
    if (/\bIf only\b/.test(en)) t = t.replace(/(?<=^|[.!?…] |— )((?:<t\d+>)*)Само ако ((?:можеше|можех|можехме|можеха|знаеше|знаех|беше|бях|имаше|имах|използваше)(?!\p{L})[^.!?…]*[.!?…])/gu, (m, tag, rest) => (/(?<!\p{L})(?:щеше|щях|щяха|щяхме|би|бих|биха)(?!\p{L})/u.test(rest) ? m : tag + 'Де да ' + rest));
    // „every inch“ -> „всеки инч“ (мерките остават както в книгата)
    if (/\binch/i.test(en) && !METRIC_EN.test(en)) {
      if (/\bevery (?:\w+ and )?inch\b/i.test(en)) t = t.replace(/(?<!\p{L})(всеки(?: (?:негов|неин|мой|твой|свой|един))?) сантиметър(?!\p{L})/giu, '$1 инч');
      if (/\binch(?:ed|ing)? (?:by|after|at a time|toward|away|forward)/i.test(en)) t = t.replace(/(?<!\p{L})(с)антиметър (по|след) сантиметър(?!\p{L})/giu, (m, s, w) => `${s === 'С' ? 'Инч' : 'инч'} ${w} инч`);
    }
    // „oar“ е „весло“; „гребло“ е за градината
    if (/\boars?\b/i.test(en) && !/\b(?:rake|scraper)/i.test(en)) t = t.replace(/(?<!\p{L})([гГ])ребл(о|ото|а|ата)(?!\p{L})/gu, (m, g, e) => (g === 'Г' ? 'В' : 'в') + 'есл' + e);
    t = backToImperial(en, t);
    // вкус на кръв: „copper“ не е „мед“
    if (/copper/i.test(en) && !/honey/i.test(en)) t = t.replace(/(?<!\p{L})(вкус(?:а|ът)?) на мед(?!\p{L})/giu, '$1 на кръв');
    // „Ви“ с главна към един човек, когато книгата пише така
    if (capYou && /^(?:<t\d+>)*[—–-]/.test(t)) {
      const said = speechOf(strip(t));
      if (ONE.test(said) && !MANY.test(said)) t = t.replace(/(?<!\p{L})(?:ви|вас|вие|ваш(?:ия|ият|ата|а|ето|е|ите|и)?)(?!\p{L})/gu, (m, i) => (/(?:вятърът|бурята|вълкът|кучето|димът се) $/iu.test(t.slice(Math.max(0, i - 12), i)) ? m : 'В' + m.slice(1)));
    }
    return t;
  }

  // Непознати думи без измислените: имена (главна буква в изречението), картата и речниците, думи с поне 3 срещания
  // в книгата, думи, които звучат като английската в абзаца („гривърн“ – gryvern), и приетите с „Наред е“
  const LAT = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sht', ъ: 'u', ь: '', ю: 'yu', я: 'ya', ѝ: 'i' };
  const soundsLike = (w, en) => {
    const a = [...w].map((c) => LAT[c] || '').join('').replace(/(?:ite|ata|iya|iyat|ut|a|i|e|o)$/, '');
    return a.length >= 4 && (en.toLowerCase().match(/[a-z]{4,}/g) || []).some((x) => { const e = x.replace(/ph/g, 'f').replace(/ck|c(?![hei])/g, 'k').replace(/y/g, 'i').replace(/(?:s|e|es)$/, ''); const f = a.replace(/y/g, 'i'); return e[0] === f[0] && lev(e, f) <= Math.floor(Math.min(e.length, f.length) / 3); });
  };
  function misspelled(p, blocks) {
    const stem = (w) => w.slice(0, Math.max(4, w.length - 2)), skip = new Set(), ok = new Set();
    const learn = (s) => { for (const w of (s || '').toLowerCase().match(/\p{L}+/gu) || []) skip.add(stem(w)); };
    for (const c of (p.analysis && p.analysis.characters) || []) { learn(c.bg); learn(c.meaning_bg); }
    for (const t of Glossary.over(p.analysis && p.analysis.terms)) learn(t.bg);
    if (p.series) for (const e of (Series.get(p.series) || {}).entries || []) learn(e.bg);
    const found = new Map(), seen = new Map();
    for (const b of blocks) {
      const s = strip(b.tr);
      for (const m of s.matchAll(/(?<![\p{L}\d’'-])[А-Яа-яѝ]+(?:-[А-Яа-яѝ]+)*(?![\p{L}\d’'])/gu)) {
        const raw = m[0], w = raw.toLowerCase();
        if (w.length < 4) continue;
        if (b.checkedOk === b.tr) { ok.add(w); continue; }
        if (!seen.has(w)) seen.set(w, Spell.known(w) || w.split('-').every((q) => q.length < 3 || Spell.known(q)));
        if (seen.get(w)) continue;
        const next = s[m.index + raw.length] || '', prev = s[m.index - 1] || '';
        const e = found.get(w) || { w, b, n: 0, name: false };
        e.n++;
        if (/^[А-Я]/.test(raw) && /[\p{Ll},;:] „?$/u.test(s.slice(0, m.index))) e.name = true;
        // накъсана реч: „некомф…“, „м-мамо“, „шшшт“
        if (/[…—-]/.test(next) || /[…—-]/.test(prev) || /^(\p{L})-\1/u.test(w) || /(\p{L})\1\1/u.test(w)) e.name = true;
        found.set(w, e);
      }
    }
    const family = new Map();
    for (const e of found.values()) family.set(e.w.slice(0, 5), (family.get(e.w.slice(0, 5)) || 0) + e.n);
    return [...found.values()].filter((e) => !e.name && !ok.has(e.w) && !skip.has(stem(e.w)) && family.get(e.w.slice(0, 5)) < 3 && !soundsLike(e.w, e.b.plain || ''))
      .map((e) => ({ ...e, near: Spell.suggest(e.w) }));
  }

  // Думи, които моделът бърка по смисъл във всяка книга: [в оригинала, но не ако има, в превода, но не ако има, бележка]
  // (само общи думи; имената и термините на поредиците са в речниците им)
  const WORDS = [
    [/\bpurpl(?:e|ish)\b/i, /\b(?:crimson|scarlet|carmine|burgundy)\b/i, /(?<!\p{L})пурпур\p{L}*/iu, null, '„purple“ е „лилав“; „пурпурен“ е тъмночервен.'],
    [/\bvisors?\b/i, null, /(?<!\p{L})визьор\p{L}*/iu, null, '„visor“ на шлем е „забрало“, не „визьор“.'],
    [/\bmoths?\b/i, /\bbutterfl/i, /(?<!\p{L})пеперуд\p{L}*/iu, /нощн\p{L}+ (?:\p{L}+ )?пеперуд|мол(?:ец|ци)/iu, '„moth“ е „нощна пеперуда“ (или „молец“), а „пеперуда“ е „butterfly“.'],
    [/\bhaunted\b/i, /\bpossess/i, /(?<!\p{L})обладан\p{L}*/iu, null, '„haunted“ място е „в него има призраци“, не „обладан“.'],
    [/\bgods\b/i, /\b(?:god|lord|christ|jesus)\b/i, /(?<!\p{L})(?:за бога|боже|боже мой|господи|слава богу|пазил ме бог)(?!\p{L})/iu, null, 'В оригинала са „боговете“ (много), а тук е „Бог“ — „Богове!“, „в името на боговете“.'],
  ];
  // „ГЛАВА ДЕВЕТА“ / „ДЕВЕТА ГЛАВА“, „ДВАНАЙСЕТА“ / „ДВАНАДЕСЕТА“: заглавията на главите да са еднакви
  function oddHeadings(blocks) {
    const heads = blocks.filter((b) => /^chapter\s+[a-z-]+(?:\s+[a-z-]+)?[.:]?$/i.test((b.plain || '').trim())).map((b) => ({ b, t: strip(b.tr).trim() }));
    const odd = new Set();
    for (const [A, B] of [[/^глава\s/i, /\sглава[.:]?$/i], [/надесет/i, /найсет/i]]) {
      const a = heads.filter((h) => A.test(h.t)), b = heads.filter((h) => B.test(h.t));
      if (a.length && b.length) (a.length >= b.length ? b : a).forEach((h) => odd.add(h.b));
    }
    return [...odd];
  }

  // Основната проверка. mark=true -> отбелязва абзаците с ⚠ (st='flag', note)
  function run(p, { mark = true } = {}) {
    const items = []; // {kind, text, ids, fix?}
    const add = (kind, text, ids, fix) => items.push({ kind, text, ids, fix });
    const flags = new Map(); // id -> [бележки]
    const flag = (b, note) => { if (!flags.has(b.id)) flags.set(b.id, []); flags.get(b.id).push(note); };
    const titleOf = (b) => (p.docs[b.d] || {}).title || '';
    // първо автоматичните поправки (латински букви в български думи, кавички, със/във, познати грешни думи)
    // плейлистът остава на английски и не се проверява (вкл. книги, преведени преди това правило)
    if (typeof Pipeline !== 'undefined' && Pipeline.keepPlaylist) Pipeline.keepPlaylist(p);
    const orig = (b) => b.mdl === 'оригинал';
    let autoFixed = 0;
    const capYou = politeCaps(p), caps = capTerms(p), title = titlePair(p);
    for (const b of p.blocks) { if (!b.tr || orig(b)) continue; let t = Punct.polish(b.tr); const t2 = withSource(b, t, capYou, caps, title); if (t2 !== t) t = Punct.polish(t2); if (t !== b.tr) { b.tr = t; autoFixed++; } }
    if (autoFixed) add('auto', `Поправени автоматично: ${autoFixed} абзаца (латински букви, кавички „…“, със/във, инчове, „Ви“ и термини с главна, заглавието и познати грешки).`, []);
    const blocks = p.blocks.filter((b) => b.tr && b.st !== 'new' && !orig(b) && !SKIP_DOC.test(titleOf(b)));
    const okLatin = allowedLatin(p);

    // 1. разместени абзаци: поредица от несъвпадащи
    const mis = blocks.map((b) => ({ b, m: misfit((b.plain || '').trim(), strip(b.tr)) }));
    const shifted = [];
    for (let i = 0; i < mis.length; i++) {
      if (mis[i].m <= 0.8) continue;
      let k = 0; for (let j = Math.max(0, i - 3); j <= Math.min(mis.length - 1, i + 3); j++) if (mis[j].m > 0.8) k++;
      if (k >= 3) shifted.push(mis[i].b); else if (mis[i].m > 1.2) flag(mis[i].b, 'Преводът не съвпада с оригинала по дължина или вид (реплика/въпрос) — може да липсва текст или да е от друг абзац.');
    }
    if (shifted.length) {
      // целият участък между първия и последния съмнителен абзац в една група
      const groups = [];
      for (const b of shifted) {
        const idx = p.blocks.indexOf(b), g = groups[groups.length - 1];
        if (g && idx - g.to <= 6) g.to = idx; else groups.push({ from: idx, to: idx });
      }
      for (const g of groups) {
        const ids = p.blocks.slice(g.from, g.to + 1).filter((b) => b.tr).map((b) => b.id);
        add('shift', `Разместени преводи: ${ids.length} абзаца в „${titleOf(p.blocks[g.from])}“ имат превод от друг абзац. Трябва да се преведат наново.`, ids, { type: 'retranslate', ids });
        ids.forEach((id) => flag(p.blocks.find((x) => x.id === id), 'Преводът е от друг абзац (разместване). Ще се преведе наново, ако натиснеш „Преведи наново разместените“.'));
      }
    }

    // 2. латиница, повторени думи, руски букви, род на разказвача
    const latin = [], doubles = [], russian = [], gender = [];
    for (const b of blocks) {
      const bg = strip(b.tr), en = b.plain || '';
      if (/copyright|isbn|all rights reserved/i.test(en)) continue;
      // латиница (без имена, които картата пази на латиница, чужди думи в курсив и чужд език с превод в скоби)
      const italic = new Set();
      for (const m of (b.tr || '').matchAll(/<t(\d+)>([^<]*)<\/t\1>/g)) for (const w of m[2].match(/[A-Za-zÀ-ÿ'’-]+/g) || []) italic.add(w.toLowerCase());
      const lat = [];
      for (const m of bg.matchAll(/[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’-]*(?:\s+[A-Za-zÀ-ÿ][A-Za-zÀ-ÿ'’-]*)*/g)) {
        const after = bg.slice(m.index + m[0].length, m.index + m[0].length + 4);
        if (/^[.,!?…]*\s*\(/.test(after)) continue;
        const words = m[0].split(/\s+/).filter((w) => !okLatin.has(w.toLowerCase()) && !italic.has(w.toLowerCase()));
        if (words.length) lat.push(words.join(' '));
      }
      if (lat.length) {
        latin.push(b);
        const inside = lat.some((w) => w.length <= 2);
        flag(b, inside ? `Латинска буква в българска дума или английска дума: ${lat.slice(0, 4).join(', ')} — напиши я на кирилица.` : `Думи на латиница: ${lat.slice(0, 4).join(', ')} — преведи ги или ги напиши на кирилица.`);
      }
      // повторена дума („може би би могъл“ е правилно)
      const dm = bg.match(/(?<!\p{L})(\p{L}{2,})\s+\1(?!\p{L})/iu);
      if (dm && !CLITICS.has(dm[1].toLowerCase()) && !(dm[1].toLowerCase() === 'би' && /може\s+би\s+би/i.test(bg))) { doubles.push(b); flag(b, `Дума два пъти подред: „${dm[0]}“.`); }
      // руски букви
      if (/[ыэёЫЭЁ]/.test(bg)) { russian.push(b); flag(b, 'Руски букви (ы, э, ё) — вероятно руска дума.'); }
      if (/[\u0E00-\u0E7F\uAC00-\uD7AF\u1100-\u11FF\u3040-\u30FF\u4E00-\u9FFF\u0600-\u06FF\u0590-\u05FF\u0900-\u097F]/.test(bg)) { russian.push(b); flag(b, 'Чужди знаци (тайландски, корейски и др.) вътре в дума — поправи думата.'); }
      // род на разказвача в 1 лице
      const g = narratorGender(p, titleOf(b));
      if (g) {
        const n = narration(bg);
        const m = n.match(g === 'female' ? MASC : FEM);
        if (m && !NOT_ADJ.has(m[2].toLowerCase())) { gender.push(b); flag(b, `Разказвачът е ${g === 'female' ? 'жена' : 'мъж'}, а тук пише „${m[0]}“ — провери рода.`); }
      }
    }
    if (latin.length) add('latin', `Думи на латиница в превода: ${latin.length} абзаца.`, latin.map((b) => b.id));
    if (doubles.length) add('double', `Дума два пъти подред: ${doubles.length} абзаца.`, doubles.map((b) => b.id));
    if (russian.length) add('russian', `Руски или чужди букви: ${russian.length} абзаца.`, russian.map((b) => b.id));
    if (gender.length) add('gender', `Възможно грешен род на разказвача: ${gender.length} абзаца.`, gender.map((b) => b.id));

    // 3. имена, писани различно от картата (Соре/Сорай)
    for (const c of (p.analysis && p.analysis.characters) || []) {
      // титлите („Master Vicolette“ / „Господарят Виколет“) не са част от името: иначе „Господарю“ излиза като грешка
      const EN_T = /^(master|mistress|mr|mrs|ms|miss|dr|judge|lord|lady|sir|king|queen|prince|princess|captain|general|father|mother|uncle|aunt|saint|main)\.?$/i;
      const BG_T = /^(господ\S*|г-н|г-жа|г-ца|госпожа|госпожица|д-р|съдия\S*|лорд\S*|лейди|сър|крал\S*|кралица\S*|принц\S*|капитан\S*|генерал\S*|баща|майка|чичо|леля|свет\S*|главн\S*)$/i;
      const enFirst = (c.name || '').split(' ').filter((w) => !EN_T.test(w))[0];
      const bgFirst = (c.bg || '').split(' ').filter((w) => /^[А-Я]/.test(w) && !BG_T.test(w))[0];
      if (!enFirst || enFirst.length < 3 || !bgFirst || bgFirst.length < 3 || !/^[A-Z]/.test(enFirst)) continue;
      const reEn = new RegExp(`(?<![A-Za-z])${enFirst.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z])`);
      const variants = new Map();
      for (const b of blocks) {
        if (!reEn.test(b.plain || '')) continue;
        const bg = strip(b.tr);
        if (bg.includes(bgFirst)) continue;
        for (const w of bg.match(/[А-Я][а-яѝ]{2,}/g) || []) {
          if (w === bgFirst || w[0] !== bgFirst[0] || w.startsWith(bgFirst) || bgFirst.startsWith(w)) continue; // „Лили“ от „Лилиан“ е галено име
          if (lev(w, bgFirst) <= Math.max(1, Math.floor(bgFirst.length / 3))) {
            const v = variants.get(w) || []; v.push(b.id); variants.set(w, v);
          }
        }
      }
      for (const [w, ids] of variants) {
        if (ids.length < 2) continue;
        add('name', `${c.name}: в ${ids.length} абзаца пише „${w}“ вместо „${bgFirst}“.`, ids, { type: 'replace', from: w, to: bgFirst });
      }
    }

    // 3б. грешен герой: в оригинала е „Abbot“, а в превода стои друг герой („Джарет“), без „Абът“
    {
      const EN_T = /^(master|mistress|mr|mrs|ms|miss|dr|judge|lord|lady|sir|king|queen|prince|princess|captain|general|father|mother|uncle|aunt|saint|main)\.?$/i;
      const BG_T = /^(господ\S*|г-н|г-жа|г-ца|госпожа|госпожица|д-р|съдия\S*|лорд\S*|лейди|сър|крал\S*|кралица\S*|принц\S*|капитан\S*|генерал\S*|баща|майка|чичо|леля|свет\S*|главн\S*)$/i;
      const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // „The“ от прякор „The Dragon“ не е име; „Scout 19“, „Eleven“ са и обикновени думи/числа — по тях не се съди за героя
      const STOP = /^(the|and|for|from|with|his|her|that|this|high|leader|guard|scout|slave|doctor|agent|boss)$/i;
      const NUMW = /^(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|(thir|four|fif|six|seven|eigh|nine)teen|(twen|thir|for|fif|six|seven|eigh|nine)ty)(-|$)/i;
      const termEn = new Set(Glossary.over(p.analysis && p.analysis.terms).map((t) => (t.en || '').toLowerCase()));
      const chars = [];
      for (const c of (p.analysis && p.analysis.characters) || []) {
        if (c.gender !== 'male' && c.gender !== 'female') continue; // само хора (не места, народи, групи)
        const en = (c.name || '').split(' ').filter((w) => !EN_T.test(w))[0];
        const bg = (c.bg || '').split(' ').filter((w) => /^[А-Я]/.test(w) && !BG_T.test(w))[0];
        if (!en || en.length < 3 || !bg || bg.length < 3 || !/^[A-Z]/.test(en) || !/^[А-Яа-яѝ’'-]+$/.test(bg)) continue;
        if (/\d/.test(c.name) || NUMW.test(en) || STOP.test(en) || termEn.has(en.toLowerCase())) continue;
        // всички английски форми (име, фамилия, галени имена), за да не броим „Cordy“ за друг герой
        const forms = [...new Set([en, ...[c.name, ...(c.aliases || [])].join(' ').split(/\s+/).filter((w) => /^[A-Z][A-Za-z’']{2,}$/.test(w) && !EN_T.test(w) && !STOP.test(w) && !NUMW.test(w))])];
        // в превода: името или с окончание за член/обръщение („Абът“, „Абъта“, „Лариса“ -> „Ларисо“), като цяла дума
        // (не „Кол“ в „Колко“, „Нико“ в „Никога“, „Маги“ в „Магия“)
        const bgForms = [bg, bg + 'а', bg + 'ът', bg + 'ят', bg + 'е', bg + 'ю', bg + 'о', ...(/[ая]$/.test(bg) ? [bg.slice(0, -1) + 'о', bg.slice(0, -1) + 'е'] : [])];
        const plainBg = (s) => s.toLowerCase().replace(/[’'`-]/g, '');
        chars.push({ en, bg, nameRe: new RegExp(`(?<![A-Za-z])${esc(en)}(?![a-z])`), enRe: new RegExp(`(?<![A-Za-z])(?:${forms.map(esc).join('|')})(?![a-z])`),
          self: plainBg(bg).slice(0, 4), bgRe: new RegExp(`(?<!${L})(?:${bgForms.map(esc).join('|')})(?!${L})`, 'u') });
      }
      const wrong = new Map();
      for (const b of blocks) {
        const bg = strip(b.tr), en = b.plain || '';
        const inEn = chars.filter((c) => c.enRe.test(en));
        const low = bg.toLowerCase().replace(/[’'`-]/g, '');
        // липсва само ако в оригинала е самото му име (не фамилия или титла, общи с друг герой)
        const missing = inEn.filter((c) => c.nameRe.test(en) && !low.includes(c.self));
        if (!missing.length) continue;
        // друг герой, който е в превода, но го няма в оригинала
        const other = chars.find((o) => !o.enRe.test(en) && !inEn.some((x) => x.bg === o.bg) && o.bgRe.test(bg));
        if (!other) continue;
        const names = [...new Set(missing.map((c) => `„${c.en}“ (${c.bg})`))].join(', ');
        wrong.set(b.id, `В оригинала е ${names}, а в превода — „${other.bg}“ (това име го няма в оригинала). Провери дали не е сбъркан героят.`);
        flag(b, wrong.get(b.id));
      }
      if (wrong.size) add('who', `Възможно сбъркан герой (друго име от оригинала): ${wrong.size} абзаца.`, [...wrong.keys()]);
    }

    // 3в. титла пред име ту с главна, ту с малка буква („Господар Кънкен“ / „господар Кънкен“)
    {
      const TITLES = 'господар(?:ят|я|ю)?|господарка(?:та)?|господарке|госпожа(?:та)?|господин(?:ът|а)?|лорд(?:ът|а)?|лейди|принц(?:ът|а)?|принцеса(?:та)?|крал(?:ят|я)?|кралица(?:та)?|капитан(?:ът|а)?|генерал(?:ът|а)?|съдия(?:та)?';
      // само в средата на изречението (след малка буква/запетая), за да не броим главната буква в началото
      const re = new RegExp(`(?<=[\\p{Ll},;:] (?:<\\/?t\\d+>)*)(${TITLES.replace(/(^|\|)(\p{Ll})/gu, (m, a, c) => `${a}[${c}${c.toUpperCase()}]`)}) (?=[А-Я][а-я])`, 'gu');
      const seen = new Map(); // титла (малки) -> {up:[ids], low:[ids], upForm, lowForm}
      for (const b of blocks) for (const m of strip(b.tr).matchAll(re)) {
        const w = m[1], k = w.toLowerCase();
        const s = seen.get(k) || { up: new Set(), low: new Set() };
        (w[0] === w[0].toUpperCase() ? s.up : s.low).add(b.id);
        seen.set(k, s);
      }
      for (const [k, s] of seen) {
        // само когато книгата пише титлата с главна (както „Господар“ в „Избледняване“); иначе малката буква е нормалното
        if (!s.up.size || !s.low.size || s.up.size < s.low.size) continue;
        const cap = k[0].toUpperCase() + k.slice(1);
        const upMore = s.up.size >= s.low.size;
        add('title', `„${cap}“ пред име е ту с главна (${s.up.size} абзаца), ту с малка буква (${s.low.size} абзаца). Уеднакви го.${upMore ? '' : ' (По-често е с малка — поправи на ръка, ако искаш с главна.)'}`,
          [...(upMore ? s.low : s.up)], upMore ? { type: 'replace', from: k, to: cap, beforeName: true } : undefined);
      }
    }

    // 4. термини от речника, които не са спазени (Centenaries -> Стотници, mate -> партньор)
    for (const t of Glossary.over(p.analysis && p.analysis.terms)) {
      if (!t.en || !t.bg || !/[а-я]/i.test(t.bg)) continue;
      const word = t.bg.split(/[\s/(),]+/).filter((w) => /^[А-Яа-я]{4,}$/.test(w)).sort((a, b) => b.length - a.length)[0];
      if (!word) continue;
      // „синя“ да признава и „сини“, „бяла“ и „бели“ (кратките думи се сравняват без окончанието, я=е)
      const ye = (x) => x.toLowerCase().replace(/я/g, "е");
      const stem = ye(word).slice(0, word.length <= 4 ? 3 : Math.min(7, Math.max(4, word.length - 2)));
      // „Descended“ (име на народ) да не съвпада с „descended the stairs“; „Mating bond“ и „mate“ — без значение главна/малка
      const ci = !/^[A-Z]/.test(t.en) || /\s/.test(t.en);
      const reEn = new RegExp(`(?<![A-Za-z])${t.en.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z])`, ci ? 'i' : '');
      const miss = [], hit = [];
      for (const b of blocks) {
        if (!reEn.test(b.plain || '')) continue;
        (ye(strip(b.tr)).includes(stem) ? hit : miss).push(b);
      }
      const all = miss.length + hit.length;
      if (miss.length >= 3 && miss.length >= all * 0.3) {
        // при по-малко от половината често е синоним (смъртни/простосмъртни) -> само в отчета; при повече -> ⚠ на абзаците
        const strong = miss.length >= all * 0.5;
        add('term', `„${t.en}“ трябва да е „${t.bg}“, но в ${miss.length} от ${all} абзаца е преведено другояче.${strong ? '' : ' Може да е синоним — провери с „Замени навсякъде“ в редактора, ако искаш да е еднакво.'}`, miss.map((b) => b.id));
        if (strong) miss.forEach((b) => flag(b, `Тук „${t.en}“ трябва да е „${t.bg}“ (по речника).`));
      }
    }

    // 5. грешки, намерени при ръчните прегледи (19.12.2026, „Дванадесет“)
    {
      const units = [], copper = [], yesno = [], cut = [], initials = [], counts = [], polite = [], cold = [], charge = [], calque = [], words = [];
      const people = ((p.analysis && p.analysis.characters) || []).filter((c) => /^[A-Z][a-z]{3,}/.test((c.name || '').split(' ')[0]));
      const allBg = new Set(people.flatMap((c) => (c.bg || '').split(' ')));
      const names = people.flatMap((c) => { const en = c.name.split(' '), bg = (c.bg || '').split(' '); return en.length === bg.length ? en.map((w, i) => ({ en: w, bg: bg[i] })) : []; }).filter((n) => n.bg.length >= 4 && /^[А-Я]/.test(n.bg));
      const whole = blocks.map((b) => b.plain || '').join('\n');
      const realNames = names.filter((n) => !new RegExp(`(?<![A-Za-z])${n.en.toLowerCase()}(?![a-z])`).test(whole)); // „Master“, „Blood“ са и обикновени думи
      const NUMV = { two: 2, three: 3, four: 4, five: 5, six: 6 };
      for (const [bi, b] of blocks.entries()) {
        const en = b.plain || '', bg = strip(b.tr);
        if (UNIT_EN.test(en) && !METRIC_EN.test(en) && METRIC_BG.test(bg)) { units.push(b); flag(b, `Мярката е сменена: в оригинала е във футове/инчове/ярдове, а тук пише „${bg.match(METRIC_BG)[0]}“. Върни я както е в оригинала.`); }
        if (/copper/i.test(en) && !/honey/i.test(en) && /(?<!\p{L})(?:мед|меден вкус)(?!\p{L})/iu.test(bg)) { copper.push(b); flag(b, '„copper“ е метал, а „мед“ се чете като мед от пчели — при кръв пиши „метален вкус“, „вкус на кръв“.'); }
        if ((/^[“"]No[.,!]/.test(en) && /^— Да[.,!]/.test(bg)) || (/^[“"]Yes[.,!]/.test(en) && /^— Не[.,!]/.test(bg))) { yesno.push(b); flag(b, 'В оригинала е „No“/„Yes“, а преводът казва обратното — провери.'); }
        // отрязано име: „Фин“ вместо „Финч“
        for (const n of realNames) {
          if (!en.includes(n.en) || /(?:ят|ът|ия)$/.test(n.bg)) continue; // „Господарят“ / „Господаря“ е член, не отрязано име
          const w = (bg.match(/(?<=\p{L},? )[А-Я][а-яѝ]{2,}(?!\p{L})/gu) || []).find((x) => x !== n.bg && n.bg.startsWith(x) && n.bg.length - x.length <= 2 && !allBg.has(x));
          if (w && !(en.match(/\b[A-Z][a-z]{2,}\b/g) || []).some((x) => x !== n.en && n.en.startsWith(x))) { cut.push(b); flag(b, `Името е отрязано: „${w}“ вместо „${n.bg}“.`); break; }
        }
        // инициал на латиница в курсив („J“ на медальона), римските числа остават
        const ini = [...(b.tr || '').matchAll(/<t(\d+)>\s*([A-Z]{1,2})[.\s]*<\/t\1>/g)].map((m) => m[2]).find((x) => !/^[IVX]+$/.test(x) && people.some((c) => c.name[0] === x[0]));
        if (ini) { initials.push(b); flag(b, `Инициал на латиница „${ini}“ — напиши го според българското име (J за Йенс → Й).`); }
        const cw = en.match(/\b(two|three|four|five|six) (?:little |small |simple )?(words|syllables)\b/i);
        // реплика с точно толкова думи наблизо -> броят е верен
        const near = cw ? blocks.slice(Math.max(0, bi - 3), bi + 3).flatMap((x) => strip(x.tr).split(/[—.!?…„“:]+/)).map((x) => (x.match(/\p{L}+/gu) || []).length) : [];
        if (cw && /(?:две|три|четири|пет|шест) (?:\p{L}+ )?(?:думи|срички)/iu.test(bg) && (/syll/i.test(cw[2]) || !near.includes(NUMV[cw[1].toLowerCase()]))) { counts.push(b); flag(b, 'Текстът брои думи или срички — провери дали броят е верен и на български.'); }
        if (/(?<!\p{L})настина ли(?!\p{L})/iu.test(bg) && !/\b(?:cold|sick|ill)\b/i.test(en)) { cold.push(b); flag(b, '„Настина ли“ — вероятно трябва да е „Наистина ли“.'); }
        // човек, когото някой пази („his assignment“), не е „задача“/„назначение“
        if (/\b(?:assignment|charge)['’]s (?!end)|\b(?:guard|protect|shield|toward|beside|behind|at|of|with|to) (?:his|her|the king['’]s) (?:former )?(?:assignment|charge)\b|\b(?:his|her) (?:former )?assignment (?:is|was|on|over|against|then)\b/i.test(en) && /(?<!\p{L})(?:задача(?:та)?|назначение(?:то)?)(?!\p{L})/iu.test(bg)) { charge.push(b); flag(b, '„assignment“ тук може да е човек, когото пазят: „повереник“/„повереница“, а не „задача“ или „назначение“.'); }
        const cq = bg.match(/(?<!\p{L})(?:какво се предполага да|не се ли предполага да|предполага ли се да|изискваше да знае)(?!\p{L})/iu);
        if (cq) { calque.push(b); flag(b, `„${cq[0]}“ е буквален превод — по-добре „трябва да“, „настояваше“.`); }
        for (const [e, notE, g, notG, note] of WORDS) if (e.test(en) && !(notE && notE.test(en)) && g.test(bg) && !(notG && notG.test(bg))) { if (!words.includes(b)) words.push(b); flag(b, note); }
        if (capYou && /^—/.test(bg)) { const said = speechOf(bg); if (!MANY.test(said) && (said.match(YOU_LOW) || []).length) polite.push(b); }
      }
      if (units.length) add('units', `Мерки, сменени на метри/сантиметри: ${units.length} абзаца. Трябва да са както в оригинала.`, units.map((b) => b.id));
      if (copper.length) add('copper', `„Мед“ вместо метал/кръв: ${copper.length} абзаца.`, copper.map((b) => b.id));
      if (yesno.length) add('yesno', `Обърнато „да“/„не“: ${yesno.length} абзаца.`, yesno.map((b) => b.id));
      if (cut.length) add('cutname', `Отрязано име: ${cut.length} абзаца.`, cut.map((b) => b.id));
      if (initials.length) add('initial', `Инициали на латиница: ${initials.length} абзаца.`, initials.map((b) => b.id));
      if (counts.length) add('count', `Изброени думи/срички: ${counts.length} абзаца.`, counts.map((b) => b.id));
      if (cold.length) add('typo', `Вероятна печатна грешка: ${cold.length} абзаца.`, cold.map((b) => b.id));
      if (charge.length) add('charge', `Човек, наречен „задача“ или „назначение“: ${charge.length} абзаца.`, charge.map((b) => b.id));
      if (calque.length) add('calque', `Буквален превод („какво се предполага да…“): ${calque.length} абзаца.`, calque.map((b) => b.id));
      if (words.length) add('words', `Дума с друго значение (purple, visor, moth, gods…): ${words.length} абзаца.`, words.map((b) => b.id));
      const heads = oddHeadings(blocks);
      if (heads.length) { add('heading', `Заглавия на глави, писани различно от останалите: ${heads.length}.`, heads.map((b) => b.id)); heads.forEach((b) => flag(b, 'Заглавието на главата е по различен модел от останалите („ГЛАВА ДЕВЕТА“ / „ДЕВЕТА ГЛАВА“, „-надесет“ / „-найсет“). Уеднакви го.')); }
      if (polite.length >= 3) { add('polite', `„ви/вас“ с малка буква в ${polite.length} реплики, а книгата пише „Ви/Вас“ с главна към един човек. Ако се говори на един човек, смени ги.`, polite.map((b) => b.id)); if (polite.length <= 15) polite.forEach((b) => flag(b, '„ви/вас“ с малка буква: към един човек е „Ви/Вас“, към няколко остава с малка.')); }

      // един и същ ред от оригинала (писмо, мото), преведен по различен начин
      const same = new Map();
      const sent = (s) => s.replace(/[“”„"]/g, '').split(/(?<=[.!?…])\s+/).map((x) => x.replace(/^[—\s]+/, '').trim()).filter(Boolean);
      for (const b of blocks) {
        const E = sent(b.plain || ''), B = sent(strip(b.tr));
        if (E.length !== B.length) continue;
        E.forEach((e, i) => { if (e.split(/\s+/).length < 8) return; const k = e.toLowerCase(); if (!same.has(k)) same.set(k, []); same.get(k).push({ b, t: B[i] }); });
      }
      const norm = (s) => s.toLowerCase().replace(/[^\p{L}\d ]/gu, '').trim();
      // само при истинска разлика (под 60% общи думи), не заради един предлог
      const alike = (a, b) => { const A = new Set(a.split(' ')), B = new Set(b.split(' ')); const c = [...A].filter((w) => B.has(w)).length; return c / Math.max(A.size, B.size) >= 0.6; };
      const differ = [];
      for (const list of same.values()) { if (list.length < 2) continue; for (const x of list.slice(1)) if (x.b !== list[0].b && !differ.includes(x.b) && !alike(norm(x.t), norm(list[0].t))) { differ.push(x.b); flag(x.b, `Същият ред по-рано в книгата е преведен: „${list[0].t}“. Уеднакви го.`); } }
      if (differ.length) add('repeat', `Повторен ред от оригинала, преведен различно: ${differ.length} абзаца.`, differ.map((b) => b.id));
    }

    // 6. правопис по българския речник (spell.js): само ⚠, нищо не се сменя
    if (typeof Spell !== 'undefined' && Spell.ready()) {
      const list = misspelled(p, blocks);
      for (const x of list) flag(x.b, `Непозната дума „${x.w}“${x.near.length ? ` — може би „${x.near.join('“ или „')}“?` : ' — виж дали е вярна.'}`);
      if (list.length) add('spell', `Думи, които ги няма в българския речник: ${list.length} (${list.slice(0, 12).map((x) => x.w).join(', ')}${list.length > 12 ? '…' : ''}). Измислените имена и същества се пропускат; ако думата е вярна, натисни „Наред е“.`, list.map((x) => x.b.id));
    }

    if (mark) apply(p, flags);
    // „Наред е“ за същия текст -> не се брои
    const flagged = [...flags.keys()].filter((id) => { const b = p.blocks.find((x) => x.id === id); return b && b.checkedOk !== b.tr; }).length;
    p.check = { at: Date.now(), items, flagged };
    return p.check;
  }

  // отбелязва абзаците; старите бележки от проверката, които вече не важат, се махат
  function apply(p, flags) {
    for (const b of p.blocks) {
      const mine = b.note && b.note.startsWith(TAG);
      if (flags.has(b.id)) {
        if (b.st === 'flag' && b.note && !mine) continue; // бележка от превода (Google Translate и т.н.) остава
        if (b.checkedOk === b.tr) continue; // натиснато „Наред е“ за същия текст
        b.st = 'flag'; b.note = TAG + flags.get(b.id).join(' ');
      } else if (mine) { b.st = 'done'; delete b.note; }
    }
  }

  // Замени дума навсякъде (само цели думи, без да пипа маркерите)
  // beforeName: само когато след думата идва име („господар Кънкен“ -> „Господар Кънкен“, но „моят господар“ остава)
  function replaceAll(p, from, to, beforeName) {
    const re = new RegExp(`(?<!${L})${from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!${L})${beforeName ? '(?= [А-Я][а-я])' : ''}`, 'gu');
    let n = 0;
    for (const b of p.blocks) {
      if (!b.tr) continue;
      b.tr = b.tr.split(Book.MARK_RE).map((part, i) => (i % 2 ? part : part.replace(re, () => { n++; return to; }))).join('');
    }
    return n;
  }

  // Разместените абзаци -> за нов превод
  function resetForRetranslation(p, ids) {
    const set = new Set(ids);
    for (const b of p.blocks) if (set.has(b.id)) { b.tr = ''; b.st = 'new'; delete b.note; delete b.checkedOk; }
    return set.size;
  }

  return { run, replaceAll, resetForRetranslation, TAG };
})();

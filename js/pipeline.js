// Процесът на превод: анализ на книгата -> превод на парчета -> запис.
const Pipeline = (() => {
  const running = new Map();
  const listeners = new Set();
  const emit = (p, msg) => listeners.forEach((f) => f(p, msg));

  class NeedLiteError extends Error {}
  const SEARCH_MODEL = 'gemini-2.5-flash-lite'; // само за търсене на произношението на имената
  const isLite = (m) => /lite/.test(m || '');
  // най-добрият модел за това пускане
  let best = '';
  // Добрите модели: най-новите 3 поколения Flash без lite (01.2027: Helium, Hydrogen, 3.8). 3.6 прави много грешки — за него питаме.
  // Те превеждат добре и сайтът минава на тях сам, когато основният е претоварен или изчерпан.
  // По-старите Flash и всички Flash-Lite са „по-слаби“ (машинен превод) — за тях първо питаме.
  const GOOD_GENERATIONS = 3;
  const MIN_GOOD = 3.7; // 3.6 и по-старите никога не са „добри“, дори Google да махне 3.7 от списъка
  const verOf = Gemini.verOf;
  const tooOld = (id) => verOf(id) < MIN_GOOD;
  let good = new Set();
  function setGood(models) {
    const flash = Gemini.pickDefaults(models).ranked.filter((id, i, a) => !isLite(id) && !(SAME[id] && a.includes(SAME[id])));
    const vers = [...new Set(flash.map(verOf))].filter((v) => v >= MIN_GOOD).slice(0, GOOD_GENERATIONS);
    good = new Set(flash.filter((id) => vers.includes(verOf(id))));
    try { localStorage.setItem('bt-goodmodels', JSON.stringify([...good])); } catch {} // за лентата с лимита
  }
  const isWeak = (m) => isLite(m) || (!!best && m !== best && !good.has(m));
  let allowLite = true;
  // 3.7 и 3.8 са един и същ модел с общ дневен лимит (15.12.2026: общо 20 заявки за двата) -> ползваме само 3.8
  // Helium се води под две имена с общ дневен лимит (дневник 01.01.2027: 20 успешни общо, после и двете „лимит за деня“)
  const SAME = { 'gemini-3.7-flash': 'gemini-3.8-flash', 'gemini-4-helium': 'gemini-helium' };
  const sameAs = (m) => SAME[m] || m;
  let lastUsed = ''; // по време на превод на книга: само ако ти си разрешила

  // Кога Google подновява безплатния дневен лимит (полунощ в Калифорния).
  function nextReset() {
    const now = new Date();
    const la = new Date(now.toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }));
    const next = new Date(la); next.setHours(24, 0, 0, 0);
    return next.getTime() + (now - la);
  }

  // Извикване с автоматично минаване към резервния модел при изчерпан дневен лимит.
  async function call(opts, forceModel) {
    const s = Settings.get();
    if (!s.key) throw new Error('Липсва Gemini ключ (Настройки).');
    // най-добрият модел винаги е в опашката (иначе, ако в Настройки е останал друг модел, без разрешение за по-слаб
    // опашката оставаше празна и излизаше „Няма избран модел“)
    let queue = forceModel ? [forceModel] : [best, s.model, s.fallbackModel].filter((m, i, a) => m && a.indexOf(m) === i);
    if (!allowLite && !forceModel) queue = queue.filter((m) => !isWeak(m));
    const tried = [];
    const why = {}; // модел -> 'busy' (претоварен) или 'quota' (свършил дневния лимит) — показва се в панела
    let last, backups = false;
    while (queue.length) {
      let m = queue.shift();
      // наскоро претоварен модел -> първо другите, него накрая
      const twin = Object.keys(why).find((x) => x !== m && sameAs(x) === sameAs(m)); // другото име на същия модел вече отказа
      if (twin) { why[m] = why[twin]; tried.push(m); continue; }
      if (Gemini.isSick(m) && queue.some((x) => !Gemini.isSick(x) && !tried.includes(x))) { queue.push(m); continue; }
      for (let attempt = 0; attempt < 3; attempt++) {
        if (tried.includes(m) || Gemini.isGone(m)) break; // спрян от Google модел не е „свършен лимит“
        if (Gemini.isExhausted(m)) { why[m] = 'quota'; last = new Gemini.QuotaError('Дневният лимит е изчерпан.', true); break; }
        try {
          const res = await Gemini.generate({ ...opts, key: s.key, model: m, delay: s.delay });
          lastUsed = m;
          // проработил резервен модел -> продължаваме с него, докато и той не откаже
          if (!forceModel && m !== Settings.get().model && !/lite/.test(m)) { Settings.set({ model: m }); console.info('Минавам на модел', m); }
          return res;
        }
        catch (e) {
          if (e instanceof Gemini.ModelGoneError) {
            tried.push(m);
            const n = await replaceModel(m, e.suggested);
            if (n && !tried.includes(n) && (allowLite || forceModel || !tooOld(n))) { if (m === best) best = n; m = n; continue; }
            break;
          }
          if ((e instanceof Gemini.QuotaError && e.daily) || e instanceof Gemini.OverloadedError) { why[m] = e instanceof Gemini.QuotaError ? 'quota' : 'busy'; last = e; break; }
          throw e;
        }
      }
      if (!tried.includes(m)) tried.push(m);
      // основните са претоварени/изчерпани -> пробваме и други налични модели
      if (!queue.length && !forceModel && !backups) {
        backups = true;
        if (!allowLite) {
          // без разрешение за по-слаб: всички добри модели (и наскоро претоварените — накрая)
          if (!modelList) await backupModels(s.key, tried);
          const rest = [...good].filter((x) => !tried.includes(x) && !Gemini.isExhausted(x));
          queue.push(...rest.filter((x) => !Gemini.isSick(x)), ...rest.filter((x) => Gemini.isSick(x)));
        } else queue.push(...(await backupModels(s.key, tried)));
      }
    }
    if (!allowLite && !forceModel) {
      const reasons = Object.values(why);
      // всички добри са свършили дневния лимит, а има по-слаб -> питаме те
      if (reasons.length && reasons.every((r) => r === 'quota')) {
        const weak = modelList ? Gemini.pickDefaults(modelList).ranked.filter((m) => isWeak(m) && !Gemini.isExhausted(m)) : [];
        if (weak.length) { const e = new NeedLiteError('quota'); e.models = why; throw e; }
      }
      // поне един е само претоварен -> лимитът не е изчерпан, ще се опита пак по-късно
      if (reasons.includes('busy') || (!last && best)) {
        const e = new Gemini.OverloadedError(`Добрите модели са претоварени в момента (${Object.keys(why).join(', ') || best}).`);
        e.models = why; e.slow = /не отговори навреме/.test((last || {}).message || ''); throw e;
      }
    }
    if (last) last.models = why;
    throw last || new Error('Няма избран модел.');
  }

  let modelList = null;
  async function backupModels(key, exclude) {
    try { if (!modelList) { modelList = await Gemini.listModels(key); setGood(modelList); } } catch { return []; }
    const ok = Gemini.pickDefaults(modelList).ranked.filter((id) => !exclude.includes(id) && !Gemini.isExhausted(id));
    const fresh = ok.filter((id) => !Gemini.isSick(id));
    const pick = [...fresh.filter((id) => !/lite/.test(id)).slice(0, 3), ...fresh.filter((id) => /lite/.test(id)).slice(0, 2)];
    return pick.length ? pick : ok.slice(0, 3);
  }

  // Google е спрял стар модел -> минаваме сами на новия и го запомняме.
  async function replaceModel(old, suggested) {
    const s = Settings.get();
    let pick = suggested;
    try {
      const models = (await Gemini.listModels(s.key)).filter((x) => x.id !== old);
      const d = Gemini.pickDefaults(models);
      if (/lite/.test(old)) pick = d.fallback || pick || d.model;
      else if (!pick || !models.some((x) => x.id === pick)) pick = d.model || pick;
    } catch {}
    if (!pick) return null;
    if (s.model === old) Settings.set({ model: pick });
    if (s.fallbackModel === old) Settings.set({ fallbackModel: pick === Settings.get().model ? '' : pick });
    console.info(`Моделът ${old} е спрян, минавам на ${pick}`);
    return pick;
  }

  // ---------- 1. Анализ: герои, родове, имена, термини ----------
  async function analyze(p) {
    const all = p.blocks.map((b) => b.plain).join('\n');
    const MAX = 500000;
    const text = all.length <= MAX ? all : all.slice(0, MAX * 0.75) + '\n[…]\n' + all.slice(-MAX * 0.25);
    let a = {};
    // книга от позната поредица: анализът получава вече решените имена и описва само новите герои
    let known = null;
    if (p.series) { emit(p, 'Зареждам речника на поредицата…'); await Series.pull(); known = Series.known(p.series); }
    try {
      const r = await call({ system: Prompts.analysisSystem, prompt: Prompts.buildAnalysis(p.meta, text, known), json: true, temperature: 0.2, maxTokens: 32768, tag: 'анализ' });
      if (!r.blocked) { a = Gemini.parseJSON(r.text); a.ok = true; }
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e; // връзка/лимит -> опитваме пак по-късно, не продължаваме без карта на героите
      console.warn('Анализът върна неразбираем отговор', e);
    }
    a.characters = (a.characters || []).filter((c) => c && c.name);
    a.terms = (a.terms || []).filter((t) => t && t.en);
    p.analysis = a;
    // поредица: взимаме вече известните имена (и от другите книги / от приятелката)
    if (!p.series && a.series && a.series.name) p.series = Series.ensure(a.series.name, p.meta.author);
    if (p.series) {
      emit(p, 'Зареждам речника на поредицата…');
      await Series.pull();
      Series.applyTo(p);
      Series.addBook(p.series, p.meta.title, a.series && a.series.number);
    }
    await DB.putProject(p);

    // произношение на необичайни имена (търсене в интернет) — без вече потвърдените от поредицата
    const names = a.characters.filter((c) => c.unusual_name && !c.fromSeries).map((c) => c.name).slice(0, 40);
    if (names.length && Settings.get().searchNames !== false) {
      // Търсенето в Google е безплатно само за 2.5 Flash-Lite (до 500 на ден, отделен лимит); за Gemini 3 и по-новите не е.
      // Викаме го направо, а не през call(): при отказ пропускаме търсенето и никога не хабим заявки на добрите модели.
      emit(p, 'Търся в интернет как авторът произнася имената…');
      try {
        const r = await Gemini.generate({ key: Settings.get().key, model: SEARCH_MODEL, delay: Settings.get().delay, prompt: Prompts.buildPronunciation(p.meta, names), search: true, temperature: 0.2, maxTokens: 8192, timeoutSec: 120, tag: 'имена', minuteRetries: 0 });
        const arr = Gemini.parseJSON(r.text);
        for (const it of Array.isArray(arr) ? arr : []) {
          const c = a.characters.find((x) => x.name.toLowerCase() === String(it.source || '').toLowerCase());
          // „намерено“ важи само ако моделът наистина е търсил в интернет, иначе остава името от анализа
          const found = !!it.found && r.grounded;
          if (c && it.bg) { if (found && /^[а-яА-Я][а-яА-Я '’-]*$/.test(it.bg)) c.bg = it.bg; c.pron = it.pronunciation; c.pronFound = found; }
        }
        await DB.putProject(p);
      } catch (e) { console.warn('Търсенето на произношение не успя', e); }
    }
    Series.collectFrom(p);
  }

  // Официален български превод (+ по желание английски оригинал) -> речник на поредицата.
  async function importOfficial(seriesKey, bgFile, enFile) {
    const textOf = async (f) => {
      const ab = await f.arrayBuffer();
      const d = /\.epub$/i.test(f.name) ? await Book.extractEpub(ab) : Book.extractTxt(ab, f.name);
      return { text: d.blocks.map((b) => b.plain).join(String.fromCharCode(10)), title: d.meta.title };
    };
    const bg = await textOf(bgFile);
    const en = enFile ? await textOf(enFile) : null;
    const cut = (t, n) => (t.length <= n ? t : t.slice(0, n * 0.7) + '\n[…]\n' + t.slice(-n * 0.3));
    const s = Series.get(seriesKey);
    const r = await call({ system: Prompts.analysisSystem, prompt: Prompts.buildOfficial(s.name, cut(bg.text, en ? 330000 : 500000), en ? cut(en.text, 250000) : ''), json: true, temperature: 0.1, maxTokens: 65536, tag: 'поредица' });
    if (r.blocked) throw new Error('Gemini отказа да обработи книгата. Опитай с резервния модел или с TXT.');
    const data = Gemini.parseJSON(r.text);
    const entries = (data.entries || []).filter((e) => e && e.name && e.bg).map((e) => ({ ...e, kind: e.kind === 'c' ? 'c' : 't', src: 'official' }));
    Series.upsert(seriesKey, entries);
    const examples = (Array.isArray(data.examples) ? data.examples : []).filter((x) => x && x.bg).map((x) => ({ en: en ? String(x.en || '') : '', bg: String(x.bg) }));
    Series.setStyle(seriesKey, typeof data.style === 'string' ? data.style.trim() : '', examples);
    Series.addBook(seriesKey, bg.title || bgFile.name, null);
    return { entries: entries.length, expressions: entries.filter((e) => /израз/i.test(e.note || '')).length, examples: examples.length, style: !!data.style };
  }

  // ---------- 2. Превод ----------
  // Имена от картата/речника, оставени по погрешка на латиница, се сменят с българската форма (без заявки към модела)
  function fixLatinNames(p, blocks) {
    const a = p.analysis || {};
    const cyr = (x) => x && /[а-яА-Я]/.test(x);
    const pairs = [];
    for (const c of a.characters || []) if (c.name && cyr(c.bg)) pairs.push([c.name, c.bg]);
    for (const t of Glossary.over(a.terms)) if (t.en && cyr(t.bg)) pairs.push([t.en, t.bg]);
    // имената, оставени нарочно на английски, не се пипат („Benson and Dean“ да не стане „Бенсън and Dean“)
    for (const x of [...(a.characters || []).map((c) => c.bg), ...Glossary.over(a.terms).map((t) => t.bg)]) if (x && /[A-Za-z]/.test(x) && !cyr(x)) pairs.push([x, x]);
    if (!pairs.length) return 0;
    pairs.sort((x, y) => y[0].length - x[0].length);
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp('(?<![A-Za-z])(' + pairs.map((x) => esc(x[0])).join('|') + ')(?![A-Za-z])', 'g');
    const map = new Map(pairs.map((x) => [x[0], x[1]]));
    let n = 0;
    for (const b of blocks) {
      if (b.st !== 'done' || !b.tr) continue;
      const t = b.tr.replace(re, (m) => { const r = map.get(m) || m; if (r !== m) n++; return r; });
      b.tr = t;
    }
    return n;
  }

  // Заглавия на глави („CHAPTER THIRTY“, „KAZHIMYR“) се превеждат еднакво без модела:
  // „ГЛАВА ТРИДЕСЕТА“, „КАЗИМИР“ (иначе излизаха „ОСМА ГЛАВА“, „ТРИЙСЕТ“, „ЗЕВАПДЪР“)
  const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90, hundred: 100 };
  function enNumber(s) {
    if (/^\d+$/.test(s)) return +s;
    let n = 0;
    for (const w of s.toLowerCase().split(/[\s-]+/).filter((x) => x && x !== 'and')) {
      if (!(w in NUM)) return 0;
      n = w === 'hundred' ? (n || 1) * 100 : n + NUM[w];
    }
    return n;
  }
  function bgOrdinal(n) {
    const U = ['', 'първа', 'втора', 'трета', 'четвърта', 'пета', 'шеста', 'седма', 'осма', 'девета'];
    const UC = ['', 'едно', 'две', 'три', 'четири', 'пет', 'шест', 'седем', 'осем', 'девет'];
    const T = ['десета', 'единадесета', 'дванадесета', 'тринадесета', 'четиринадесета', 'петнадесета', 'шестнадесета', 'седемнадесета', 'осемнадесета', 'деветнадесета'];
    const D = ['', '', 'двадесет', 'тридесет', 'четиридесет', 'петдесет', 'шестдесет', 'седемдесет', 'осемдесет', 'деветдесет'];
    const below100 = (k) => (k < 10 ? U[k] : k < 20 ? T[k - 10] : k % 10 ? D[Math.floor(k / 10)] + ' и ' + U[k % 10] : D[k / 10] + 'а');
    if (n < 1 || n > 199) return '';
    if (n < 100) return below100(n);
    if (n === 100) return 'стотна';
    return 'сто ' + (n % 100 < 20 || n % 10 === 0 ? 'и ' : '') + below100(n % 100);
  }
  // Плейлистът (песни и изпълнители) остава както е в оригинала: не се превежда.
  // От заглавие „Playlist“/„Soundtrack“ до следващото заглавие или до края на файла (раздела).
  const PLAYLIST_RE = /^\s*(?:the\s+|book\s+|official\s+)?(?:play\s*-?\s*list|soundtrack)\b[^.!?]{0,40}$/i;
  // Връща колко абзаца е променил. Абзац, който тя е поправила на ръка (b.edited), не се пипа.
  // Проверката (checker.js) не гледа абзаците с b.mdl === 'оригинал' — иначе всяка песен излиза с ⚠ „латиница“.
  function keepPlaylist(p) {
    // „Playlist“ като ред в съдържанието („Contents“, „Playlist“, „Prologue“, „Chapter 1“…) не е плейлист:
    // познава се по поне два реда „Prologue/Chapter 1/Epilogue…“ сред следващите 6 в същия раздел
    const TOC_RE = /^\s*(?:(?:chapter|part)\s+(?:\d+|[ivxlc]+|[a-z]+(?:[\s-][a-z]+)?)|prologue|epilogue|acknowledge?ments?|about the author)\s*$/i;
    const inToc = (i) => {
      let k = 0;
      for (let j = i + 1; j <= i + 6 && j < p.blocks.length && p.blocks[j].d === p.blocks[i].d; j++) if (TOC_RE.test(p.blocks[j].plain || '') && ++k >= 2) return true;
      return false;
    };
    let inPl = false, d = -1, n = 0, changed = 0, whole = false, pos = 0, prevD = -1;
    for (const [i, b] of p.blocks.entries()) {
      pos = b.d === prevD ? pos + 1 : 0; prevD = b.d; // поредност в раздела
      const plain = (b.plain || '').trim();
      // „Playlist“ в началото на раздела -> целият раздел е плейлист (песните понякога са оформени като заглавия)
      // само заглавие или начало на раздел: ред „Playlist“ в съдържанието не е плейлист (иначе „Chapter 1…“ оставаше на английски)
      if (PLAYLIST_RE.test(plain) && (b.h || pos <= 1) && !inToc(i)) { inPl = true; d = b.d; n = 0; whole = pos <= 1; }
      else if (inPl && (b.d !== d || (b.h && !whole) || ++n > 300)) inPl = false;
      if (!inPl || b.edited) continue;
      if (b.tr !== b.src || b.st !== 'done' || b.mdl !== 'оригинал' || b.note) changed++;
      b.tr = b.src; b.st = 'done'; b.mdl = 'оригинал'; delete b.note;
    }
    return changed;
  }
  // Стих (песен, пророчество, гатанка в рима): след превода винаги излиза за преглед (⚠), за да се провери римата.
  // Разпознава се по оригинала: поне 3 кратки реда (отделни абзаци или редове с <br> в един абзац), от които поне 2 двойки се римуват.
  const VERSE_NOTE = '📝 Стих в оригинала: провери римата и ритъма на превода.';
  const lastWord = (t) => ((t.toLowerCase().match(/[a-z']+(?=[^a-z]*$)/) || [''])[0]).replace(/'/g, '');
  const rhymeEnd = (w) => { w = w.replace(/igh$/, 'y').replace(/ie$/, 'y').replace(/([^aeiouy])e$/, '$1'); return (w.match(/[aeiouy]+[^aeiouy]*$/) || [''])[0]; };
  const CHEAP = new Set(['ed', 'ing', 'ly', 'es', 's', '']);
  const rhymes = (a, b) => { if (!a || !b || a === b) return false; const x = rhymeEnd(a); return x === rhymeEnd(b) && !CHEAP.has(x) && !(a.endsWith('ly') && b.endsWith('ly')) && (x.length >= 2 || /^[aeiouy]+$/.test(x)); };
  // индексите на редовете, които са част от римувана строфа (поне 2 римувани двойки една до друга)
  function verseLines(lines) {
    const ls = lines.map((l) => l.replace(/<\/?t\d+>/g, '').trim());
    const w = ls.map((l) => (l && l.length <= 80 ? lastWord(l) : ''));
    const pairs = [];
    for (let i = 0; i < w.length; i++) for (const j of [i + 1, i + 2]) if (j < w.length && rhymes(w[i], w[j])) pairs.push([i, j]);
    const out = new Set();
    for (let k = 0; k < pairs.length; k++) {
      const near = pairs.filter((q) => q !== pairs[k] && Math.abs(q[0] - pairs[k][0]) <= 2);
      if (near.length) for (const q of [pairs[k], ...near]) for (let i = Math.min(q[0], pairs[k][0]); i <= Math.max(q[1], pairs[k][1]); i++) out.add(i);
    }
    return out;
  }
  function verseIds(blocks) {
    const out = new Set();
    for (const b of blocks) { const parts = (b.src || '').split(/<x\d+\/>/); if (parts.length >= 3 && verseLines(parts).size) out.add(b.id); }
    let run = [];
    const flush = () => { if (run.length >= 3) for (const i of verseLines(run.map((b) => b.plain || ''))) out.add(run[i].id); run = []; };
    for (const b of blocks) {
      const t = (b.plain || '').trim();
      const ok = !b.h && t && t.length <= 80 && !/^[\"“”„'‘’—–-]/.test(t) && (!run.length || run[run.length - 1].d === b.d);
      if (ok) run.push(b); else flush();
    }
    flush();
    return out;
  }
  function flagVerse(blocks, fresh) {
    const ids = verseIds(blocks);
    for (const b of blocks) if (ids.has(b.id) && fresh.has(b.id) && b.st === 'done' && b.mdl !== 'оригинал') { b.st = 'flag'; b.note = VERSE_NOTE; }
  }
  function fixHeadings(p, blocks) {
    const names = new Map();
    for (const c of (p.analysis || {}).characters || []) if (c.name && /[а-яА-Я]/.test(c.bg || '')) names.set(c.name.toUpperCase(), c.bg);
    const caseLike = (src, bg) => (src === src.toUpperCase() ? bg.toUpperCase() : bg[0].toUpperCase() + bg.slice(1));
    for (const b of blocks) {
      const w = (b.src || '').match(/^((?:<t\d+>)*)([^<]*)((?:<\/t\d+>)*)$/); // само текст, евентуално целият в една рамка <tN>
      if (!b.tr || b.st !== 'done' || !w) continue;
      const put = (t) => { b.tr = w[1] + t + w[3]; };
      const src = b.plain.trim();
      if (src.length > 40) continue;
      const m = src.match(/^chapter\s+([a-z0-9 -]+)$/i);
      if (m) {
        const n = enNumber(m[1].trim());
        const ord = /^\d+$/.test(m[1].trim()) ? m[1].trim() : bgOrdinal(n);
        if (ord) put(caseLike(src, 'глава ' + ord));
      } else if (src === src.toUpperCase() && names.has(src)) put(names.get(src).toUpperCase());
    }
  }

  function makeChunks(p, words) {
    const chunks = [];
    let cur = [], wc = 0, curDoc = null;
    for (const b of p.blocks) {
      if (b.st === 'done' || b.st === 'flag' || b.st === 'edited') continue;
      const w = b.plain.split(/\s+/).length;
      const newDoc = curDoc !== null && b.d !== curDoc;
      if (cur.length && (wc + w > words || cur.length >= 150 || (newDoc && wc > words * 0.7))) { chunks.push(cur); cur = []; wc = 0; }
      cur.push(b); wc += w; curDoc = b.d;
    }
    if (cur.length) chunks.push(cur);
    return chunks;
  }

  function contextFor(p, first) {
    const i = p.blocks.indexOf(first);
    const ctx = [];
    for (let k = i - 1; k >= 0 && ctx.length < 5; k--) if (p.blocks[k].tr && p.blocks[k].d === first.d) ctx.unshift(p.blocks[k]);
    return ctx;
  }

  function addNewNames(p, list) {
    const a = p.analysis || (p.analysis = { characters: [], terms: [] });
    a.characters = a.characters || [];
    for (const n of list || []) {
      if (!n || !n.source || !n.bg) continue;
      const known = a.characters.some((c) => c.name.toLowerCase() === n.source.toLowerCase() || (c.aliases || []).some((x) => x.toLowerCase() === n.source.toLowerCase()))
        || (a.terms || []).some((t) => t.en.toLowerCase() === n.source.toLowerCase());
      if (!known) a.characters.push({ name: n.source, bg: n.bg, gender: n.gender || 'unknown', role: n.note || '', auto: true });
    }
  }

  async function attempt(p, blocks, extra, forceModel) {
    const chapter = (p.docs[blocks[0].d] || {}).title;
    const words = blocks.reduce((s, b) => s + b.plain.split(/\s+/).length, 0);
    const r = await call({
      system: Prompts.translateSystem,
      prompt: Prompts.buildTranslate(p, blocks, contextFor(p, blocks[0]), chapter, extra),
      json: true, schema: Prompts.schema, temperature: 0.5, maxTokens: Math.min(65536, Math.max(16384, words * 10)), tag: `превод, ${words} думи`,
    }, forceModel);
    if (r.blocked) throw new Gemini.BlockedError('blocked');
    if (r.finish === 'MAX_TOKENS') throw new Gemini.TooLongError('too long');
    const data = Gemini.parseJSON(r.text);
    const res = new Map();
    for (const t of data.translations || []) if (t && t.id && typeof t.t === 'string' && t.t.trim()) res.set(String(t.id), t.t);
    addNewNames(p, data.new_names);
    return res;
  }

  async function googleFallback(text) {
    const url = 'https://translate.googleapis.com/translate_a/single?client=gtx&sl=en&tl=bg&dt=t&q=' + encodeURIComponent(text);
    const r = await fetch(url);
    const j = await r.json();
    return j[0].map((x) => x[0]).join('');
  }

  async function single(p, b, reason) {
    const s = Settings.get();
    if (s.fallbackModel && s.fallbackModel !== s.model) {
      try {
        const res = await attempt(p, [b], null, s.fallbackModel);
        if (res.has(b.id)) { b.tr = Punct.fix(res.get(b.id)); b.st = 'done'; if (lastUsed) b.mdl = lastUsed; return; }
      } catch (e) { if (!(e instanceof Gemini.BlockedError || e instanceof Gemini.TooLongError || e instanceof SyntaxError || e instanceof Gemini.QuotaError)) throw e; }
    }
    try {
      b.tr = Punct.fix(await googleFallback(b.plain));
      b.st = 'flag'; b.note = 'Gemini отказа този абзац — преведен е с Google Translate. Прегледай го.';
    } catch {
      b.tr = b.src; b.st = 'flag'; b.note = 'Не успях да преведа този абзац автоматично — остава на английски.';
    }
  }

  // Понякога моделът бърка номерата и слага превода на един абзац под друг
  // (в „Жарта на вечния пламък“ 52 абзаца бяха изместени с 50). Сравняваме всеки превод с оригинала му:
  // дължина, реплика (кавички ↔ тире), въпрос, възклицание. При верни преводи разминаване има при ~1 на 1000
  // абзаца (най-много 2 в парче от 100), при изместени — при 3 от 4.
  function misfit(b, t) {
    const e = (b.plain || '').trim(); t = Book.stripMarks(Punct.fix(t) || '').trim();
    if (!e || !t) return 0;
    let d = Math.abs(Math.log((t.length + 30) / (e.length * 1.05 + 30)));
    if (/^[“"‘]/.test(e) !== /^[—–-]/.test(t)) d += 0.7;
    if (/\?/.test(e) !== /\?/.test(t)) d += 0.3;
    if (/!/.test(e) !== /!/.test(t)) d += 0.2;
    return d;
  }
  function looksMisaligned(blocks, res) {
    let n = 0, bad = 0;
    for (const b of blocks) if (res.has(b.id)) { n++; if (misfit(b, res.get(b.id)) > 0.8) bad++; }
    return bad >= 3 && bad >= n * 0.1;
  }

  const isSlow = (e) => e instanceof Gemini.OverloadedError && (e.slow || /не отговори навреме/.test(e.message || ''));
  async function translateList(p, blocks) {
    let res;
    try { res = await attempt(p, blocks); }
    catch (e) {
      if (e instanceof Gemini.BlockedError || e instanceof Gemini.TooLongError || e instanceof SyntaxError) {
        if (blocks.length === 1) return single(p, blocks[0], e);
        const h = Math.ceil(blocks.length / 2);
        await translateList(p, blocks.slice(0, h));
        return translateList(p, blocks.slice(h));
      }
      throw e;
    }
    // разместен отговор -> не го записваме, превеждаме парчето наново на две половини
    if (blocks.length >= 3 && looksMisaligned(blocks, res)) {
      console.warn('Разместен превод — превеждам наново на две половини', blocks[0].id);
      emit(p, 'Моделът обърка реда на абзаците — превеждам тази част наново…');
      const h = Math.ceil(blocks.length / 2);
      await translateList(p, blocks.slice(0, h));
      return translateList(p, blocks.slice(h));
    }
    const missing = [];
    for (const b of blocks) {
      if (res.has(b.id)) { b.tr = Punct.fix(res.get(b.id)); b.st = 'done'; if (lastUsed) b.mdl = lastUsed; delete b.note; } else missing.push(b);
    }
    // записваме веднага, за да се вижда напредъкът и да не се губи при спиране
    if (missing.length < blocks.length) { await DB.putProject(p); emit(p, `Превеждам: ${(p.docs[blocks[0].d] || {}).title || ''}`); }
    if (!missing.length) return;
    if (missing.length === blocks.length) {
      if (blocks.length === 1) return single(p, blocks[0]);
      const h = Math.ceil(blocks.length / 2);
      await translateList(p, blocks.slice(0, h));
      return translateList(p, blocks.slice(h));
    }
    return translateList(p, missing);
  }

  function progress(p) {
    const total = p.blocks.length;
    const done = p.blocks.filter((b) => b.st !== 'new').length;
    return { total, done, pct: total ? Math.round((done / total) * 100) : 0, flagged: p.blocks.filter((b) => b.st === 'flag').length };
  }

  // Преди превод: питаме няколко модела наведнъж и взимаме най-бързо отговорилия.
  let probedAt = 0, probedKey = '';
  async function chooseModel(p) {
    const s = Settings.get();
    // нов ключ -> пробваме моделите наново, без да чакаме 20 минути
    if (s.key !== probedKey) { probedAt = 0; modelList = null; probedKey = s.key; }
    if (Date.now() - probedAt < 20 * 60 * 1000) return;
    let list;
    try { list = await Gemini.listModels(s.key); setGood(list); } catch { return; }
    const d = Gemini.pickDefaults(list);
    const has = (m) => m && list.some((x) => x.id === m);
    // желаният модел: ръчно избраният в Настройки или най-добрият безплатен (сега Helium).
    // Ако миналия път сайтът е минал на резервен (напр. 3.6 Flash), тук пробваме първо желания отново.
    const want = s.modelManual && has(s.preferredModel) ? s.preferredModel : d.model;
    best = has(sameAs(want)) ? sameAs(want) : has(want) ? want : (s.model || '');
    probedAt = Date.now();
    // Без проби: Google брои и тях в ~20-те заявки на ден. Ако моделът е зает, call() сам минава на следващия добър.
    const main = [best, ...good].find((m) => m && !Gemini.isExhausted(m)) || best;
    if (main && main !== s.model) Settings.set({ model: main, fallbackModel: [...good].find((m) => m !== main) || s.fallbackModel });
  }

  // Gemini понякога е претоварен за минути -> чакаме и опитваме пак, вместо да спираме.
  // Всеки отказ се брои в дневния лимит (~20 на модел), затова опитите са малко, а изчакването — дълго:
  // 5 опита за около час, по 1 заявка на модел (преди: до 9 заявки на минута и лимитът свърши за 30 мин — 15.12.2026).
  const WAITS = [3, 10, 20, 30];
  async function patient(p, ctl, fn) {
    for (let i = 0; ; i++) {
      try { return await fn(); }
      catch (e) {
        if (!(e instanceof Gemini.OverloadedError) || i >= WAITS.length || ctl.stop) throw e;
        const at = new Date(Date.now() + WAITS[i] * 60000).toLocaleTimeString('bg', { hour: '2-digit', minute: '2-digit' });
        emit(p, `${isSlow(e) ? 'Google не отговори навреме' : 'Google е претоварен в момента'} — опитвам пак сам в ${at} (опит ${i + 2} от ${WAITS.length + 1}). Преведеното е запазено.`);
        const until = Date.now() + WAITS[i] * 60000;
        while (Date.now() < until && !ctl.stop) await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  async function run(id) {
    if (running.has(id)) return;
    const ctl = { stop: false, p: null };
    running.set(id, ctl);
    let p = await DB.getProject(id);
    ctl.p = p;
    // телефонът да не заспива по време на превод (иначе браузърът спира работата)
    let lock = null;
    try { if (navigator.wakeLock) lock = await navigator.wakeLock.request('screen'); } catch {}
    const relock = async () => { if (document.visibilityState === 'visible' && running.has(id) && navigator.wakeLock) { try { lock = await navigator.wakeLock.request('screen'); } catch {} } };
    document.addEventListener('visibilitychange', relock);
    allowLite = p.allowLite !== false && p.allowLite !== undefined;
    delete p.allowLite; // „Продължи с по-слаб модел“ важи само за това пускане; следващия път пак питаме
    lastUsed = ''; // иначе в началото се показва моделът от предишното пускане
    try {
      p.blocks.forEach((b, k) => { if (Book.isJunk(b.plain, p.blocks[k + 1] && p.blocks[k + 1].d === b.d ? p.blocks[k + 1].plain : undefined)) { b.tr = ''; b.st = 'done'; } }); // рекламни надписи: не се превеждат
      keepPlaylist(p); // плейлистът остава на английски
      fixLatinNames(p, p.blocks); // поправя и вече преведеното
      fixHeadings(p, p.blocks);
      p.blocks.forEach((b) => { if (b.tr && b.mdl !== 'оригинал') b.tr = Punct.polish(b.tr); }); // със/във и познати грешни думи и във вече преведеното
      p.status = 'running'; p.error = null; delete p.resumeAt;
      p._run = { phase: 'start', t0: Date.now() };
      await DB.putProject(p); emit(p);
      Gemini.note(`пускам „${(p.meta && p.meta.title) || ''}“ (${progress(p).pct}%)${allowLite ? ', разрешен по-слаб модел' : ''}`);
      // нова книга от автор, който вече има поредица в речника -> питаме преди анализа (иначе моделът можеше
      // да кръсти поредицата другояче и сайтът тихо правеше нова празна поредица)
      if (!p.analysis && !p.series && !p.seriesAsked) {
        await Series.pull();
        const cands = Series.byAuthor(p.meta && p.meta.author);
        if (cands.length) {
          p.status = 'series'; p.seriesCands = cands.map((s) => s.key);
          Gemini.note(`„${(p.meta && p.meta.title) || ''}“: питам от коя поредица е`);
          return;
        }
      }
      await chooseModel(p);
      if (!p.analysis || (!p.analysis.ok && !(p.analysis.characters || []).length)) {
        p._run = { phase: 'analysis', t0: Date.now() };
        emit(p, 'Анализирам книгата: герои, родове, имена, термини… (при голяма книга отнема няколко минути)');
        await patient(p, ctl, () => analyze(p));
        emit(p);
      } else if (p.series) {
        await Series.pull(); // последните промени от приятелката
        Series.applyTo(p);
      }
      // спираме, за да избереш как да се пишат имената
      if (!p.namesReviewed && (p.analysis.characters || []).some((c) => !c.fromSeries)) {
        p.status = 'review';
        return;
      }
      const cw = Settings.get().chunkWords; const chunks = makeChunks(p, !cw || cw === 3000 ? 5000 : cw); // 3000 беше старата стойност
      const t0 = Date.now();
      for (let i = 0; i < chunks.length; i++) {
        const ch = chunks[i];
        if (ctl.stop) break;
        p._run = { phase: 'translate', i: i + 1, n: chunks.length, t0, tc: Date.now(), avg: i ? (Date.now() - t0) / i : 0, model: lastUsed || Settings.get().model };
        emit(p, `Превеждам: ${(p.docs[ch[0].d] || {}).title || ''}`);
        const fresh = new Set(ch.filter((b) => b.st === 'new').map((b) => b.id));
        await patient(p, ctl, () => translateList(p, ch.filter((b) => b.st === 'new')));
        fixLatinNames(p, ch);
        fixHeadings(p, ch);
        flagVerse(ch, fresh); // стиховете винаги излизат за преглед
        p._run.model = lastUsed || p._run.model;
        await DB.putProject(p);
        emit(p);
      }
      Series.collectFrom(p); // новите имена, открити по време на превода
      const pr = progress(p);
      if (p.status === 'review') return;
      p.status = ctl.stop ? 'paused' : (pr.done === pr.total ? 'done' : 'paused');
    } catch (e) {
      console.error(e);
      Gemini.note(`спрях „${(p.meta && p.meta.title) || ''}“: ${e instanceof NeedLiteError ? 'лимитът на добрите модели свърши, питам те' : e.message || e}`);
      p.decideModels = e.models || null; // за всеки добър модел: претоварен или свършил лимита
      if (e instanceof NeedLiteError) { p.status = 'decide'; p.decideWhy = 'quota'; p.decideBest = best; p.resumeAt = nextReset(); }
      else if (e instanceof Gemini.OverloadedError && !allowLite && best) { p.status = 'decide'; p.decideWhy = 'busy'; p.decideBest = best; p.resumeAt = Date.now() + 30 * 60000; }
      else if (e instanceof Gemini.OverloadedError) { p.status = 'paused'; p.error = 'Gemini е претоварен вече дълго време. Прогресът е запазен — натисни „Продължи“ малко по-късно.'; }
      else if (e instanceof Gemini.QuotaError && e.daily) { p.status = 'waiting'; p.resumeAt = nextReset(); p.error = 'Безплатният дневен лимит на всички модели е изчерпан. Прогресът е запазен.'; }
      else { p.status = 'paused'; p.error = e.message || String(e); }
    } finally {
      allowLite = true;
      delete p._run;
      // автоматична проверка на преведеното (без заявки към Gemini)
      try { if (typeof Checker !== 'undefined' && p.blocks.some((b) => b.tr)) { await Spell.load(); Checker.run(p); } } catch (e) { console.warn('Проверка:', e); }
      running.delete(id);
      document.removeEventListener('visibilitychange', relock);
      if (lock) lock.release().catch(() => {});
      await DB.putProject(p);
      emit(p);
    }
  }

  async function retranslateOne(p, b, extra) {
    const res = await attempt(p, [b], extra);
    if (!res.has(b.id)) throw new Error('Gemini не върна превод.');
    b.tr = Punct.fix(res.get(b.id)); b.st = 'done'; if (lastUsed) b.mdl = lastUsed; delete b.note;
    await DB.putProject(p);
    return b.tr;
  }

  async function lookup(phrase, sentence, meta) {
    const isBg = /[Ѐ-ӿ]/.test(phrase);
    const r = await call({ prompt: Prompts.buildLookup(phrase, sentence, meta, isBg), temperature: 0.3, maxTokens: 2048, tag: 'речник' });
    if (r.blocked) throw new Error('Gemini отказа да обясни този израз.');
    return r.text;
  }

  return {
    sameAs, run, retranslateOne, lookup, progress, importOfficial, nextReset, keepPlaylist,
    // добрите модели (запомнени от последното пускане), за лентата с лимита
    goodModels: () => { if (good.size) return [...good]; try { return (JSON.parse(localStorage.getItem("bt-goodmodels")) || []).filter((m) => !tooOld(m)); } catch { return []; } },
    // докато книгата се превежда, всички части на приложението работят с един и същ обект
    load: async (id) => (running.get(id) && running.get(id).p) || DB.getProject(id),
    stop: (id) => { const c = running.get(id); if (c) c.stop = true; },
    isRunning: (id) => running.has(id),
    anyRunning: () => running.size > 0,
    on: (f) => listeners.add(f),
  };
})();

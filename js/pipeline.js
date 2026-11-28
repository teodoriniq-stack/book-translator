// Процесът на превод: анализ на книгата -> превод на парчета -> запис.
const Pipeline = (() => {
  const running = new Map();
  const listeners = new Set();
  const emit = (p, msg) => listeners.forEach((f) => f(p, msg));

  // Извикване с автоматично минаване към резервния модел при изчерпан дневен лимит.
  async function call(opts, forceModel) {
    const s = Settings.get();
    if (!s.key) throw new Error('Липсва Gemini ключ (Настройки).');
    const models = forceModel ? [forceModel] : [s.model, s.fallbackModel].filter((m, i, a) => m && a.indexOf(m) === i);
    let last;
    for (let m of models) {
      for (let attempt = 0; attempt < 3; attempt++) {
        if (Gemini.isExhausted(m)) { last = new Gemini.QuotaError('Дневният лимит е изчерпан.', true); break; }
        try { return await Gemini.generate({ ...opts, key: s.key, model: m, delay: s.delay }); }
        catch (e) {
          if (e instanceof Gemini.ModelGoneError) {
            const n = await replaceModel(m, e.suggested);
            if (n && n !== m) { m = n; continue; }
          }
          if (e instanceof Gemini.QuotaError && e.daily) { last = e; break; }
          throw e;
        }
      }
    }
    throw last || new Error('Няма избран модел.');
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
    try {
      const r = await call({ system: Prompts.analysisSystem, prompt: Prompts.buildAnalysis(p.meta, text), json: true, temperature: 0.2, maxTokens: 32768 });
      if (!r.blocked) a = Gemini.parseJSON(r.text);
    } catch (e) {
      if (e instanceof Gemini.QuotaError) throw e;
      console.warn('Анализът не успя', e);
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
      emit(p, 'Търся в интернет как авторът произнася имената…');
      try {
        const r = await call({ prompt: Prompts.buildPronunciation(p.meta, names), search: true, temperature: 0.2, maxTokens: 8192 });
        const arr = Gemini.parseJSON(r.text);
        for (const it of Array.isArray(arr) ? arr : []) {
          const c = a.characters.find((x) => x.name.toLowerCase() === String(it.source || '').toLowerCase());
          if (c && it.bg) { if (it.found) c.bg = it.bg; c.pron = it.pronunciation; c.pronFound = !!it.found; }
        }
        await DB.putProject(p);
      } catch (e) { if (e instanceof Gemini.QuotaError && e.daily) throw e; console.warn('Търсенето на произношение не успя', e); }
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
    const r = await call({ system: Prompts.analysisSystem, prompt: Prompts.buildOfficial(s.name, cut(bg.text, en ? 330000 : 500000), en ? cut(en.text, 250000) : ''), json: true, temperature: 0.1, maxTokens: 65536 });
    if (r.blocked) throw new Error('Gemini отказа да обработи книгата. Опитай с резервния модел или с TXT.');
    const data = Gemini.parseJSON(r.text);
    const entries = (data.entries || []).filter((e) => e && e.name && e.bg).map((e) => ({ ...e, kind: e.kind === 'c' ? 'c' : 't', src: 'official' }));
    Series.upsert(seriesKey, entries);
    Series.addBook(seriesKey, bg.title || bgFile.name, null);
    return entries.length;
  }

  // ---------- 2. Превод ----------
  function makeChunks(p, words) {
    const chunks = [];
    let cur = [], wc = 0, curDoc = null;
    for (const b of p.blocks) {
      if (b.st === 'done' || b.st === 'flag' || b.st === 'edited') continue;
      const w = b.plain.split(/\s+/).length;
      const newDoc = curDoc !== null && b.d !== curDoc;
      if (cur.length && (wc + w > words || cur.length >= 150 || (newDoc && wc > words * 0.4))) { chunks.push(cur); cur = []; wc = 0; }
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
      json: true, schema: Prompts.schema, temperature: 0.5, maxTokens: Math.min(65536, Math.max(8192, words * 6)),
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
        if (res.has(b.id)) { b.tr = Punct.fix(res.get(b.id)); b.st = 'done'; return; }
      } catch (e) { if (!(e instanceof Gemini.BlockedError || e instanceof Gemini.TooLongError || e instanceof SyntaxError || e instanceof Gemini.QuotaError)) throw e; }
    }
    try {
      b.tr = Punct.fix(await googleFallback(b.plain));
      b.st = 'flag'; b.note = 'Gemini отказа този абзац — преведен е с Google Translate. Прегледай го.';
    } catch {
      b.tr = b.src; b.st = 'flag'; b.note = 'Не успях да преведа този абзац автоматично — остава на английски.';
    }
  }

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
    const missing = [];
    for (const b of blocks) {
      if (res.has(b.id)) { b.tr = Punct.fix(res.get(b.id)); b.st = 'done'; delete b.note; } else missing.push(b);
    }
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
    try {
      p.status = 'running'; p.error = null;
      await DB.putProject(p); emit(p);
      if (!p.analysis) {
        emit(p, 'Анализирам книгата: герои, родове, имена, термини…');
        await analyze(p);
        emit(p);
      } else if (p.series) {
        await Series.pull(); // последните промени от приятелката
        Series.applyTo(p);
      }
      const chunks = makeChunks(p, Settings.get().chunkWords || 3000);
      for (const ch of chunks) {
        if (ctl.stop) break;
        emit(p, `Превеждам: ${(p.docs[ch[0].d] || {}).title || ''}`);
        await translateList(p, ch);
        await DB.putProject(p);
        emit(p);
      }
      Series.collectFrom(p); // новите имена, открити по време на превода
      const pr = progress(p);
      p.status = ctl.stop ? 'paused' : (pr.done === pr.total ? 'done' : 'paused');
    } catch (e) {
      console.error(e);
      if (e instanceof Gemini.QuotaError && e.daily) { p.status = 'paused'; p.error = 'Безплатният дневен лимит на Gemini е изчерпан. Прогресът е запазен — натисни „Продължи“ утре (или избери друг модел в Настройки).'; }
      else { p.status = 'paused'; p.error = e.message || String(e); }
    } finally {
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
    b.tr = Punct.fix(res.get(b.id)); b.st = 'done'; delete b.note;
    await DB.putProject(p);
    return b.tr;
  }

  async function lookup(phrase, sentence, meta) {
    const isBg = /[Ѐ-ӿ]/.test(phrase);
    const r = await call({ prompt: Prompts.buildLookup(phrase, sentence, meta, isBg), temperature: 0.3, maxTokens: 2048 });
    if (r.blocked) throw new Error('Gemini отказа да обясни този израз.');
    return r.text;
  }

  return {
    run, retranslateOne, lookup, progress, importOfficial,
    // докато книгата се превежда, всички части на приложението работят с един и същ обект
    load: async (id) => (running.get(id) && running.get(id).p) || DB.getProject(id),
    stop: (id) => { const c = running.get(id); if (c) c.stop = true; },
    isRunning: (id) => running.has(id),
    anyRunning: () => running.size > 0,
    on: (f) => listeners.add(f),
  };
})();

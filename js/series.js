// Речник на поредица: герои, същества, места, термини и предпочитания,
// общи за всички книги от поредицата. Пази се локално и (ако е настроено)
// се синхронизира онлайн, общо за всички, които знаят кода на библиотеката.
//
// Данни на поредица: { name, author, books:[{title,n,u}], entries:[{kind:'c'|'t', name, aliases, bg, gender, role, note, pron, src, u, del}], prefs:[{avoid,prefer,u,del}] }
// src: 'official' (от официален превод) > 'user' (поправено от нас) > 'auto' (от анализа)
const Series = (() => {
  const LKEY = 'bt-series';
  const RANK = { official: 3, user: 2, auto: 1 };
  const norm = (s) => (s || '').toLowerCase().replace(/^(the|a)\s+/, '').replace(/[^\p{L}\d]+/gu, ' ').trim();
  const load = () => { try { return JSON.parse(localStorage.getItem(LKEY)) || {}; } catch { return {}; } };
  const save = (all) => localStorage.setItem(LKEY, JSON.stringify(all));
  const listeners = new Set();
  const changed = () => listeners.forEach((f) => f());

  // ---------- облак (Supabase) ----------
  function cloudCfg() {
    const s = Settings.get();
    const c = window.BT_CONFIG || {};
    const url = (s.cloudUrl || c.supabaseUrl || '').replace(/\/$/, '');
    const key = s.cloudKey || c.supabaseKey || '';
    const space = s.space || c.defaultSpace; // без личен код — общата библиотека на сайта
    return url && key && space ? { url, key, space } : null;
  }
  async function spaceId(space) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('book-translator:' + space.trim().toLowerCase()));
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  async function rpc(fn, args) {
    const c = cloudCfg();
    const headers = { 'Content-Type': 'application/json', apikey: c.key };
    if (!c.key.startsWith('sb_')) headers.Authorization = 'Bearer ' + c.key;
    const r = await fetch(`${c.url}/rest/v1/rpc/${fn}`, { method: 'POST', headers, body: JSON.stringify({ p_space: await spaceId(c.space), ...args }) });
    const txt = await r.text();
    if (!r.ok) throw new Error('Онлайн базата: ' + (txt.slice(0, 200) || r.status));
    return txt ? JSON.parse(txt) : null;
  }

  // ---------- сливане ----------
  const eKey = (e) => e.kind + ':' + norm(e.name);
  function better(a, b) { // кой запис да остане
    const ra = RANK[a.src] || 1, rb = RANK[b.src] || 1;
    if (a.del || b.del) return (a.u || 0) >= (b.u || 0) ? a : b;
    if (ra !== rb) return ra > rb ? a : b;
    return (a.u || 0) >= (b.u || 0) ? a : b;
  }
  function mergeArr(a = [], b = [], key, pick) {
    const m = new Map();
    for (const x of [...a, ...b]) { const k = key(x); m.set(k, m.has(k) ? pick(m.get(k), x) : x); }
    return [...m.values()];
  }
  const newer = (a, b) => ((a.u || 0) >= (b.u || 0) ? a : b);
  function merge(a, b) {
    if (!a) return b; if (!b) return a;
    return {
      name: a.name || b.name, author: a.author || b.author,
      books: mergeArr(a.books, b.books, (x) => norm(x.title), newer),
      entries: mergeArr(a.entries, b.entries, eKey, better),
      prefs: mergeArr(a.prefs, b.prefs, (x) => x.avoid, newer),
      ...((a.styleU || 0) >= (b.styleU || 0) ? { style: a.style, examples: a.examples, styleU: a.styleU } : { style: b.style, examples: b.examples, styleU: b.styleU }),
    };
  }

  let syncState = { ok: null, msg: '' };
  async function pull() {
    if (!cloudCfg()) return false;
    try {
      const rows = await rpc('bt_list', {});
      const all = load();
      for (const r of rows || []) all[r.key] = merge(all[r.key], r.data);
      save(all);
      syncState = { ok: true, msg: 'Синхронизирано ' + new Date().toLocaleTimeString('bg') };
      changed();
      return true;
    } catch (e) { syncState = { ok: false, msg: e.message }; changed(); return false; }
  }
  const pushTimers = {};
  function push(key) {
    if (!cloudCfg()) return;
    clearTimeout(pushTimers[key]);
    pushTimers[key] = setTimeout(async () => {
      try {
        const remote = await rpc('bt_get', { p_key: key });
        const all = load();
        all[key] = merge(all[key], remote && remote.data ? remote.data : remote);
        save(all);
        await rpc('bt_put', { p_key: key, p_data: all[key] });
        syncState = { ok: true, msg: 'Синхронизирано ' + new Date().toLocaleTimeString('bg') };
      } catch (e) { syncState = { ok: false, msg: e.message }; }
      changed();
    }, 800);
  }

  // ---------- API ----------
  function ensure(name, author) {
    const key = norm(name);
    if (!key) return null;
    const all = load();
    if (!all[key]) { all[key] = { name: name.trim(), author: author || '', books: [], entries: [], prefs: [] }; save(all); push(key); changed(); }
    return key;
  }
  function update(key, fn) {
    const all = load();
    if (!all[key]) return;
    fn(all[key]);
    save(all); push(key); changed();
  }
  // добавя/обновява записи; force=true презаписва дори по-високо класирани (ръчна поправка)
  function upsert(key, entries, force) {
    update(key, (s) => {
      const now = Date.now();
      for (const e of entries) {
        if (!e || !e.name) continue;
        const x = { ...e, u: now };
        const i = s.entries.findIndex((y) => eKey(y) === eKey(x));
        if (i < 0) s.entries.push(x);
        else if (force || s.entries[i].del) s.entries[i] = { ...s.entries[i], ...x, del: false };
        else if ((RANK[x.src] || 1) > (RANK[s.entries[i].src] || 1)) s.entries[i] = { ...s.entries[i], ...x };
        else if (!s.entries[i].bg && x.bg) s.entries[i] = { ...s.entries[i], bg: x.bg, gender: s.entries[i].gender || x.gender };
      }
    });
  }
  function remove(key, kind, name) {
    update(key, (s) => { const e = s.entries.find((y) => eKey(y) === kind + ':' + norm(name)); if (e) { e.del = true; e.u = Date.now(); } });
  }
  function addBook(key, title, n) {
    update(key, (s) => {
      const b = s.books.find((x) => norm(x.title) === norm(title));
      if (!b) s.books.push({ title, n: n || null, u: Date.now() });
      else if (b.del) { delete b.del; b.u = Date.now(); }
    });
  }
  // маха книга от списъка на поредицата (del + ново време, за да не я върне синхронизирането от друго устройство)
  function removeBook(key, title) {
    update(key, (s) => { const b = s.books.find((x) => norm(x.title) === norm(title)); if (b) { b.del = true; b.u = Date.now(); } });
  }
  function addPref(key, avoid, prefer) {
    update(key, (s) => { s.prefs = s.prefs.filter((p) => p.avoid !== avoid); s.prefs.push({ avoid, prefer, u: Date.now() }); });
  }
  // Стил на официалния превод: описание + примерни откъси. Примерите се трупат от няколко книги (до 12, най-новите първи).
  function setStyle(key, style, examples) {
    update(key, (s) => {
      if (style) s.style = style;
      if (examples && examples.length) {
        const seen = new Set();
        s.examples = [...examples, ...(s.examples || [])].filter((x) => { const k = x.bg.slice(0, 60); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 12);
      }
      s.styleU = Date.now();
    });
  }
  function removePref(key, avoid) {
    update(key, (s) => { const p = s.prefs.find((x) => x.avoid === avoid); if (p) { p.del = true; p.u = Date.now(); } });
  }
  function removeSeries(key) {
    const all = load(); delete all[key]; save(all); changed();
    if (cloudCfg()) rpc('bt_delete', { p_key: key }).catch(() => {});
  }

  // Заглавието на книгата, както е решено в речника на поредицата („Powerful“ -> „Силна“): само официално или поправено
  // от нас. Иначе анализът сам измисляше друго („Могъща“, „Боязливи“).
  const shortTitle = (t) => (t || '').split(/[:(]/)[0].trim();
  function titleOf(key, title) {
    const s = load()[key], t = norm(shortTitle(title));
    if (!s || !t) return '';
    const e = (s.entries || []).find((x) => !x.del && x.kind === 't' && x.bg && (RANK[x.src] || 1) > 1 && norm(x.name) === t);
    return e ? e.bg : '';
  }
  // Заглавие, сменено на ръка в сайта, се помни в поредицата (официалното не се презаписва).
  function setTitle(key, title, bg) {
    const t = shortTitle(title), b = shortTitle(bg);
    if (!key || !t || !b || !/[а-я]/i.test(b)) return;
    const e = ((load()[key] || {}).entries || []).find((x) => eKey(x) === 't:' + norm(t));
    if (e && !e.del && e.src === 'official') return;
    upsert(key, [{ kind: 't', name: t, bg: b, src: 'user', note: 'САМО като заглавие на книга от поредицата; като обикновена дума се превежда според смисъла' }], true);
  }

  // Прилага речника на поредицата върху анализа на книга.
  function applyTo(p) {
    const s = p.series && load()[p.series];
    if (!s || !p.analysis) return;
    const a = p.analysis;
    a.characters = a.characters || []; a.terms = a.terms || [];
    const tb = !a.titleUser && titleOf(p.series, p.meta && p.meta.title); // смененото на ръка в книгата е с предимство
    if (tb) a.title_bg = tb;
    const live = s.entries.filter((e) => !e.del);
    // имена, които в поредицата са отделни записи (напр. прякорът „The Blood Knight“ освен „Kalel Lornhelm“)
    const own = new Set(live.filter((x) => x.kind === 'c').map((x) => norm(x.name)));
    // Свързване на записите с героите на книгата на три стъпки, за да не презапише прякор името на героя
    // („Kalel Lornhelm“ с прякор „The Blood Knight“ ставаше „Кървавия рицар“):
    // 1) същото име; 2) името на героя е друго име на записа; 3) прякор на героя е име на записа.
    // Герой, който има свой запис в поредицата или вече е свързан, не се взима от друг запис.
    // ръчно поправените (и официалните) записи се свързват първи
    const ents = live.filter((x) => x.kind === 'c').sort((a, b) => (RANK[b.src] || 1) - (RANK[a.src] || 1));
    const names = ents.map((e) => [e.name, ...(e.aliases || [])].map(norm));
    const match = new Array(ents.length).fill(null);
    const taken = new Set();
    const free = (x) => !taken.has(x) && !own.has(norm(x.name));
    const first = (n) => norm(n).split(' ')[0];
    const oneWord = (n) => norm(n).split(' ').length === 1;
    // „Gavin“ от „Gavin Draper“ → „Гавин“ от „Гавин Дрейпър“ (само ако думите си съответстват една към една)
    const partBg = (e, name) => {
      const en = norm(e.name).split(' '), bgw = String(e.bg || '').trim().split(/\s+/), want = norm(name).split(' ');
      if (!e.bg || en.length !== bgw.length || en.length < 2) return '';
      const idx = want.map((w) => en.indexOf(w));
      return idx.every((k) => k >= 0) ? idx.map((k) => bgw[k]).join(' ') : '';
    };
    const tests = [
      (x, i) => !taken.has(x) && norm(x.name) === norm(ents[i].name),
      (x, i) => free(x) && names[i].includes(norm(x.name)),
      // 3) прякор на героя е ИМЕТО на записа
      (x, i) => free(x) && (x.aliases || []).some((al) => norm(al) === norm(ents[i].name)),
      // 4) общ прякор само ако и първото име е същото: „Everleigh Davenport Harper“ ↔ „Everleigh Harper“ по „24690“,
      //    но не ↔ „Vicolette“, на която моделът по грешка беше дал прякора „24690“ (ставаше „Виколет“)
      (x, i) => free(x) && first(x.name) === first(ents[i].name) && (x.aliases || []).some((al) => names[i].includes(norm(al))),
      // 5) само първото име („Everleigh“ ↔ „Everleigh Harper“): ако едното е от една дума, в двата списъка има само по един
      //    с това първо име и родът не си противоречи. Без числа („Scout 14“ ≠ „Scout 7“).
      (x, i) => {
        const f = first(x.name), e = ents[i];
        if (!free(x) || !f || /\d/.test(x.name + e.name) || f !== first(e.name)) return false;
        if (!oneWord(x.name) && !oneWord(e.name)) return false;
        if (ents.filter((y) => first(y.name) === f).length !== 1 || a.characters.filter((y) => first(y.name) === f).length !== 1) return false;
        const g = (v) => (v === 'male' || v === 'female' ? v : '');
        return !g(x.gender) || !g(e.gender) || g(x.gender) === g(e.gender);
      },
    ];
    for (const t of tests) {
      ents.forEach((e, i) => {
        if (match[i]) return;
        const c = a.characters.find((x) => t(x, i));
        if (c) { match[i] = c; taken.add(c); }
      });
    }
    ents.forEach((e, i) => {
      let c = match[i];
      if (!c) { c = { name: e.name, aliases: e.aliases || [] }; a.characters.push(c); }
      // прякорите от поредицата + новите от тази книга (за превода и за проверката на имената)
      const al = [...(c.aliases || []), ...(e.aliases || [])].filter((x, k, arr) => x && arr.findIndex((y) => norm(y) === norm(x)) === k && norm(x) !== norm(c.name));
      // героят в книгата е с друго име от записа (прякор „Ram“ на „Quinton Rambor“, само „Gavin“ на „Gavin Draper“):
      // не му даваме пълното българско име, а неговото собствено (иначе „Ram“ ставаше „Куинтън Рамбор“, 27011)
      const same = norm(c.name) === norm(e.name);
      const part = same ? '' : partBg(e, c.name);
      let bg = same ? (e.bg || c.bg) : (part || c.bg || e.bg);
      // прякор с изписване от анализа, различно от записа -> питаме те (във „Как да се пишат имената?“), не решаваме сами
      const ask = !same && !part && c.bg && e.bg && c.bg !== e.bg && !c.userSet;
      if (!same) { c.sameAs = e.name; c.sameAsBg = e.bg || ''; } else { delete c.sameAs; delete c.sameAsBg; }
      Object.assign(c, { aliases: al, seriesName: e.name, bg, gender: e.gender || c.gender, role: c.role || e.role || '' });
      if (ask) delete c.fromSeries; else c.fromSeries = e.src || 'auto';
      if (e.pron) { c.pron = e.pron; c.pronFound = true; }
      delete c.auto;
    });
    for (const e of live.filter((x) => x.kind === 't')) {
      let t = a.terms.find((x) => norm(x.en) === norm(e.name));
      if (!t) { t = { en: e.name }; a.terms.push(t); }
      Object.assign(t, { bg: e.bg || t.bg, note: t.note || e.note || '', fromSeries: e.src || 'auto' });
    }
    for (const d of s.entries.filter((x) => x.del)) {
      if (d.kind === 'c') a.characters = a.characters.filter((x) => norm(x.name) !== norm(d.name));
      else a.terms = a.terms.filter((x) => norm(x.en) !== norm(d.name));
    }
  }
  // Записва героите/термините от книгата в поредицата (без да презаписва по-сигурни записи).
  function collectFrom(p) {
    if (!p.series || !p.analysis) return;
    const a = p.analysis;
    upsert(p.series, [
      ...(a.characters || []).filter((c) => !c.fromSeries || c.userSet).map((c) => ({ kind: 'c', name: c.name, aliases: c.aliases || [], bg: c.bg, gender: c.gender, role: c.role, pron: c.pronFound ? c.pron : undefined, src: c.userSet ? 'user' : 'auto' })),
      ...(a.terms || []).filter((t) => !t.fromSeries || t.userSet).map((t) => ({ kind: 't', name: t.en, bg: t.bg, note: t.note, src: t.userSet ? 'user' : 'auto' })),
    ]);
    // нови прякори на вече познати герои -> добавят се към записа им (името и изписването не се пипат)
    const add = [];
    const s = load()[p.series];
    for (const c of (a.characters || []).filter((x) => x.fromSeries && !x.userSet)) {
      const e = s && s.entries.find((y) => !y.del && eKey(y) === 'c:' + norm(c.seriesName || c.name));
      if (!e) continue;
      const have = new Set([e.name, ...(e.aliases || [])].map(norm));
      // и името от тази книга, ако е друго („Gavin Wilder“ за „Gavin“)
      const fresh = [c.name, ...(c.aliases || [])].filter((x, k, arr) => x && !have.has(norm(x)) && arr.findIndex((y) => norm(y) === norm(x)) === k);
      if (fresh.length) add.push([eKey(e), fresh]);
    }
    if (add.length) update(p.series, (s2) => { for (const [k, fresh] of add) { const e = s2.entries.find((y) => eKey(y) === k); if (e) { e.aliases = [...(e.aliases || []), ...fresh]; e.u = Date.now(); } } });
  }
  // Поредиците на същия автор („A. A. Dark“ = „Dark, A. A.“)
  const authorKey = (s) => norm(s).split(' ').filter(Boolean).sort().join(' ');
  function byAuthor(author) {
    const k = authorKey(author);
    if (!k) return [];
    return Object.entries(load()).filter(([, s]) => s && authorKey(s.author) === k && (s.entries || []).some((e) => e.kind === 'c' && !e.del)).map(([key, s]) => ({ key, ...s }));
  }
  // Вече решените герои и термини — за анализа на нова книга от поредицата
  function known(key) {
    const s = load()[key];
    if (!s) return null;
    const live = (s.entries || []).filter((e) => !e.del);
    return {
      chars: live.filter((e) => e.kind === 'c').map((e) => ({ name: e.name, aliases: e.aliases || [] })),
      terms: live.filter((e) => e.kind === 't').map((e) => e.name),
    };
  }

  return {
    norm, load, list: () => Object.entries(load()).map(([key, s]) => ({ key, ...s })), books: (k) => (((load()[k] || {}).books) || []).filter((b) => !b.del), get: (k) => load()[k],
    ensure, update, upsert, remove, addBook, removeBook, addPref, removePref, setStyle, removeSeries, titleOf, setTitle, applyTo, collectFrom, byAuthor, known,
    prefs: (k) => ((load()[k] || {}).prefs || []).filter((x) => !x.del),
    pull, push, cloudOn: () => !!cloudCfg(), syncState: () => syncState, on: (f) => listeners.add(f), rpc,
  };
})();

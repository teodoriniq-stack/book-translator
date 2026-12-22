// Личен речник, общ за всички книги (пази се в браузъра, може да се изнася/внася).
const Glossary = (() => {
  const KEY = 'bt-glossary';
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || { terms: [], prefs: [] }; } catch { return { terms: [], prefs: [] }; } };
  const save = (g) => localStorage.setItem(KEY, JSON.stringify(g));
  return {
    all: () => load().terms,
    prefs: () => load().prefs,
    // предпочитание е дума или кратък израз; ако новото е много по-дълго от старото, значи е сменен цял текст
    sanePref: (avoid, prefer) => { const n = (s) => (s || '').trim().split(/\s+/).filter(Boolean).length; return n(avoid) > 0 && n(prefer) > 0 && n(prefer) <= Math.max(6, n(avoid) * 2 + 2); },
    // Термините на книгата + личния речник: написаното в „Моят речник“ е с предимство пред автоматичния превод на термина
    over(terms) {
      const mine = load().terms.filter((g) => g.en && g.bg);
      const key = (s) => (s || "").trim().toLowerCase();
      const own = new Set(mine.map((g) => key(g.en)));
      return [...(terms || []).filter((t) => !own.has(key(t.en))), ...mine];
    },
    addTerm(en, bg, note = '') {
      const g = load();
      const i = g.terms.findIndex((t) => t.en.toLowerCase() === en.toLowerCase());
      const e = { en, bg, note };
      if (i >= 0) g.terms[i] = e; else g.terms.push(e);
      save(g);
    },
    removeTerm(i) { const g = load(); g.terms.splice(i, 1); save(g); },
    addPref(avoid, prefer) {
      const g = load();
      g.prefs = g.prefs.filter((p) => p.avoid !== avoid);
      g.prefs.push({ avoid, prefer });
      save(g);
    },
    removePref(i) { const g = load(); g.prefs.splice(i, 1); save(g); },
    export: () => JSON.stringify(load(), null, 2),
    import(json) {
      const inc = JSON.parse(json);
      const g = load();
      for (const t of inc.terms || []) if (!g.terms.some((x) => x.en.toLowerCase() === t.en.toLowerCase())) g.terms.push(t);
      for (const p of inc.prefs || []) if (!g.prefs.some((x) => x.avoid === p.avoid)) g.prefs.push(p);
      save(g);
    },
  };
})();

// Редактор: оригинал и превод един до друг, поправки „замени навсякъде“, речник.
const Editor = (() => {
  let p = null, docIdx = 0, onlyFlag = false, query = '';
  const FM_CLASS = { i: 'i', em: 'i', cite: 'i', b: 'b', strong: 'b', u: 'u', a: 'a', sup: 'sup', sub: 'sub', small: 'small' };

  // маркери -> HTML за показване/редакция
  function toHtml(marked, fm, editable) {
    return marked.split(Book.MARK_RE).map((tok) => {
      let m;
      if ((m = tok.match(/^<t(\d+)>$/))) return `<span class="fm fm-${FM_CLASS[(fm || {})[m[1]]] || 'x'}" data-m="${m[1]}">`;
      if (/^<\/t\d+>$/.test(tok)) return '</span>';
      if ((m = tok.match(/^<x(\d+)\/>$/))) return `<span class="fx" data-x="${m[1]}"${editable ? ' contenteditable="false"' : ''}>↵</span>`;
      return esc(tok);
    }).join('');
  }
  // HTML от редактора -> маркери
  function fromHtml(el) {
    const rec = (node) => {
      let s = '';
      for (const c of node.childNodes) {
        if (c.nodeType === 3) s += c.nodeValue;
        else if (c.nodeType === 1) {
          if (c.dataset.m) s += `<t${c.dataset.m}>${rec(c)}</t${c.dataset.m}>`;
          else if (c.dataset.x) s += `<x${c.dataset.x}/>`;
          else if (c.tagName === 'BR') s += ' ';
          else s += ' ' + rec(c) + ' ';
        }
      }
      return s;
    };
    return rec(el).replace(/\s+/g, ' ').trim();
  }

  async function open(id) {
    p = await Pipeline.load(id);
    if (!p) { location.hash = 'library'; return; }
    // плейлистът: оригиналните песни, без ⚠ (и при книги, преведени преди това правило)
    if (Pipeline.keepPlaylist(p)) await DB.putProject(p);
    const firstFlag = p.blocks.find((b) => b.st === 'flag');
    docIdx = firstFlag ? firstFlag.d : 0;
    renderChapters();
    renderDoc();
  }

  function renderChapters() {
    const counts = p.docs.map(() => ({ n: 0, f: 0, done: 0 }));
    for (const b of p.blocks) { const c = counts[b.d]; c.n++; if (b.st === 'flag') c.f++; if (b.st !== 'new') c.done++; }
    $('#chapterList').innerHTML = `
      <div class="ch-head"><a href="#project/${p.id}">← Към книгата</a></div>
      <input type="search" id="edSearch" class="ed-search" placeholder="🔎 Търси в цялата книга" value="${esc(query)}" autocomplete="off">
      <label class="row-check small"><input type="checkbox" id="onlyFlag" ${onlyFlag ? 'checked' : ''}> само за преглед ⚠</label>
      ${p.docs.map((d, i) => counts[i].n ? `<a class="ch ${i === docIdx ? 'active' : ''} ${counts[i].done ? '' : 'pending'}" data-doc="${i}">
        <span>${esc(d.title || 'Раздел ' + (i + 1))}</span>${counts[i].f ? `<b class="warn">⚠${counts[i].f}</b>` : ''}</a>` : '').join('')}`;
    $('#chapterList').querySelectorAll('[data-doc]').forEach((a) => a.addEventListener('click', () => { docIdx = +a.dataset.doc; renderChapters(); renderDoc(); }));
    $('#onlyFlag').addEventListener('change', (e) => { onlyFlag = e.target.checked; renderDoc(); });
    let t = null;
    $('#edSearch').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { query = e.target.value.trim(); query.length >= 2 ? renderSearch() : renderDoc(); }, 250); });
  }

  // Търсене в цялата книга (оригинал и превод); клик -> отива на абзаца
  function renderSearch() {
    const q = query.toLowerCase();
    const snip = (text) => {
      const i = text.toLowerCase().indexOf(q);
      if (i < 0) return esc(text.slice(0, 160)) + (text.length > 160 ? '…' : '');
      const a = Math.max(0, i - 70), part = (a ? '…' : '') + text.slice(a, i + q.length + 90) + (i + q.length + 90 < text.length ? '…' : '');
      return esc(part).replace(new RegExp(esc(query).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), (m) => `<mark>${m}</mark>`);
    };
    const hits = p.blocks.filter((b) => (b.plain || '').toLowerCase().includes(q) || Book.stripMarks(b.tr || '').toLowerCase().includes(q));
    const shown = hits.slice(0, 300);
    $('#editorMain').innerHTML = `
      <div class="ed-head"><h2>🔎 „${esc(query)}“</h2><div class="actions"><button class="btn" id="srClose">✕ Затвори търсенето</button></div></div>
      <p class="muted small">${hits.length ? `Намерени: <b>${hits.length}</b> ${hits.length === 1 ? 'абзац' : 'абзаца'}${hits.length > shown.length ? ` (показани първите ${shown.length})` : ''}. Кликни, за да отидеш там.` : 'Нищо не е намерено.'}</p>
      <div class="search-hits">${shown.map((b) => {
        const tr = Book.stripMarks(b.tr || '');
        return `<a class="hit" data-id="${b.id}"><div class="small muted">${esc((p.docs[b.d] || {}).title || '')}</div>
          ${(b.plain || '').toLowerCase().includes(q) ? `<div class="small">${snip(b.plain)}</div>` : ''}
          ${tr ? `<div>${snip(tr)}</div>` : '<div class="muted small">още не е преведено</div>'}</a>`;
      }).join('')}</div>`;
    $('#srClose').addEventListener('click', () => { query = ''; $('#edSearch').value = ''; renderDoc(); });
    $('#editorMain').querySelectorAll('.hit').forEach((a) => a.addEventListener('click', () => {
      const b = p.blocks.find((x) => x.id === a.dataset.id);
      docIdx = b.d; onlyFlag = false;
      renderChapters(); renderDoc();
      const row = $(`.row[data-id="${CSS.escape(b.id)}"]`);
      if (row) { row.scrollIntoView({ block: 'center' }); row.classList.add('found'); setTimeout(() => row.classList.remove('found'), 2500); }
    }));
  }

  // Google Преводач в нов прозорец с английския текст на абзаца (без ключ и без лимит; Google приема до ~5000 знака)
  const gtLink = (text) => 'https://translate.google.com/?sl=en&tl=bg&op=translate&text=' + encodeURIComponent((text || '').slice(0, 5000));

  function renderDoc() {
    const blocks = p.blocks.filter((b) => b.d === docIdx && (!onlyFlag || b.st === 'flag'));
    const d = p.docs[docIdx] || {};
    $('#editorMain').innerHTML = `
      <div class="ed-head"><h2>${esc(d.title || '')}</h2>
        <div class="actions"><button class="btn" id="edDown">⬇ Изтегли</button></div></div>
      <p class="muted small">Кликни в превода, за да поправиш. Маркирай дума (в оригинала или превода), за да отвориш речника.</p>
      <div class="rows">${blocks.map((b) => `
        <div class="row ${b.st} ${b.h ? 'heading' : ''}" data-id="${b.id}">
          <div class="src">${toHtml(b.src, b.fm)}</div>
          <div class="trw">
            <div class="tr" contenteditable="${b.st === 'new' ? 'false' : 'true'}" spellcheck="true" lang="bg">${b.st === 'new' ? '<span class="muted">още не е преведено…</span>' : toHtml(b.tr, b.fm, true)}</div>
            ${b.st === 'new' ? '' : '<button class="btn small primary hidden" data-save title="Запази поправката (или Ctrl+Enter)">✓ Запази</button>'}
            ${b.note ? `<div class="note">⚠ ${esc(b.note)} <button class="link" data-ok="${b.id}">Наред е</button></div>` : ''}
          </div>
          <div class="tools"><button title="Преведи отново този абзац" data-re="${b.id}">↻</button>
            <a class="gt" href="${gtLink(b.plain)}" target="_blank" rel="noopener" title="Отвори абзаца в Google Преводач">G</a></div>
        </div>`).join('') || '<p class="muted">Няма абзаци за показване.</p>'}</div>`;
    const main = $('#editorMain');
    $('#edDown', main).addEventListener('click', () => App.download(p.id));
    main.querySelectorAll('.tr[contenteditable="true"]').forEach((el) => {
      const btn = el.parentNode.querySelector('[data-save]');
      el.addEventListener('focus', () => { el.dataset.before = fromHtml(el); if (btn) btn.classList.remove('hidden'); });
      el.addEventListener('blur', () => { if (btn) btn.classList.add('hidden'); onEdit(el); });
      el.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); el.blur(); } });
      if (btn) btn.addEventListener('mousedown', (e) => { e.preventDefault(); el.blur(); }); // запазва при натискане
    });
    main.querySelectorAll('[data-re]').forEach((b) => b.addEventListener('click', () => retranslate(b.dataset.re)));
    main.querySelectorAll('[data-ok]').forEach((b) => b.addEventListener('click', async () => {
      const blk = p.blocks.find((x) => x.id === b.dataset.ok); blk.st = 'done'; delete blk.note;
      blk.checkedOk = blk.tr; // проверката да не го отбелязва пак, докато текстът не се промени
      await DB.putProject(p); renderChapters(); renderDoc();
    }));
  }

  const W = '[\\p{L}\\d]';
  const wordRe = (w) => new RegExp(`(?<!${W})${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!${W})`, 'gu');
  const trimP = (s) => s.replace(/^[^\p{L}\d]+|[^\p{L}\d]+$/gu, '');

  // открива коя дума/израз е сменен (като в DeepL)
  function diff(a, b) {
    const A = a.split(' '), B = b.split(' ');
    let i = 0; while (i < A.length && i < B.length && A[i] === B[i]) i++;
    let j = 0; while (j < A.length - i && j < B.length - i && A[A.length - 1 - j] === B[B.length - 1 - j]) j++;
    return { old: trimP(A.slice(i, A.length - j).join(' ')), neu: trimP(B.slice(i, B.length - j).join(' ')), oldN: A.length - j - i };
  }

  async function onEdit(el) {
    const row = el.closest('.row');
    const b = p.blocks.find((x) => x.id === row.dataset.id);
    const after = Punct.fix(fromHtml(el));
    const before = el.dataset.before;
    if (!b || after === before) return;
    b.tr = after; b.st = 'done'; b.edited = true; delete b.note;
    await DB.putProject(p);
    UI.toast('✓ Запазено');
    row.classList.remove('flag'); row.classList.add('done');
    const nt = row.querySelector('.note'); if (nt) nt.remove();
    renderChapters();
    const d = diff(Book.stripMarks(before), Book.stripMarks(after));
    if (!d.old || !d.neu || d.oldN > 4 || d.old === d.neu || !Glossary.sanePref(d.old, d.neu)) return;
    const re = wordRe(d.old);
    const others = p.blocks.filter((x) => x !== b && x.tr && Book.stripMarks(x.tr).match(re));
    const count = others.reduce((s, x) => s + (Book.stripMarks(x.tr).match(re) || []).length, 0);
    const r = await UI.modal(`<h3>Да заменя ли навсякъде?</h3>
      <p>Смени „<b>${esc(d.old)}</b>“ с „<b>${esc(d.neu)}</b>“.${count ? ` В книгата има още <b>${count}</b> ${count === 1 ? 'място' : 'места'} с „${esc(d.old)}“.` : ''}</p>
      <label class="row-check"><input type="checkbox" name="remember" checked> Запомни: в бъдещите преводи ползвай „${esc(d.neu)}“ вместо „${esc(d.old)}“</label>
      <div class="modal-actions"><button class="btn" data-v="here">Само тук</button>${count ? '<button class="btn primary" data-v="all">Замени навсякъде</button>' : '<button class="btn primary" data-v="here">Добре</button>'}</div>`);
    if (r.inputs.remember) { p.prefs = (p.prefs || []).filter((x) => x.avoid !== d.old); p.prefs.push({ avoid: d.old, prefer: d.neu }); if (p.series) Series.addPref(p.series, d.old, d.neu); else Glossary.addPref(d.old, d.neu); }
    if (r.v === 'all') {
      for (const x of others) x.tr = x.tr.split(Book.MARK_RE).map((part, i) => (i % 2 ? part : part.replace(re, d.neu))).join('');
      UI.toast(`Заменено на ${count} места`);
      renderDoc();
    }
    await DB.putProject(p);
  }

  async function retranslate(id) {
    const b = p.blocks.find((x) => x.id === id);
    const r = await UI.modal(`<h3>Преведи абзаца отново</h3>
      <p class="muted small">${esc(b.plain.slice(0, 300))}${b.plain.length > 300 ? '…' : ''}</p>
      <label class="field">Указание (по избор) <input name="extra" placeholder="напр. по-разговорно; тя говори на него; „smirk“ = подсмихна се"></label>
      <div class="modal-actions"><button class="btn" data-v="no">Откажи</button><button class="btn primary" data-v="go">Преведи</button></div>`);
    if (r.v !== 'go') return;
    const row = $(`.row[data-id="${CSS.escape(id)}"]`);
    if (row) row.classList.add('busy');
    try { await Pipeline.retranslateOne(p, b, r.inputs.extra); renderChapters(); renderDoc(); UI.toast('Готово'); }
    catch (e) { UI.toast('Грешка: ' + e.message, 6000); if (row) row.classList.remove('busy'); }
  }

  // ---------- речник при маркиране ----------
  const LINKS_EN = [
    ['Cambridge', 'https://dictionary.cambridge.org/dictionary/english/'],
    ['Merriam-Webster', 'https://www.merriam-webster.com/dictionary/'],
    ['Идиоми (Free Dictionary)', 'https://idioms.thefreedictionary.com/'],
    ['Urban Dictionary (жаргон)', 'https://www.urbandictionary.com/define.php?term='],
    ['Wiktionary', 'https://en.wiktionary.org/wiki/'],
    ['Google Translate', 'https://translate.google.com/?sl=en&tl=bg&text='],
    ['DeepL', 'https://www.deepl.com/translator#en/bg/'],
  ];
  const LINKS_BG = [
    ['Речник (chitanka)', 'https://rechnik.chitanka.info/w/'],
    ['Словоред', 'https://slovored.com/search/all/'],
    ['Речник на БАН', 'https://ibl.bas.bg/rbe/lang/bg/'],
    ['Уикиречник', 'https://bg.wiktionary.org/wiki/'],
  ];

  function setupLookup() {
    const btn = $('#lookupBtn');
    let sel = null;
    document.addEventListener('mouseup', (e) => {
      if (e.target === btn) return;
      setTimeout(() => {
        const s = window.getSelection();
        const txt = s && s.toString().trim();
        const inEditor = s && s.anchorNode && $('#editorMain') && $('#editorMain').contains(s.anchorNode);
        if (!txt || !inEditor || txt.length > 80) { btn.classList.add('hidden'); return; }
        const rect = s.getRangeAt(0).getBoundingClientRect();
        const row = s.anchorNode.parentElement.closest('.row');
        sel = { txt, sentence: row ? Book.stripMarks(row.querySelector(/[Ѐ-ӿ]/.test(txt) ? '.tr' : '.src').textContent) : txt };
        btn.style.left = (rect.left + window.scrollX) + 'px';
        btn.style.top = (rect.bottom + window.scrollY + 6) + 'px';
        btn.classList.remove('hidden');
      }, 0);
    });
    btn.addEventListener('click', () => { btn.classList.add('hidden'); if (sel) lookup(sel.txt, sel.sentence); });
  }

  async function lookup(phrase, sentence) {
    const isBg = /[Ѐ-ӿ]/.test(phrase);
    const panel = $('#dictPanel');
    panel.classList.remove('hidden');
    const links = (isBg ? LINKS_BG : LINKS_EN).map(([n, u]) => `<a href="${u}${encodeURIComponent(phrase)}" target="_blank" rel="noopener">${n}</a>`).join('');
    panel.innerHTML = `
      <div class="dict-head"><b>${esc(phrase)}</b><button class="x" id="dictClose">✕</button></div>
      <div class="dict-ai" id="dictAi"><span class="muted">Питам Gemini…</span></div>
      <div class="dict-links">${links}</div>
      ${isBg ? '' : `<form id="dictAdd" class="dict-add"><div class="small muted">Добави в моя речник:</div>
        <input name="bg" placeholder="български превод" required><button class="btn small">Добави</button></form>`}`;
    $('#dictClose').addEventListener('click', () => panel.classList.add('hidden'));
    const add = $('#dictAdd');
    if (add) add.addEventListener('submit', (e) => { e.preventDefault(); Glossary.addTerm(phrase, new FormData(add).get('bg').trim()); UI.toast('Добавено в речника — ще се ползва при превода'); add.reset(); });
    try {
      const txt = await Pipeline.lookup(phrase, sentence, p ? p.meta : {});
      $('#dictAi').innerHTML = esc(txt).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/\n/g, '<br>');
    } catch (e) { $('#dictAi').innerHTML = `<span class="warn">${esc(e.message)}</span>`; }
  }

  document.addEventListener('DOMContentLoaded', setupLookup);
  return { open };
})();

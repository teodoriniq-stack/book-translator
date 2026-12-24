// Страница „Поредици“: общите речници, официални преводи, синхронизация.
const SeriesView = (() => {
  const SRC = { official: '📘 официален превод', user: '✏️ поправено', auto: '🤖 автоматично' };
  let current = null;

  function syncLine() {
    const st = Series.syncState();
    if (!Series.cloudOn()) return '<span class="muted small">Само на това устройство. Онлайн базата не е достъпна.</span>';
    return st.ok === false ? `<span class="warn small">✕ ${esc(st.msg)}</span>` : `<span class="ok small">☁ ${esc(st.msg || 'Онлайн')}</span>`;
  }

  async function render(key) {
    current = key;
    const v = $('#view-series');
    if (!key) {
      const list = Series.list().sort((a, b) => a.name.localeCompare(b.name));
      v.innerHTML = `
        <div class="proj-head"><div><h1>Поредици</h1><div>${syncLine()}</div></div>
          <div class="actions"><button class="btn" id="srSync">⟳ Синхронизирай</button><label class="btn">⬆ Внеси поредица<input type="file" id="srImport" accept=".json" hidden></label></div></div>
        <p class="muted">Всяка поредица пази героите (с пола им), съществата, местата и термините. Така всички книги от поредицата се превеждат с едни и същи имена. Поредица се създава автоматично, когато преведеш книга от нея, или ръчно тук.</p>
        <form id="srNew" class="inline-form"><input name="name" placeholder="Име на поредицата на английски, напр. A Court of Thorns and Roses" required><input name="author" placeholder="Автор"><button class="btn primary">Създай</button></form>
        <div class="projects">${list.map((s) => {
          const live = s.entries.filter((e) => !e.del);
          return `<a class="card" href="#series/${encodeURIComponent(s.key)}"><div class="card-title">${esc(s.name)}</div>
            <div class="card-sub">${esc(s.author || '')}</div>
            <div class="card-sub">${s.books.filter((b) => !b.del).length} ${s.books.filter((b) => !b.del).length === 1 ? 'книга' : 'книги'} · ${live.filter((e) => e.kind === 'c').length} героя · ${live.filter((e) => e.kind === 't').length} термина${live.some((e) => e.src === 'official') ? ' · 📘' : ''}</div></a>`;
        }).join('') || '<p class="muted">Все още няма поредици.</p>'}</div>`;
      $('#srNew', v).addEventListener('submit', (e) => { e.preventDefault(); const f = new FormData(e.target); const k = Series.ensure(f.get('name'), f.get('author')); location.hash = 'series/' + encodeURIComponent(k); });
      $('#srSync', v).addEventListener('click', async () => { await Series.pull(); render(null); });
      $('#srImport', v).addEventListener('change', async (e) => {
        try {
          const data = JSON.parse(await e.target.files[0].text());
          const k = Series.ensure(data.name, data.author);
          Series.upsert(k, data.entries || []);
          (data.books || []).forEach((b) => Series.addBook(k, b.title, b.n));
          (data.prefs || []).filter((p) => !p.del).forEach((p) => Series.addPref(k, p.avoid, p.prefer));
          UI.toast('Поредицата е внесена'); render(null);
        } catch { UI.toast('Файлът не е валидна поредица.'); }
      });
      return;
    }

    const s = Series.get(key);
    if (!s) { v.innerHTML = '<p>Няма такава поредица. <a href="#series">Назад</a></p>'; return; }
    const live = s.entries.filter((e) => !e.del).sort((a, b) => a.name.localeCompare(b.name));
    const chars = live.filter((e) => e.kind === 'c'), terms = live.filter((e) => e.kind === 't');
    const gOpts = (g) => ['female', 'male', 'unknown', 'group'].map((x) => `<option value="${x}" ${g === x ? 'selected' : ''}>${Prompts.GENDER[x]}</option>`).join('');
    const row = (e) => `<tr data-k="${e.kind}" data-n="${esc(e.name)}">
      <td>${esc(e.name)}${e.aliases && e.aliases.length ? `<div class="muted small">${esc(e.aliases.join(', '))}</div>` : ''}</td>
      <td><input data-f="bg" value="${esc(e.bg || '')}"></td>
      ${e.kind === 'c' ? `<td><select data-f="gender">${gOpts(e.gender)}</select></td>` : ''}
      <td><input data-f="${e.kind === 'c' ? 'role' : 'note'}" value="${esc((e.kind === 'c' ? e.role : e.note) || '')}"></td>
      <td class="small muted">${SRC[e.src] || ''}</td>
      <td><button class="x" data-del>✕</button></td></tr>`;
    v.innerHTML = `
      <div class="proj-head"><div><a href="#series" class="small">← Всички поредици</a><h1>${esc(s.name)}</h1>
        <div class="muted">${esc(s.author || '')}</div><div>${syncLine()}</div></div>
        <div class="actions"><button class="btn" id="srSync">⟳ Синхронизирай</button><button class="btn" id="srExport">⬇ Изнеси</button></div></div>

      <div class="grid2">
        <div class="panel">
          <h3>Книги</h3>
          <ul class="books">${s.books.filter((b) => !b.del).sort((a, b) => (a.n || 99) - (b.n || 99)).map((b) => `<li>${b.n ? b.n + '. ' : ''}${esc(b.title)} <button class="btn small" data-dbook="${esc(b.title)}" title="Махни книгата от поредицата">✕</button></li>`).join('') || '<li class="muted">още няма</li>'}</ul>
        </div>
        <div class="panel">
          <h3>📘 Добави официален български превод</h3>
          <p class="small">Имаш ли вече издадена на български книга от поредицата? Качи я и имената, съществата, местата, клетвите и обръщенията ще се вземат точно както са в официалния превод, а стилът на преводача ще се ползва като образец. Ако имаш и английския ѝ оригинал, добави го: тогава моделът вижда как точно е преведено всяко изречение. Може да качиш няколко книги една по една.</p>
          <form id="srOfficial">
            <label class="field small">Българският превод (EPUB/TXT) <input type="file" name="bg" accept=".epub,.txt" required></label>
            <label class="field small">Английският оригинал (по избор) <input type="file" name="en" accept=".epub,.txt"></label>
            <button class="btn primary">Извлечи от превода</button> <span id="srOffMsg" class="small"></span>
          </form>
        </div>
      </div>

      <div class="panel">
        <h3>Герои <span class="muted small">(${chars.length})</span></h3>
        <table class="tbl"><thead><tr><th>Английски</th><th>Български</th><th>Пол</th><th>Роля</th><th>Източник</th><th></th></tr></thead>
        <tbody>${chars.map(row).join('')}</tbody></table>
        <form class="inline-form add-row" data-kind="c"><input name="name" placeholder="Име (англ.)" required><input name="bg" placeholder="На български" required><select name="gender">${gOpts('female')}</select><button class="btn small">Добави</button></form>
      </div>
      <div class="panel">
        <h3>Същества, места, термини <span class="muted small">(${terms.length})</span></h3>
        <table class="tbl"><thead><tr><th>Английски</th><th>Български</th><th>Бележка</th><th>Източник</th><th></th></tr></thead>
        <tbody>${terms.map(row).join('')}</tbody></table>
        <form class="inline-form add-row" data-kind="t"><input name="name" placeholder="Термин (англ.)" required><input name="bg" placeholder="На български" required><button class="btn small">Добави</button></form>
      </div>
      ${s.style || (s.examples || []).length ? `<div class="panel">
        <h3>📘 Стил на официалния превод <span class="muted small">— ползва се като образец при превода</span></h3>
        <textarea id="srStyle" rows="8" style="width:100%;font:inherit">${esc(s.style || '')}</textarea>
        <details><summary class="small">Примерни откъси (${(s.examples || []).length})</summary>
          ${(s.examples || []).map((x, i) => `<div class="small" style="margin:.5em 0">${x.en ? `<div class="muted">${esc(x.en)}</div>` : ''}<div>${esc(x.bg)}</div><button class="x" data-dex="${i}">✕</button></div>`).join('')}
        </details>
      </div>` : ''}
      <div class="panel">
        <h3>Предпочитания за поредицата</h3>
        <table class="tbl"><tbody>${Series.prefs(key).map((p) => `<tr><td>не „${esc(p.avoid)}“</td><td>а „${esc(p.prefer)}“</td><td><button class="x" data-dpref="${esc(p.avoid)}">✕</button></td></tr>`).join('') || '<tr><td class="muted small">Добавят се, когато поправиш дума в редактора и избереш „запомни“.</td></tr>'}</tbody></table>
      </div>
      <div class="danger-zone"><button class="btn ghost danger" id="srDel">🗑 Изтрий поредицата</button></div>`;

    v.querySelectorAll('tr[data-k] [data-f]').forEach((el) => el.addEventListener('change', () => {
      const tr = el.closest('tr');
      const e = Series.get(key).entries.find((x) => x.kind === tr.dataset.k && Series.norm(x.name) === Series.norm(tr.dataset.n));
      Series.upsert(key, [{ ...e, [el.dataset.f]: el.value, src: e.src === 'official' && el.dataset.f !== 'bg' ? 'official' : 'user' }], true);
      UI.toast('Запазено');
    }));
    v.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => { const tr = b.closest('tr'); Series.remove(key, tr.dataset.k, tr.dataset.n); render(key); }));
    v.querySelectorAll('[data-dbook]').forEach((b) => b.addEventListener('click', async () => {
      const t = b.dataset.dbook;
      const r = await UI.modal(`<h3>Да махна ли „${esc(t)}“ от поредицата?</h3><p>Маха се само заглавието от списъка. Имената в речника остават; ако книгата е добавила грешни имена, изтрий ги отделно с ✕ в таблицата. Ако книгата е свързана с поредицата, откачи я и в самата книга (полето „📚 Поредица“ — празно → „Свържи“).</p><div class="modal-actions"><button class="btn" data-v="no">Откажи</button><button class="btn danger" data-v="yes">Махни</button></div>`);
      if (r.v === 'yes') { Series.removeBook(key, t); render(key); }
    }));
    v.querySelectorAll('[data-dpref]').forEach((b) => b.addEventListener('click', () => { Series.removePref(key, b.dataset.dpref); render(key); }));
    v.querySelectorAll('.add-row').forEach((f) => f.addEventListener('submit', (e) => {
      e.preventDefault();
      const d = Object.fromEntries(new FormData(f));
      Series.upsert(key, [{ kind: f.dataset.kind, name: d.name.trim(), bg: d.bg.trim(), gender: d.gender, src: 'user' }], true);
      render(key);
    }));
    const st = $('#srStyle', v);
    if (st) st.addEventListener('change', () => { Series.update(key, (x) => { x.style = st.value; x.styleU = Date.now(); }); UI.toast('Запазено'); });
    v.querySelectorAll('[data-dex]').forEach((b) => b.addEventListener('click', () => { Series.update(key, (x) => { x.examples.splice(+b.dataset.dex, 1); x.styleU = Date.now(); }); render(key); }));
    $('#srSync', v).addEventListener('click', async () => { await Series.pull(); render(key); });
    $('#srExport', v).addEventListener('click', () => UI.download(new Blob([JSON.stringify(Series.get(key), null, 2)], { type: 'application/json' }), `${s.name}.json`));
    $('#srDel', v).addEventListener('click', async () => {
      const r = await UI.modal(`<h3>Да изтрия ли поредицата „${esc(s.name)}“?</h3><p>Речникът ѝ ще се изтрие${Series.cloudOn() ? ' и от общата онлайн библиотека' : ''}. Преведените книги остават.</p><div class="modal-actions"><button class="btn" data-v="no">Откажи</button><button class="btn danger" data-v="yes">Изтрий</button></div>`);
      if (r.v === 'yes') { Series.removeSeries(key); location.hash = 'series'; }
    });
    $('#srOfficial', v).addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!Settings.get().key) { UI.toast('Първо въведи Gemini ключ в Настройки.'); return; }
      const f = e.target, msg = $('#srOffMsg', v), btn = f.querySelector('button');
      btn.disabled = true; msg.textContent = 'Чета книгата и вадя имената, изразите и стила… (може да отнеме няколко минути)';
      try {
        const r = await Pipeline.importOfficial(key, f.bg.files[0], f.en.files[0]);
        UI.toast(`От официалния превод: ${r.entries} имена, термини и изрази (от тях ${r.expressions} изрази), ${r.examples} примерни откъса${r.style ? ' и описание на стила' : ''}`, 8000);
        render(key);
      } catch (err) { console.error(err); msg.innerHTML = `<span class="warn">${esc(err.message)}</span>`; btn.disabled = false; }
    });
  }

  // пререндиране при промени от синхронизацията (ако не се пише в поле)
  Series.on(() => {
    if (!location.hash.startsWith('#series')) return;
    const a = document.activeElement;
    if (a && $('#view-series').contains(a) && /INPUT|SELECT/.test(a.tagName)) return;
    clearTimeout(SeriesView._t);
    SeriesView._t = setTimeout(() => render(current), 300);
  });

  return { render };
})();

// Интерфейс: библиотека, проект, речник, настройки.
const Settings = {
  defaults: { key: '', model: 'gemini-3.8-flash', fallbackModel: '', chunkWords: 5000, delay: 6, searchNames: true, autoResume: false },
  get() { try { return { ...this.defaults, ...JSON.parse(localStorage.getItem('bt-settings') || '{}') }; } catch { return { ...this.defaults }; } },
  set(o) { localStorage.setItem('bt-settings', JSON.stringify({ ...this.get(), ...o })); },
};

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel, root = document) => root.querySelector(sel);

const UI = {
  toast(msg, ms = 3500) {
    const t = $('#toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(this._t); this._t = setTimeout(() => t.classList.remove('show'), ms);
  },
  // Модален прозорец; бутоните с data-v затварят и връщат стойността си.
  modal(html) {
    return new Promise((res) => {
      const m = $('#modal'), box = $('#modalBox');
      box.innerHTML = html;
      m.classList.remove('hidden');
      const close = (v) => { m.classList.add('hidden'); box.innerHTML = ''; res(v); };
      box.querySelectorAll('[data-v]').forEach((b) => b.addEventListener('click', () => {
        const inputs = {};
        box.querySelectorAll('input,textarea,select').forEach((i) => { inputs[i.name] = i.type === 'checkbox' ? i.checked : i.value; });
        close({ v: b.dataset.v, inputs });
      }));
      const first = box.querySelector('input,textarea'); if (first) first.focus();
    });
  },
  download(blob, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  },
};

const App = (() => {
  let currentProject = null;

  function show(view) {
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('hidden', v.id !== 'view-' + view));
    document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('active', a.dataset.nav === view));
    $('#lookupBtn').classList.add('hidden');
  }

  async function route() {
    const [view, id] = (location.hash.slice(1) || 'library').split('/');
    if (view === 'project' && id) { show('project'); return renderProject(id); }
    if (view === 'edit' && id) { show('editor'); return Editor.open(id); }
    if (view === 'glossary') { show('glossary'); return renderGlossary(); }
    if (view === 'series') { show('series'); return SeriesView.render(id ? decodeURIComponent(id) : null); }
    if (view === 'settings') { show('settings'); return renderSettings(); }
    show('library'); renderLibrary();
  }

  // ---------- Библиотека ----------
  const STATUS = { new: 'Нова', running: 'Превежда се…', paused: 'На пауза', done: 'Готова', review: '✋ Чака да избереш имената', series: '✋ Чака да избереш поредицата', decide: '✋ Чака решение', waiting: '⏳ Чака лимита да се поднови' };

  async function renderLibrary() {
    $('#keyWarning').classList.toggle('hidden', !!Settings.get().key);
    const list = (await DB.listProjects()).sort((a, b) => b.createdAt - a.createdAt);
    $('#projectList').innerHTML = list.length ? list.map((p) => {
      const pr = Pipeline.progress(p);
      const st = Pipeline.isRunning(p.id) ? 'running' : p.status === 'running' ? 'paused' : p.status; // презаредена страница: преводът е прекъснат, не върви
      return `<a class="card" href="#project/${p.id}">
        <div class="card-title">${esc((p.analysis && p.analysis.title_bg) || p.meta.title || p.fileName)}</div>
        <div class="card-sub">${esc(p.meta.author || '')} · ${p.type.toUpperCase()}</div>
        <div class="bar"><span style="width:${pr.pct}%"></span></div>
        <div class="card-sub">${STATUS[st] || st} · ${pr.pct}%${pr.flagged ? ` · ⚠ ${pr.flagged} за преглед` : ''}</div>
      </a>`;
    }).join('') : '<p class="muted">Все още няма книги. Качи първата си книга отгоре.</p>';
  }

  async function addFile(file) {
    const ext = file.name.split('.').pop().toLowerCase();
    if (ext === 'json') return importBook(file);
    if (!['epub', 'txt'].includes(ext)) return UI.toast('Поддържат се само EPUB и TXT файлове.');
    UI.toast('Чета книгата…');
    try {
      const ab = await file.arrayBuffer();
      const data = ext === 'epub' ? await Book.extractEpub(ab) : Book.extractTxt(ab, file.name);
      if (!data.blocks.length) throw new Error('Не намерих текст в този файл.');
      const id = 'p' + Date.now().toString(36);
      const p = { id, type: ext, fileName: file.name, createdAt: Date.now(), status: 'new', meta: data.meta, docs: data.docs, blocks: data.blocks, prefs: [] };
      await DB.putFile(id, ab);
      await DB.putProject(p);
      location.hash = 'project/' + id;
      // не пускаме анализа веднага: първо можеш да свържеш поредица или да качиш българските книги (нейно желание 17.12.2026)
      UI.toast('Книгата е заредена. Свържи я с поредица, ако трябва, и натисни „Започни превода“.', 6000);
    } catch (e) {
      console.error(e);
      UI.toast('Грешка: ' + e.message, 6000);
    }
  }

  // ---------- Пренасяне между устройства ----------
  function abToB64(ab) {
    const bytes = new Uint8Array(ab);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function b64ToAb(b64) {
    const s = atob(b64);
    const bytes = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
    return bytes.buffer;
  }
  async function exportBook(id) {
    const p = await Pipeline.load(id);
    const ab = await DB.getFile(id);
    const data = { format: 'book-translator-book', v: 1, exportedAt: Date.now(), project: { ...p, status: p.status === 'running' ? 'paused' : p.status }, file: abToB64(ab) };
    const title = ((p.analysis && p.analysis.title_bg) || p.meta.title || p.fileName).replace(/[\\/:*?"<>|]/g, '');
    UI.download(new Blob([JSON.stringify(data)], { type: 'application/json' }), `${title} (превод за пренасяне).json`);
    UI.toast('Файлът е готов. Прати го на другото устройство и го пусни в Библиотеката там.', 6000);
  }
  async function importBook(file) {
    let data;
    try { data = JSON.parse(await file.text()); } catch { data = null; }
    if (!data || data.format !== 'book-translator-book') {
      return UI.toast('Това не е файл с изнесена книга. (За речници ползвай „Моят речник“ или „Поредици“.)', 6000);
    }
    const p = data.project;
    const existing = await DB.getProject(p.id);
    if (existing) {
      const r = await UI.modal(`<h3>Тази книга вече я има тук</h3><p>Да я заменя ли с версията от файла? Промените, направени на това устройство след изнасянето, ще се загубят.</p><div class="modal-actions"><button class="btn" data-v="no">Откажи</button><button class="btn primary" data-v="yes">Замени</button></div>`);
      if (r.v !== 'yes') return;
      Pipeline.stop(p.id);
    }
    await DB.putFile(p.id, b64ToAb(data.file));
    await DB.putProject(p);
    UI.toast('Книгата е пренесена');
    location.hash = 'project/' + p.id;
  }

  // ---------- Проект ----------
  async function renderProject(id, msg) {
    const p = await Pipeline.load(id);
    if (!p) { location.hash = 'library'; return; }
    currentProject = p;
    const pr = Pipeline.progress(p);
    const running = Pipeline.isRunning(id);
    const a = p.analysis;
    const title = (a && a.title_bg) || p.meta.title || p.fileName;
    const badge = (x) => (x.fromSeries === 'official' ? ' <span title="от официалния български превод">📘</span>' : x.fromSeries ? ' <span title="от речника на поредицата">📚</span>' : '');
    const gOpts = (g) => ['female', 'male', 'unknown', 'group'].map((v) => `<option value="${v}" ${g === v ? 'selected' : ''}>${Prompts.GENDER[v]}</option>`).join('');
    $('#view-project').innerHTML = `
      <div class="proj-head">
        <div>
          <h1>${esc(title)}</h1>
          <div class="muted">${esc(p.meta.title)}${p.meta.author ? ' · ' + esc(p.meta.author) : ''} · ${p.type.toUpperCase()} · ${p.blocks.length} абзаца</div>
        </div>
        <div class="actions">
          ${running ? '<button id="btnStop" class="btn">⏸ Пауза</button>'
            : ['review', 'decide', 'series'].includes(p.status) ? '' : pr.done < pr.total ? `<button id="btnRun" class="btn primary">▶ ${pr.done ? 'Продължи' : 'Започни'} превода</button>` : ''}
          <button id="btnEdit" class="btn" ${pr.done ? '' : 'disabled'}>✏️ Преглед и редакция</button>
          <button id="btnCheck" class="btn" ${pr.done && !running ? '' : 'disabled'} title="Търси разместени абзаци, латиница, повторени думи, грешен род, различно писани имена и термини. Не харчи лимит.">🔍 Провери превода</button>
          <button id="btnDown" class="btn ${pr.done === pr.total ? 'primary' : ''}" ${pr.done ? '' : 'disabled'}>⬇ Изтегли ${p.type.toUpperCase()}</button>
        </div>
      </div>
      <div class="progress-box">
        <div class="bar big"><span style="width:${pr.pct}%"></span></div>
        <div class="progress-line"><b>${pr.pct}%</b> · ${pr.done} от ${pr.total} абзаца
          ${pr.flagged ? ` · <a href="#edit/${id}" class="warn">⚠ ${pr.flagged} за преглед</a>` : ''}
          <span id="liveMsg" class="muted">${running ? esc(msg || 'Работя…') : ''}</span></div>
        ${running ? '<div id="liveTimer" class="small muted"></div>' : ''}
        ${p.status === 'waiting' && p.resumeAt ? `<div class="notice">${waitText(p.resumeAt)}</div>` : ''}
        ${p.error ? `<div class="notice">${esc(p.error)}</div>` : ''}
        ${running ? '<p class="muted small">Можеш да ползваш други страници в този прозорец, но не затваряй раздела. Ако го затвориш — прогресът е запазен и продължаваш оттам, където спря.</p>' : ''}
        ${!Settings.get().key ? '<div class="notice">Липсва Gemini ключ — въведи го в <a href="#settings">Настройки</a>.</div>' : ''}
      </div>
      ${limitBox()}
      <div class="panel series-bar">
        <span>📚 Поредица:</span>
        <input id="seriesName" list="seriesNames" placeholder="напр. A Court of Thorns and Roses" value="${esc(p.series ? (Series.get(p.series) || {}).name || '' : '')}">
        <datalist id="seriesNames">${Series.list().map((s) => `<option value="${esc(s.name)}">`).join('')}</datalist>
        <button class="btn small" id="btnSeries">Свържи</button>
        ${p.series ? `<a href="#series/${encodeURIComponent(p.series)}" class="small">Речник на поредицата →</a>` : '<span class="muted small">Свържи книгата с поредица, за да се ползват едни и същи имена във всички книги. Ако е от поредица, това става и автоматично.</span>'}
      </div>
      ${p.check && !running ? checkPanel(p) : ''}
      ${p.status === 'new' && !running ? `<div class="notice">Книгата още не е започнала — нищо от лимита не е похарчено. Ако е от поредица, свържи я отгоре (или първо качи българските книги в <a href="#series">Поредици</a>), за да ползва вече решените имена. После натисни <b>„▶ Започни превода“</b>.</div>` : ''}
      ${p.status === 'series' && !running ? seriesAsk(p) : ''}
      ${p.status === 'review' && a ? nameReview(p) : ''}
      ${p.status === 'decide' ? decidePanel(p) : ''}
      ${a ? `
      <div class="grid2">
        <div class="panel">
          <h3>За книгата</h3>
          <p><b>Жанр:</b> ${esc(a.genre || '—')}<br><b>Тон:</b> ${esc(a.tone || '—')}<br>
          <b>Разказвач:</b> ${esc(((a.narration || {}).narrators || []).map((n) => `${n.name} (${Prompts.GENDER[n.gender] || n.gender})${n.when ? ' — ' + n.when : ''}`).join('; ') || '—')}<br>
          <b>Ти/Вие:</b> ${esc(a.address_notes || '—')}</p>
          <label class="row-check"><input type="checkbox" id="useTitleBg" ${p.useTitleBg !== false ? 'checked' : ''}> Сложи българското заглавие в метаданните</label>
          <label class="field">Българско заглавие <input id="titleBg" value="${esc(a.title_bg || '')}"></label>
        </div>
        <div class="panel">
          <h3>Термини и места</h3>
          <table class="tbl"><thead><tr><th>Английски</th><th>Български</th></tr></thead><tbody>
          ${(a.terms || []).map((t, i) => `<tr><td>${esc(t.en)}${badge(t)}</td><td><input data-term="${i}" value="${esc(t.bg)}"></td></tr>`).join('') || '<tr><td colspan="2" class="muted">няма</td></tr>'}
          </tbody></table>
        </div>
      </div>
      <div class="panel">
        <h3>Карта на героите <span class="muted small">— родът определя граматиката в превода. Поправи, ако нещо е грешно; важи за оттук нататък.</span></h3>
        <table class="tbl"><thead><tr><th>Име</th><th>На български</th><th>Пол</th><th>Роля</th><th>Произношение</th></tr></thead><tbody>
        ${(a.characters || []).map((c, i) => `<tr${c.auto ? ' class="auto"' : ''}>
          <td>${esc(c.name)}${badge(c)}${c.aliases && c.aliases.length ? `<div class="muted small">${esc(c.aliases.join(', '))}</div>` : ''}</td>
          <td><input data-char="${i}" data-f="bg" value="${esc(c.bg || '')}"></td>
          <td><select data-char="${i}" data-f="gender">${gOpts(c.gender)}</select></td>
          <td class="small">${esc(c.role || '')}</td>
          <td class="small">${c.pron ? esc(c.pron) + (c.pronFound ? ' ✓' : ' ?') : ''}</td></tr>`).join('')}
        </tbody></table>
        <p class="muted small">✓ = намерено от автора в интернет · 📘 = от официалния превод · 📚 = от речника на поредицата · сивите редове са открити по време на превода.</p>
      </div>` : ''}
      <div class="danger-zone">
        <button id="btnExport" class="btn ghost" title="Файл, с който продължаваш на телефона или на друг компютър">📤 Пренеси на друго устройство</button>
        <button id="btnRedo" class="btn ghost" ${running ? 'disabled' : ''}>↻ Преведи цялата книга наново</button>
        <button id="btnDel" class="btn ghost danger">🗑 Изтрий книгата</button>
      </div>`;

    const v = $('#view-project');
    const on = (sel, fn) => { const el = $(sel, v); if (el) el.addEventListener('click', fn); };
    on('#btnRun', () => { if (!Settings.get().key) return (location.hash = 'settings'); Pipeline.run(id); setTimeout(() => renderProject(id), 100); });
    on('#btnStop', () => { Pipeline.stop(id); UI.toast('Спирам след текущото парче…'); });
    on('#btnEdit', () => { location.hash = 'edit/' + id; });
    on('#btnCheck', async () => {
      const q = await Pipeline.load(id);
      Series.applyTo(q); // поправеното в речника на поредицата важи веднага и за вече преведена книга
      await Spell.load(); // българският речник (само първия път)
      const r = Checker.run(q);
      await DB.putProject(q);
      UI.toast(r.items.length ? `Проверката намери ${r.flagged} абзаца за преглед` : 'Проверката не намери проблеми ✓', 5000);
      renderProject(id);
    });
    v.querySelectorAll('[data-fix]').forEach((el) => el.addEventListener('click', async () => {
      const q = await Pipeline.load(id);
      const it = (q.check && q.check.items || [])[+el.dataset.fix];
      if (!it || !it.fix) return;
      if (it.fix.type === 'replace') {
        const n = Checker.replaceAll(q, it.fix.from, it.fix.to, it.fix.beforeName);
        UI.toast(`Заменено „${it.fix.from}“ → „${it.fix.to}“ на ${n} места`);
      } else if (it.fix.type === 'retranslate') {
        const n = Checker.resetForRetranslation(q, it.fix.ids);
        UI.toast(`${n} абзаца ще се преведат наново, когато натиснеш „Продължи превода“`, 6000);
      }
      await Spell.load();
      Checker.run(q);
      await DB.putProject(q);
      renderProject(id);
    }));
    on('#btnDown', () => download(id));
    on('#btnExport', () => exportBook(id));
    on('#btnDel', async () => {
      // Двойна защита (нейна молба 31.12.2026: щеше да натисне „Изтрий“ вместо „Изтегли“):
      // „Изтрий“ се отключва само след отметка, а първият бутон е безопасният.
      const pm = UI.modal(`<h3>⚠ Сигурни ли сте, че искате да изтриете книгата?</h3><p><b>„${esc(title)}“</b> ще се изтрие от този браузър заедно с превода и всички редакции. Това <b>не може да се върне</b>.</p><p class="small">Ако искахте да свалите книгата, натиснете „Откажи“ и после „⬇ Изтегли“. За резервно копие: „📤 Пренеси на друго устройство“.</p><label class="small"><input type="checkbox" id="delSure" name="sure"> Да, искам да изтрия тази книга</label><div class="modal-actions"><button class="btn primary" data-v="no">Откажи</button><button class="btn" data-v="export">📤 Първо запази файл</button><button class="btn danger" data-v="yes" id="delYes" disabled>🗑 Изтрий завинаги</button></div>`);
      const sure = $('#delSure'), yes = $('#delYes');
      if (sure && yes) sure.addEventListener('change', () => { yes.disabled = !sure.checked; });
      const r = await pm;
      if (r.v === 'export') return exportBook(id);
      if (r.v === 'yes' && r.inputs && r.inputs.sure === true) { Pipeline.stop(id); await DB.deleteProject(id); location.hash = 'library'; }
    });
    on('#btnRedo', async () => {
      const r = await UI.modal(`<h3>Нов превод на цялата книга?</h3><p>Картата на героите и термините се запазват, но всички преведени абзаци и твоите редакции ще се заменят.</p><div class="modal-actions"><button class="btn" data-v="no">Откажи</button><button class="btn primary" data-v="yes">Преведи наново</button></div>`);
      if (r.v !== 'yes') return;
      const q = await Pipeline.load(id);
      q.blocks.forEach((b) => { b.tr = ''; b.st = 'new'; delete b.note; });
      q.status = 'new'; await DB.putProject(q);
      Pipeline.run(id); renderProject(id);
    });
    v.querySelectorAll('[data-char]').forEach((el) => el.addEventListener('change', async () => {
      const q = await Pipeline.load(id);
      const c = q.analysis.characters[el.dataset.char];
      c[el.dataset.f] = el.value; delete c.auto; c.userSet = true;
      if (q.series) Series.upsert(q.series, [{ kind: 'c', name: c.name, aliases: c.aliases || [], bg: c.bg, gender: c.gender, role: c.role, src: 'user' }], true);
      await DB.putProject(q); UI.toast(q.series ? 'Запазено и в речника на поредицата' : 'Запазено');
    }));
    v.querySelectorAll('[data-term]').forEach((el) => el.addEventListener('change', async () => {
      const q = await Pipeline.load(id);
      const t = q.analysis.terms[el.dataset.term];
      t.bg = el.value; t.userSet = true;
      if (q.series) Series.upsert(q.series, [{ kind: 't', name: t.en, bg: t.bg, note: t.note, src: 'user' }], true);
      await DB.putProject(q); UI.toast(q.series ? 'Запазено и в речника на поредицата' : 'Запазено');
    }));
    on('#btnSeries', async () => {
      const name = $('#seriesName', v).value.trim();
      const q = await Pipeline.load(id);
      if (!name) { if (q.series) Series.removeBook(q.series, q.meta.title); delete q.series; await DB.putProject(q); return renderProject(id); }
      const existing = Series.list().find((s) => Series.norm(s.name) === Series.norm(name));
      q.series = existing ? existing.key : Series.ensure(name, q.meta.author);
      await Series.pull();
      if (q.analysis) { Series.applyTo(q); Series.collectFrom(q); }
      Series.addBook(q.series, q.meta.title);
      // чакаше въпроса „от коя поредица е“ -> вече е отговорено, продължаваме
      const resume = q.status === 'series';
      if (resume) { q.seriesAsked = true; delete q.seriesCands; q.status = 'paused'; }
      await DB.putProject(q);
      UI.toast('Книгата е свързана с поредицата');
      if (resume) Pipeline.run(id);
      setTimeout(() => renderProject(id), 100);
    });
    bindNameReview(p, id);
    bindSeriesAsk(p, id);
    bindDecide(p, id);
    const lt = $('#liveTimer', v); if (lt) lt.textContent = liveTimerText(p);
    const tb = $('#titleBg', v), ub = $('#useTitleBg', v);
    if (tb) tb.addEventListener('change', async () => { const q = await Pipeline.load(id); q.analysis.title_bg = tb.value.trim(); q.analysis.titleUser = !!q.analysis.title_bg; await DB.putProject(q); if (q.series) Series.setTitle(q.series, q.meta.title, q.analysis.title_bg); });
    if (ub) ub.addEventListener('change', async () => { const q = await Pipeline.load(id); q.useTitleBg = ub.checked; await DB.putProject(q); });
  }

  // ---------- време ----------
  // текст за книга, която чака подновяване на лимита
  function waitText(at) {
    const auto = Settings.get().autoResume;
    if (Date.now() >= at) return `✅ Лимитът вече е подновен. ${auto ? 'Ако страницата е отворена, преводът продължава сам до няколко минути.' : 'Натисни „▶ Продължи превода“, когато си готова.'}`;
    return `⏳ Лимитът се подновява около <b>${fmtTime(at)}</b> (след ${fmtLeft(at - Date.now())}). ${auto ? 'Ако страницата е отворена, преводът продължава сам.' : 'Преводът <b>няма да тръгне сам</b>: натисни „▶ Продължи превода“, когато си готова. Дотогава можеш спокойно да редактираш или да пренесеш нов файл.'}`;
  }
  const fmtTime =(t) => new Date(t).toLocaleTimeString('bg', { hour: '2-digit', minute: '2-digit' }) + (new Date(t).toDateString() !== new Date().toDateString() ? ' утре' : '');
  function fmtLeft(ms) {
    if (!(ms > 0)) return 'малко';
    const m = Math.round(ms / 60000);
    if (m < 1) return 'по-малко от минута';
    if (m < 60) return `${m} мин`;
    const h = Math.floor(m / 60), r = m % 60;
    return `${h} ч${r ? ' ' + r + ' мин' : ''}`;
  }
  function liveTimerText(p) {
    const r = p && p._run;
    if (!r) return '';
    const el = fmtLeft(Date.now() - r.t0);
    if (r.phase === 'analysis') return `Анализът върви от ${el}.`;
    if (r.phase !== 'translate') return '';
    const left = r.avg ? r.avg * (r.n - r.i + 1) - (Date.now() - r.tc) : 0;
    return `Парче ${r.i} от ${r.n} · работи от ${el}${r.avg ? ` · остават около ${fmtLeft(left)}` : ''}${r.model ? ` · модел ${r.model}` : ''}`;
  }

  // ---------- Добрите модели свършиха -> питаме ----------
  function decidePanel(p) {
    const pr = Pipeline.progress(p);
    const left = p.blocks.filter((b) => b.st === 'new').reduce((s, b) => s + b.plain.split(/\s+/).length, 0);
    const chunks = Math.max(1, Math.ceil(left / 5000));
    return `<div class="panel review" id="decide">
      <h3>✋ ${p.decideWhy === 'busy' ? 'Добрите модели са претоварени от много хора' : 'Добрите модели изчерпаха днешния си безплатен лимит'}</h3>
      ${p.decideWhy === 'busy' ? '<p>Google отказва, защото моделите са претоварени в момента. Виж лентата с лимита: всеки отказ също се брои, затова спирам, вместо да го изхабя.</p>' : ''}
      ${p.decideModels && Object.keys(p.decideModels).length ? `<ul class="small">${Object.entries(p.decideModels).map(([m, r]) => `<li><b>${esc(m)}</b>: ${r === 'quota' ? 'лимитът за днес свърши (подновява се в 10:00)' : 'претоварен'}</li>`).join('')}</ul>` : ''}
      <p class="small muted">Добри са най-новите Flash модели (${esc(p.decideBest || 'основният')} и следващите след него, напр. 3.8) — на тях сайтът минава сам, без да пита.</p>
      <p>Преведени са <b>${pr.pct}%</b>. Остават около ${chunks} ${chunks === 1 ? 'парче' : 'парчета'} (≈ ${left.toLocaleString('bg')} думи).</p>
      <p class="small">Спирам, за да не превеждам тайно с по-слаб модел — там преводът става по-машинен (буквален превод, грешен род, странни думи).</p>
      <div class="grid2">
        <div><b>Продължи сега с по-слаб модел</b><p class="small">Ползва по-стар Flash или Flash-Lite. По-бързо е, но преводът е по-обикновен; имената и форматирането се пазят. Ще отнеме приблизително ${fmtLeft(chunks * 2 * 60000)}.</p>
          <button class="btn primary" data-decide="lite">Продължи с по-слаб модел</button></div>
        <div><b>Изчакай добрите модели</b><p class="small">${p.decideWhy === 'busy' ? 'Натисни „Изчакай“, а след 30–60 минути — „▶ Продължи превода“. Сайтът първо пробва пак Hydrogen и другите добри модели.' : waitText(p.resumeAt || Pipeline.nextReset())}</p>
          <button class="btn" data-decide="wait">Изчакай</button></div>
      </div>
      <p class="small muted">Решението важи за тази книга. Можеш да го промениш с „Продължи“ по-късно.</p>
      <details class="small"><summary>Какво отговори Google днес?</summary><p>${logSummary()}</p><p><a href="#settings">Целият дневник: Настройки → 5</a></p></details>
    </div>`;
  }
  // отчет от „🔍 Провери превода“ (и от автоматичната проверка след всеки превод)
  function checkPanel(p) {
    const c = p.check;
    const when = new Date(c.at).toLocaleString('bg', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' });
    if (!c.items.length) return `<div class="panel"><h3>🔍 Проверка на превода</h3><p class="ok">Няма открити проблеми. <span class="muted small">(${when})</span></p></div>`;
    const btn = (it, i) => !it.fix ? ''
      : it.fix.type === 'replace' ? ` <button class="btn small" data-fix="${i}">Замени навсякъде „${esc(it.fix.from)}“ → „${esc(it.fix.to)}“</button>`
      : ` <button class="btn small primary" data-fix="${i}">Преведи наново разместените</button>`;
    return `<div class="panel">
      <h3>🔍 Проверка на превода <span class="muted small">(${when})</span></h3>
      <ul class="check-list">${c.items.map((it, i) => `<li>${esc(it.text)}${btn(it, i)}</li>`).join('')}</ul>
      <p class="small">Отбелязаните абзаци (${c.flagged}) са с ⚠ в <a href="#edit/${p.id}">„Преглед и редакция“</a>. Сложи отметка „само за преглед ⚠“, за да видиш само тях. Поправи ги или натисни „Наред е“.</p>
      <p class="muted small">Проверката е автоматична и не харчи лимит. Може да отбележи и неща, които са наред — тогава просто натисни „Наред е“.</p>
    </div>`;
  }
  function bindDecide(p, id) {
    const box = $('#decide');
    if (!box) return;
    box.querySelectorAll('[data-decide]').forEach((b) => b.addEventListener('click', async () => {
      const q = await Pipeline.load(id);
      if (b.dataset.decide === 'lite') { q.allowLite = true; await DB.putProject(q); Pipeline.run(id); }
      else { q.allowLite = false; q.status = 'waiting'; q.resumeAt = q.resumeAt || Pipeline.nextReset(); await DB.putProject(q); }
      setTimeout(() => renderProject(id), 100);
    }));
  }

  // ---------- От коя поредица е книгата (пита се преди анализа, ако авторът вече има поредица) ----------
  function seriesAsk(p) {
    const list = (p.seriesCands || []).map((k) => ({ k, s: Series.get(k) })).filter((x) => x.s);
    const count = (s) => (s.entries || []).filter((e) => e.kind === 'c' && !e.del).length;
    return `<div class="panel review" id="seriesAsk">
      <h3>📚 От поредица ли е тази книга?</h3>
      <p class="small">В речника вече има поредица от ${esc(p.meta.author || 'този автор')}. Ако книгата е от нея, анализът ще знае вече решените имена и ще пита само за новите герои.</p>
      <div class="actions">${list.map((x) => `<button class="btn primary" data-ser="${esc(x.k)}">Да — ${esc(x.s.name)} (${count(x.s)} героя)</button>`).join('')}
        <button class="btn" data-ser="">Не, друга или самостоятелна</button></div>
    </div>`;
  }
  function bindSeriesAsk(p, id) {
    const box = $('#seriesAsk');
    if (!box) return;
    box.querySelectorAll('[data-ser]').forEach((b) => b.addEventListener('click', async () => {
      const q = await Pipeline.load(id);
      q.seriesAsked = true; delete q.seriesCands; q.status = 'paused';
      if (b.dataset.ser) { q.series = b.dataset.ser; Series.addBook(q.series, q.meta.title); }
      await DB.putProject(q);
      Pipeline.run(id);
      setTimeout(() => renderProject(id), 100);
    }));
  }

  // ---------- Избор как да се пишат имената ----------
  const isNick = (c) => !!(c.nickname || c.meaning_bg);
  function nameReview(p) {
    const chars = p.analysis.characters;
    const ask = chars.map((c, i) => ({ c, i })).filter((x) => !x.c.fromSeries);
    const known = chars.filter((c) => c.fromSeries);
    const def = (c) => c.form || (isNick(c) && c.meaning_bg ? 'tr' : 'cyr');
    const val = (c, f) => (f === 'lat' ? c.name : f === 'tr' ? c.meaning_bg : (c.bgCyr || c.bg || c.name));
    const radio = (i, f, c, label) => `<label class="opt"><input type="radio" name="nm-${i}" value="${f}" ${def(c) === f ? 'checked' : ''}> ${esc(label)}</label>`;
    const rows = ask.map(({ c, i }) => `<tr data-i="${i}" data-kind="${isNick(c) ? 'nick' : 'name'}">
        <td><b>${esc(c.name)}</b>${isNick(c) ? ' <span class="tag">прякор</span>' : ''}<div class="muted small">${esc([c.sameAs ? `същият герой като ${c.sameAs}${c.sameAsBg ? ' (' + c.sameAsBg + ')' : ''} от поредицата` : '', c.role, c.pron ?'произн. ' + c.pron + (c.pronFound ? ' ✓' : '') : ''].filter(Boolean).join(' · '))}</div></td>
        <td>${radio(i, 'cyr', c, c.bgCyr || c.bg || '?')}</td>
        <td>${c.meaning_bg ? radio(i, 'tr', c, c.meaning_bg) : '<span class="muted">—</span>'}</td>
        <td><input class="nm-out" value="${esc(val(c, def(c)))}"></td></tr>`).join('');
    return `<div class="panel review" id="nameReview">
      <h3>✋ Как да се пишат имената?</h3>
      <p class="small">Анализът е готов. Избери за всяко име дали да се изпише на кирилица, или да се преведе (преводът се предлага само когато името има значение). Предложението вече е отбелязано и можеш да го поправиш в полето вдясно. После натисни <b>„Продължи превода“</b>.</p>
      <div class="bulk small">
        <span>Всички прякори и говорящи имена:</span> <button class="btn small" data-all="tr" data-kind="nick">преведени</button> <button class="btn small" data-all="cyr" data-kind="nick">на кирилица</button>
      </div>
      <table class="tbl names"><thead><tr><th>В оригинала</th><th>На кирилица</th><th>Преведено</th><th>В книгата ще е</th></tr></thead><tbody>${rows}</tbody></table>
      ${known.length ? `<p class="small muted">📚 Вече решени от поредицата: ${known.map((c) => esc(c.bg)).join(', ')}</p>` : ''}
      <div class="actions"><button id="btnNamesOk" class="btn primary">✓ Продължи превода</button></div>
    </div>`;
  }
  function bindNameReview(p, id) {
    const box = $('#nameReview');
    if (!box) return;
    const chars = p.analysis.characters;
    const setRow = (tr, f) => {
      const c = chars[tr.dataset.i];
      const r = tr.querySelector(`input[value="${f}"]`);
      if (!r) return;
      r.checked = true;
      tr.querySelector('.nm-out').value = f === 'lat' ? c.name : f === 'tr' ? c.meaning_bg : (c.bgCyr || c.bg || c.name);
    };
    box.querySelectorAll('tr[data-i] input[type=radio]').forEach((r) => r.addEventListener('change', () => setRow(r.closest('tr'), r.value)));
    box.querySelectorAll('[data-all]').forEach((b) => b.addEventListener('click', () => {
      box.querySelectorAll(`tr[data-kind="${b.dataset.kind}"]`).forEach((tr) => setRow(tr, b.dataset.all));
    }));
    $('#btnNamesOk', box).addEventListener('click', async () => {
      const q = await Pipeline.load(id);
      const list = q.analysis.characters;
      const entries = [];
      box.querySelectorAll('tr[data-i]').forEach((tr) => {
        const c = list[tr.dataset.i];
        const f = (tr.querySelector('input[type=radio]:checked') || {}).value || 'cyr';
        c.bgCyr = c.bgCyr || c.bg;
        c.form = f;
        c.bg = tr.querySelector('.nm-out').value.trim() || c.bgCyr || c.name;
        c.userSet = true; delete c.auto;
        entries.push({ kind: 'c', name: c.name, aliases: c.aliases || [], bg: c.bg, gender: c.gender, role: c.role, src: 'user' });
      });
      q.namesReviewed = true; q.status = 'paused';
      if (q.series && entries.length) Series.upsert(q.series, entries, true);
      await DB.putProject(q);
      Pipeline.run(id);
      setTimeout(() => renderProject(id), 100);
    });
  }

  // Име на файла само с латиница и без интервали („Автор_-_Заглавие_BG.epub“): кирилицата и интервалите се показват като %D0%92…/%20 на телефона
  const LAT = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sht', ъ: 'a', ь: 'y', ю: 'yu', я: 'ya' };
  const latin = (s) => String(s || '').replace(/[а-яА-Я]/g, (c) => { const l = LAT[c.toLowerCase()] || ''; return c === c.toLowerCase() ? l : l.charAt(0).toUpperCase() + l.slice(1); });
  function fileBase(p) {
    const m = p.meta || {};
    const author = (m.author || '').includes(',') ? m.author.split(',').map((x) => x.trim()).reverse().join(' ') : (m.author || '');
    const title = m.title || p.fileName.replace(/\.(epub|txt)$/i, '');
    // без интервали: телефонът (iPhone) показва интервала като %20
    const s = latin((author ? author + ' - ' : '') + title).replace(/[^\x20-\x7E]/g, '').replace(/[\\/:*?"<>|%#&+]/g, '').replace(/\s+/g, ' ').trim().replace(/ /g, '_');
    return s.slice(0, 120) || 'kniga';
  }
  async function download(id) {
    const p = await Pipeline.load(id);
    const ab = await DB.getFile(id);
    UI.toast('Сглобявам файла…');
    try {
      const blob = p.type === 'epub' ? await Book.buildEpub(ab, p) : Book.buildTxt(ab, p);
      UI.download(blob, fileBase(p) + '_BG.' + p.type);
    } catch (e) { console.error(e); UI.toast('Грешка при сглобяване: ' + e.message, 6000); }
  }

  // ---------- Речник ----------
  function renderGlossary() {
    const terms = Glossary.all(), prefs = Glossary.prefs();
    $('#view-glossary').innerHTML = `
      <h1>Моят речник</h1>
      <p class="muted">Важи за всички книги. Преводачът го спазва автоматично. Можеш да го изнесеш и да го дадеш на приятелка.</p>
      <div class="panel">
        <h3>Думи и изрази</h3>
        <form id="addTerm" class="inline-form"><input name="en" placeholder="английски (напр. smirk)" required><input name="bg" placeholder="български (напр. подсмихна се)" required><input name="note" placeholder="бележка (по избор)"><button class="btn primary">Добави</button></form>
        <table class="tbl"><tbody>${terms.map((t, i) => `<tr><td>${esc(t.en)}</td><td>${esc(t.bg)}</td><td class="muted small">${esc(t.note || '')}</td><td><button class="x" data-dt="${i}">✕</button></td></tr>`).join('') || '<tr><td class="muted">празно</td></tr>'}</tbody></table>
      </div>
      <div class="panel">
        <h3>Предпочитания („не ползвай X, а Y“)</h3>
        <p class="muted small">Добавят се, когато поправиш дума в редактора и избереш „запомни“.</p>
        <table class="tbl"><tbody>${prefs.map((t, i) => `<tr><td>не „${esc(t.avoid)}“</td><td>а „${esc(t.prefer)}“</td><td><button class="x" data-dp="${i}">✕</button></td></tr>`).join('') || '<tr><td class="muted">празно</td></tr>'}</tbody></table>
      </div>
      <div class="actions"><button class="btn" id="gExport">⬇ Изнеси речника</button><label class="btn">⬆ Внеси речник<input type="file" id="gImport" accept=".json" hidden></label></div>`;
    const v = $('#view-glossary');
    $('#addTerm', v).addEventListener('submit', (e) => { e.preventDefault(); const f = new FormData(e.target); Glossary.addTerm(f.get('en').trim(), f.get('bg').trim(), f.get('note').trim()); renderGlossary(); });
    v.querySelectorAll('[data-dt]').forEach((b) => b.addEventListener('click', () => { Glossary.removeTerm(+b.dataset.dt); renderGlossary(); }));
    v.querySelectorAll('[data-dp]').forEach((b) => b.addEventListener('click', () => { Glossary.removePref(+b.dataset.dp); renderGlossary(); }));
    $('#gExport', v).addEventListener('click', () => UI.download(new Blob([Glossary.export()], { type: 'application/json' }), 'moyat-rechnik.json'));
    $('#gImport', v).addEventListener('change', async (e) => { try { Glossary.import(await e.target.files[0].text()); UI.toast('Речникът е внесен'); renderGlossary(); } catch { UI.toast('Файлът не е валиден речник.'); } });
  }

  // ---------- Дневник на заявките към Gemini ----------
  const dayStart = () => Pipeline.nextReset() - 24 * 3600 * 1000; // последното подновяване на лимита (~10:00)

  // ---------- Дневен лимит: една обща лента на страницата на книгата ----------
  // Google не казва колко остава. Броим днешните заявки от дневника; когато лимитът на модел свърши,
  // запомняме колко заявки е позволил — това е точният лимит за следващите дни. Дотогава — приблизително.
  const LIMKEY = 'btr_daylimits2';
  const DEFAULT_RPD = 20; // от дневника (13 и 15.12.2026): точно 20 на модел, броят се и отказаните, и пробите; 3.7 и 3.8 са общо 20
  function limitInfo() {
    let learned = {};
    try { learned = JSON.parse(localStorage.getItem(LIMKEY)) || {}; } catch {}
    const by = {};
    for (const e of Gemini.readLog()) {
      if (e.t < dayStart() || !e.m || /lite/.test(e.m)) continue;
      const m = Pipeline.sameAs(e.m);
      const x = by[m] || (by[m] = { n: 0, out: false });
      if (x.out) continue;
      if (/лимит за деня/.test(e.why || '')) { x.out = true; if (x.n >= 20 && x.n !== learned[m]) { learned[m] = x.n; try { localStorage.setItem(LIMKEY, JSON.stringify(learned)); } catch {} } }
      else x.n++;
    }
    // само добрите модели (на които сайтът превежда сам); по-старите (3.6, 3.5) не се броят
    let models = [...new Set(Pipeline.goodModels().map(Pipeline.sameAs))];
    if (!models.length) {
      const s = Settings.get();
      const all = [...new Set([s.model, s.fallbackModel, ...Object.keys(by)])].filter((m) => m && !/lite/.test(m));
      const ver = (id) => { const m = id.match(/gemini-(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : 0; };
      const top = [...new Set(all.map(ver))].filter((v) => v >= 3.7).sort((a, b) => b - a).slice(0, 3);
      models = [...new Set(all.filter((m) => top.includes(ver(m))).map(Pipeline.sameAs))];
    }
    return models.map((m) => {
      const x = by[m] || { n: 0, out: Gemini.isExhausted(m) };
      const lim = learned[m] || DEFAULT_RPD;
      return { m, n: x.n, out: x.out, lim, exact: !!learned[m], left: x.out ? 0 : Math.max(0, lim - x.n) };
    });
  }
  // Една обща лента за всички добри модели: процент и скала (цветът подсказва колко остава)
  function limitBox() {
    if (!Settings.get().key) return '';
    const rows = limitInfo();
    if (!rows.length) return '';
    const cap = rows.reduce((a, r) => a + r.lim, 0), left = rows.reduce((a, r) => a + r.left, 0);
    const used = Math.min(100, Math.round(((cap - left) / cap) * 100));
    const reset = new Date(Pipeline.nextReset()).toLocaleTimeString('bg', { hour: '2-digit', minute: '2-digit' });
    const cls = used >= 95 ? 'full' : used >= 80 ? 'warn' : 'ok';
    return `<div class="panel limit-box" title="${esc(rows.map((r) => `${r.m}: ${r.out ? 'свършил' : r.n + ' заявки'}`).join('\n'))}">
      <div class="limit-head"><b>⛽ Безплатен лимит за днес</b> <span class="muted small">използван ${used}% · подновява се в ${reset} ч.</span></div>
      <div class="bar big ${cls}"><span style="width:${Math.max(2, used)}%"></span></div>
    </div>`;
  }
  // кратко обобщение за днес по модел: {model: {ok, bad, why:{…}, inTok}}
  function logToday() {
    const from = dayStart(), by = {};
    for (const e of Gemini.readLog()) {
      if (e.t < from || !e.m) continue;
      const x = by[e.m] || (by[e.m] = { ok: 0, bad: 0, why: {}, inTok: 0 });
      if (e.ok) { x.ok++; x.inTok += e.in || 0; } else { x.bad++; x.why[e.why] = (x.why[e.why] || 0) + 1; }
    }
    return by;
  }
  function logSummary() {
    const by = logToday();
    const ms = Object.keys(by);
    if (!ms.length) return 'Днес (след подновяването на лимита) още няма заявки към Gemini.';
    return ms.map((m) => {
      const x = by[m];
      const why = Object.entries(x.why).map(([w, n]) => `${w} ×${n}`).join(', ');
      return `<b>${esc(m)}</b>: ${x.ok + x.bad} заявки — ${x.ok} успешни${x.bad ? `, ${x.bad} отказани (${esc(why)})` : ''}${x.inTok ? ` · изпратен текст ≈ ${Math.round(x.inTok / 1000)} хил. токена` : ''}`;
    }).join('<br>');
  }
  function logPanel() {
    const rows = Gemini.readLog().slice(-100).reverse();
    const fmt = (t) => new Date(t).toLocaleString('bg', { day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    return `<h3>5. Дневник на заявките към Gemini</h3>
      <p class="small">Всяка заявка се брои в дневния лимит — и пробите, и неуспешните опити. Тук се вижда какво е отговорил Google. Пази се само в този браузър, без ключа и без текста на книгата.</p>
      <p class="small"><b>Днес</b> (от ${fmtTime(dayStart())}):<br>${logSummary()}</p>
      <button class="btn small" data-log="refresh">Обнови</button> <button class="btn small" data-log="copy">Копирай за Claude</button> <button class="link small" data-log="clear">Изчисти</button>
      ${rows.length ? `<div class="log-wrap"><table class="log small"><tr><th>Кога</th><th>Модел</th><th>Какво</th><th>Резултат</th><th>Текст (токени)</th></tr>
      ${rows.map((e) => `<tr class="${e.ok === null ? 'note' : e.ok ? 'ok' : 'warn'}"><td>${fmt(e.t)}</td><td>${esc(e.m || '')}</td><td>${esc(e.k || '')}</td>
        <td>${e.ok === null ? '' : e.ok ? '✓ ' : '✕ '}${esc(e.why || '')}${e.msg ? `<details><summary>подробно</summary>${esc(e.msg)}${e.q ? `<br><i>${esc(e.q)}</i>` : ''}</details>` : ''}</td>
        <td>${e.in ? `${e.in.toLocaleString('bg')} → ${(e.out || 0).toLocaleString('bg')}` : ''}</td></tr>`).join('')}</table></div>` : ''}`;
  }

  // ---------- Настройки ----------
  async function renderSettings() {
    const s = Settings.get();
    $('#view-settings').innerHTML = `
      <h1>Настройки</h1>
      <div class="panel">
        <h3>1. Безплатен Gemini ключ</h3>
        <ol class="small">
          <li>Отвори <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener">aistudio.google.com/apikey</a> и влез с Google профила си.</li>
          <li>Натисни <b>Create API key</b> и копирай ключа.</li>
          <li>Постави го тук. Не е нужна карта — безплатният план стига за книги.</li>
        </ol>
        <label class="field">API ключ <input id="sKey" type="password" value="${esc(s.key)}" placeholder="AQ.… или AIza…" autocomplete="off"></label>
        <p class="muted small">Ключът се пази само в този браузър и се праща единствено към Google.</p>
        <details class="small"><summary><b>Имаш платен Google AI Pro / Ultra?</b> Тогава можеш да махнеш дневните лимити</summary>
          <p>Абонаментът за приложението Gemini не важи директно за ключа, но включва безплатни <b>месечни кредити за Gemini API</b> (за AI Pro около $10 на месец). С тях същият ключ минава на платения план: хиляди заявки на ден вместо 20 и най-добрите модели през цялото време. Средна книга струва малка част от тези кредити.</p>
          <ol><li>Отвори <a href="https://aistudio.google.com" target="_blank" rel="noopener">aistudio.google.com</a> със същия Google профил, с който плащаш абонамента.</li>
          <li>Потърси раздела за кредити или таксуване (Billing / Credits) и активирай кредитите от абонамента. Google може да поиска еднократно да въведеш карта и малко предплащане (около $5).</li>
          <li>Това е всичко. Сайтът продължава със същия ключ, само без лимитите.</li></ol>
          <p class="muted">Плащането и картата въвеждаш ти в Google. Сайтът никога не ги вижда.</p>
        </details>
        <button class="btn primary" id="sTest">Запази и провери</button> <span id="sTestMsg" class="small"></span>
        <p class="small" style="margin-top:14px">Ползваш чужд или служебен компютър? <button class="link" id="sForget">Изтрий ключа и книгите от този браузър</button></p>
      </div>
      <div class="panel">
        <h3>2. Модел</h3>
        <label class="field">Основен модел <select id="sModel"><option>${esc(s.model)}</option></select></label>
        <label class="field">Резервен модел <span class="muted small">(ползва се, когато дневният лимит на основния свърши, и за абзаци, които основният откаже)</span>
          <select id="sFallback"><option>${esc(s.fallbackModel)}</option></select></label>
      </div>
      <div class="panel">
        <h3>3. Обща библиотека с поредици</h3>
        <p class="small">Речниците на поредиците (герои, същества, места, термини) се пазят онлайн и са общи автоматично — <b>не е нужно да правиш нищо</b>. По желание можете да си въведете личен код (едно и също на всички ваши устройства), ако искате отделна, само ваша библиотека.</p>
        <label class="field">Личен код (по избор) <input id="sSpace" type="password" value="${esc(s.space || '')}" placeholder="остави празно за общата библиотека" autocomplete="off"></label>
        <details class="small"><summary>Онлайн база (за напреднали)</summary>
          <label class="field">Supabase URL <input id="sCloudUrl" value="${esc(s.cloudUrl || '')}" placeholder="${esc((window.BT_CONFIG || {}).supabaseUrl || 'https://xxxx.supabase.co')}"></label>
          <label class="field">Supabase ключ (publishable/anon) <input id="sCloudKey" value="${esc(s.cloudKey || '')}" placeholder="${(window.BT_CONFIG || {}).supabaseKey ? 'вграден в сайта' : 'sb_publishable_…'}"></label>
        </details>
        <button class="btn" id="sSync">Запази и синхронизирай</button> <span id="sSyncMsg" class="small"></span>
      </div>
      <div class="panel">
        <h3>4. Подробности</h3>
        <label class="field">Думи в едно парче <input id="sChunk" type="number" min="500" max="8000" step="250" value="${s.chunkWords}"> <span class="muted small">по-големи парчета = по-малко заявки към безплатния лимит; по-малки = по-сигурно</span></label>
        <label class="field">Пауза между заявките (сек.) <input id="sDelay" type="number" min="1" max="60" value="${s.delay}"></label>
        <label class="row-check"><input type="checkbox" id="sSearch" ${s.searchNames ? 'checked' : ''}> Търси в интернет как авторът произнася имената</label>
        <label class="row-check"><input type="checkbox" id="sAuto" ${s.autoResume ? 'checked' : ''}> След „Изчакай“ продължавай превода сам, когато лимитът се поднови (ако страницата е отворена). Ако е изключено, чака ти да натиснеш „Продължи“.</label>
        <button class="btn" id="sSave">Запази</button>
      </div>
      <div class="panel" id="reqlog">${logPanel()}</div>`;
    const v = $('#view-settings');
    const fillModels = (models) => {
      const cur = Settings.get();
      const opts = (sel) => models.map((m) => `<option value="${esc(m.id)}" ${m.id === sel ? 'selected' : ''}>${esc(m.id)}</option>`).join('');
      $('#sModel', v).innerHTML = opts(cur.model);
      $('#sFallback', v).innerHTML = '<option value="">— без резервен —</option>' + opts(cur.fallbackModel);
    };
    const save = () => {
      Settings.set({
        key: $('#sKey', v).value.trim(), model: $('#sModel', v).value, fallbackModel: $('#sFallback', v).value,
        chunkWords: +$('#sChunk', v).value || 5000, delay: +$('#sDelay', v).value || 6, searchNames: $('#sSearch', v).checked, autoResume: $('#sAuto', v).checked,
      });
    };
    const test = async () => {
      const key = $('#sKey', v).value.trim();
      const msg = $('#sTestMsg', v);
      if (!key) { msg.textContent = ''; return; }
      msg.textContent = 'Проверявам…';
      try {
        const models = await Gemini.listModels(key);
        const known = Settings.get();
        if (!known.modelManual || !models.some((m) => m.id === known.model)) {
          const d = Gemini.pickDefaults(models);
          Settings.set({ key, model: d.model || known.model, fallbackModel: d.fallback || known.fallbackModel });
        } else Settings.set({ key });
        fillModels(models);
        msg.innerHTML = '<span class="ok">✓ Ключът работи.</span>';
      } catch (e) { msg.innerHTML = `<span class="warn">✕ ${esc(e.message)}</span>`; }
    };
    $('#sTest', v).addEventListener('click', async () => { save(); await test(); });
    $('#sSave', v).addEventListener('click', () => { save(); UI.toast('Запазено'); });
    $('#reqlog', v).addEventListener('click', async (ev) => {
      const b = ev.target.closest('[data-log]');
      if (!b) return;
      if (b.dataset.log === 'clear' && confirm('Да изтрия ли дневника на заявките?')) Gemini.clearLog();
      if (b.dataset.log === 'copy') {
        try { await navigator.clipboard.writeText(JSON.stringify(Gemini.readLog().slice(-150))); UI.toast('Дневникът е копиран — постави го в чата'); } catch { UI.toast('Не успях да копирам'); }
      }
      $('#reqlog', v).innerHTML = logPanel();
    });
    $('#sForget', v).addEventListener('click', async () => {
      const r = await UI.modal(`<h3>Да изчистя ли този браузър?</h3><p>Ще изтрия от <b>това устройство</b> Gemini ключа, настройките и всички книги и преводи. Ключът ти в Google остава и можеш да го поставиш пак по всяко време. Речниците на поредиците остават в общата онлайн библиотека.</p><p class="small">Ако искаш да запазиш някоя книга, първо я пренеси („📤 Пренеси на друго устройство“).</p><div class="modal-actions"><button class="btn" data-v="no">Откажи</button><button class="btn danger" data-v="yes">Изтрий всичко тук</button></div>`);
      if (r.v !== 'yes') return;
      for (const p of await DB.listProjects()) { Pipeline.stop(p.id); await DB.deleteProject(p.id); }
      localStorage.clear();
      UI.toast('Браузърът е изчистен');
      location.hash = 'library'; route();
    });
    $('#sSync', v).addEventListener('click', async () => {
      Settings.set({ space: $('#sSpace', v).value.trim(), cloudUrl: $('#sCloudUrl', v).value.trim(), cloudKey: $('#sCloudKey', v).value.trim() });
      const m = $('#sSyncMsg', v);
      if (!Series.cloudOn()) { m.innerHTML = '<span class="warn">Липсва код или онлайн база — речниците остават само на това устройство.</span>'; return; }
      m.textContent = 'Синхронизирам…';
      for (const s2 of Series.list()) Series.push(s2.key);
      await Series.pull();
      const st = Series.syncState();
      m.innerHTML = st.ok ? `<span class="ok">✓ ${esc(st.msg)} · ${Series.list().length} поредици</span>` : `<span class="warn">✕ ${esc(st.msg)}</span>`;
    });
    // ръчно избраният основен модел се помни отделно: сайтът се връща към него, дори временно да е минал на резервния
    v.querySelectorAll('select').forEach((s2) => s2.addEventListener('change', () => { save(); Settings.set({ modelManual: true, preferredModel: $('#sModel', v).value }); }));
    if (s.key) test();
  }

  function init() {
    window.addEventListener('hashchange', route);
    const input = $('#fileInput'), drop = $('#drop');
    input.addEventListener('change', () => { if (input.files[0]) addFile(input.files[0]); input.value = ''; });
    ['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
    drop.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) addFile(f); });
    window.addEventListener('beforeunload', (e) => { if (Pipeline.anyRunning()) { e.preventDefault(); e.returnValue = ''; } });

    let pending = null, lastMsg = '';
    Pipeline.on((p, msg) => {
      if (msg) lastMsg = msg;
      const [view, id] = location.hash.slice(1).split('/');
      if (view === 'project' && id === p.id) {
        if ($('#liveMsg')) $('#liveMsg').textContent = lastMsg;
        const typing = document.activeElement && $('#view-project').contains(document.activeElement) && /INPUT|SELECT/.test(document.activeElement.tagName);
        if (typing && Pipeline.isRunning(p.id)) return;
        clearTimeout(pending); pending = setTimeout(() => renderProject(p.id, lastMsg), 50);
      } else if (!view || view === 'library') renderLibrary();
    });
    route();
    Series.pull();
    // живо обновяване на часовника и автоматично продължаване след подновен лимит
    setInterval(async () => {
      const [view, id] = location.hash.slice(1).split('/');
      if (view === 'project' && id && Pipeline.isRunning(id)) { const p = await Pipeline.load(id); const lt = $('#liveTimer'); if (lt) lt.textContent = liveTimerText(p); }
    }, 1000);
    setInterval(async () => {
      for (const p of await DB.listProjects()) {
        // само ако е включено в Настройки; иначе чака ти да натиснеш „Продължи“ (напр. след като пренесеш редактиран файл)
        if (Settings.get().autoResume && p.status === 'waiting' && p.resumeAt && Date.now() > p.resumeAt + 5 * 60000 && !Pipeline.isRunning(p.id)) Pipeline.run(p.id);
      }
    }, 60000); // последните речници от общата библиотека
  }

  return { init, download, renderProject };
})();

document.addEventListener('DOMContentLoaded', App.init);

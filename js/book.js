// Четене и сглобяване на EPUB и TXT, без да се пипа оформлението.
// Принцип: превежда се само текстът в "блоковете" (абзаци, заглавия...).
// Вътрешното форматиране (курсив, удебелен, връзки, картинки, <br>) се
// заменя с маркери <t1>…</t1> и <x2/>, които преводачът запазва, а после
// се връщат обратно на мястото им.
const Book = (() => {
  const XHTML_NS = 'http://www.w3.org/1999/xhtml';
  const BLOCK = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'blockquote', 'dd', 'dt', 'td', 'th',
    'figcaption', 'caption', 'div', 'section', 'article', 'aside', 'header', 'footer', 'pre', 'address',
    'center', 'table', 'tbody', 'thead', 'tfoot', 'tr', 'ul', 'ol', 'dl', 'figure', 'nav', 'main', 'body', 'hr']);
  const SKIP = new Set(['script', 'style', 'svg', 'math', 'head', 'title', 'code']);
  const VOID = new Set(['br', 'img', 'hr', 'wbr', 'image']);
  const LETTER = /\p{L}/u;

  const ln = (n) => (n.localName || n.nodeName || '').toLowerCase();
  const hasText = (n) => LETTER.test(n.textContent || '');
  const isBlock = (n) => n.nodeType === 1 && BLOCK.has(ln(n));
  function hasBlockDesc(el) {
    for (const d of el.getElementsByTagName('*')) if (BLOCK.has(ln(d))) return true;
    return false;
  }

  // ---------- блокове ----------
  function collectBlocks(root) {
    const out = [];
    const doc = root.ownerDocument;
    (function walk(container) {
      let run = [];
      const flush = () => {
        if (run.length && run.some((n) => (n.nodeType === 1 || n.nodeType === 3 || n.nodeType === 4) && hasText(n))) {
          const span = doc.createElementNS(container.namespaceURI || XHTML_NS, 'span');
          span.setAttribute('data-btr', '1');
          container.insertBefore(span, run[0]);
          run.forEach((n) => span.appendChild(n));
          out.push(span);
        }
        run = [];
      };
      for (const n of [...container.childNodes]) {
        if (n.nodeType === 1) {
          const name = ln(n);
          if (SKIP.has(name)) { flush(); continue; }
          if (isBlock(n)) {
            flush();
            if (hasBlockDesc(n)) walk(n);
            else if (hasText(n)) out.push(n);
          } else if (hasBlockDesc(n)) { flush(); walk(n); } else run.push(n);
        } else if (n.nodeType === 3 || n.nodeType === 4) run.push(n);
        else if (run.length) run.push(n);
      }
      flush();
    })(root);
    return out;
  }

  // Елемент -> текст с маркери. Връща и карта на маркерите.
  function toMarked(el) {
    let n = 0;
    const map = {};
    const kinds = {};
    const rec = (node) => {
      let s = '';
      for (const c of node.childNodes) {
        if (c.nodeType === 3 || c.nodeType === 4) s += c.nodeValue;
        else if (c.nodeType === 1) {
          const k = ++n;
          const name = ln(c);
          if (SKIP.has(name) || VOID.has(name) || !hasText(c)) {
            map[k] = { v: true, node: c };
            s += `<x${k}/>`;
          } else {
            map[k] = { v: false, node: c };
            kinds[k] = name;
            s += `<t${k}>` + rec(c) + `</t${k}>`;
          }
        }
      }
      return s;
    };
    const marked = rec(el).replace(/\s+/g, ' ').trim();
    return { marked, map, kinds };
  }

  const MARK_RE = /(<\/?t\d+>|<x\d+\/>)/;
  // Моделът понякога изкривява маркерите („</2>“, „< t2 >“, „<x3>“) — оправяме ги, за да не излизат в текста
  const repairMarks = (s) => String(s || '')
    .replace(/<\s*(\/?)\s*t?\s*(\d+)\s*>/gi, '<$1t$2>')
    .replace(/<\s*x\s*(\d+)\s*\/?\s*>/gi, '<x$1/>');
  const stripMarks = (s) => repairMarks(s).replace(/<\/?t\d+>|<x\d+\/>/g, '').replace(/\s+/g, ' ').trim();

  function validMarks(tokens, map) {
    const stack = [];
    for (const tok of tokens) {
      let m;
      if ((m = tok.match(/^<t(\d+)>$/))) { if (!map[m[1]] || map[m[1]].v) return false; stack.push(m[1]); }
      else if ((m = tok.match(/^<\/t(\d+)>$/))) { if (stack.pop() !== m[1]) return false; }
      else if ((m = tok.match(/^<x(\d+)\/>$/))) { if (!map[m[1]] || !map[m[1]].v) return false; }
    }
    return stack.length === 0;
  }

  // Кавички, които в оригинала стоят отделно от думите (<x1/> = „““), не минават през преводача и биха
  // излезли английски. Отварящата става тире за реплика, затварящата се маха; около заглавие/отделна дума — „ “.
  function fixHiddenQuotes(el, hidden) {
    const items = [];
    (function walk(n, hid) {
      if (n.nodeType === 3 || n.nodeType === 4) items.push({ n, hid });
      else for (const c of n.childNodes) walk(c, hid || hidden.has(c));
    })(el, false);
    const mark = (t) => t.hid && /\S/.test(t.n.nodeValue) && /^[\s“”".,!?…—–-]+$/.test(t.n.nodeValue); // само препинателни знаци
    if (!items.some(mark)) return;
    let before = '', title = false;
    items.forEach((t, i) => {
      const v = t.n.nodeValue;
      if (!mark(t)) { before += v; return; }
      const rest = items.slice(i + 1).map((x) => x.n.nodeValue).join('');
      let out = '';
      for (let j = 0; j < v.length; j++) {
        const c = v[j];
        const prev = (before + out).trimEnd(), after = v.slice(j + 1) + rest;
        const open = c === '“' || (c === '"' && !title && /(^|[\s(—–])$/.test(before + out) && /^\S/.test(after));
        if (open) {
          const m = after.match(/^([^“”"]*)[”"]([\s\S]*)$/);
          if (/[—–„(]$/.test(prev) || /^\s*[—–„]/.test(after)) continue;
          if (m && (prev || m[2].trim()) && !/[.,!?…—–-]\s*$/.test(m[1])) { title = true; out += '„'; }
          else out += (prev && !/\s$/.test(before + out) ? ' ' : '') + '— ';
        } else if (c === '”' || c === '"') {
          if (title) { title = false; out += '“'; }
          else out = out.replace(/[—–]\s*$/, '…'); // прекъсната реплика: „—”“ -> „…“
        } else if (/[.,]/.test(c) && /[.,!?…]$/.test(prev)) continue; // да няма двойна точка
        // скритото „?”“/„!”“/„…”“, когато преводачът вече е сложил свой знак преди или след маркера:
        // „Точно сега?<x/>“ -> не „??“; „Гледаш ме<x/>.“ -> не „..“ (27011, 17.12.2026)
        else if (/[!?…]/.test(c) && /[.,!?…]$/.test(before.trimEnd())) continue;
        else if (/[.,!?…]/.test(c) && /^[”"“\s]*[.,!?…]/.test(after.slice(v.length - j - 1))) continue;
        else if (/[—–]/.test(c) && (/[—–]$/.test(prev) || /^\s*[—–]/.test(after))) continue; // да няма двойно тире
        else if (c === ',' && /^[”"]?\s*[—–]/.test(after)) continue; // „Не,” — каза“ -> „Не — каза“
        else out += c;
      }
      t.n.nodeValue = out;
      before += out;
    });
  }

  // Слага преведения текст обратно в елемента, със същото форматиране.
  function applyMarked(el, translated, quotes) {
    const { map } = toMarked(el);
    const doc = el.ownerDocument;
    const shallow = {}, deep = {};
    for (const k in map) {
      if (map[k].v) deep[k] = map[k].node.cloneNode(true);
      else shallow[k] = map[k].node.cloneNode(false);
    }
    translated = repairMarks(translated);
    const tokens = translated.split(MARK_RE).filter((t) => t !== '');
    while (el.firstChild) el.removeChild(el.firstChild);
    const usedX = new Set(), hidden = new Set();
    if (validMarks(tokens, map)) {
      const stack = [el];
      for (const tok of tokens) {
        let m;
        const top = stack[stack.length - 1];
        if ((m = tok.match(/^<t(\d+)>$/))) { const node = shallow[m[1]].cloneNode(false); top.appendChild(node); stack.push(node); }
        else if (/^<\/t\d+>$/.test(tok)) stack.pop();
        else if ((m = tok.match(/^<x(\d+)\/>$/))) { const x = deep[m[1]].cloneNode(true); top.appendChild(x); hidden.add(x); usedX.add(m[1]); }
        else top.appendChild(doc.createTextNode(tok));
      }
    } else {
      el.appendChild(doc.createTextNode(stripMarks(translated)));
    }
    if (quotes) fixHiddenQuotes(el, hidden);
    // картинки/бележки, които преводачът е изпуснал, не бива да изчезват
    for (const k in deep) {
      if (!usedX.has(k) && ln(deep[k]) !== 'br' && ln(deep[k]) !== 'wbr') el.appendChild(deep[k]);
    }
    if (el.getAttribute && el.getAttribute('data-btr')) {
      const parent = el.parentNode;
      while (el.firstChild) parent.insertBefore(el.firstChild, el);
      parent.removeChild(el);
    }
  }

  // ---------- XML помощници ----------
  function parseXml(str, type = 'application/xml') {
    return new DOMParser().parseFromString(str, type);
  }
  function parseXhtml(str) {
    let doc = parseXml(str, 'application/xhtml+xml');
    if (doc.getElementsByTagName('parsererror').length) {
      doc = parseXml(str, 'text/html');
      doc.__html = true;
    }
    return doc;
  }
  function serialize(doc, original) {
    let s = new XMLSerializer().serializeToString(doc.__html ? doc.documentElement : doc);
    const prolog = original.match(/^\s*(<\?xml[^>]*\?>)/);
    if (doc.__html) s = '<!DOCTYPE html>\n' + s;
    if (prolog && !s.trimStart().startsWith('<?xml')) s = prolog[1] + '\n' + s;
    return s;
  }
  function resolvePath(base, href) {
    const parts = (base + href).split('/');
    const out = [];
    for (const p of parts) {
      if (p === '..') out.pop();
      else if (p !== '.' && p !== '') out.push(p);
    }
    return out.join('/');
  }
  function zipFile(zip, path) {
    return zip.file(path) || zip.file(decodeURIComponent(path)) || zip.file(encodeURI(path));
  }
  const byTag = (doc, tag) => [...doc.getElementsByTagNameNS('*', tag)];

  // ---------- EPUB ----------
  async function openEpub(ab) {
    const zip = await JSZip.loadAsync(ab);
    const cont = zipFile(zip, 'META-INF/container.xml');
    if (!cont) throw new Error('Това не изглежда като валиден EPUB (липсва META-INF/container.xml).');
    const opfPath = byTag(parseXml(await cont.async('string')), 'rootfile')[0].getAttribute('full-path');
    const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
    const opfStr = await zipFile(zip, opfPath).async('string');
    const opf = parseXml(opfStr);
    const manifest = {};
    for (const it of byTag(opf, 'item')) {
      manifest[it.getAttribute('id')] = {
        href: resolvePath(opfDir, decodeURIComponent(it.getAttribute('href') || '')),
        type: it.getAttribute('media-type') || '',
        props: it.getAttribute('properties') || '',
      };
    }
    const spineEl = byTag(opf, 'spine')[0];
    const docs = [];
    for (const ref of byTag(opf, 'itemref')) {
      const it = manifest[ref.getAttribute('idref')];
      if (it && /html|xml/.test(it.type) && !docs.includes(it.href)) docs.push(it.href);
    }
    const navItem = Object.values(manifest).find((i) => /\bnav\b/.test(i.props));
    if (navItem && !docs.includes(navItem.href)) docs.push(navItem.href);
    const ncxId = spineEl && spineEl.getAttribute('toc');
    const ncxItem = (ncxId && manifest[ncxId]) || Object.values(manifest).find((i) => i.type === 'application/x-dtbncx+xml');
    const text = (tag) => { const e = byTag(opf, tag)[0]; return e ? e.textContent.trim() : ''; };
    return { zip, opfPath, opfStr, opf, docs, ncxPath: ncxItem ? ncxItem.href : null, meta: { title: text('title'), author: text('creator') } };
  }

  function ncxTextEls(ncx) {
    return byTag(ncx, 'text').filter((t) => hasText(t));
  }

  // Рекламни/пиратски надписи, които се махат от книгата (не се превеждат и не влизат в готовия файл)
  const JUNK_RE = /^\s*(https?:\/\/)?(www\.)?oceanofpdf\.com\/?\s*$/i;
  // кратки рекламни редове, вмъкнати в главите („Look up Lokepub on Google for your next book.“)
  const AD_RE = /\blokepub\b/i;
  const isAd = (plain) => (plain || '').length < 200 && AD_RE.test(plain || '');
  // next = текстът на следващия абзац: рекламата идва с кратко подзаглавие точно преди нея
  // („Billionaire romances for the weekend.“, „Prefer vampires to billionaires?“) — кратък ред без кавички/реплика
  const isJunk = (plain, next) => JUNK_RE.test(plain || '') || isAd(plain)
    || (next !== undefined && isAd(next) && !isAd(plain) && (plain || '').trim().length > 0 && (plain || '').trim().length < 60 && !/["“”„«»—–]/.test(plain || ''));

  // Извлича всички блокове за превод от EPUB.
  async function extractEpub(ab) {
    const ep = await openEpub(ab);
    const docs = [];
    const blocks = [];
    for (let d = 0; d < ep.docs.length; d++) {
      const f = zipFile(ep.zip, ep.docs[d]);
      if (!f) continue;
      const doc = parseXhtml(await f.async('string'));
      const body = byTag(doc, 'body')[0] || doc.documentElement;
      const els = collectBlocks(body);
      let title = '';
      const plains = els.map((el) => stripMarks(toMarked(el).marked));
      els.forEach((el, i) => {
        const { marked, kinds } = toMarked(el);
        const plain = plains[i];
        if (isJunk(plain, plains[i + 1])) return;
        if (!title && /^h[1-4]$/.test(ln(el))) title = plain;
        blocks.push({ id: `${d}:${i}`, d: docs.length, src: marked, plain, fm: kinds, tr: '', st: 'new', h: /^h[1-6]$/.test(ln(el)) });
      });
      docs.push({ path: ep.docs[d], title: title || (els[0] ? stripMarks(toMarked(els[0]).marked).slice(0, 50) : ep.docs[d].split('/').pop()), di: d });
    }
    if (ep.ncxPath && zipFile(ep.zip, ep.ncxPath)) {
      const ncx = parseXml(await zipFile(ep.zip, ep.ncxPath).async('string'));
      const tEls = ncxTextEls(ncx);
      if (tEls.length) {
        tEls.forEach((t, i) => blocks.push({ id: `ncx:${i}`, d: docs.length, src: t.textContent.trim(), plain: t.textContent.trim(), fm: {}, tr: '', st: 'new', h: true }));
        docs.push({ path: ep.ncxPath, title: 'Съдържание (меню на четеца)', di: 'ncx' });
      }
    }
    return { meta: ep.meta, docs, blocks };
  }

  async function buildEpub(ab, project) {
    const ep = await openEpub(ab);
    const tr = {};
    for (const b of project.blocks) if (b.tr) tr[b.id] = b.mdl === 'оригинал' ? b.tr : Punct.polish(b.tr);
    const keep = new Set(project.blocks.filter((b) => b.mdl === 'оригинал').map((b) => b.id)); // оставени на английски
    const files = {};
    for (let d = 0; d < ep.docs.length; d++) {
      const f = zipFile(ep.zip, ep.docs[d]);
      if (!f) continue;
      const orig = await f.async('string');
      const doc = parseXhtml(orig);
      const body = byTag(doc, 'body')[0] || doc.documentElement;
      const els = collectBlocks(body);
      const plains = els.map((el) => stripMarks(toMarked(el).marked));
      els.forEach((el, i) => { if (isJunk(plains[i], plains[i + 1])) { if (el.parentNode) el.parentNode.removeChild(el); return; } const t = tr[`${d}:${i}`]; if (t) applyMarked(el, t, !keep.has(`${d}:${i}`)); else if (el.getAttribute('data-btr')) applyMarked(el, toMarked(el).marked); });
      const root = doc.documentElement;
      if (root.hasAttribute('lang')) root.setAttribute('lang', 'bg');
      if (root.hasAttributeNS('http://www.w3.org/XML/1998/namespace', 'lang')) root.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:lang', 'bg');
      files[f.name] = serialize(doc, orig);
    }
    if (ep.ncxPath && zipFile(ep.zip, ep.ncxPath)) {
      const nf = zipFile(ep.zip, ep.ncxPath);
      const orig = await nf.async('string');
      const ncx = parseXml(orig);
      ncxTextEls(ncx).forEach((t, i) => { const v = tr[`ncx:${i}`]; if (v) t.textContent = stripMarks(v); });
      files[nf.name] = serialize(ncx, orig);
    }
    // метаданни: език и (по желание) преведено заглавие
    const opf = ep.opf;
    byTag(opf, 'language').forEach((l) => { l.textContent = 'bg'; });
    const tb = project.analysis && project.analysis.title_bg;
    if (tb && project.useTitleBg !== false) { const t = byTag(opf, 'title')[0]; if (t) t.textContent = tb; }
    files[zipFile(ep.zip, ep.opfPath).name] = serialize(opf, ep.opfStr);

    const out = new JSZip();
    out.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
    for (const name of Object.keys(ep.zip.files)) {
      const f = ep.zip.files[name];
      if (name === 'mimetype' || f.dir) continue;
      // рекламни/излишни файлове от сайтовете за книги („oceanofpdf.com“): .com/.exe и т.н. изглеждат като програми и Gmail спира писмото
      if (/oceanofpdf/i.test(name) || /\.(com|exe|bat|cmd|scr|js|vbs|msi|lnk|pif)$/i.test(name)) continue;
      if (files[name] !== undefined) out.file(name, files[name]);
      else out.file(name, await f.async('uint8array'));
    }
    return out.generateAsync({ type: 'blob', mimeType: 'application/epub+zip', compression: 'DEFLATE', compressionOptions: { level: 6 } });
  }

  // ---------- TXT ----------
  function decodeTxt(ab) {
    let s;
    try { s = new TextDecoder('utf-8', { fatal: true }).decode(ab); } catch { s = new TextDecoder('windows-1252').decode(ab); }
    return s.replace(/^﻿/, '');
  }
  function splitTxt(text) {
    text = text.replace(/\r\n?/g, '\n');
    let parts = text.split(/(\n[ \t]*\n\s*)/);
    const lines = text.split('\n').length;
    if (parts.length / 2 < lines / 15) parts = text.split(/(\n+)/); // абзаци само с единичен нов ред
    const segs = [];
    for (let i = 0; i < parts.length; i += 2) segs.push({ text: parts[i], sep: parts[i + 1] || '' });
    return segs;
  }
  const CHAPTER_RE = /^\s*(chapter|part|book|prologue|epilogue|interlude|глава|част)\b|^\s*(\d+|[IVXLC]+)\.?\s*$/i;

  function extractTxt(ab, fileName) {
    const segs = splitTxt(decodeTxt(ab));
    const docs = [{ title: 'Начало', di: 0 }];
    const blocks = [];
    let count = 0;
    segs.forEach((s, i) => {
      const plain = s.text.replace(/\s+/g, ' ').trim();
      if (!LETTER.test(plain) || isJunk(plain, segs[i + 1] ? segs[i + 1].text.replace(/\s+/g, ' ').trim() : undefined)) return;
      const head = plain.length < 80 && CHAPTER_RE.test(plain);
      if ((head && count > 0) || count >= 80) { docs.push({ title: head ? plain : `Продължение (${docs.length + 1})`, di: docs.length }); count = 0; }
      if (head && count === 0) docs[docs.length - 1].title = plain;
      blocks.push({ id: `t:${i}`, d: docs.length - 1, src: plain, plain, fm: {}, tr: '', st: 'new', h: head });
      count++;
    });
    return { meta: { title: fileName.replace(/\.txt$/i, ''), author: '' }, docs, blocks };
  }

  function buildTxt(ab, project) {
    const segs = splitTxt(decodeTxt(ab));
    const tr = {};
    for (const b of project.blocks) if (b.tr) tr[b.id] = stripMarks(b.mdl === 'оригинал' ? b.tr : Punct.polish(b.tr));
    const out = segs.map((s, i) => isJunk(s.text.replace(/\s+/g, ' ').trim(), segs[i + 1] ? segs[i + 1].text.replace(/\s+/g, ' ').trim() : undefined) ? s.sep : (tr[`t:${i}`] !== undefined ? s.text.match(/^\s*/)[0] + tr[`t:${i}`] + s.text.match(/\s*$/)[0] : s.text) + s.sep).join('');
    return new Blob([out], { type: 'text/plain;charset=utf-8' });
  }

  return { extractEpub, buildEpub, extractTxt, buildTxt, stripMarks, MARK_RE, isJunk };
})();

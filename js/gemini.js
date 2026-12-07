// Връзка с Gemini API (безплатния ключ от Google AI Studio).
const Gemini = (() => {
  const BASE = 'https://generativelanguage.googleapis.com/v1beta';
  const SAFETY = ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'HARM_CATEGORY_DANGEROUS_CONTENT']
    .map((category) => ({ category, threshold: 'BLOCK_NONE' }));
  const BLOCK_REASONS = new Set(['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_SAFETY']);

  class QuotaError extends Error { constructor(msg, daily, retryMs) { super(msg); this.daily = daily; this.retryMs = retryMs; } }
  class BlockedError extends Error {}
  class TooLongError extends Error {}
  class OverloadedError extends Error {}
  class ModelGoneError extends Error { constructor(msg, suggested) { super(msg); this.suggested = suggested; } }

  const exhausted = new Map(); // модел -> кога е изчерпан дневният лимит
  const sick = new Map(); // модел -> кога е бил претоварен/не е отговорил
  const isSick = (m) => { const t = sick.get(m); return t && Date.now() - t < 20 * 60 * 1000; };
  const gone = new Set(); // спрени от Google модели
  const isExhausted = (m) => { if (gone.has(m)) return true; const t = exhausted.get(m); return t && Date.now() - t < 60 * 60 * 1000; };
  // Лимитите са на ключ: при нов ключ забравяме кои модели са били изчерпани/претоварени със стария.
  let curKey = null;
  function useKey(key) {
    if (!key || key === curKey) return;
    if (curKey !== null) { exhausted.clear(); sick.clear(); console.info('Нов ключ: забравям старите лимити'); }
    curKey = key;
  }

  let lastCall = 0;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function throttle(delaySec) {
    const wait = lastCall + delaySec * 1000 - Date.now();
    if (wait > 0) await sleep(wait);
    lastCall = Date.now();
  }

  async function listModels(key) {
    useKey(key);
    const r = await fetch(`${BASE}/models?pageSize=1000`, { headers: { 'x-goog-api-key': key } });
    const j = await r.json();
    if (!r.ok) throw new Error((j.error && j.error.message) || `HTTP ${r.status}`);
    return (j.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent') && /gemini/.test(m.name)
        && !/image|tts|audio|live|embedding|robotics|computer-use|vision/.test(m.name))
      .map((m) => ({ id: m.name.replace(/^models\//, ''), label: m.displayName || m.name, out: m.outputTokenLimit }));
  }

  // най-новият "flash" модел (добро качество + щедър безплатен лимит).
  // От Gemini 4 Google кръщава моделите на химични елементи; „hydrogen“ е наследникът на Flash
  // и (към 12.2026) единственият Gemini 4 с безплатен лимит. Argon/Carbon/Neon са платени.
  const FLASH = /flash|hydrogen/;
  function pickDefaults(models) {
    const ver = (id) => { const m = id.match(/gemini-(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : 0; };
    const stable = (id) => !/exp|preview|latest|\d{3,}/.test(id);
    const sort = (arr) => arr.sort((a, b) => ver(b.id) - ver(a.id) || stable(b.id) - stable(a.id));
    const flash = sort(models.filter((m) => FLASH.test(m.id) && !/lite/.test(m.id)));
    const lite = sort(models.filter((m) => /flash-lite/.test(m.id)));
    return { model: flash[0] && flash[0].id, fallback: (flash[1] || lite[0] || {}).id, ranked: [...flash, ...lite].map((m) => m.id) };
  }

  function thinkingFor(model) {
    if (/2\.5-flash/.test(model)) return { thinkingBudget: 0 };
    if (/gemini-[3-9]/.test(model)) return { thinkingLevel: 'low' };
    return null;
  }

  // Едно извикване. Връща {text, finish, blocked}.
  // счупени знаци (половин емоджи, управляващи символи) от книгата карат Gemini да върне „invalid argument“
  const clean = (s) => (s || '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]|[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '');

  async function generate({ key, model, system, prompt, json, schema, search, temperature = 0.4, maxTokens = 32768, delay = 6, timeoutSec = 300 }) {
    useKey(key);
    prompt = clean(prompt); system = system && clean(system);
    let fixes = 0; // опити да се поправи отговор „Request contains an invalid argument“
    const body = {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      safetySettings: SAFETY,
      generationConfig: { temperature, maxOutputTokens: maxTokens },
    };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (json) { body.generationConfig.responseMimeType = 'application/json'; if (schema) body.generationConfig.responseSchema = schema; }
    if (search) body.tools = [{ google_search: {} }];
    const th = thinkingFor(model);
    if (th) body.generationConfig.thinkingConfig = th;

    let tries = 0;
    for (;;) {
      await throttle(delay);
      let r, j;
      try {
        // ако моделът „заспи“ и не отговаря, не чакаме безкрайно
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutSec * 1000);
        try {
          r = await fetch(`${BASE}/models/${model}:generateContent`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body), signal: ctrl.signal,
          });
          j = await r.json().catch(() => ({}));
        } finally { clearTimeout(timer); }
      } catch (e) {
        if (e.name === 'AbortError') { sick.set(model, Date.now()); throw new OverloadedError(`Моделът ${model} не отговори навреме.`); }
        if (++tries > 5) throw new Error('Няма връзка с интернет или Gemini не отговаря.');
        await sleep(5000 * tries); continue;
      }
      if (r.ok) {
        const pf = j.promptFeedback && j.promptFeedback.blockReason;
        const c = (j.candidates || [])[0];
        const finish = c && c.finishReason;
        const text = c && c.content && c.content.parts ? c.content.parts.filter((p) => !p.thought && p.text).map((p) => p.text).join('') : '';
        return { text, finish, blocked: !!pf || BLOCK_REASONS.has(finish) || (!c && !text) };
      }
      const msg = (j.error && j.error.message) || `HTTP ${r.status}`;
      if (r.status === 400 && body.generationConfig.thinkingConfig && /think/i.test(msg)) { delete body.generationConfig.thinkingConfig; continue; }
      if (r.status === 429) {
        const details = (j.error && j.error.details) || [];
        const daily = details.some((d) => (d.violations || []).some((v) => /PerDay/i.test(v.quotaId || ''))) || /per day|daily/i.test(msg);
        if (daily) { exhausted.set(model, Date.now()); throw new QuotaError(`Дневният безплатен лимит за ${model} е изчерпан.`, true); }
        const ri = details.find((d) => d.retryDelay);
        const ms = ri ? parseFloat(ri.retryDelay) * 1000 + 1000 : 30000;
        if (++tries > 8) throw new QuotaError('Gemini постоянно отказва заради лимит на заявките.', false);
        await sleep(ms); continue;
      }
      if (r.status === 503 || /high demand|overloaded/i.test(msg)) {
        if (++tries <= 2) { await sleep(6000 * tries); continue; }
        sick.set(model, Date.now());
        throw new OverloadedError(`Моделът ${model} е претоварен в момента.`);
      }
      if (r.status >= 500 && ++tries <= 6) { await sleep(8000 * tries); continue; }
      if ([400, 403, 404].includes(r.status) && /no longer available|not found|not supported|deprecated|retired|discontinued/i.test(msg) && !/API key/i.test(msg)) {
        const sug = (msg.match(/models\/[\w.-]*\w/g) || []).map((x) => x.slice(7)).filter((x) => x !== model);
        gone.add(model);
        throw new ModelGoneError(msg, sug[sug.length - 1]);
      }
      if (r.status === 400 && /API key/i.test(msg)) throw new Error('Gemini ключът е невалиден. Провери го в Настройки.');
      // Общото „invalid argument“ не казва какво не харесва моделът: пробваме без настройката за мислене,
      // после с по-малък таван за отговора (някои модели имат по-нисък), после без JSON схемата.
      if (r.status === 400 && /invalid argument/i.test(msg) && fixes < 3) {
        fixes++;
        console.warn(`Gemini ${model}: ${msg} — опит ${fixes} с по-прости настройки`);
        if (body.generationConfig.thinkingConfig) { delete body.generationConfig.thinkingConfig; continue; }
        if (body.generationConfig.maxOutputTokens > 8192) { body.generationConfig.maxOutputTokens = 8192; continue; }
        if (body.generationConfig.responseSchema) { delete body.generationConfig.responseSchema; continue; }
      }
      throw new Error(`Gemini (${model}): ${msg}`);
    }
  }

  // Кратка проба: отговаря ли моделът бързо в момента?
  async function ping(key, model, sec = 25) {
    useKey(key);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), sec * 1000);
    try {
      const body = { contents: [{ role: 'user', parts: [{ text: 'Say OK' }] }], generationConfig: { maxOutputTokens: 20 } };
      const th = thinkingFor(model); if (th) body.generationConfig.thinkingConfig = th;
      const send = () => fetch(`${BASE}/models/${model}:generateContent`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body), signal: ctrl.signal });
      let r = await send();
      // моделът не приема настройката за мислене („invalid argument“) -> пробваме без нея, той сам по себе си работи
      if (r.status === 400 && body.generationConfig.thinkingConfig) { delete body.generationConfig.thinkingConfig; r = await send(); }
      if (r.status === 429) { const t = await r.text(); if (/PerDay|per day/i.test(t)) exhausted.set(model, Date.now()); }
      if (!r.ok) sick.set(model, Date.now());
      return r.ok;
    } catch { sick.set(model, Date.now()); return false; } finally { clearTimeout(timer); }
  }

  function parseJSON(text) {
    let t = (text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    try { return JSON.parse(t); } catch {}
    const a = t.search(/[[{]/);
    const b = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
    if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
    throw new SyntaxError('Неразбираем отговор');
  }

  return { listModels, pickDefaults, generate, ping, parseJSON, isExhausted, isSick, QuotaError, BlockedError, TooLongError, ModelGoneError, OverloadedError };
})();

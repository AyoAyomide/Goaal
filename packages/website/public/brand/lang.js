/* The language of the website's pages. The text in the HTML is English. For other languages this
   fetches /brand/lang/<code>.json, which maps each English text to its translation, and swaps the
   text in place. It uses the app's saved choice (goaal_locale), or else the browser's language. */
(() => {
  const KEY = 'goaal_locale';
  const CODES = ['en', 'es', 'zh-CN', 'de', 'fr', 'pt-BR', 'ja', 'ko', 'hi', 'ar', 'id', 'ru', 'it', 'tr'];
  const ATTRIBUTES = ['aria-label', 'title'];
  // Names, IDs, commands, pictures and the language names stay as they are.
  const FIXED = 'script, style, svg, code, [translate="no"]';
  const WORD = /\p{L}{2}/u;

  // The same rules as matchLocale in packages/app/src/i18n/index.ts.
  function match(raw) {
    const lower = String(raw || '').trim().toLowerCase();
    if (!lower) return null;
    const exact = CODES.find(code => code.toLowerCase() === lower);
    if (exact) return exact;
    const base = lower.split('-')[0];
    if (base === 'zh') return 'zh-CN';
    if (base === 'pt') return 'pt-BR';
    return CODES.includes(base) ? base : null;
  }

  function preferred() {
    let saved = null;
    try { saved = match(localStorage.getItem(KEY)); } catch { /* storage is off */ }
    if (saved) return saved;
    for (const language of navigator.languages || [navigator.language]) {
      const found = match(language);
      if (found) return found;
    }
    return 'en';
  }

  const hasText = node => Array.from(node.childNodes).some(child => child.nodeType === 3 && child.data.trim());
  const isFixed = node => node.matches(FIXED);

  // "Read the <0>guide</0> <1/>": inner elements become numbers, so a translation can move them, but can't add any.
  function source(element, parts) {
    let text = '';
    for (const child of element.childNodes) {
      if (child.nodeType === 3) text += child.data.replace(/\s+/g, ' ');
      if (child.nodeType !== 1) continue;
      const index = parts.push(child) - 1;
      const inner = isFixed(child) ? '' : source(child, parts);
      text += WORD.test(inner) || /<\d/.test(inner) ? `<${index}>${inner}</${index}>` : `<${index}/>`;
    }
    return text;
  }

  function fill(element, text, parts) {
    const root = document.createDocumentFragment();
    const open = [{ node: root }];
    for (const piece of text.split(/(<\/?\d+\/?>)/)) {
      const tag = piece.match(/^<(\/?)(\d+)(\/?)>$/);
      if (!tag) {
        if (piece) open[open.length - 1].node.append(piece);
      } else if (tag[1]) {
        const { node, target } = open.pop();
        target.replaceChildren(node);
      } else {
        const target = parts[Number(tag[2])];
        open[open.length - 1].node.append(target);
        if (!tag[3]) open.push({ node: document.createDocumentFragment(), target });
      }
    }
    element.replaceChildren(root);
  }

  const texts = new Map(); // element -> { key, parts, values }
  const labels = []; // { element, name, key }

  function collect(element) {
    if (isFixed(element)) return;
    for (const name of ATTRIBUTES) {
      const key = element.getAttribute(name);
      if (key && WORD.test(key)) labels.push({ element, name, key });
    }
    if (hasText(element)) {
      const parts = [];
      const key = source(element, parts).trim();
      if (WORD.test(key)) {
        texts.set(element, { key, parts });
        element.querySelectorAll('[aria-label], [title]').forEach(inner => {
          if (inner.closest(FIXED)) return;
          for (const name of ATTRIBUTES) {
            const label = inner.getAttribute(name);
            if (label && WORD.test(label)) labels.push({ element: inner, name, key: label });
          }
        });
        return;
      }
    }
    for (const child of element.children) collect(child);
  }
  collect(document.body);
  const title = document.title;

  const staticLocale = match(document.documentElement.getAttribute('data-static-locale'));
  let code = staticLocale || 'en';
  let catalog = {};
  const translate = (key, values) => ((Object.hasOwn(catalog, key) && catalog[key]) || key).replace(/\{(\w+)\}/g, (all, name) => values?.[name] ?? all);

  function show(element) {
    const { key, parts, values } = texts.get(element);
    fill(element, translate(key, values), parts);
  }

  function showAll() {
    for (const element of texts.keys()) show(element);
    for (const { element, name, key } of labels) element.setAttribute(name, translate(key));
    document.title = translate(title);
    document.documentElement.lang = code;
    document.documentElement.dir = code === 'ar' ? 'rtl' : 'ltr';
    document.dispatchEvent(new CustomEvent('goaal-language', { detail: code }));
  }

  let wanted = code;
  async function use(next, save) {
    wanted = match(next) || 'en';
    const target = wanted;
    if (save) try { localStorage.setItem(KEY, target); localStorage.setItem(`${KEY}_at`, String(Date.now())); } catch { /* storage is off */ }
    if (staticLocale && save && target !== staticLocale) {
      const rest = '/' + location.pathname.replace(new RegExp(`^/${staticLocale}(?=/|$)`), '').replace(/^\/+/, '');
      location.href = (target === 'en' ? rest : `/${target}${rest}`) + location.search + location.hash;
      return;
    }
    let loaded = {};
    if (target !== 'en') {
      try {
        const response = await fetch(`/brand/lang/${target}.json`);
        if (!response.ok) return;
        loaded = await response.json();
      } catch { return; } // Offline: the page stays as it is.
    }
    if (target !== wanted) return; // Another language was chosen while this one loaded.
    code = target;
    catalog = loaded;
    if (!staticLocale) showAll();
    else document.dispatchEvent(new CustomEvent('goaal-language', { detail: code }));
  }

  window.goaalLanguage = {
    get code() { return code; },
    preferred,
    choose: next => use(next, true),
    // For text that a script changes: say(element, 'English text', { n: 3 }).
    say(element, key, values) {
      texts.set(element, { key, parts: [], values });
      show(element);
    },
    label(element, name, key) {
      const known = labels.find(item => item.element === element && item.name === name);
      if (known) known.key = key;
      else labels.push({ element, name, key });
      element.setAttribute(name, translate(key));
    },
    // The English text of an element, also while another language shows.
    source: element => texts.get(element)?.key ?? element.textContent.trim(),
    // Every English text on this page (see tests/language.spec.ts).
    keys: () => [...new Set([title, ...labels.map(item => item.key), ...[...texts.values()].map(item => item.key)])],
  };
  if (staticLocale) void use(staticLocale, false);
  else if (preferred() !== 'en') void use(preferred(), false);
})();

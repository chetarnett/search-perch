/* search-perch — photo → product match → Craigslist ad
 * No API key. research.js reads the photos on the phone (barcodes, label text,
 * object type); web.js looks up matching products online; this file runs the flow.
 */
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const MAX_PHOTOS = 7;
const MAX_EDGE = 2000;
const TITLE_LIMIT = 70;
const SETTINGS_KEY = 'searchPerch.settings';
const LAST_AD_KEY = 'searchPerch.lastAd';
const LAST_RESEARCH_KEY = 'searchPerch.lastResearch';

const DEFAULTS = {
  location: 'Hillsboro, OR',
  clSite: 'portland',
  payments: ['Cash', 'Venmo', 'Zelle'],
  carrier: 'USPS',
  shipDays: '1–2',
  delivery: 'both',
  email: '',
  helperUrl: ''
};

let settings = loadSettings();
Web.setHelper(settings.helperUrl);

const state = {
  photos: [],       // {id, blob, url}
  result: null,     // {matches[], raw, notes[]}
  match: null,      // selected, enriched product
  included: [],
  pricing: null,
  priceEdited: false,
  adLocation: '',   // location for this ad
  runId: 0
};

/* ---------- storage ---------- */
function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; }
  catch { return { ...DEFAULTS }; }
}
function saveSettings() { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {} }
function loadLastAd() { try { return JSON.parse(localStorage.getItem(LAST_AD_KEY) || 'null'); } catch { return null; } }

/* ---------- helpers ---------- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};
const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
const roundPrice = (n) => n >= 100 ? Math.round(n / 5) * 5 : Math.max(1, Math.round(n));
const titleCase = (s) => String(s || '').replace(/\b[a-z]/g, c => c.toUpperCase());
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const median = (arr) => { const a = [...arr].sort((x, y) => x - y); return a.length ? a[Math.floor((a.length - 1) / 2)] : null; };
const brief = (s, n = 160) => { s = clean(s); return s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + '…' : s; };

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2400);
}
function showError(id, msg) { const el = $(id); el.textContent = msg || ''; el.hidden = !msg; }

/* ---------- screens ---------- */
const STEP_ORDER = ['photos', 'matches', 'details', 'ad'];
function show(name) {
  $$('[data-screen]').forEach(s => { s.hidden = s.dataset.screen !== name; });
  const stepName = { searching: 'matches', gathering: 'details' }[name] || name;
  const idx = STEP_ORDER.indexOf(stepName);
  $$('.steps li').forEach((li, i) => {
    li.classList.toggle('on', i === idx);
    li.classList.toggle('done', idx > -1 && i < idx);
  });
  window.scrollTo(0, 0);
}

/* ---------- settings ---------- */
function fillSettingsForm() {
  $('#location').value = settings.location;
  $('#clSite').value = settings.clSite;
  $('#carrier').value = settings.carrier;
  $('#shipDays').value = settings.shipDays;
  $('#email').value = settings.email;
  $('#delivery_default').value = settings.delivery;
  $('#helperUrl').value = settings.helperUrl;
  $$('#payments .chip').forEach(c => c.classList.toggle('on', settings.payments.includes(c.dataset.val)));
}
function readSettingsForm() {
  settings.location = clean($('#location').value) || DEFAULTS.location;
  settings.clSite = $('#clSite').value.toLowerCase().replace(/[^a-z0-9-]/g, '') || DEFAULTS.clSite;
  settings.carrier = $('#carrier').value;
  settings.shipDays = $('#shipDays').value;
  settings.email = $('#email').value.trim();
  settings.delivery = $('#delivery_default').value;
  settings.helperUrl = $('#helperUrl').value.trim();
  settings.payments = $$('#payments .chip.on').map(c => c.dataset.val);
  Web.setHelper(settings.helperUrl);
  saveSettings();
}

/* ---------- photos ---------- */
function loadImageEl(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
    img.src = url;
  });
}
async function prepareImage(file) {
  let src;
  try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { src = await loadImageEl(file); }
  const w = src.width || src.naturalWidth, h = src.height || src.naturalHeight;
  const scale = Math.min(1, MAX_EDGE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d').drawImage(src, 0, 0, canvas.width, canvas.height);
  if (src.close) src.close();
  return new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('encode')), 'image/jpeg', 0.85));
}
async function addFiles(fileList) {
  let skipped = 0;
  for (const f of [...fileList]) {
    if (state.photos.length >= MAX_PHOTOS) { skipped++; continue; }
    try {
      const blob = await prepareImage(f);
      state.photos.push({ id: Date.now() + Math.random(), blob, url: URL.createObjectURL(blob) });
    } catch { toast("Couldn't read one of those photos"); }
    renderPhotos();
  }
  if (skipped) toast(`Only ${MAX_PHOTOS} photos allowed — ${skipped} skipped`);
  renderPhotos();
}
function renderPhotos() {
  $('#photoGrid').innerHTML = state.photos.map((p, i) => `
    <div class="thumb">
      <img src="${p.url}" alt="Photo ${i + 1}">
      ${i === 0 ? '<span class="cover">MAIN</span>' : `<button type="button" class="make-cover" data-cover="${i}" aria-label="Make photo ${i + 1} the main photo"></button>`}
      <button type="button" class="x" data-remove="${i}" aria-label="Remove photo ${i + 1}">×</button>
    </div>`).join('');
  const n = state.photos.length;
  $('#photoCount').textContent = n ? `${n} of ${MAX_PHOTOS} · tap a photo to make it the main one` : `0 of ${MAX_PHOTOS}`;
  $('#dropLabel').textContent = n ? (n >= MAX_PHOTOS ? 'Photo limit reached' : 'Add more photos') : 'Take or choose photos';
  $('#dropZone').classList.toggle('compact', n > 0);
  $('#dropZone').classList.toggle('full', n >= MAX_PHOTOS);
  $('#searchBtn').disabled = n === 0;
  $('#sharePhotosBtn').hidden = n === 0;
}

/* ---------- links ---------- */
function researchLinks(q) {
  const e = encodeURIComponent(q);
  return [
    ['eBay sold', `https://www.ebay.com/sch/i.html?_nkw=${e}&LH_Sold=1&LH_Complete=1`],
    ['Marketplace', `https://www.facebook.com/marketplace/search/?query=${e}`],
    ['Craigslist', `https://${settings.clSite || DEFAULTS.clSite}.craigslist.org/search/sss?query=${e}`],
    ['Google', `https://www.google.com/search?q=${e}`]
  ];
}
const linkHtml = (links) => links.map(([label, url]) =>
  `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)} ↗</a>`).join('');

/* ---------- candidates ---------- */
function makeMatch(m) {
  return {
    source: m.source || 'guess', upc: clean(m.upc),
    brand: clean(m.brand), product_name: clean(m.product_name), model: clean(m.model), year: clean(m.year),
    key_feature: clean(m.key_feature), color_material: clean(m.color_material), size_dimensions: clean(m.size_dimensions),
    category: clean(m.category), description: clean(m.description), images: m.images || [],
    offers: m.offers || [], low_recorded: m.low_recorded || null, high_recorded: m.high_recorded || null,
    query: clean(m.query), found: m.found || '', enriched: !!m.enriched
  };
}
function displayName(m) {
  const showModel = m.model && !m.product_name.toUpperCase().includes(m.model.toUpperCase()) && m.source !== 'web';
  return [m.brand, m.product_name, showModel ? m.model : ''].filter(Boolean).join(' ') || m.query;
}
function priceRange(m) {
  const p = m.offers.map(o => o.price).filter(Boolean).sort((a, b) => a - b);
  if (!p.length) [m.low_recorded, m.high_recorded].forEach(x => x && p.push(x));
  if (!p.length) return null;
  p.sort((a, b) => a - b);
  return { lo: p[0], hi: p[p.length - 1], median: median(m.offers.map(o => o.price).filter(Boolean)) || p[0] };
}

// Search queries from what was read on the phone, best first
function buildQueries(r, hint) {
  const qs = [];
  const brand = r.brands[0] || '', model = r.models[0] || '', label = r.labels[0];
  const add = (q, found, extra = {}) => { q = clean(q); if (q && !qs.some(x => x.q.toLowerCase() === q.toLowerCase())) qs.push({ q, found, ...extra }); };
  const readOn = (list) => `Read on label: ${list.map(x => `“${x}”`).join(', ')}`;
  const looks = (l) => `Photo looks like: ${l.label} (${Math.round(l.probability * 100)}%)`;
  if (hint) {
    const extra = model && !hint.toUpperCase().includes(model) ? ' ' + model : '';
    add(hint + extra, 'From your note' + (extra ? ' + model read on label' : ''));
  }
  if (brand && model) add(`${brand} ${model}`, readOn([brand, model]), { brand, model, name: label ? titleCase(label.label) : '' });
  r.models.forEach(m => add(brand ? `${brand} ${m}` : m, readOn([m]), { brand, model: m }));
  if (brand && label) add(`${brand} ${label.label}`, `${readOn([brand])} · ${looks(label)}`, { brand, name: titleCase(label.label) });
  r.brands.slice(1).forEach(b => label && add(`${b} ${label.label}`, `${readOn([b])} · ${looks(label)}`, { brand: b, name: titleCase(label.label) }));
  r.labels.forEach(l => add(brand ? `${brand} ${l.label}` : l.label, looks(l), { brand, name: titleCase(l.label) }));
  if (brand && !qs.length) add(brand, readOn([brand]), { brand });
  return qs;
}

async function findCandidates(r, hint, step) {
  const out = [], seenKey = new Set(), notes = [];
  const push = (m) => {
    const k = (m.upc || displayName(m)).toLowerCase();
    if (!k || seenKey.has(k) || out.length >= 5) return;
    seenKey.add(k); out.push(m);
  };

  step('web', 'run', 'Looking up products online');
  // 1. Barcodes → exact product
  for (const code of r.barcodes.slice(0, 2)) {
    try {
      const p = await Web.lookupBarcode(code);
      if (p) push(makeMatch({ ...p, found: `Matched barcode ${code}`, enriched: true }));
      else push(makeMatch({ brand: r.brands[0], product_name: 'Item', query: code, found: `Barcode ${code} (not in the product database; eBay and Google can search by number)` }));
    } catch (e) { notes.push(e.message); push(makeMatch({ product_name: `Barcode ${code}`, query: code, found: 'Barcode read on item' })); }
  }
  // 2. Search the product database with the best 2 queries
  const queries = buildQueries(r, hint);
  for (const q of queries.slice(0, 2)) {
    if (out.length >= 5) break;
    try {
      const items = await Web.searchProducts(q.q);
      items.slice(0, 3).forEach(p => push(makeMatch({ ...p, found: `Found online for “${q.q}”` })));
    } catch (e) { notes.push(e.message); break; }
  }
  // 3. Fill remaining slots with the phone's own guesses
  queries.forEach(q => push(makeMatch({ brand: q.brand, model: q.model, product_name: q.name || (q.brand || q.model ? '' : q.q), query: q.q, found: q.found })));
  const webCount = out.filter(m => m.source === 'web').length;
  step('web', webCount ? 'done' : 'skip', webCount ? `Found ${webCount} product${webCount === 1 ? '' : 's'} online` : 'No products found online');
  return { matches: out, notes };
}

/* ---------- research flow ---------- */
const STEPS = [
  ['barcode', 'Scanning for barcodes'],
  ['text', 'Reading labels and model numbers'],
  ['classify', 'Recognizing the object'],
  ['web', 'Looking up products online']
];
function stepUpdate(k, status, text) {
  const li = $(`#progressList li[data-k="${k}"]`);
  if (!li) return;
  li.className = status;
  if (text) li.textContent = text;
}
async function runResearch() {
  showError('#photoError', '');
  const runId = ++state.runId;
  $('#progressList').innerHTML = STEPS.map(([k, label]) => `<li data-k="${k}">${esc(label)}</li>`).join('');
  $('#searchStatus').textContent = 'Researching your item…';
  show('searching');
  const hint = clean($('#hint').value);
  const step = (k, st, txt) => { if (runId === state.runId) stepUpdate(k, st, txt); };
  try {
    const r = await Research.run(state.photos, hint, step);
    if (runId !== state.runId) return;
    const { matches, notes } = await findCandidates(r, hint, step);
    if (runId !== state.runId) return;
    state.result = { matches, raw: { brands: r.brands, models: r.models, labels: r.labels, barcodes: r.barcodes }, notes: [...r.notes, ...notes] };
    try { localStorage.setItem(LAST_RESEARCH_KEY, JSON.stringify(state.result)); } catch {}
    renderMatches();
    show('matches');
  } catch (e) {
    if (runId !== state.runId) return;
    show('photos');
    showError('#photoError', 'Research failed: ' + e.message);
  }
}

async function addOwnSearch() {
  const q = clean($('#ownQuery').value);
  if (!q) { $('#ownQuery').focus(); return; }
  const btn = $('[data-action="own-search"]');
  btn.disabled = true; btn.textContent = '…';
  state.result ||= { matches: [], raw: { brands: [], models: [], labels: [], barcodes: [] }, notes: [] };
  let found = [];
  try { found = (await Web.searchProducts(q)).slice(0, 4).map(p => makeMatch({ ...p, found: `Found online for “${q}”` })); }
  catch (e) { toast(e.message); }
  const b = Research.findBrands(q)[0] || '';
  const own = makeMatch({ brand: b, product_name: b ? clean(q.replace(new RegExp(reEsc(b), 'i'), '')) : q, query: q, found: 'Your search' });
  const all = [...found, own, ...state.result.matches];
  const seen = new Set();
  state.result.matches = all.filter(m => { const k = (m.upc || displayName(m)).toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 5);
  $('#ownQuery').value = '';
  btn.disabled = false; btn.textContent = 'Search';
  renderMatches();
}

function renderMatches() {
  const { matches, raw, notes } = state.result;
  const bits = [];
  if (raw.labels?.[0]) bits.push(`it looks like a ${raw.labels[0].label}`);
  if (raw.brands?.length || raw.models?.length) bits.push(`we read ${[...raw.brands, ...raw.models].map(x => `“${x}”`).join(', ')}`);
  $('#itemSummary').textContent = (bits.length ? `From your photos, ${bits.join(' and ')}. ` : '') + 'Tap "This is it" on the right one.';
  const problems = [...new Set((notes || []).filter(n => /download|unavailable|timed out|limit|error|unreadable|fetch|abort/i.test(n)))];
  $('#researchNote').hidden = !problems.length;
  $('#researchNote').textContent = problems.length ? `Some lookups didn't work (${problems.join('; ')}). You can still type what it is above.` : '';

  const yourPhoto = state.photos[0]?.url;
  if (!matches.length) {
    $('#matchList').innerHTML = `<div class="card"><p>Nothing readable in the photos. Type what it is above (brand + model works best), add a close-up of the label and research again, or try <a href="https://lens.google.com/" target="_blank" rel="noopener noreferrer">Google Lens ↗</a>.</p></div>`;
    return;
  }
  $('#matchList').innerHTML = matches.map((m, i) => {
    const img = m.images[0];
    const pr = priceRange(m);
    const sub = [m.source === 'web' && m.model ? `Model ${m.model}` : '', m.key_feature].filter((x, j, a) => x && a.indexOf(x) === j).join(' · ');
    const priceTxt = pr ? (pr.lo === pr.hi ? `${money(pr.lo)} new` : `${money(pr.lo)}–${money(pr.hi)} new`) : '';
    const desc = m.description ? brief(m.description) : '';
    return `
      <article class="match">
        <div class="m-top">
          <div class="m-imgwrap">
            ${img ? `<img class="m-img" src="${esc(img)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.onerror=null;this.src='${esc(yourPhoto || '')}';this.classList.add('yours')">`
                  : yourPhoto ? `<img class="m-img yours" src="${esc(yourPhoto)}" alt=""><small>Your photo</small>` : ''}
            <span class="rank">${i + 1}</span>
          </div>
          <div>
            <h3>${esc(displayName(m))}</h3>
            ${sub ? `<p class="sub">${esc(sub)}</p>` : ''}
            <p class="m-price${priceTxt ? '' : ' none'}">${priceTxt ? esc(priceTxt) : 'Price: tap a search below'}</p>
          </div>
        </div>
        ${desc ? `<p class="desc">${esc(desc)}</p>` : ''}
        <p class="found">${esc(m.found)}</p>
        <div class="links">${linkHtml(researchLinks(m.query || displayName(m)).slice(0, 3))}</div>
        <button type="button" class="btn primary" data-pick="${i}">This is it</button>
      </article>`;
  }).join('') + `<p class="hint">Not sure what it is? Upload the main photo to <a href="https://lens.google.com/" target="_blank" rel="noopener noreferrer">Google Lens ↗</a>, or open it in the Photos app and tap "Look Up", then type what it is above.</p>`;
}

/* ---------- gather product data for the chosen match ---------- */
function sameProduct(a, b) {
  const norm = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (a.model && b.model && norm(a.model) === norm(b.model)) return true;
  if (a.brand && b.brand && norm(a.brand) !== norm(b.brand)) return false;
  const words = (s) => new Set(String(s || '').toLowerCase().split(/\W+/).filter(w => w.length > 2));
  const wa = words(displayName(a) + ' ' + a.query), wb = words(displayName(b));
  let hit = 0; wa.forEach(w => wb.has(w) && hit++);
  return hit >= Math.min(2, wa.size);
}
function merge(base, extra) {
  const m = { ...base };
  for (const k of ['brand', 'product_name', 'model', 'key_feature', 'color_material', 'size_dimensions', 'category', 'description', 'upc']) {
    if (!m[k] && extra[k]) m[k] = extra[k];
  }
  if (!m.images.length) m.images = extra.images || [];
  if (!m.offers.length) m.offers = extra.offers || [];
  m.low_recorded ||= extra.low_recorded; m.high_recorded ||= extra.high_recorded;
  return m;
}
async function gather(match) {
  let m = makeMatch(match);
  if (m.enriched) return m;
  try {
    if (m.upc && (!m.offers.length || !m.size_dimensions)) {
      const full = await Web.lookupBarcode(m.upc);
      if (full) m = merge(m, full);
    } else if (m.source !== 'web') {
      const q = m.query || displayName(m);
      const items = await Web.searchProducts(q);
      const hit = items.find(p => sameProduct(m, p));
      if (hit) {
        m = merge({ ...m, product_name: hit.product_name || m.product_name, key_feature: hit.key_feature || m.key_feature }, hit);
        m.found = `Details found online for “${q}”`;
        m.source = 'web';
      }
    }
  } catch (e) { m.gatherError = e.message; }
  m.enriched = true;
  return m;
}
async function pickMatch(i) {
  const chosen = state.result.matches[i];
  $('#gatherWhat').textContent = displayName(chosen);
  show('gathering');
  const m = await gather(chosen);
  state.result.matches[i] = m;
  startDetails(m);
}

/* ---------- pricing ---------- */
function parsePrices(s) {
  return String(s || '').split(/[^\d.]+/).map(parseFloat).filter(n => Number.isFinite(n) && n > 0 && n < 100000);
}
function computePricing() {
  const comps = parsePrices($('#compPrices').value).sort((a, b) => a - b);
  const newPrice = num($('#newPrice').value);
  const pct = (p) => comps[Math.min(comps.length - 1, Math.max(0, Math.round((comps.length - 1) * p)))];
  let low, mid, high, basis;
  if (comps.length >= 3) { low = pct(0.15); mid = pct(0.5); high = pct(0.85); basis = 'sold'; }
  else if (comps.length === 2) { low = comps[0]; high = comps[1]; mid = (low + high) / 2; basis = 'sold'; }
  else if (comps.length === 1) { mid = comps[0]; low = mid * 0.8; high = mid * 1.15; basis = 'sold'; }
  else if (newPrice) { low = newPrice * 0.4; mid = newPrice * 0.55; high = newPrice * 0.7; basis = 'retail'; }
  else return null;
  return { low: roundPrice(low), mid: roundPrice(mid), high: roundPrice(Math.max(high, mid)), newPrice, n: comps.length, basis };
}
function suggestedForCondition(cond) {
  const p = state.pricing;
  if (!p) return null;
  switch (cond) {
    case 'New with tags': return { key: 'high', value: p.newPrice ? roundPrice(Math.max(p.high, p.newPrice * 0.8)) : roundPrice(p.high * 1.1) };
    case 'Like New': return { key: 'high', value: p.high };
    case 'For Parts': return { key: 'parts', value: roundPrice(p.low * 0.35) };
    default: return { key: 'mid', value: p.mid };
  }
}
function setPrice(v, presetKey = null) {
  v = Math.max(0, Math.round(Number(v) || 0));
  $('#price').value = v || '';
  const range = $('#priceRange');
  if (v > Number(range.max)) range.max = String(Math.ceil(v * 1.25));
  range.value = v;
  $$('.preset').forEach(b => b.classList.toggle('on', b.dataset.key === presetKey));
  $('#priceShow').textContent = v ? money(v) : '—';
}
function applySuggestion() {
  const s = suggestedForCondition($('#condition .chip.on')?.dataset.val);
  if (s) setPrice(s.value, s.key);
}
function renderPricing() {
  state.pricing = computePricing();
  const p = state.pricing;
  const range = $('#priceRange'), presets = $('#pricePresets'), basis = $('#priceBasis');
  $('#priceShow').parentElement.querySelector('small').textContent = state.priceEdited ? 'Your price' : 'Suggested price';
  if (!p) {
    range.max = '500';
    presets.innerHTML = '';
    basis.textContent = 'No price found online for this item. Tap "Edit price" to set one; the sold-price searches there show what it goes for.';
    if (!state.priceEdited) setPrice(0);
    return;
  }
  const top = Math.max(p.high * 1.5, p.newPrice || 0, 50);
  range.max = String(Math.ceil(top / 10) * 10);
  range.step = top > 400 ? '5' : '1';
  presets.innerHTML = [['low', 'Quick sale', p.low], ['mid', 'Fair', p.mid], ['high', 'Top', p.high]]
    .map(([k, label, v]) => `<button type="button" class="preset" data-key="${k}" data-val="${v}"><b>${money(v)}</b><small>${label}</small></button>`).join('');
  basis.textContent = (p.basis === 'sold'
    ? `From ${p.n} sold price${p.n === 1 ? '' : 's'} you entered (${money(p.low)}–${money(p.high)}).`
    : `About 40–70% of the ${money(p.newPrice)} new price found online.`) +
    ' Adjusts for the condition you pick.';
  if (!state.priceEdited) applySuggestion();
}
function renderOffers() {
  const m = state.match;
  const offers = m.offers || [];
  const rows = offers.map(c => `
    <li>
      <span>${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">${esc(c.source || c.title || 'Store')}</a>` : esc(c.source || c.title || 'Store')}
        <small>${esc(c.condition || 'New')}</small></span>
      <b>${money(c.price)}</b>
    </li>`);
  if (m.low_recorded && m.high_recorded) rows.push(`<li><span>Price history<small>lowest–highest recorded</small></span><b>${money(m.low_recorded)}–${money(m.high_recorded)}</b></li>`);
  $('#compsBox').hidden = !rows.length;
  $('#compsList').innerHTML = rows.join('');
}

/* ---------- details ---------- */
const FIELD_DEFS = [
  ['brand', 'fBrand', 'Brand', ''],
  ['model', 'fModel', 'Model #', 'Usually on a sticker underneath or on the back'],
  ['color_material', 'fColor', 'Color / material', 'e.g. Black / stainless steel'],
  ['size_dimensions', 'fSize', 'Size / dimensions', 'L x W x H, clothing size, or capacity'],
  ['key_feature', 'fKey', 'Key feature for the title', 'e.g. 5 Qt, Size M, 27-inch']
];
function startDetails(match) {
  state.match = match;
  state.priceEdited = false;
  state.adLocation = settings.location;

  // reset choices
  $$('#condition .chip, #flawChips .chip').forEach(c => c.classList.remove('on'));
  $$('#works button').forEach(b => b.classList.toggle('on', b.dataset.val === 'tested'));
  $('#origBox').checked = false;
  $('#flawText').value = '';
  showError('#detailsError', '');

  // all fields
  $('#fBrand').value = match.brand;
  $('#fName').value = match.product_name || (match.brand || match.model ? '' : match.query);
  $('#fModel').value = match.model;
  $('#fYear').value = match.year;
  $('#fKey').value = match.key_feature;
  $('#fColor').value = match.color_material;
  $('#fSize').value = match.size_dimensions;
  $('#itemDetails').open = false;

  renderWebCard();
  renderMissing();

  // included
  const name = displayName(match);
  state.included = [{ label: name || 'The item itself', on: true }];
  renderIncluded();

  // price
  const pr = priceRange(match);
  $('#compPrices').value = '';
  $('#newPrice').value = pr ? String(Math.round(pr.median)) : '';
  $('#priceEdit').hidden = true;
  $('#editPriceBtn').textContent = 'Edit price';
  updatePriceLinks();
  renderOffers();
  setPrice(0);
  renderPricing();

  // delivery + location
  setDelivery(settings.delivery);
  $('#locEdit').hidden = true;
  renderLocation();

  show('details');
}
function renderWebCard() {
  const m = state.match;
  const rows = [
    ['Brand', m.brand], ['Model', m.model], ['Color', m.color_material], ['Size', m.size_dimensions], ['Category', m.category]
  ].filter(r => r[1]);
  const img = m.images[0] || state.photos[0]?.url;
  const webFound = m.source === 'web';
  $('#webCard').innerHTML = `
    <div class="m-top">
      ${img ? `<img class="m-img${m.images[0] ? '' : ' yours'}" src="${esc(img)}" alt="" referrerpolicy="no-referrer">` : ''}
      <div>
        <h3>${esc(displayName(m))}</h3>
        ${m.description ? `<p class="desc">${esc(brief(m.description, 200))}</p>` : ''}
      </div>
    </div>
    ${rows.length ? `<ul>${rows.map(([k, v]) => `<li><span>${k}</span>${esc(v)}</li>`).join('')}</ul>` : ''}
    <p class="src">${webFound ? 'Filled in from product data found online.' : m.gatherError ? `Couldn't reach the product database (${esc(m.gatherError)}).` : 'No product data found online, so fill in what you know below.'}
      <button type="button" class="btn link inline" data-action="edit-all">Edit</button></p>`;
}
function renderMissing() {
  const missing = FIELD_DEFS.filter(([, id]) => !clean($('#' + id).value));
  $('#missingCard').hidden = !missing.length;
  $('#missingFields').innerHTML = missing.map(([, id, label, ph]) => `
    <label class="field missing-field"><span>${esc(label)}</span>
      <input type="text" data-mirror="${id}" placeholder="${esc(ph)}"></label>`).join('');
}
function priceQuery() {
  return [clean($('#fBrand').value), clean($('#fName').value), clean($('#fModel').value)].filter(Boolean).join(' ') || state.match?.query || '';
}
function updatePriceLinks() {
  const q = priceQuery();
  $('#priceLinks').innerHTML = q ? linkHtml(researchLinks(q).slice(0, 3)) : '';
}
function renderIncluded() {
  $('#included').innerHTML = state.included.map((it, i) => `
    <label><input type="checkbox" data-inc="${i}" ${it.on ? 'checked' : ''}><span>${esc(it.label)}</span></label>`).join('');
}

/* ---------- delivery + location ---------- */
function setDelivery(v) {
  $$('#delivery button').forEach(b => b.classList.toggle('on', b.dataset.val === v));
  renderLocation();
}
function currentDelivery() { return $('#delivery button.on')?.dataset.val || settings.delivery; }
function renderLocation() {
  const loc = state.adLocation || settings.location;
  $('#locShow').textContent = loc;
  const d = currentDelivery();
  $('.loc-row').hidden = d === 'ship';
  const pickup = `Pickup near ${loc} (${joinPayments(settings.payments)})`;
  const ship = `ships via ${settings.carrier} in ${settings.shipDays} business day${settings.shipDays === '1' ? '' : 's'}`;
  $('#deliverySummary').textContent = { pickup: `${pickup}. No shipping.`, both: `${pickup}, or ${ship}.`, ship: `Shipping only: ${ship}.` }[d];
}
async function useHere(inputId, btn) {
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = '…';
  try { $(inputId).value = await Web.currentPlace(); toast('Location found'); }
  catch (e) { toast(e.message); }
  finally { btn.disabled = false; btn.textContent = old; }
}
function applyLocation() {
  const v = clean($('#adLocation').value);
  if (v) {
    state.adLocation = v;
    if ($('#locDefault').checked) { settings.location = v; saveSettings(); toast('Location saved as default'); }
  }
  $('#locEdit').hidden = true;
  renderLocation();
}

/* ---------- ad ---------- */
function joinPayments(list) {
  if (!list.length) return 'Cash';
  const [first, ...rest] = list;
  return rest.length ? `${first} or ${rest.join('/')}` : first;
}
function buildAd() {
  const condition = $('#condition .chip.on')?.dataset.val;
  if (!condition) {
    showError('#detailsError', 'Pick a condition to continue.');
    const box = $('#condition');
    box.classList.add('flash');
    box.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => box.classList.remove('flash'), 1600);
    return;
  }
  if (!$('#locEdit').hidden) applyLocation();
  showError('#detailsError', '');
  const brand = clean($('#fBrand').value);
  let name = clean($('#fName').value);
  const model = clean($('#fModel').value);
  const year = clean($('#fYear').value);
  const key = clean($('#fKey').value);
  const color = clean($('#fColor').value);
  const size = clean($('#fSize').value);
  const works = $('#works button.on')?.dataset.val || 'na';
  const box = $('#origBox').checked;
  const flaws = $$('#flawChips .chip.on').map(c => c.dataset.val);
  const flawText = clean($('#flawText').value);
  const included = state.included.filter(i => i.on).map(i => i.label);
  const price = Math.round(Number($('#price').value) || 0);
  const hasPhotos = state.photos.length > 0;
  const loc = state.adLocation || settings.location;

  if (brand && name.toLowerCase().startsWith(brand.toLowerCase())) name = clean(name.slice(brand.length));
  const productLine = [name, model && !name.toLowerCase().includes(model.toLowerCase()) ? model : ''].filter(Boolean).join(' ');

  // Title: [Brand] [Product Name / Model] – [Key Feature] ([Condition])
  const head = [brand, productLine].filter(Boolean).join(' ') || 'Item';
  const shortHead = [brand, name].filter(Boolean).join(' ') || head;
  const tail = ` (${condition})`;
  const keyPart = key && !head.toLowerCase().includes(key.toLowerCase()) ? ` – ${key}` : '';
  const options = [`${head}${keyPart}${tail}`, keyPart ? `${shortHead}${keyPart}${tail}` : null, `${head}${tail}`, `${shortHead}${tail}`].filter(Boolean);
  const title = options.find(t => t.length <= TITLE_LIMIT) || (shortHead.slice(0, TITLE_LIMIT - tail.length - 1).trim() + '…' + tail);

  const B = '• ';
  const L = [];
  L.push('Overview');
  L.push(`${B}Condition: ${condition}`);
  L.push(`${B}Brand / Model: ${[brand, model || productLine, year].filter(Boolean).join(', ') || '—'}`);
  if (color) L.push(`${B}Color / Material: ${color}`);
  if (size) L.push(`${B}Size / Dimensions: ${size}`);
  L.push('');

  L.push('Condition & Flaws');
  if (condition === 'New with tags') L.push(`${B}Brand new with tags, never used.`);
  const worksLine = { tested: 'Works properly. Tested and fully functional.', untested: 'Not tested. Sold as-is.', broken: 'Does not work. Sold for parts or repair.' }[works];
  if (worksLine) L.push(B + worksLine);
  L.push(B + (box ? 'Includes original packaging.' : 'Original packaging not included.'));
  const realFlaws = flaws.filter(f => f !== 'No notable flaws');
  if (realFlaws.length || flawText) {
    const f = [realFlaws.join(', '), flawText].filter(Boolean).join(' — ');
    L.push(`${B}Flaws: ${f.charAt(0).toUpperCase() + f.slice(1)}${/[.!?]$/.test(f) ? '' : '.'}${hasPhotos ? ' Please see photos.' : ''}`);
  } else if (flaws.includes('No notable flaws')) {
    L.push(`${B}No notable scratches, stains or wear.${hasPhotos ? ' See photos.' : ''}`);
  } else if (hasPhotos) {
    L.push(`${B}Please see photos for exact condition.`);
  }
  L.push('');

  L.push("What's Included");
  (included.length ? included : [head]).forEach(i => L.push(B + i));
  L.push('');

  const delivery = currentDelivery();
  const ship = delivery !== 'pickup', pickup = delivery !== 'ship';
  L.push(delivery === 'pickup' ? 'Pickup' : delivery === 'ship' ? 'Shipping' : 'Shipping & Pickup');
  if (ship) L.push(`${B}Shipping: Ships within ${settings.shipDays} business day${settings.shipDays === '1' ? '' : 's'} via ${settings.carrier} with tracking.`);
  if (pickup && !ship) {
    L.push(`${B}Local Pickup Only: Available near ${loc}. ${joinPayments(settings.payments)} only.`);
    L.push(`${B}No shipping.`);
  } else if (pickup) {
    L.push(`${B}Local Pickup: Available near ${loc}. ${joinPayments(settings.payments)} only.`);
  }
  if (ship && !pickup) L.push(`${B}No local pickup.`);

  const ad = { title, price: price ? String(price) : '', body: L.join('\n').trim(), savedAt: Date.now() };
  try { localStorage.setItem(LAST_AD_KEY, JSON.stringify(ad)); } catch {}
  showAd(ad);
}
function showAd(ad) {
  $('#adTitle').value = ad.title;
  $('#adPrice').value = ad.price ? `$${ad.price}` : '';
  $('#adBody').value = ad.body;
  updateTitleCount();
  $('#sharePhotosBtn').hidden = state.photos.length === 0;
  $('[data-action="back-details"]').hidden = !state.match;
  show('ad');
}
function updateTitleCount() {
  const n = $('#adTitle').value.length;
  const el = $('#titleCount');
  el.textContent = `${n}/${TITLE_LIMIT}`;
  el.style.color = n > TITLE_LIMIT ? 'var(--danger)' : '';
}
function currentAdText(part) {
  const title = $('#adTitle').value.trim();
  const price = $('#adPrice').value.trim();
  const body = $('#adBody').value.trim();
  if (part === 'title') return title;
  if (part === 'body') return body;
  return [title, price ? `Price: ${price.startsWith('$') ? price : '$' + price}` : null, '', body].filter(x => x !== null).join('\n');
}
function persistEditedAd() {
  try {
    localStorage.setItem(LAST_AD_KEY, JSON.stringify({
      title: $('#adTitle').value, price: $('#adPrice').value.replace(/[^0-9.]/g, ''), body: $('#adBody').value, savedAt: Date.now()
    }));
  } catch {}
}
async function copyText(text, label) {
  try { await navigator.clipboard.writeText(text); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', '');
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select(); ta.setSelectionRange(0, text.length);
    document.execCommand('copy');
    ta.remove();
  }
  toast(`${label} copied`);
}
function emailAd() {
  const subject = $('#adTitle').value.trim();
  location.href = `mailto:${encodeURIComponent(settings.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(currentAdText('all'))}`;
}
async function sharePhotos() {
  const files = state.photos.map((p, i) => new File([p.blob], `item-photo-${i + 1}.jpg`, { type: 'image/jpeg' }));
  if (navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ files }); } catch (e) { if (e.name !== 'AbortError') toast("Couldn't open sharing"); }
  } else toast('Photo sharing is not supported in this browser');
}

/* ---------- reset ---------- */
function newItem() {
  state.photos.forEach(p => URL.revokeObjectURL(p.url));
  state.photos = [];
  state.result = null; state.match = null; state.pricing = null;
  $('#hint').value = '';
  showError('#photoError', '');
  renderPhotos();
  goPhotos();
}
function goPhotos() {
  $('#lastAdBtn').hidden = !loadLastAd();
  $('#resumeBtn').hidden = !!state.result || !localStorage.getItem(LAST_RESEARCH_KEY);
  show('photos');
}

/* ---------- events ---------- */
document.addEventListener('click', (e) => {
  const t = e.target.closest('button, [data-action]');
  if (!t) return;

  if (t.dataset.remove !== undefined) {
    const [p] = state.photos.splice(Number(t.dataset.remove), 1);
    if (p) URL.revokeObjectURL(p.url);
    renderPhotos(); return;
  }
  if (t.dataset.cover !== undefined) {
    const [p] = state.photos.splice(Number(t.dataset.cover), 1);
    state.photos.unshift(p);
    renderPhotos(); toast('Main photo updated'); return;
  }
  if (t.dataset.pick !== undefined) { pickMatch(Number(t.dataset.pick)); return; }
  if (t.classList.contains('preset')) { state.priceEdited = true; setPrice(t.dataset.val, t.dataset.key); renderPricingLabel(); return; }

  if (t.classList.contains('chip')) {
    const group = t.parentElement;
    if (group.id === 'condition') {
      $$('.chip', group).forEach(c => c.classList.toggle('on', c === t));
      showError('#detailsError', '');
      if (t.dataset.val === 'For Parts') $$('#works button').forEach(b => b.classList.toggle('on', b.dataset.val === 'broken'));
      if (t.dataset.val === 'New with tags') {
        $('#origBox').checked = true;
        $$('#flawChips .chip').forEach(c => c.classList.toggle('on', c.dataset.val === 'No notable flaws'));
      }
      if (!state.priceEdited) applySuggestion();
    } else if (group.id === 'flawChips') {
      const none = t.dataset.val === 'No notable flaws';
      t.classList.toggle('on');
      if (t.classList.contains('on')) $$('.chip', group).forEach(c => { if (c !== t && (none || c.dataset.val === 'No notable flaws')) c.classList.remove('on'); });
    } else t.classList.toggle('on');
    return;
  }
  if (t.parentElement?.id === 'delivery') { setDelivery(t.dataset.val); return; }
  if (t.parentElement?.id === 'works') { $$('#works button').forEach(b => b.classList.toggle('on', b === t)); return; }

  switch (t.dataset.action) {
    case 'home': goPhotos(); break;
    case 'settings': fillSettingsForm(); show('setup'); break;
    case 'save-settings':
      readSettingsForm();
      toast('Saved');
      if (state.match) { state.adLocation = settings.location; renderLocation(); show('details'); } else goPhotos();
      break;
    case 'locate-settings': useHere('#location', t); break;
    case 'search': runResearch(); break;
    case 'cancel-search': state.runId++; goPhotos(); break;
    case 'own-search': addOwnSearch(); break;
    case 'resume':
      try { state.result = JSON.parse(localStorage.getItem(LAST_RESEARCH_KEY)); } catch {}
      if (state.result) { renderMatches(); show('matches'); }
      break;
    case 'back-photos': goPhotos(); break;
    case 'manual': startDetails(makeMatch({ query: '', enriched: true })); $('#itemDetails').open = true; break;
    case 'edit-all': $('#itemDetails').open = true; $('#itemDetails').scrollIntoView({ behavior: 'smooth', block: 'start' }); break;
    case 'add-included': {
      const v = clean($('#addIncluded').value);
      if (v) { state.included.push({ label: v, on: true }); renderIncluded(); $('#addIncluded').value = ''; }
      break;
    }
    case 'edit-price': {
      const open = $('#priceEdit').hidden;
      $('#priceEdit').hidden = !open;
      t.textContent = open ? 'Done' : 'Edit price';
      if (open) $('#price').focus();
      break;
    }
    case 'reset-price': state.priceEdited = false; renderPricing(); toast('Using suggested price'); break;
    case 'edit-loc':
      $('#adLocation').value = state.adLocation || settings.location;
      $('#locEdit').hidden = false;
      $('#adLocation').focus();
      break;
    case 'locate-ad': useHere('#adLocation', t); break;
    case 'apply-loc': applyLocation(); break;
    case 'build-ad': buildAd(); break;
    case 'copy-all': copyText(currentAdText('all'), 'Ad'); break;
    case 'copy-title': copyText(currentAdText('title'), 'Title'); break;
    case 'copy-body': copyText(currentAdText('body'), 'Description'); break;
    case 'email': emailAd(); break;
    case 'share-photos': sharePhotos(); break;
    case 'back-details': show('details'); break;
    case 'new-item': newItem(); break;
    case 'last-ad': { const ad = loadLastAd(); if (ad) showAd(ad); break; }
  }
});
function renderPricingLabel() {
  $('#priceShow').parentElement.querySelector('small').textContent = state.priceEdited ? 'Your price' : 'Suggested price';
}

$('#photoInput').addEventListener('change', async (e) => {
  if (e.target.files?.length) await addFiles(e.target.files);
  e.target.value = '';
});
$('#included').addEventListener('change', (e) => {
  const i = e.target.dataset.inc;
  if (i !== undefined) state.included[Number(i)].on = e.target.checked;
});
$('#missingFields').addEventListener('input', (e) => {
  const id = e.target.dataset.mirror;
  if (id) { $('#' + id).value = e.target.value; if (id === 'fBrand' || id === 'fModel') updatePriceLinks(); }
});
$('#addIncluded').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('[data-action="add-included"]').click(); } });
$('#ownQuery').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addOwnSearch(); } });
$('#adLocation').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applyLocation(); } });
$('#priceRange').addEventListener('input', (e) => { state.priceEdited = true; setPrice(e.target.value); renderPricingLabel(); });
$('#price').addEventListener('input', (e) => {
  state.priceEdited = true;
  const v = Number(e.target.value) || 0;
  const r = $('#priceRange');
  if (v > Number(r.max)) r.max = String(Math.ceil(v * 1.25));
  r.value = v;
  $('#priceShow').textContent = v ? money(v) : '—';
  $$('.preset').forEach(b => b.classList.remove('on'));
  renderPricingLabel();
});
$('#compPrices').addEventListener('input', () => { state.priceEdited = false; renderPricing(); });
$('#newPrice').addEventListener('input', () => { state.priceEdited = false; renderPricing(); });
['#fBrand', '#fName', '#fModel'].forEach(id => $(id).addEventListener('change', updatePriceLinks));
$('#adTitle').addEventListener('input', () => { updateTitleCount(); persistEditedAd(); });
$('#adBody').addEventListener('input', persistEditedAd);
$('#adPrice').addEventListener('input', persistEditedAd);

/* ---------- start ---------- */
renderPhotos();
goPhotos();

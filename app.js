/* search-perch — photo → product match → Craigslist ad
 * Runs entirely in the browser with no API key. Research happens in research.js
 * (on-device text, barcode and object recognition); prices come from one-tap
 * searches on eBay sold listings, Marketplace and Craigslist.
 */
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const MAX_PHOTOS = 7;
const MAX_EDGE = 2000;         // photos are downscaled to this for speed and memory
const TITLE_LIMIT = 70;        // Craigslist posting-title limit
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
  email: ''
};

let settings = loadSettings();
const state = {
  photos: [],        // {id, blob, url, base64}
  result: null,      // {item_summary, matches[]}
  match: null,       // chosen match (or blank manual one)
  included: [],      // [{label, on}]
  pricing: null,     // {low, mid, high, newPrice, n}
  pricePreset: null,
  runId: 0
};

/* ---------- storage ---------- */
function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; }
  catch { return { ...DEFAULTS }; }
}
function saveSettings() {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch {}
}
function loadLastAd() {
  try { return JSON.parse(localStorage.getItem(LAST_AD_KEY) || 'null'); } catch { return null; }
}

/* ---------- helpers ---------- */
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const num = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : parseFloat(String(v).replace(/[^0-9.]/g, ''));
  return Number.isFinite(n) && n > 0 ? n : null;
};
const money = (n) => '$' + Math.round(n).toLocaleString('en-US');
const safeUrl = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href : null; } catch { return null; } };
const domain = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };
const roundPrice = (n) => n >= 100 ? Math.round(n / 5) * 5 : Math.max(1, Math.round(n));

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}
function showError(id, msg) {
  const el = $(id);
  el.textContent = msg || '';
  el.hidden = !msg;
}

/* ---------- screens ---------- */
const STEP_ORDER = ['photos', 'matches', 'details', 'ad'];
function show(name) {
  $$('[data-screen]').forEach(s => { s.hidden = s.dataset.screen !== name; });
  const stepName = name === 'searching' ? 'matches' : name;
  const idx = STEP_ORDER.indexOf(stepName);
  $$('.steps li').forEach((li, i) => {
    li.classList.toggle('on', i === idx);
    li.classList.toggle('done', idx > -1 && i < idx);
  });
  window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
}

/* ---------- settings screen ---------- */
function fillSettingsForm() {
  $('#location').value = settings.location;
  $('#clSite').value = settings.clSite;
  $('#carrier').value = settings.carrier;
  $('#shipDays').value = settings.shipDays;
  $('#email').value = settings.email;
  $('#delivery_default').value = settings.delivery;
  $$('#payments .chip').forEach(c => c.classList.toggle('on', settings.payments.includes(c.dataset.val)));
}
function readSettingsForm() {
  settings.location = clean($('#location').value) || DEFAULTS.location;
  settings.clSite = $('#clSite').value.toLowerCase().replace(/[^a-z0-9-]/g, '') || DEFAULTS.clSite;
  settings.carrier = $('#carrier').value;
  settings.shipDays = $('#shipDays').value;
  settings.email = $('#email').value.trim();
  settings.delivery = $('#delivery_default').value;
  settings.payments = $$('#payments .chip.on').map(c => c.dataset.val);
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
  const blob = await new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('encode')), 'image/jpeg', 0.85));
  return { blob };
}
async function addFiles(fileList) {
  const files = [...fileList];
  let skipped = 0;
  for (const f of files) {
    if (state.photos.length >= MAX_PHOTOS) { skipped++; continue; }
    try {
      const { blob } = await prepareImage(f);
      state.photos.push({ id: Date.now() + Math.random(), blob, url: URL.createObjectURL(blob) });
    } catch {
      toast("Couldn't read one of those photos");
    }
    renderPhotos();
  }
  if (skipped) toast(`Only ${MAX_PHOTOS} photos allowed — ${skipped} skipped`);
  renderPhotos();
}
function renderPhotos() {
  const grid = $('#photoGrid');
  grid.innerHTML = state.photos.map((p, i) => `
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

/* ---------- research ---------- */
function researchLinks(q) {
  const e = encodeURIComponent(q);
  const cl = settings.clSite || DEFAULTS.clSite;
  return [
    ['eBay sold', `https://www.ebay.com/sch/i.html?_nkw=${e}&LH_Sold=1&LH_Complete=1`],
    ['Marketplace', `https://www.facebook.com/marketplace/search/?query=${e}`],
    ['Craigslist', `https://${cl}.craigslist.org/search/sss?query=${e}`],
    ['Google', `https://www.google.com/search?q=${e}`],
    ['Shopping', `https://www.google.com/search?tbm=shop&q=${e}`]
  ];
}
const linkHtml = (links) => links.map(([label, url]) =>
  `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)} ↗</a>`).join('');

const titleCase = (s) => String(s || '').replace(/\b[a-z]/g, c => c.toUpperCase());

function makeMatch(m) {
  return {
    brand: clean(m.brand), product_name: clean(m.product_name), model: clean(m.model), year: clean(m.year),
    key_feature: clean(m.key_feature), color_material: clean(m.color_material), size_dimensions: clean(m.size_dimensions),
    typical_included: m.typical_included || [], query: clean(m.query), found: m.found || '',
    offers: m.offers || [], new_price: num(m.new_price), source: m.source || ''
  };
}
function fromUpc(code, it) {
  const offers = (it.offers || [])
    .map(o => ({ title: clean(o.title), price: num(o.price), source: clean(o.merchant), url: safeUrl(o.link), condition: clean(o.condition) }))
    .filter(o => o.price).slice(0, 8);
  const newPrices = offers.filter(o => !o.condition || /new/i.test(o.condition)).map(o => o.price).sort((a, b) => a - b);
  const brand = clean(it.brand);
  let name = clean(it.title);
  if (brand && name.toLowerCase().startsWith(brand.toLowerCase())) name = clean(name.slice(brand.length));
  let key = '';
  const dash = name.match(/^(.*\S)\s+[-–|]\s+([^-–|]{2,30})$/);
  if (dash) { name = dash[1]; key = dash[2]; }
  return makeMatch({
    brand, product_name: name, model: it.model, color_material: titleCase(it.color), key_feature: key || titleCase(it.color),
    size_dimensions: clean(it.dimension) || clean(it.size),
    query: clean(it.title) || code, offers, source: 'barcode',
    new_price: newPrices.length ? newPrices[Math.floor(newPrices.length / 2)] : (num(it.highest_recorded_price) || null),
    found: `Matched barcode ${code}`
  });
}
function buildCandidates(r, hint) {
  const out = [], seen = new Set();
  const push = (m) => {
    const k = m.query.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!k || seen.has(k)) return;
    seen.add(k); out.push(m);
  };
  const readOn = (list) => `Read on label: ${list.map(x => `“${x}”`).join(', ')}`;
  const looks = (l) => `Photo looks like: ${l.label} (${Math.round(l.probability * 100)}%)`;
  const brand = r.brands[0] || '', model = r.models[0] || '', label = r.labels[0];

  r.upcItems.forEach(({ code, item }) => push(fromUpc(code, item)));

  if (hint) {
    const hb = Research.findBrands(hint)[0] || '';
    const extra = model && !hint.toUpperCase().includes(model) ? ' ' + model : '';
    push(makeMatch({
      brand: hb, product_name: clean(hb ? hint.replace(new RegExp(hb.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), '') : hint),
      model: extra.trim(), query: hint + extra, found: 'From your note' + (extra ? ` + model read on label` : '')
    }));
  }
  if (brand && model) push(makeMatch({ brand, model, product_name: label ? titleCase(label.label) : '', query: `${brand} ${model}`, found: readOn([brand, model]) }));
  r.barcodes.filter(c => !r.upcItems.some(u => u.code === c)).forEach(code =>
    push(makeMatch({ product_name: brand ? '' : 'Item', brand, query: code, found: `Barcode ${code} (not in the free database, but eBay and Google search by number)` })));
  if (brand && label) push(makeMatch({ brand, product_name: titleCase(label.label), query: `${brand} ${label.label}`, found: `${readOn([brand])} · ${looks(label)}` }));
  r.models.forEach(m => push(makeMatch({ brand, model: m, query: brand ? `${brand} ${m}` : m, found: readOn([m]) })));
  r.brands.slice(1).forEach(b => label && push(makeMatch({ brand: b, product_name: titleCase(label.label), query: `${b} ${label.label}`, found: `${readOn([b])} · ${looks(label)}` })));
  r.labels.forEach(l => push(makeMatch({ brand, product_name: titleCase(l.label), query: brand ? `${brand} ${l.label}` : l.label, found: looks(l) })));
  if (brand && !out.length) push(makeMatch({ brand, query: brand, found: readOn([brand]) }));
  return out.slice(0, 5);
}

const STEPS = [
  ['barcode', 'Scanning for barcodes'],
  ['lookup', 'Looking up barcode'],
  ['text', 'Reading labels and model numbers'],
  ['classify', 'Recognizing the object']
];
function renderProgress() {
  $('#progressList').innerHTML = STEPS.map(([k, label]) => `<li data-k="${k}">${esc(label)}</li>`).join('');
}
function stepUpdate(k, status, text) {
  const li = $(`#progressList li[data-k="${k}"]`);
  if (!li) return;
  li.className = status;
  if (text) li.textContent = text;
}

async function runResearch() {
  showError('#photoError', '');
  const runId = ++state.runId;
  renderProgress();
  $('#searchStatus').textContent = 'Researching your item…';
  show('searching');
  const hint = clean($('#hint').value);
  try {
    const r = await Research.run(state.photos, hint, (k, st, txt) => { if (runId === state.runId) stepUpdate(k, st, txt); });
    if (runId !== state.runId) return; // cancelled
    state.result = { matches: buildCandidates(r, hint), raw: { brands: r.brands, models: r.models, labels: r.labels, barcodes: r.barcodes }, notes: r.notes };
    try { localStorage.setItem(LAST_RESEARCH_KEY, JSON.stringify(state.result)); } catch {}
    renderMatches();
    show('matches');
  } catch (e) {
    if (runId !== state.runId) return;
    show('photos');
    showError('#photoError', 'Research failed: ' + e.message);
  }
}

function addOwnSearch() {
  const q = clean($('#ownQuery').value);
  if (!q) { $('#ownQuery').focus(); return; }
  const b = Research.findBrands(q)[0] || '';
  const m = makeMatch({ brand: b, product_name: b ? clean(q.replace(new RegExp(b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), '')) : q, query: q, found: 'Your search' });
  state.result ||= { matches: [], raw: { brands: [], models: [], labels: [], barcodes: [] }, notes: [] };
  state.result.matches = [m, ...state.result.matches.filter(x => x.query.toLowerCase() !== q.toLowerCase())].slice(0, 5);
  $('#ownQuery').value = '';
  renderMatches();
}

function renderMatches() {
  const { matches, raw, notes } = state.result;
  const bits = [];
  if (raw.labels?.[0]) bits.push(`it looks like a ${raw.labels[0].label}`);
  if (raw.brands?.length || raw.models?.length) bits.push(`we read ${[...raw.brands, ...raw.models].map(x => `“${x}”`).join(', ')}`);
  $('#itemSummary').textContent = (bits.length ? `From your photos, ${bits.join(' and ')}. ` : '') +
    'Tap a search to check it, then tap "This is it" on the right one.';
  const unavailable = (notes || []).filter(n => /download|unavailable|timed out|limit/i.test(n));
  $('#researchNote').hidden = !unavailable.length;
  $('#researchNote').textContent = unavailable.length ? 'Some tools didn’t run (' + unavailable.join('; ') + '). Matches may be thinner; you can type what it is above.' : '';

  if (!matches.length) {
    $('#matchList').innerHTML = `<div class="card"><p>Nothing readable in the photos. Type what it is above (brand + model works best), add a close-up of the label and research again, or try a photo search with <a href="https://lens.google.com/" target="_blank" rel="noopener noreferrer">Google Lens ↗</a>.</p></div>`;
    return;
  }
  $('#matchList').innerHTML = matches.map((m, i) => {
    const name = [m.brand, m.product_name, m.model && !m.product_name.toUpperCase().includes(m.model.toUpperCase()) && m.source !== 'barcode' ? m.model : ''].filter(Boolean).join(' ') || m.query;
    const sub = [m.source === 'barcode' && m.model ? `Model ${m.model}` : '', m.key_feature, m.size_dimensions].filter((x, j, arr) => x && arr.indexOf(x) === j).join(' · ');
    const offerPrices = m.offers.map(o => o.price).sort((a, b) => a - b);
    return `
      <article class="match">
        <header>
          <span class="rank">${i + 1}</span>
          <div>
            <h3>${esc(name)}</h3>
            ${sub ? `<p class="sub">${esc(sub)}</p>` : ''}
          </div>
        </header>
        <p class="found">${esc(m.found)}</p>
        ${offerPrices.length ? `<div class="prices"><span class="pill">Online ${money(offerPrices[0])}–${money(offerPrices[offerPrices.length - 1])}</span></div>` : ''}
        <div class="links">${linkHtml(researchLinks(m.query).slice(0, 4))}</div>
        <button type="button" class="btn primary" data-pick="${i}">This is it</button>
      </article>`;
  }).join('') + `<p class="hint">Not sure what it is? Upload the main photo to <a href="https://lens.google.com/" target="_blank" rel="noopener noreferrer">Google Lens ↗</a>, or open it in the Photos app and tap the "Look Up" icon, then type what it is above.</p>`;
}

/* ---------- pricing ---------- */
function parsePrices(s) {
  return String(s || '').split(/[^\d.]+/).map(parseFloat).filter(n => Number.isFinite(n) && n > 0 && n < 100000);
}
function computePricing() {
  const comps = parsePrices($('#compPrices').value).sort((a, b) => a - b);
  const newPrice = num($('#newPrice').value) || null;
  const pct = (p) => comps[Math.min(comps.length - 1, Math.max(0, Math.round((comps.length - 1) * p)))];
  let low, mid, high, estimated = false;
  if (comps.length >= 3) { low = pct(0.15); mid = pct(0.5); high = pct(0.85); }
  else if (comps.length === 2) { low = comps[0]; high = comps[1]; mid = (low + high) / 2; }
  else if (comps.length === 1) { mid = comps[0]; low = mid * 0.8; high = mid * 1.15; }
  else if (newPrice) { low = newPrice * 0.4; mid = newPrice * 0.55; high = newPrice * 0.7; estimated = true; }
  else return null;
  return { low: roundPrice(low), mid: roundPrice(mid), high: roundPrice(Math.max(high, mid)), newPrice, n: comps.length, estimated };
}
function suggestedForCondition(cond) {
  const p = state.pricing;
  if (!p) return null;
  switch (cond) {
    case 'New with tags': return { key: 'high', value: p.newPrice ? roundPrice(Math.min(Math.max(p.high, p.newPrice * 0.8), p.newPrice)) : p.high };
    case 'Like New': return { key: 'high', value: p.high };
    case 'Good': return { key: 'mid', value: p.mid };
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
  state.pricePreset = presetKey;
  $$('.preset').forEach(b => b.classList.toggle('on', b.dataset.key === presetKey));
}
function renderPricing() {
  state.pricing = computePricing();
  const p = state.pricing;
  const range = $('#priceRange');
  const presets = $('#pricePresets');
  const basis = $('#priceBasis');
  if (!p) {
    range.max = '500';
    presets.innerHTML = '';
    basis.textContent = 'Tap a search above, then type a few prices you see. Search-perch suggests Quick sale, Fair and Top prices from them.';
    return;
  }
  const top = Math.max(p.high * 1.5, p.newPrice || 0, 50);
  range.max = String(Math.ceil(top / 10) * 10);
  range.step = top > 400 ? '5' : '1';
  presets.innerHTML = [['low', 'Quick sale', p.low], ['mid', 'Fair', p.mid], ['high', 'Top', p.high]]
    .map(([k, label, v]) => `<button type="button" class="preset" data-key="${k}" data-val="${v}"><b>${money(v)}</b><small>${label}</small></button>`).join('');
  basis.textContent = (p.estimated
    ? `Estimated from the ${money(p.newPrice)} retail price. Add a few sold prices for a better range.`
    : `From ${p.n} price${p.n === 1 ? '' : 's'} you entered: ${money(p.low)}–${money(p.high)}${p.newPrice ? `, new ${money(p.newPrice)}` : ''}.`) +
    ' Picking a condition adjusts the price.';
  const cond = $('#condition .chip.on')?.dataset.val;
  const s = suggestedForCondition(cond);
  setPrice(s.value, s.key);
}
function renderOffers() {
  const offers = state.match.offers || [];
  $('#compsBox').hidden = !offers.length;
  $('#compsList').innerHTML = offers.map(c => `
    <li>
      <span>${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">${esc(c.title || 'Listing')}</a>` : esc(c.title || 'Listing')}
        <small>${esc([c.source, c.condition].filter(Boolean).join(' · '))}</small></span>
      <b>${money(c.price)}</b>
    </li>`).join('');
}

/* ---------- details ---------- */
function blankMatch() {
  return makeMatch({ query: '' });
}
function startDetails(match, manual = false) {
  state.match = match;
  const name = [match.brand, match.product_name].filter(Boolean).join(' ');
  $('#detailsFor').textContent = manual ? 'Fill in the item details at the bottom, then pick condition and price.' : name;

  // reset choices
  $$('#condition .chip, #flawChips .chip').forEach(c => c.classList.remove('on'));
  $$('#works button').forEach(b => b.classList.toggle('on', b.dataset.val === 'tested'));
  $('#origBox').checked = false;
  $('#flawText').value = '';
  showError('#detailsError', '');

  // included
  const inc = match.typical_included.length ? match.typical_included : [name || 'The item itself'];
  state.included = inc.map(label => ({ label, on: true }));
  renderIncluded();

  // item details
  $('#fBrand').value = match.brand;
  $('#fName').value = match.product_name;
  $('#fModel').value = match.model;
  $('#fYear').value = match.year;
  $('#fKey').value = match.key_feature;
  $('#fColor').value = match.color_material;
  $('#fSize').value = match.size_dimensions;
  $('#itemDetails').open = manual || !match.size_dimensions || !match.color_material;

  // shipping
  setDelivery(settings.delivery);

  // price research
  $('#compPrices').value = '';
  $('#newPrice').value = match.new_price ? String(Math.round(match.new_price)) : '';
  updatePriceLinks();
  renderOffers();
  setPrice(0);
  renderPricing();
  show('details');
}
function priceQuery() {
  return [clean($('#fBrand').value), clean($('#fName').value), clean($('#fModel').value)].filter(Boolean).join(' ') || state.match?.query || '';
}
function updatePriceLinks() {
  const q = priceQuery();
  $('#priceLinks').innerHTML = q ? linkHtml(researchLinks(q).slice(0, 3)) : '';
}
function setDelivery(v) {
  $$('#delivery button').forEach(b => b.classList.toggle('on', b.dataset.val === v));
  renderShipSummary();
}
function currentDelivery() {
  return $('#delivery button.on')?.dataset.val || settings.delivery;
}
function renderShipSummary() {
  const pickup = `Pickup near ${settings.location} (${joinPayments(settings.payments)})`;
  const ship = `ships via ${settings.carrier} in ${settings.shipDays} business day${settings.shipDays === '1' ? '' : 's'}`;
  $('#deliverySummary').textContent = {
    pickup: `${pickup}. No shipping.`,
    both: `${pickup}, or ${ship}.`,
    ship: `Shipping only: ${ship}.`
  }[currentDelivery()];
}
function renderIncluded() {
  $('#included').innerHTML = state.included.map((it, i) => `
    <label><input type="checkbox" data-inc="${i}" ${it.on ? 'checked' : ''}><span>${esc(it.label)}</span></label>`).join('');
}

/* ---------- ad building ---------- */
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

  if (brand && name.toLowerCase().startsWith(brand.toLowerCase())) name = clean(name.slice(brand.length));
  const productLine = [name, model && !name.toLowerCase().includes(model.toLowerCase()) ? model : ''].filter(Boolean).join(' ');

  // Title: [Brand] [Product Name / Model] – [Key Feature] ([Condition])
  const head = [brand, productLine].filter(Boolean).join(' ') || 'Item';
  const shortHead = [brand, name].filter(Boolean).join(' ') || head;
  const tail = ` (${condition})`;
  const options = [
    `${head}${key ? ` – ${key}` : ''}${tail}`,
    key ? `${shortHead} – ${key}${tail}` : null,
    `${head}${tail}`,
    `${shortHead}${tail}`
  ].filter(Boolean);
  let title = options.find(t => t.length <= TITLE_LIMIT)
    || (shortHead.slice(0, TITLE_LIMIT - tail.length - 1).trim() + '…' + tail);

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
  const worksLine = {
    tested: 'Works properly. Tested and fully functional.',
    untested: 'Not tested. Sold as-is.',
    broken: 'Does not work. Sold for parts or repair.'
  }[works];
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
    L.push(`${B}Local Pickup Only: Available near ${settings.location}. ${joinPayments(settings.payments)} only.`);
    L.push(`${B}No shipping.`);
  } else if (pickup) {
    L.push(`${B}Local Pickup: Available near ${settings.location}. ${joinPayments(settings.payments)} only.`);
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
  return [title, price && `Price: ${price.startsWith('$') ? price : '$' + price}`, '', body].filter(x => x !== false && x !== null).join('\n');
}
function persistEditedAd() {
  try {
    localStorage.setItem(LAST_AD_KEY, JSON.stringify({
      title: $('#adTitle').value, price: $('#adPrice').value.replace(/[^0-9.]/g, ''), body: $('#adBody').value, savedAt: Date.now()
    }));
  } catch {}
}

async function copyText(text, label) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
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
  const body = currentAdText('all');
  location.href = `mailto:${encodeURIComponent(settings.email)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}
async function sharePhotos() {
  const files = state.photos.map((p, i) => new File([p.blob], `item-photo-${i + 1}.jpg`, { type: 'image/jpeg' }));
  if (navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ files }); } catch (e) { if (e.name !== 'AbortError') toast("Couldn't open sharing"); }
  } else {
    toast('Photo sharing is not supported in this browser');
  }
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
  if (t.dataset.pick !== undefined) { startDetails(state.result.matches[Number(t.dataset.pick)]); return; }
  if (t.classList.contains('preset')) { setPrice(t.dataset.val, t.dataset.key); return; }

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
      const s = suggestedForCondition(t.dataset.val);
      if (s) setPrice(s.value, s.key);
    } else if (group.id === 'flawChips') {
      const none = t.dataset.val === 'No notable flaws';
      t.classList.toggle('on');
      if (t.classList.contains('on')) {
        $$('.chip', group).forEach(c => {
          if (c !== t && (none || c.dataset.val === 'No notable flaws')) c.classList.remove('on');
        });
      }
    } else {
      t.classList.toggle('on');
    }
    return;
  }
  if (t.parentElement?.id === 'delivery') { setDelivery(t.dataset.val); return; }
  if (t.parentElement?.id === 'works') {
    $$('#works button').forEach(b => b.classList.toggle('on', b === t));
    return;
  }

  switch (t.dataset.action) {
    case 'home': goPhotos(); break;
    case 'settings': fillSettingsForm(); show('setup'); break;
    case 'save-settings':
      readSettingsForm();
      toast('Saved');
      renderShipSummary();
      if (state.match) show('details'); else goPhotos();
      break;
    case 'search': runResearch(); break;
    case 'cancel-search': state.runId++; goPhotos(); break;
    case 'own-search': addOwnSearch(); break;
    case 'resume': {
      try { state.result = JSON.parse(localStorage.getItem(LAST_RESEARCH_KEY)); } catch {}
      if (state.result) { renderMatches(); show('matches'); }
      break;
    }
    case 'back-photos': goPhotos(); break;
    case 'manual': startDetails(blankMatch(), true); break;
    case 'add-included': {
      const v = clean($('#addIncluded').value);
      if (v) { state.included.push({ label: v, on: true }); renderIncluded(); $('#addIncluded').value = ''; }
      break;
    }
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

$('#photoInput').addEventListener('change', async (e) => {
  if (e.target.files?.length) await addFiles(e.target.files);
  e.target.value = '';
});
$('#included').addEventListener('change', (e) => {
  const i = e.target.dataset.inc;
  if (i !== undefined) state.included[Number(i)].on = e.target.checked;
});
$('#addIncluded').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); $('[data-action="add-included"]').click(); }
});
$('#priceRange').addEventListener('input', (e) => setPrice(e.target.value));
$('#price').addEventListener('input', (e) => {
  const v = Number(e.target.value) || 0;
  const r = $('#priceRange');
  if (v > Number(r.max)) r.max = String(Math.ceil(v * 1.25));
  r.value = v;
  state.pricePreset = null;
  $$('.preset').forEach(b => b.classList.remove('on'));
});
$('#compPrices').addEventListener('input', renderPricing);
$('#newPrice').addEventListener('input', renderPricing);
['#fBrand', '#fName', '#fModel'].forEach(id => $(id).addEventListener('change', updatePriceLinks));
$('#ownQuery').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addOwnSearch(); } });
$('#adTitle').addEventListener('input', () => { updateTitleCount(); persistEditedAd(); });
$('#adBody').addEventListener('input', persistEditedAd);
$('#adPrice').addEventListener('input', persistEditedAd);

/* ---------- start ---------- */
renderPhotos();
goPhotos();

/* search-perch — photo → product match → Craigslist ad
 * Runs entirely in the browser. The only network call is to the Anthropic API
 * (vision + web search), using the key the user saves in Settings.
 */
'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const MAX_PHOTOS = 7;
const API_PHOTOS = 3;          // how many photos are sent for identification
const API_MAX_EDGE = 1568;     // Claude's recommended max image edge
const TITLE_LIMIT = 70;        // Craigslist posting-title limit
const SETTINGS_KEY = 'searchPerch.settings';
const LAST_AD_KEY = 'searchPerch.lastAd';

const DEFAULTS = {
  apiKey: '',
  model: 'claude-sonnet-5-5',
  location: 'Hillsboro, OR',
  payments: ['Cash', 'Venmo', 'Zelle'],
  carrier: 'USPS',
  shipDays: '1–2',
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
  abort: null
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
  $('#apiKey').value = settings.apiKey;
  $('#model').value = settings.model;
  $('#location').value = settings.location;
  $('#carrier').value = settings.carrier;
  $('#shipDays').value = settings.shipDays;
  $('#email').value = settings.email;
  $$('#payments .chip').forEach(c => c.classList.toggle('on', settings.payments.includes(c.dataset.val)));
}
function readSettingsForm() {
  settings.apiKey = $('#apiKey').value.trim();
  settings.model = $('#model').value;
  settings.location = clean($('#location').value) || DEFAULTS.location;
  settings.carrier = $('#carrier').value;
  settings.shipDays = $('#shipDays').value;
  settings.email = $('#email').value.trim();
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
  const scale = Math.min(1, API_MAX_EDGE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  canvas.getContext('2d').drawImage(src, 0, 0, canvas.width, canvas.height);
  if (src.close) src.close();
  const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
  const blob = await (await fetch(dataUrl)).blob();
  return { blob, base64: dataUrl.split(',')[1] };
}
async function addFiles(fileList) {
  const files = [...fileList];
  let skipped = 0;
  for (const f of files) {
    if (state.photos.length >= MAX_PHOTOS) { skipped++; continue; }
    try {
      const { blob, base64 } = await prepareImage(f);
      state.photos.push({ id: Date.now() + Math.random(), blob, base64, url: URL.createObjectURL(blob) });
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

/* ---------- Claude API ---------- */
function buildPrompt() {
  const hint = clean($('#hint').value);
  return `You are helping someone sell a used item on Craigslist near ${settings.location}.

The attached photo(s) show the item for sale${hint ? `. The seller adds: "${hint}"` : ''}.

1. Identify the item as precisely as you can from the photos (brand, product line, model, model number, year, color, material, size). Read any visible labels, logos or model numbers.
2. Use web search to find the exact product online. Look for official product/spec pages and for current resale prices (eBay sold listings, Facebook Marketplace, Craigslist, Mercari, Poshmark, OfferUp, etc.) and the current or original retail price.
3. Return up to 5 candidate products, best match first. If you are confident, fewer is fine. Different variants/models count as separate candidates.

Reply with ONLY a JSON object in a \`\`\`json code block, no other text, using this shape:
{
  "item_summary": "One sentence describing what you see in the photo.",
  "matches": [
    {
      "brand": "string",
      "product_name": "string (without the brand)",
      "model": "model number or empty string",
      "year": "release year or empty string",
      "category": "string",
      "key_feature": "short title phrase: the most selling-relevant feature, size or color (max 5 words)",
      "color_material": "e.g. Matte black / aluminum",
      "size_dimensions": "exact L x W x H, clothing size, or capacity with units, if known",
      "typical_included": ["the item itself", "other things normally in the box"],
      "confidence": "high | medium | low",
      "why": "one short sentence on why this matches the photo",
      "new_price": number or null,
      "used_price_low": number or null,
      "used_price_high": number or null,
      "comps": [ { "title": "listing title", "price": number, "condition": "used/new/etc", "source": "site name", "url": "https://..." } ],
      "source_urls": ["https://... product or spec page"]
    }
  ]
}
Prices are US dollars as plain numbers. Include up to 6 comps per match from real listings you found. Never invent URLs; only use URLs that appeared in your search results.`;
}

async function callClaude(body, signal) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    signal,
    headers: {
      'content-type': 'application/json',
      'x-api-key': settings.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify(body)
  });
  let data = null;
  try { data = await res.json(); } catch {}
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    if (res.status === 401) throw new Error('Your API key was rejected. Check it in Settings.');
    if (res.status === 429) throw new Error('Rate limited by the API. Wait a minute and try again.');
    if (res.status === 529) throw new Error('The API is overloaded right now. Try again shortly.');
    if (/web.?search/i.test(msg)) throw new Error('Web search is not enabled for your API key. Turn it on in the Claude Console (Settings → Privacy / tools), then retry. Details: ' + msg);
    throw new Error(msg);
  }
  return data;
}

function extractJson(text) {
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [];
  if (fence) candidates.push(fence[1]);
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a > -1 && b > a) candidates.push(text.slice(a, b + 1));
  for (const c of candidates) {
    try { return JSON.parse(c); } catch {}
  }
  throw new Error("Couldn't read the search results. Try again, or add a hint like the brand.");
}

function normalizeMatch(m) {
  const comps = (Array.isArray(m.comps) ? m.comps : [])
    .map(c => ({ title: clean(c.title), price: num(c.price), condition: clean(c.condition), source: clean(c.source), url: safeUrl(c.url) }))
    .filter(c => c.title || c.price)
    .slice(0, 8);
  return {
    brand: clean(m.brand),
    product_name: clean(m.product_name),
    model: clean(m.model),
    year: clean(m.year),
    category: clean(m.category),
    key_feature: clean(m.key_feature),
    color_material: clean(m.color_material),
    size_dimensions: clean(m.size_dimensions),
    typical_included: (Array.isArray(m.typical_included) ? m.typical_included : []).map(clean).filter(Boolean).slice(0, 10),
    confidence: ['high', 'medium', 'low'].includes(String(m.confidence).toLowerCase()) ? String(m.confidence).toLowerCase() : 'medium',
    why: clean(m.why),
    new_price: num(m.new_price),
    used_price_low: num(m.used_price_low),
    used_price_high: num(m.used_price_high),
    comps,
    source_urls: (Array.isArray(m.source_urls) ? m.source_urls : []).map(safeUrl).filter(Boolean).slice(0, 4)
  };
}

async function identify(signal) {
  const content = state.photos.slice(0, API_PHOTOS).map(p => ({
    type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: p.base64 }
  }));
  content.push({ type: 'text', text: buildPrompt() });
  const messages = [{ role: 'user', content }];
  const tools = [{ type: 'web_search_20250305', name: 'web_search', max_uses: 8 }];

  for (let round = 0; round < 4; round++) {
    const res = await callClaude({ model: settings.model, max_tokens: 8000, tools, messages }, signal);
    if (res.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: res.content });
      setStatus('Still digging through listings…');
      continue;
    }
    const text = (res.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
    const parsed = extractJson(text);
    const matches = (Array.isArray(parsed.matches) ? parsed.matches : []).map(normalizeMatch)
      .filter(m => m.brand || m.product_name).slice(0, 5);
    return { item_summary: clean(parsed.item_summary), matches };
  }
  throw new Error('The search took too long. Try again.');
}

/* ---------- search flow ---------- */
const STATUS_LINES = [
  'Looking closely at your photo…',
  'Reading labels and model numbers…',
  'Searching stores for the exact product…',
  'Checking what similar ones sold for…',
  'Comparing prices…',
  'Almost there…'
];
let statusTimer;
function setStatus(t) { $('#searchStatus').textContent = t; }

async function runSearch() {
  showError('#photoError', '');
  if (!settings.apiKey) {
    fillSettingsForm(); show('setup');
    toast('Add your Claude API key first');
    return;
  }
  show('searching');
  let i = 0;
  setStatus(STATUS_LINES[0]);
  statusTimer = setInterval(() => { i = Math.min(i + 1, STATUS_LINES.length - 1); setStatus(STATUS_LINES[i]); }, 7000);
  state.abort = new AbortController();
  try {
    state.result = await identify(state.abort.signal);
    renderMatches();
    show('matches');
  } catch (e) {
    show('photos');
    if (e.name !== 'AbortError') {
      showError('#photoError', e.message === 'Failed to fetch'
        ? "Couldn't reach the API. Check your connection and try again."
        : e.message);
    }
  } finally {
    clearInterval(statusTimer);
    state.abort = null;
  }
}

function renderMatches() {
  const { item_summary, matches } = state.result;
  $('#itemSummary').textContent = item_summary
    ? `We see: ${item_summary} Tap the closest match.`
    : 'Tap the closest match.';
  if (!matches.length) {
    $('#matchList').innerHTML = `<div class="card"><p>No confident matches found. Try a clearer photo of a label or model number, add a hint, or enter the details yourself.</p></div>`;
    return;
  }
  $('#matchList').innerHTML = matches.map((m, i) => {
    const name = [m.brand, m.product_name].filter(Boolean).join(' ');
    const sub = [m.model && `Model ${m.model}`, m.year, m.key_feature].filter(Boolean).join(' · ');
    const used = m.used_price_low && m.used_price_high
      ? `Used ${money(m.used_price_low)}–${money(m.used_price_high)}`
      : (m.used_price_low || m.used_price_high) ? `Used ~${money(m.used_price_low || m.used_price_high)}` : '';
    const links = [...m.source_urls, ...m.comps.map(c => c.url).filter(Boolean)]
      .filter((u, j, arr) => arr.indexOf(u) === j).slice(0, 3);
    return `
      <article class="match">
        <header>
          <span class="rank">${i + 1}</span>
          <div>
            <h3>${esc(name)}</h3>
            ${sub ? `<p class="sub">${esc(sub)}</p>` : ''}
          </div>
        </header>
        <div class="prices">
          ${used ? `<span class="pill used">${used}</span>` : ''}
          ${m.new_price ? `<span class="pill">New ${money(m.new_price)}</span>` : ''}
          <span class="pill conf-${m.confidence}">${m.confidence} confidence</span>
        </div>
        ${m.why ? `<p class="why">${esc(m.why)}</p>` : ''}
        ${links.length ? `<p class="sources">Sources: ${links.map(u => `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(domain(u))}</a>`).join(' · ')}</p>` : ''}
        <button type="button" class="btn primary" data-pick="${i}">This is it</button>
      </article>`;
  }).join('');
}

/* ---------- pricing ---------- */
function computePricing(m) {
  const compPrices = m.comps.filter(c => c.price && !/^new/i.test(c.condition)).map(c => c.price).sort((a, b) => a - b);
  const all = [...compPrices];
  if (m.used_price_low) all.push(m.used_price_low);
  if (m.used_price_high) all.push(m.used_price_high);
  if (!all.length && m.new_price) {
    // No used data: estimate from retail
    all.push(m.new_price * 0.4, m.new_price * 0.65);
  }
  if (!all.length) return null;
  all.sort((a, b) => a - b);
  const pct = (arr, p) => arr[Math.min(arr.length - 1, Math.max(0, Math.round((arr.length - 1) * p)))];
  const low = m.used_price_low || pct(all, 0.15);
  const high = m.used_price_high || pct(all, 0.85);
  const mid = compPrices.length >= 3 ? pct(compPrices, 0.5) : (low + high) / 2;
  return {
    low: roundPrice(Math.min(low, mid)),
    mid: roundPrice(Math.min(Math.max(mid, low), high)),
    high: roundPrice(Math.max(high, mid)),
    newPrice: m.new_price,
    n: compPrices.length,
    estimatedFromRetail: !compPrices.length && !m.used_price_low && !m.used_price_high
  };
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
  const p = state.pricing;
  const range = $('#priceRange');
  const presets = $('#pricePresets');
  const basis = $('#priceBasis');
  if (!p) {
    range.max = '500';
    presets.innerHTML = '';
    basis.textContent = 'No price data found. Set your own price.';
    $('#compsBox').hidden = true;
    setPrice(0);
    return;
  }
  const top = Math.max(p.high * 1.5, p.newPrice || 0, 20);
  range.max = String(Math.ceil(top / 10) * 10);
  range.step = top > 400 ? '5' : '1';
  presets.innerHTML = [
    ['low', 'Quick sale', p.low],
    ['mid', 'Fair', p.mid],
    ['high', 'Top', p.high]
  ].map(([k, label, v]) => `<button type="button" class="preset" data-key="${k}" data-val="${v}"><b>${money(v)}</b><small>${label}</small></button>`).join('');
  const parts = [];
  if (p.estimatedFromRetail) parts.push(`No used listings found — estimated from the ${money(p.newPrice)} retail price.`);
  else {
    parts.push(p.n ? `Based on ${p.n} listing${p.n === 1 ? '' : 's'} found online` : 'Based on online resale prices');
    parts[0] += `: used ${money(p.low)}–${money(p.high)}`;
    if (p.newPrice) parts[0] += `, new ${money(p.newPrice)}`;
    parts[0] += '.';
  }
  parts.push('Pick a condition and the price adjusts.');
  basis.textContent = parts.join(' ');

  const comps = state.match.comps.filter(c => c.price);
  $('#compsBox').hidden = !comps.length;
  $('#compsList').innerHTML = comps.map(c => `
    <li>
      <span>${c.url ? `<a href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">${esc(c.title || 'Listing')}</a>` : esc(c.title || 'Listing')}
        <small>${esc([c.source, c.condition].filter(Boolean).join(' · '))}</small></span>
      <b>${money(c.price)}</b>
    </li>`).join('');
  setPrice(p.mid, 'mid');
}

/* ---------- details ---------- */
function blankMatch() {
  return normalizeMatch({ brand: '', product_name: '', typical_included: [], comps: [], source_urls: [] });
}
function startDetails(match, manual = false) {
  state.match = match;
  state.pricing = computePricing(match);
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
  $('#offerPickup').checked = true;
  $('#offerShipping').checked = true;
  renderShipSummary();

  renderPricing();
  show('details');
}
function renderShipSummary() {
  $('#pickupWhere').textContent = settings.location;
  $('#shipSummary').textContent = `${settings.carrier}, ${settings.shipDays} days`;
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

  const ship = $('#offerShipping').checked, pickup = $('#offerPickup').checked;
  if (ship || pickup) {
    L.push('Shipping & Pickup');
    if (ship) L.push(`${B}Shipping: Ships within ${settings.shipDays} business day${settings.shipDays === '1' ? '' : 's'} via ${settings.carrier} with tracking.`);
    if (pickup) L.push(`${B}Local Pickup: Available near ${settings.location}. ${joinPayments(settings.payments)} only.`);
  }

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
  if (t.parentElement?.id === 'works') {
    $$('#works button').forEach(b => b.classList.toggle('on', b === t));
    return;
  }

  switch (t.dataset.action) {
    case 'home': goPhotos(); break;
    case 'settings': fillSettingsForm(); show('setup'); break;
    case 'save-settings':
      readSettingsForm();
      if (!settings.apiKey) { toast('Add your API key to search'); return; }
      toast('Saved');
      renderShipSummary();
      if (state.match) show('details'); else goPhotos();
      break;
    case 'search': runSearch(); break;
    case 'cancel-search': state.abort?.abort(); break;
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
$('#adTitle').addEventListener('input', () => { updateTitleCount(); persistEditedAd(); });
$('#adBody').addEventListener('input', persistEditedAd);
$('#adPrice').addEventListener('input', persistEditedAd);

/* ---------- start ---------- */
renderPhotos();
if (!settings.apiKey) { fillSettingsForm(); show('setup'); }
else goPhotos();

/* search-perch web data — gathers product data from the internet.
 *
 * Browsers only let a web page read another site if that site allows it (CORS).
 * Product databases like UPCitemdb don't, so their requests go through a relay:
 *   - your own free helper (worker.js on Cloudflare, see README), if set in Settings, or
 *   - a free public relay (allorigins.win) otherwise.
 * Reverse geocoding (BigDataCloud) is called directly; it allows browser requests.
 */
'use strict';

const Web = (() => {
  const PUBLIC_RELAY = 'https://api.allorigins.win/raw?url=';
  const UPC = 'https://api.upcitemdb.com/prod/trial/';
  let helperUrl = '';

  function setHelper(url) { helperUrl = (url || '').trim().replace(/\/+$/, ''); }

  function timeout(ms) {
    const c = new AbortController();
    setTimeout(() => c.abort(), ms);
    return c.signal;
  }

  async function getJson(url, { relay = true, ms = 15000 } = {}) {
    const target = !relay ? url
      : helperUrl ? `${helperUrl}/?url=${encodeURIComponent(url)}`
      : PUBLIC_RELAY + encodeURIComponent(url);
    const res = await fetch(target, { signal: timeout(ms) });
    if (res.status === 429) throw new Error('Product database daily limit reached');
    if (!res.ok) throw new Error(`Product database error (${res.status})`);
    const text = await res.text();
    try { return JSON.parse(text); }
    catch { throw new Error('Product database sent an unreadable reply'); }
  }

  const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  const num = (v) => { const n = parseFloat(String(v ?? '').replace(/[^0-9.]/g, '')); return Number.isFinite(n) && n > 0 ? n : null; };
  const safeUrl = (u) => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.href : null; } catch { return null; } };
  const titleCase = (s) => clean(s).toLowerCase().replace(/\b[a-z]/g, c => c.toUpperCase());
  const stripHtml = (s) => clean(String(s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&'));

  /* Turn a UPCitemdb item into search-perch's product shape */
  function fromUpcItem(it) {
    const brand = clean(it.brand);
    let title = clean(it.title);
    let name = title;
    if (brand && name.toLowerCase().startsWith(brand.toLowerCase())) name = clean(name.slice(brand.length)).replace(/^[-–:,]\s*/, '');
    let key = '';
    const dash = name.match(/^(.*\S)\s+[-–|,]\s+([^-–|,]{2,30})$/);
    if (dash) { name = dash[1]; key = dash[2]; }
    const offers = (it.offers || [])
      .map(o => ({ title: clean(o.title), price: num(o.price), source: clean(o.merchant || o.domain), url: safeUrl(o.link), condition: clean(o.condition) }))
      .filter(o => o.price).slice(0, 10);
    return {
      source: 'web',
      upc: clean(it.upc || it.ean),
      brand,
      product_name: name,
      model: clean(it.model),
      key_feature: key || titleCase(it.color) || clean(it.size),
      color_material: titleCase(it.color),
      size_dimensions: clean(it.dimension) || clean(it.size),
      weight: clean(it.weight),
      category: clean(String(it.category || '').split('>').pop()),
      description: stripHtml(it.description),
      images: (it.images || []).map(safeUrl).filter(Boolean).slice(0, 4),
      offers,
      low_recorded: num(it.lowest_recorded_price),
      high_recorded: num(it.highest_recorded_price),
      query: title
    };
  }

  async function searchProducts(query) {
    const data = await getJson(`${UPC}search?s=${encodeURIComponent(query)}&match_mode=0&type=product`);
    return (data.items || []).map(fromUpcItem);
  }
  async function lookupBarcode(code) {
    const data = await getJson(`${UPC}lookup?upc=${encodeURIComponent(code)}`);
    return (data.items || []).map(fromUpcItem)[0] || null;
  }

  /* "Hillsboro, OR" from the phone's location */
  async function currentPlace() {
    const pos = await new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error('Location is not available in this browser'));
      navigator.geolocation.getCurrentPosition(resolve, (e) => reject(new Error(e.code === 1 ? 'Location permission was denied' : 'Could not get your location')), { enableHighAccuracy: false, timeout: 15000, maximumAge: 600000 });
    });
    const { latitude, longitude } = pos.coords;
    const d = await getJson(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${latitude}&longitude=${longitude}&localityLanguage=en`, { relay: false });
    const city = d.city || d.locality || '';
    const st = String(d.principalSubdivisionCode || '').split('-')[1] || d.principalSubdivision || '';
    const place = [city, st].filter(Boolean).join(', ');
    if (!place) throw new Error('Could not name your location');
    return place;
  }

  return { setHelper, searchProducts, lookupBarcode, currentPlace };
})();

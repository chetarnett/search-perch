/* search-perch research helper — optional, free, about 5 minutes to set up.
 *
 * Paste this into a Cloudflare Worker (see README → "Optional: your own research helper").
 * It fetches product data for search-perch and adds the header browsers need.
 * It only talks to the sites listed in ALLOWED, so it can't be used as an open proxy,
 * and it caches answers for a day to stay under the product database's free limits.
 */
const ALLOWED = ['api.upcitemdb.com'];

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-allow-headers': '*'
};

export default {
  async fetch(request) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const target = new URL(request.url).searchParams.get('url');
    let url;
    try { url = new URL(target); } catch { return new Response('Missing or bad ?url=', { status: 400, headers: CORS }); }
    if (url.protocol !== 'https:' || !ALLOWED.includes(url.hostname)) {
      return new Response('That site is not allowed', { status: 403, headers: CORS });
    }
    const upstream = await fetch(url.href, {
      headers: { accept: 'application/json', 'user-agent': 'search-perch-helper/1.0' },
      cf: { cacheTtl: 86400, cacheEverything: true }
    });
    return new Response(upstream.body, {
      status: upstream.status,
      headers: { ...CORS, 'content-type': upstream.headers.get('content-type') || 'application/json', 'cache-control': 'public, max-age=86400' }
    });
  }
};

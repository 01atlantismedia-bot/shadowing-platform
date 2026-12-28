// Cloudflare Pages Function: GET /api/search?q=<name> interview  (needs env var YOUTUBE_API_KEY, optional)
// The YouTube key allows only about 100 searches a day for the whole site, so this door is kept narrow:
//   1. only the speakers of the "Pick a speaker" list can be searched (every other text gets 400 and costs nothing). NAMES must match PEOPLE in
//      public/index.html: when you add a speaker there, add the same name here. Without it the page simply shows a link to YouTube instead.
//   2. an answer is kept in Cloudflare's cache for a day, so the same speaker is not looked up again and again.
//   3. only pages of this site may ask (other websites get 403), and one address may ask for 20 new searches in 10 minutes.
export const NAMES = ['Tom Hanks', 'Morgan Freeman', 'Chris Evans', 'Oprah Winfrey', 'Anne Hathaway', 'Emma Stone', 'Tom Hiddleston', 'Benedict Cumberbatch',
  'Hugh Grant', 'Emma Watson', 'Emma Thompson', 'Kate Winslet'];
const DAY = 86400, WIN = 600e3, PER_IP = 20;
const hits = new Map(), memo = new Map();                          // per server, kept in memory only
const json = (o, s = 200, cache = false) => new Response(JSON.stringify(o), {
  status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': cache ? 'public, max-age=' + DAY : 'no-store', 'X-Content-Type-Options': 'nosniff' }
});
export function sameSite(request) {
  const own = new URL(request.url).origin, site = request.headers.get('Sec-Fetch-Site'), org = request.headers.get('Origin'), ref = request.headers.get('Referer');
  if (site) return site === 'same-origin';
  if (org) return org === own;
  if (ref) { try { return new URL(ref).origin === own; } catch (e) { return false; } }
  return true;                                                     // an old browser that says nothing: the list above still protects the key
}
function tooMany(ip, now = Date.now()) {
  if (hits.size > 5000) hits.clear();
  const L = (hits.get(ip) || []).filter(t => now - t < WIN);
  if (L.length >= PER_IP) { hits.set(ip, L); return true; }
  L.push(now); hits.set(ip, L); return false;
}
export async function onRequestGet({ request, env, waitUntil }) {
  const q = (new URL(request.url).searchParams.get('q') || '').trim().slice(0, 80);
  if (!q) return json({ error: 'Missing query' }, 400);
  if (!sameSite(request)) return json({ error: 'Not allowed' }, 403);
  const name = NAMES.find(n => (n + ' interview').toLowerCase() === q.toLowerCase());
  if (!name) return json({ error: 'Only the speakers on this page can be searched' }, 400);
  if (!env.YOUTUBE_API_KEY) return json({ error: 'No YOUTUBE_API_KEY set' }, 501);
  const store = typeof caches !== 'undefined' && caches.default ? caches.default : null;
  const key = new Request(new URL('/api/search?q=' + encodeURIComponent(name + ' interview'), request.url).href);
  const m = memo.get(name); if (m && Date.now() - m.at < DAY * 1000) return json({ items: m.items }, 200, true);
  try { const old = store && await store.match(key); if (old) return old; } catch (e) { /* no cache: ask YouTube */ }
  if (tooMany(request.headers.get('CF-Connecting-IP') || '?')) return json({ error: 'Too many searches, try again in a few minutes' }, 429);
  const url = 'https://www.googleapis.com/youtube/v3/search?' + new URLSearchParams({
    part: 'snippet', type: 'video', maxResults: '8', q: name + ' interview', videoEmbeddable: 'true', videoCaption: 'closedCaption',
    videoDuration: 'medium', relevanceLanguage: 'en', safeSearch: 'strict', key: env.YOUTUBE_API_KEY
  });
  try {
    const r = await fetch(url); const d = await r.json();
    if (!r.ok) return json({ error: 'YouTube search is not available right now' }, 502);
    const items = (d.items || []).filter(i => i.id && i.id.videoId).map(i => ({
      id: i.id.videoId, channel: i.snippet.channelTitle,
      title: i.snippet.title.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    }));
    if (items.length) memo.set(name, { at: Date.now(), items });
    const res = json({ items }, 200, true);
    if (store && items.length) { const put = store.put(key, res.clone()).catch(() => {}); if (waitUntil) waitUntil(put); else await put; }
    return res;
  } catch (e) { return json({ error: 'Search failed' }, 502); }
}

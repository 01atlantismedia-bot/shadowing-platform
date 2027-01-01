// Cloudflare Pages Function: GET /api/transcript?id=VIDEO_ID
// Asks YouTube for captions, trying several client types. Unofficial: YouTube may block some videos or servers.
// Like the search door: only pages of this site may ask, and one address may ask for 60 videos in 10 minutes.
import { sameSite } from './search.js';
const WIN = 600e3, PER_IP = 60, hits = new Map();                  // per server, kept in memory only
function tooMany(ip, now = Date.now()) {
  if (hits.size > 5000) hits.clear();
  const L = (hits.get(ip) || []).filter(t => now - t < WIN), full = L.length >= PER_IP;
  if (!full) L.push(now);
  hits.set(ip, L); return full;
}
// the caption address comes out of YouTube's answer: only YouTube itself is ever asked for it
const captionUrl = u => { if (!u) return ''; try { const x = new URL(u, 'https://www.youtube.com'); return x.protocol === 'https:' && /(^|\.)youtube\.com$/.test(x.hostname) ? x.href : ''; } catch (e) { return ''; } };
const json = (o, s = 200) => new Response(JSON.stringify(o), {
  status: s, headers: { 'Content-Type': 'application/json', 'Cache-Control': s === 200 ? 'public, max-age=86400' : 'no-store', 'X-Content-Type-Options': 'nosniff' }
});
const dec = t => t.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/\s+/g, ' ').trim();
const CLIENTS = [
  { c: { clientName: 'ANDROID', clientVersion: '20.10.38', androidSdkVersion: 34 }, ua: 'com.google.android.youtube/20.10.38 (Linux; U; Android 14) gzip' },
  { c: { clientName: 'IOS', clientVersion: '20.10.4', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.3.2.22D82' }, ua: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)' },
  { c: { clientName: 'TVHTML5_SIMPLY_EMBEDDED_PLAYER', clientVersion: '2.0' }, ua: 'Mozilla/5.0', third: true }
];
function parse(xml) {
  const items = [];
  for (const m of xml.matchAll(/<text start="([\d.]+)"[^>]*>([\s\S]*?)<\/text>/g)) { const t = dec(m[2]); if (t) items.push({ start: parseFloat(m[1]), text: t }); }
  if (!items.length) for (const m of xml.matchAll(/<p t="(\d+)"[^>]*>([\s\S]*?)<\/p>/g)) { const t = dec(m[2]); if (t) items.push({ start: +m[1] / 1000, text: t }); }
  return items;
}
export async function onRequestGet({ request }) {
  const id = new URL(request.url).searchParams.get('id');
  if (!id || !/^[\w-]{11}$/.test(id)) return json({ error: 'Bad video id' }, 400);
  if (!sameSite(request)) return json({ error: 'Not allowed' }, 403);
  if (tooMany(request.headers.get('CF-Connecting-IP') || '?')) return json({ error: 'Too many videos, try again in a few minutes' }, 429);
  let why = 'no captions found';
  for (const k of CLIENTS) {
    try {
      const body = { context: { client: Object.assign({ hl: 'en', gl: 'US' }, k.c) }, videoId: id };
      if (k.third) body.context.thirdParty = { embedUrl: 'https://www.youtube.com/' };
      const d = await (await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': k.ua }, body: JSON.stringify(body)
      })).json();
      const ps = d.playabilityStatus;
      if (ps && ps.status && ps.status !== 'OK') why = ps.status + (ps.reason ? ': ' + ps.reason : '');
      const tracks = (d.captions && d.captions.playerCaptionsTracklistRenderer && d.captions.playerCaptionsTracklistRenderer.captionTracks) || [];
      if (!tracks.length) continue;
      const t = tracks.find(x => x.languageCode === 'en' && x.kind !== 'asr') || tracks.find(x => (x.languageCode || '').startsWith('en')) || tracks[0];
      const from = captionUrl(String(t.baseUrl || '').replace(/&fmt=\w+/, '')); if (!from) continue;
      const items = parse(await (await fetch(from, { headers: { 'User-Agent': k.ua } })).text());
      if (items.length) return json({ items });
      why = 'caption file was empty';
    } catch (e) { why = 'request failed'; }
  }
  return json({ error: why }, 404);
}

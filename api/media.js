// gt-po-relay (Vercel): GET /api/media?k=KEY&u=<googlevideo url>
// Proxies one media fetch (Range-aware) from the same egress as /api/streams.
const { Readable } = require('node:stream');
const RELAY_KEY = '71752a061ff7760d76bc75f95173cffe';
const VR_UA = 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip';

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Range');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Range,Content-Length,Accept-Ranges');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  const q = new URL(req.url, 'https://x').searchParams;
  if (q.get('k') !== RELAY_KEY) { res.statusCode = 403; return res.end('bad key'); }
  let target;
  try { target = new URL(q.get('u') || ''); } catch (e) { res.statusCode = 400; return res.end('bad url'); }
  if (!/\.googlevideo\.com$/.test(target.hostname)) { res.statusCode = 403; return res.end('forbidden host'); }
  const headers = { 'User-Agent': VR_UA, 'Range': req.headers.range || 'bytes=0-1048575' };
  let up = null;
  for (let attempt = 0; attempt < 4; attempt++) {
    try { up = await fetch(target.toString(), { headers: headers, redirect: 'follow' }); }
    catch (e) { res.statusCode = 502; return res.end('fetch failed'); }
    if (up.status !== 403) break;
    try { await up.body.cancel(); } catch (e) {}
    if (attempt < 3) await new Promise((r) => setTimeout(r, 60 + attempt * 80));
  }
  const out = {};
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const v = up.headers.get(h);
    if (v) out[h] = v;
  }
  res.writeHead(up.status, out);
  if (!up.body) return res.end();
  Readable.fromWeb(up.body).pipe(res);
};

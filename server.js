// gt-po-relay (Render): plain Node server with the same two endpoints.
// POST /streams?k=KEY {id, poToken, visitorData} ; GET /media?k=KEY&u=<url>
const http = require('node:http');
const { Readable } = require('node:stream');
const RELAY_KEY = '71752a061ff7760d76bc75f95173cffe';
const INNERTUBE_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
const VR_CLIENT = {
  clientName: 'ANDROID_VR', clientVersion: '1.65.10', deviceMake: 'Oculus',
  deviceModel: 'Quest 3', androidSdkVersion: 32, userAgent: 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip',
  osName: 'Android', osVersion: '12L', platform: 'MOBILE', clientFormFactor: 'UNKNOWN_FORM_FACTOR', hl: 'ja', gl: 'JP'
};
const VR_UA = 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip';

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleStreams(req, res, q) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  let body;
  try { body = JSON.parse(await readBody(req)); } catch (e) { return sendJson(res, 400, { ok: false, error: 'bad json' }); }
  const videoId = String(body.id || ''), poToken = String(body.poToken || ''), visitorData = String(body.visitorData || '');
  if (!videoId || !poToken || !visitorData) return sendJson(res, 400, { ok: false, error: 'missing fields' });
  const payload = {
    context: { client: VR_CLIENT }, videoId: videoId,
    playbackContext: { contentPlaybackContext: { vis: 0, splay: false } },
    serviceIntegrityDimensions: { poToken: poToken }, racyCheckOk: true, contentCheckOk: true
  };
  let j = null, lastStatus = '', lastReason = '';
  for (let attempt = 0; attempt < 3 && !j; attempt++) {
    try {
      const r = await fetch('https://youtubei.googleapis.com/youtubei/v1/player?key=' + INNERTUBE_KEY + '&prettyPrint=false', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-YouTube-Client-Name': '28', 'X-YouTube-Client-Version': '1.65.10', 'X-Goog-Visitor-Id': visitorData, 'User-Agent': VR_UA },
        body: JSON.stringify(payload)
      });
      const t = await r.json();
      const ps = t.playabilityStatus || {};
      if (ps.status === 'OK') j = t; else { lastStatus = ps.status || ''; lastReason = ps.reason || ''; }
    } catch (e) { lastStatus = 'FETCH_ERROR'; lastReason = String(e && e.message || e).slice(0, 80); }
  }
  if (!j) return sendJson(res, 200, { ok: false, status: lastStatus, reason: lastReason });
  const host = req.headers.host || '';
  const rw = (u) => u ? ('https://' + host + '/media?k=' + RELAY_KEY + '&u=' + encodeURIComponent(u)) : '';
  const sd = j.streamingData || {};
  const progressive = [];
  for (const f of (sd.formats || [])) {
    if (!f.url) continue;
    progressive.push({ url: rw(f.url), mime: f.mimeType || 'video/mp4', quality: f.qualityLabel || '', height: f.height || 0, bitrate: f.bitrate || 0 });
  }
  progressive.sort((a, b) => b.height - a.height);
  const adaptiveVideo = [], adaptiveAudio = [];
  for (const f of (sd.adaptiveFormats || [])) {
    if (!f.url) continue;
    const item = { itag: f.itag, url: rw(f.url), mime: f.mimeType || '', quality: f.qualityLabel || '',
      height: f.height || 0, width: f.width || 0, bitrate: f.bitrate || 0, fps: f.fps || 0,
      initRange: f.initRange || null, indexRange: f.indexRange || null, audioSampleRate: f.audioSampleRate || '' };
    if ((f.mimeType || '').indexOf('audio/') === 0) adaptiveAudio.push(item); else adaptiveVideo.push(item);
  }
  adaptiveVideo.sort((a, b) => (b.height - a.height) || (b.bitrate - a.bitrate));
  adaptiveAudio.sort((a, b) => b.bitrate - a.bitrate);
  const seenH = {}; const dedupedVideo = [];
  for (const f of adaptiveVideo) { seenH[f.height] = (seenH[f.height] || 0) + 1; if (seenH[f.height] <= 2) dedupedVideo.push(f); }
  return sendJson(res, 200, { ok: true, data: {
    hls: '', dash: '', progressive: progressive, adaptiveVideo: dedupedVideo, adaptiveAudio: adaptiveAudio.slice(0, 2),
    durationSeconds: Number((j.videoDetails || {}).lengthSeconds || 0),
    isLive: Boolean(j.videoDetails && j.videoDetails.isLive), source: 'po-relay-render'
  }});
}

async function handleMedia(req, res, q) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Expose-Headers', 'Content-Range,Content-Length,Accept-Ranges');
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
}

function sendJson(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(obj));
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'https://x');
    const q = u.searchParams;
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Range');
      res.statusCode = 204; return res.end();
    }
    if (u.pathname === '/' || u.pathname === '/ping') { res.statusCode = 200; return res.end('ok'); }
    if (q.get('k') !== RELAY_KEY) return sendJson(res, 403, { ok: false, error: 'bad key' });
    if (u.pathname === '/streams' && req.method === 'POST') return await handleStreams(req, res, q);
    if (u.pathname === '/media' && req.method === 'GET') return await handleMedia(req, res, q);
    res.statusCode = 404; return res.end('not found');
  } catch (e) {
    res.statusCode = 500; return res.end('error');
  }
});
server.listen(process.env.PORT || 10000, () => console.log('gt-po-relay listening'));

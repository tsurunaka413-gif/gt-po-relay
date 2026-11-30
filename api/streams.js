// gt-po-relay (Vercel): POST /api/streams?k=KEY  {id, poToken, visitorData}
// Calls the InnerTube player API (ANDROID_VR + PO token) from this function's
// egress and returns normalized stream data with media URLs rewritten to
// /api/media on the same deployment (googlevideo URLs are IP-bound, so the
// player call and the media fetches must share one egress).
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

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') { res.statusCode = 204; return res.end(); }
  const send = (code, obj) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); };
  const q = new URL(req.url, 'https://x').searchParams;
  if (q.get('k') !== RELAY_KEY) return send(403, { ok: false, error: 'bad key' });
  let body;
  try { body = JSON.parse(await readBody(req)); } catch (e) { return send(400, { ok: false, error: 'bad json' }); }
  const videoId = String(body.id || ''), poToken = String(body.poToken || ''), visitorData = String(body.visitorData || '');
  if (!videoId || !poToken || !visitorData) return send(400, { ok: false, error: 'missing fields' });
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
  if (!j) return send(200, { ok: false, status: lastStatus, reason: lastReason });
  const host = req.headers.host || '';
  const rw = (u) => u ? ('https://' + host + '/api/media?k=' + RELAY_KEY + '&u=' + encodeURIComponent(u)) : '';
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
  return send(200, { ok: true, data: {
    hls: '', dash: '', progressive: progressive, adaptiveVideo: dedupedVideo, adaptiveAudio: adaptiveAudio.slice(0, 2),
    durationSeconds: Number((j.videoDetails || {}).lengthSeconds || 0),
    isLive: Boolean(j.videoDetails && j.videoDetails.isLive), source: 'po-relay'
  }});
};

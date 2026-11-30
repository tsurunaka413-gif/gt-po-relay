// DEBUG endpoint: mint a PO token INSIDE this function (jsdom + bgutils-js)
// and immediately call the player API from the same egress.
// GET /api/minttest?k=KEY&id=VIDEO_ID
const RELAY_KEY = '71752a061ff7760d76bc75f95173cffe';
const INNERTUBE_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
const REQUEST_KEY = 'O43z0dpjhgX20SCx4KAo';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const WEB_CTX = { clientName: 'WEB', clientVersion: '2.20251130.00.00', userAgent: UA, hl: 'en', gl: 'US' };
const VR_UA = 'com.google.android.apps.youtube.vr.oculus/1.65.10 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip';
const VR_CTX = { clientName: 'ANDROID_VR', clientVersion: '1.65.10', deviceMake: 'Oculus', deviceModel: 'Quest 3', androidSdkVersion: 32, userAgent: VR_UA, osName: 'Android', osVersion: '12L' };

module.exports = async (req, res) => {
  const send = (code, obj) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); };
  const q = new URL(req.url, 'https://x').searchParams;
  if (q.get('k') !== RELAY_KEY) return send(403, { ok: false, error: 'bad key' });
  const videoId = q.get('id') || 'aqz-KE-bpKQ';
  const log = [];
  try {
    const { JSDOM } = require('jsdom');
    const { BotGuardClient, getChallenge } = require('bgutils-js/dist/exports/botguard.js');
    const { GOOG_API_KEY, GOOG_BASE_URL } = require('bgutils-js/dist/utils/constants.js');
    const { base64ToU8 } = require('bgutils-js/dist/utils/helpers.js');
    const dom = new JSDOM('<!DOCTYPE html><html><head></head><body></body></html>', { url: 'https://www.youtube.com/', userAgent: UA, runScripts: 'outside-only', pretendToBeVisual: true });
    const win = dom.window;
    const ytPost = async (path, body, extra) => {
      const r = await fetch('https://www.youtube.com/youtubei/v1/' + path + '?key=' + INNERTUBE_KEY + '&prettyPrint=false', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': UA, ...(extra || {}) }, body: JSON.stringify(body)
      });
      if (!r.ok) throw new Error(path + ' HTTP ' + r.status);
      return r.json();
    };
    const v = await ytPost('visitor_id', { context: { client: WEB_CTX } });
    const visitorData = (v.responseContext && v.responseContext.visitorData) || '';
    log.push('visitorData len=' + visitorData.length);
    const challenge = await getChallenge({ requestKey: REQUEST_KEY, fetchFunction: fetch });
    log.push('challenge globalName=' + challenge.globalName);
    const interpJs = challenge.interpreterJavascript && challenge.interpreterJavascript.privateDoNotAccessOrElseSafeScriptWrappedValue;
    if (interpJs) win.eval(interpJs);
    else if (challenge.interpreterUrl) {
      const url = challenge.interpreterUrl.privateDoNotAccessOrElseTrustedResourceUrlWrappedValue;
      win.eval(await (await fetch('https:' + url)).text());
    } else throw new Error('no interpreter');
    const botguard = await BotGuardClient.create({ program: challenge.program, globalName: challenge.globalName, globalObject: win, userInteractionElement: win.document.body });
    const webPoSignalOutput = [];
    const botguardResponse = await botguard.snapshot({ webPoSignalOutput });
    log.push('snapshot len=' + (botguardResponse || '').length);
    const itRes = await fetch(GOOG_BASE_URL + '/$rpc/google.internal.waa.v1.Waa/GenerateIT', {
      method: 'POST', headers: { 'Content-Type': 'application/json+protobuf', 'x-goog-api-key': GOOG_API_KEY, 'x-user-agent': 'grpc-web-javascript/0.1' },
      body: JSON.stringify([REQUEST_KEY, botguardResponse])
    });
    const itJson = await itRes.json();
    const integrityToken = itJson[0];
    log.push('integrityToken ' + (integrityToken ? 'len=' + integrityToken.length : 'MISSING'));
    if (!integrityToken) return send(200, { ok: false, stage: 'generateit', log, itJson: JSON.stringify(itJson).slice(0, 200) });
    const mintCallback = await webPoSignalOutput[0](base64ToU8(integrityToken));
    const mint = async (binding) => {
      const r = await mintCallback(new TextEncoder().encode(binding));
      return Buffer.from(r).toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
    };
    const sessionToken = await mint(visitorData);
    log.push('sessionToken len=' + sessionToken.length);
    const data = await ytPost('player', {
      context: { client: VR_CTX }, videoId: videoId,
      playbackContext: { contentPlaybackContext: { vis: 0, splay: false, lactMilliseconds: '-1', signatureTimestamp: 20000 } },
      serviceIntegrityDimensions: { poToken: sessionToken }, racyCheckOk: true, contentCheckOk: true
    }, { 'X-YouTube-Client-Name': '28', 'X-Goog-Visitor-Id': visitorData, 'User-Agent': VR_UA });
    const ps = data.playabilityStatus || {};
    const sd = data.streamingData || {};
    const nf = (sd.formats || []).filter(f => f.url).length;
    const na = (sd.adaptiveFormats || []).filter(f => f.url).length;
    return send(200, { ok: ps.status === 'OK', playability: ps.status, reason: ps.reason || '', formats: nf, adaptive: na, log });
  } catch (e) {
    return send(200, { ok: false, stage: 'exception', error: String(e && e.message || e).slice(0, 200), log });
  }
};

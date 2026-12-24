import { withHelperContext } from './helper-context.mjs';

const PAGE_ORIGIN = 'https://my.liccarditrasporti.com';
const PAGE = '/segui';
export const LICCARDI_API = 'https://operativo.liccarditrasporti.com/ope/rest/tracking/';
// The shipment's seven or eight digits, or its label's thirteen starting with 66.
const NUMBER = /^(?:\d{7,8}|66\d{11})$/;
// The query the page adds to its lookup: the geocoding switch and a signed token of its version and time.
const QUERY = { geocode: /^(?:true|false)$/, t: /^v\d+\.[\w.-]{1,1000}$/ };
// Statuses whose JSON the helper reads: the shipment, and the service's answer for an unknown number.
const READ = [200, 404];
const MAX_BODY = 2 * 1024 * 1024;
const MAX_REPLIES = 3;
const MAX_PARCELS = 200;
const MAX_ROWS = 1000;
const CHALLENGE = /safeline|<title>\s*(?:Controllo di Sicurezza|Confirm You Are Human|Just a moment)|_cf_chl_opt|cf-turnstile/i;

/** The tracking page for one shipment, which looks it up as it loads. */
export const liccardiPageUrl = number => `${PAGE_ORIGIN}${PAGE}?${new URLSearchParams({ ldv: number })}`;

/** The one Liccardi number a request names, else null. */
export function liccardiBrowserNumber(rawUrl, capture = {}) {
  let url;
  try { url = new URL(rawUrl); } catch { return null; }
  const numbers = url.searchParams.getAll('ldv');
  if (url.origin !== PAGE_ORIGIN || url.username || url.password || url.pathname !== PAGE || url.hash
    || [...url.searchParams].length !== 1 || numbers.length !== 1 || !NUMBER.test(numbers[0])
    || rawUrl !== liccardiPageUrl(numbers[0])
    || capture.captureResponses?.length !== 1 || capture.captureResponses[0] !== LICCARDI_API) return null;
  return numbers[0];
}

/** Whether a request is the page's own lookup of exactly this number. */
export function boundLiccardiLookup(request, number, page) {
  let url;
  try { url = new URL(request.url()); } catch { return false; }
  const keys = [...url.searchParams.keys()];
  return request.method() === 'GET' && url.origin + url.pathname === LICCARDI_API + number && !url.username && !url.password && !url.hash
    && new Set(keys).size === keys.length && keys.every(key => Object.hasOwn(QUERY, key) && QUERY[key].test(url.searchParams.get(key)))
    && (!page || request.frame() === page.mainFrame());
}

/**
 * The fields the adapter reads: the envelope's status, the shipment's numbers, summary, planned
 * day and slot, the sender's name, the recipient, the partner courier's waybill and each parcel's scans with
 * their notes and driver. The drivers' positions, coordinates, sender's references, proof of delivery and pickup stay behind.
 */
export function projectLiccardiReply(payload) {
  const record = x => !!x && typeof x === 'object' && !Array.isArray(x);
  const value = (x, n = 300) => typeof x === 'string' ? x.slice(0, n) : x === null || typeof x === 'number' || typeof x === 'boolean' ? x : null;
  const pick = (x, keys) => Object.fromEntries(keys.filter(k => Object.hasOwn(x, k)).map(k => [k, value(x[k])]));
  if (!record(payload)) return 'null';
  const out = {};
  if (Object.hasOwn(payload, 'status')) out.status = record(payload.status) ? pick(payload.status, ['code']) : value(payload.status);
  if (Object.hasOwn(payload, 'message')) out.message = value(payload.message, 100);
  if (Object.hasOwn(payload, 'tracking')) {
    const tracking = payload.tracking;
    if (!record(tracking)) out.tracking = value(tracking);
    else {
      out.tracking = pick(tracking, ['ldv', 'courierLdv', 'codEvento', 'dateTimeEv', 'descEvento', 'estimatedArrivalDate',
        'dataPrevistaConsegnaAggiornata', 'dataPrevistaConsegnaTeorica', 'estimatedArrivalTimeStart', 'estimatedArrivalTimeFinish',
        'externalCourierCode', 'externalCourierLdv', 'rsm', 'rsd', 'indirizzoDest', 'capDest', 'localitaDest', 'provinciaDest']);
      if (Object.hasOwn(tracking, 'colli')) {
        let rows = 0;
        out.tracking.colli = Array.isArray(tracking.colli) ? tracking.colli.slice(0, MAX_PARCELS + 1).map(parcel => {
          if (!record(parcel)) return value(parcel);
          if (!Object.hasOwn(parcel, 'esiti')) return {};
          if (!Array.isArray(parcel.esiti)) return { esiti: value(parcel.esiti) };
          const esiti = parcel.esiti.slice(0, Math.max(0, MAX_ROWS + 1 - rows));
          rows += esiti.length;
          return { esiti: esiti.map(row => record(row) ? pick(row, ['eventDateTime', 'codEsito', 'descEsito', 'descFiliale', 'filiale', 'note', 'autista']) : value(row)) };
        }) : value(tracking.colli);
      }
    }
  }
  return JSON.stringify(out);
}

/**
 * The tracking page in one fresh context, through the request's proxy when it names one. SafeLine,
 * the firewall in front of the page, answers its browser check first and reloads the page once it
 * passes; the page then reads the number from its address and looks it up. The first bound reply
 * ends the run, with the whole number it was bound to.
 */
export async function runLiccardiBrowser({ url, handle, tier, maxTimeout, capture, installPolicy, signal, openContext }) {
  const number = liccardiBrowserNumber(url, capture);
  if (!number) return undefined;
  const start = Date.now();
  let page, onResponse;
  let expired = false;
  let accepting = true;
  let replies = 0;
  let statusCode = 0;
  const entries = [];
  const pending = new Set();
  const remaining = () => Math.max(1, Math.floor(maxTimeout - (Date.now() - start)));
  const result = () => ({ tier, status: 'success', durationMs: Date.now() - start,
    // The rendered page is left out: the reply is the evidence the adapter reads.
    effectiveUrl: url, html: '', body: new Uint8Array(),
    // The first answer is SafeLine's check; a read lookup means the page got past it.
    statusCode: entries.some(entry => READ.includes(entry.status)) ? 200 : statusCode, cookies: [], capturedResponses: entries });
  const failed = () => {
    if (signal?.aborted) signal.throwIfAborted();
    if (entries.length || statusCode) return result();
    return { tier, status: 'error', durationMs: Date.now() - start,
      reason: expired ? 'Liccardi browser budget exhausted' : 'Liccardi browser retrieval failed' };
  };
  if (!Number.isFinite(maxTimeout) || maxTimeout < 1) return failed();
  try {
    return await withHelperContext({ handle, label: 'Liccardi', timeoutMs: maxTimeout, signal, openContext, installPolicy,
      closeOnAbort: true, onExpire: () => { expired = true; }, onFailure: failed,
      onStop: () => {
        accepting = false;
        if (page && onResponse) page.off('response', onResponse);
      } }, async run => {
      page = run.page;
      let finish;
      const terminal = new Promise(resolve => { finish = resolve; });
      onResponse = response => {
        if (!accepting || !boundLiccardiLookup(response.request(), number, page)) return;
        if (++replies > MAX_REPLIES) { accepting = false; finish(); return; }
        const headers = response.headers();
        const entry = { url: LICCARDI_API, status: response.status(), body: null, trackingNumberSubmitted: number,
          headers: Object.fromEntries(['content-type', 'retry-after'].filter(key => headers[key])
            .map(key => [key, headers[key].slice(0, 100)])), truncated: false, base64Encoded: false, error: null };
        entries.push(entry);
        // A refusal is kept by its status alone: its body carries the firewall's tokens.
        if (!READ.includes(entry.status)) { finish(); return; }
        // The service compresses its reply; the length it declares is the compressed one, and the browser decodes the body.
        const length = Number(headers['content-length'] ?? 0);
        if (!Number.isSafeInteger(length) || length < 0 || length > MAX_BODY) { entry.truncated = true; finish(); return; }
        const task = response.body().then(body => {
          if (!accepting) return;
          if (body.length > MAX_BODY) { entry.truncated = true; return; }
          const text = body.toString('utf8');
          let payload;
          // Only a page can be the firewall's check: a reply's own notes may hold any of its words.
          try { payload = JSON.parse(text); } catch {
            entry.error = CHALLENGE.test(text.slice(0, 64_000)) ? 'challenge-html' : 'invalid-json'; return;
          }
          entry.body = projectLiccardiReply(payload);
        }).catch(() => { if (accepting) entry.error = 'Liccardi tracking response could not be read'; })
          .finally(() => { pending.delete(task); finish(); });
        pending.add(task);
      };
      page.on('response', onResponse);
      const navigation = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: remaining() });
      statusCode = navigation?.status() ?? 0;
      // SafeLine's check answers 468 and reloads the page once it passes; any other refused page never looks the number up.
      if (statusCode >= 400 && statusCode !== 468 && !entries.length) return result();
      await terminal;
      if (pending.size) await Promise.all([...pending]);
      return result();
    });
  } finally {
    for (const entry of entries) if (READ.includes(entry.status) && entry.body === null && !entry.error && !entry.truncated) entry.error = 'capture-incomplete';
    console.warn(JSON.stringify({ level: 'warn', event: 'liccardi.lookup', replies, page: statusCode, status: entries.at(-1)?.status ?? 0,
      expired }));
  }
}

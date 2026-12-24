import { withHelperContext } from './helper-context.mjs';

export const EASYSHIP_PAGE_ORIGIN = 'https://www.trackmyshipment.co';
export const EASYSHIP_API = 'https://api.easyship.com/api/v1/track/';
export const EASYSHIP_CAPTURE_BYTES = 512000;
// Easyship's shipment id: ES, the origin country's code and digits, as its pages and labels print it.
const NUMBER = /^ES[A-Z]{2}\d{6,14}$/;
// Statuses whose JSON the helper reads: the shipment, and an unknown or refused lookup.
const READ = [200, 404];
const CHALLENGE = /_cf_chl_opt|cf-chl-|<title>\s*(?:Just a moment|Access Denied|Attention Required)/i;
// The API's answer to a lookup whose reCAPTCHA token it refuses or misses.
const REFUSED = /^Something went wrong\. Please refresh the page and try again\.?$/i;
const MAX_CHECKPOINTS = 300;

/** The tracking page for one shipment, which looks it up as it loads. */
export const easyshipPageUrl = number => `${EASYSHIP_PAGE_ORIGIN}/shipment-tracking/${number}`;
/** The lookup the page sends for one shipment, with its reCAPTCHA v3 token in a header. */
export const easyshipLookupUrl = number => `${EASYSHIP_API}${number}`;

export function easyshipBrowserNumber(url, capture = {}) {
  let u; try { u = new URL(url); } catch { return null; }
  const number = u.pathname.startsWith('/shipment-tracking/') ? u.pathname.slice('/shipment-tracking/'.length) : '';
  return NUMBER.test(number) && url === easyshipPageUrl(number) && capture.captureResponses?.length === 1
    && capture.captureResponses[0] === easyshipLookupUrl(number) ? number : null;
}

/** The page's own lookup of this whole shipment id. */
export function boundEasyshipLookup(request, number, page) {
  return request.method() === 'GET' && request.url() === easyshipLookupUrl(number) && (!page || request.frame() === page.mainFrame());
}

/**
 * Tracking fields only: the seller, insurance and duty offers, the destination town, postcodes and
 * coordinates stay behind.
 */
export function projectEasyshipReply(payload) {
  const record = x => !!x && typeof x === 'object' && !Array.isArray(x);
  const text = (x, n = 300) => typeof x === 'string' ? x.slice(0, n) : x === null || typeof x === 'number' || typeof x === 'boolean' ? x : null;
  const pick = (x, keys) => record(x) ? Object.fromEntries(keys.filter(k => Object.hasOwn(x, k)).map(k => [k, text(x[k])])) : null;
  if (!record(payload)) return 'null';
  const out = pick(payload, ['status', 'easyship_shipment_id', 'tracking_number', 'local_tracking_number', 'courier_name',
    'courier_service', 'courier_tracking_url', 'no_postal_tracking', 'expected_delivery_date', 'min_delivery_time',
    'max_delivery_time', 'origin_country']);
  if (Object.hasOwn(payload, 'last_status_message')) {
    out.last_status_message = pick(payload.last_status_message, ['id', 'name', 'subtitle', 'progress_bar_class']);
  }
  if (Object.hasOwn(payload, 'track_dates')) {
    out.track_dates = pick(payload.track_dates, ['dispatched', 'pending', 'out_for_delivery', 'delivered', 'expired']);
  }
  if (Object.hasOwn(payload, 'destination_country')) out.destination_country = pick(payload.destination_country, ['name']);
  if (Object.hasOwn(payload, 'checkpoints')) {
    out.checkpoints = Array.isArray(payload.checkpoints) ? payload.checkpoints.slice(0, MAX_CHECKPOINTS + 1).map(row => pick(row,
      ['order_number', 'message', 'location', 'city', 'state', 'country_name', 'country_iso3', 'checkpoint_time',
        'display_checkpoint_time', 'status_message_id'])) : null;
  }
  return JSON.stringify(out);
}

/**
 * The tracking page's own reCAPTCHA v3 and lookup, once Cloudflare lets it load, in a fresh
 * context: one shipment id, at most two lookups.
 */
export async function runEasyshipBrowser({ url, capture, handle, tier, maxTimeout, signal, installPolicy }) {
  const number = easyshipBrowserNumber(url, capture); if (!number) return undefined;
  signal?.throwIfAborted();
  const start = Date.now(), reserve = Math.min(2000, Math.max(25, Math.floor(maxTimeout / 10)));
  const deadline = start + maxTimeout - reserve, lookup = easyshipLookupUrl(number);
  let page, onResponse, accepting = true, expired = false, finish;
  let pageStatus = 0, lookups = 0, runtimeFailed = false;
  const rows = [], pending = new Set();
  const left = (cap = 60000) => { signal?.throwIfAborted(); const ms = Math.min(cap, deadline - Date.now());
    if (expired || ms <= 0) throw new Error('Easyship browser deadline'); return ms; };
  const result = () => ({ tier, status: 'success', durationMs: Date.now() - start, effectiveUrl: url,
    // A lookup read after Cloudflare's check counts, not the check's own refused page before it.
    statusCode: rows.some(row => row.body) ? 200 : pageStatus, html: '', body: new Uint8Array(), cookies: [], capturedResponses: rows,
    reason: rows.length ? 'easyship-reply' : runtimeFailed ? 'easyship-runtime' : 'easyship-capture_missing' });
  const work = async run => {
    page = run.page;
    let terminal = new Promise(resolve => { finish = resolve; });
    // Only this shipment's lookup, and the preflight its token header needs, reach Easyship's API;
    // the preview, the surveys and other shipments do not.
    await page.route(/^https:\/\/api\.easyship\.com\//, async route => {
      const request = route.request();
      if (accepting && !expired && request.method() === 'OPTIONS' && request.url() === lookup) return route.fallback();
      if (!accepting || expired || !boundEasyshipLookup(request, number, page) || ++lookups > 2) return route.abort();
      return route.fallback();
    });
    onResponse = response => {
      if (!accepting || !boundEasyshipLookup(response.request(), number, page)) return;
      const headers = response.headers();
      const row = { url: lookup, status: response.status(), trackingNumberSubmitted: number,
        headers: Object.fromEntries(['content-type', 'retry-after'].filter(k => headers[k]).map(k => [k, headers[k].slice(0, 100)])),
        body: null, error: null, truncated: false, base64Encoded: false };
      rows.push(row);
      if (!READ.includes(row.status)) { row.body = ''; finish(); return; }
      // The API sends brotli; the length it declares is the compressed one, and the browser decodes the body.
      const length = Number(headers['content-length'] ?? 0);
      if (!Number.isSafeInteger(length) || length < 0 || length > EASYSHIP_CAPTURE_BYTES) { row.truncated = true; finish(); return; }
      const task = (async () => {
        const bytes = await response.body(); if (!accepting) return;
        if (bytes.length > EASYSHIP_CAPTURE_BYTES) { row.truncated = true; return; }
        const text = bytes.toString('utf8');
        if (CHALLENGE.test(text.slice(0, 64000))) { row.error = 'challenge-html'; return; }
        let payload; try { payload = JSON.parse(text); } catch { row.error = 'invalid-json'; return; }
        // A refused token gets a bare request to reload, unlike the unknown shipment's answer.
        if (row.status === 404 && typeof payload?.status === 'string' && REFUSED.test(payload.status.trim())) {
          row.error = 'recaptcha-refused'; row.body = ''; return;
        }
        row.body = projectEasyshipReply(payload);
      })().catch(() => { if (accepting) row.error = 'body-read'; }).finally(() => { pending.delete(task); finish(); });
      pending.add(task);
    };
    page.on('response', onResponse);
    // Cloudflare may first answer with its check, which reloads the page once it passes; the page
    // then reads the shipment id from its address, asks reCAPTCHA for a token and sends both.
    pageStatus = (await page.goto(url, { waitUntil: 'domcontentloaded', timeout: left(25000) }))?.status() ?? 0;
    left();
    await page.bringToFront().catch(() => {}); left();
    await terminal;
    if (pending.size) await Promise.all([...pending]);
    // A refused token is the verdict on that one token: the reloaded page asks for a new one, once.
    if (rows.at(-1)?.error === 'recaptcha-refused' && lookups < 2 && deadline - Date.now() > 10000) {
      terminal = new Promise(resolve => { finish = resolve; });
      await page.reload({ waitUntil: 'domcontentloaded', timeout: left(25000) }); left();
      await terminal;
      if (pending.size) await Promise.all([...pending]);
    }
    return result();
  };
  try {
    if (!Number.isFinite(maxTimeout) || maxTimeout < 1 || deadline <= start) { runtimeFailed = true; return result(); }
    return await withHelperContext({ handle, label: 'Easyship', timeoutMs: Math.max(1, deadline - Date.now()), signal, installPolicy,
      cleanupMs: Math.min(1500, reserve), check: () => left(), closeOnAbort: true, replaceOpening: true,
      onExpire: () => { expired = true; },
      onFailure: () => {
        if (signal?.aborted) signal.throwIfAborted();
        if (!pageStatus) runtimeFailed = true;
        return result();
      },
      onStop: () => {
        accepting = false; expired = true;
        if (page && onResponse) page.off('response', onResponse);
      } }, work);
  } finally {
    for (const row of rows) if (READ.includes(row.status) && row.body === null && !row.error && !row.truncated) row.error = 'capture-incomplete';
    console.warn(JSON.stringify({ level: 'warn', event: 'easyship.lookup', lookups, page: pageStatus, status: rows.at(-1)?.status ?? 0,
      reason: result().reason }));
  }
}

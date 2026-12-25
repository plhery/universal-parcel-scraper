import { withHelperContext } from './helper-context.mjs';

/** The tracking page, which opens one bill, booking or container from its path. */
export const MAERSK_PAGE = 'https://www.maersk.com/tracking/';
export const MAERSK_LOOKUP = 'https://api.maersk.com/synergy/tracking/';
export const MAERSK_CAPTURE_BYTES = 2000000;
// A container with its check digit, or a bill of lading or booking of nine characters, as the page takes them.
const NUMBER = /^(?:[A-Z]{3}[UJZ]\d{7}|(?=[A-Z]*\d)[A-Z0-9]{9})$/;
const BLOCKED = /<title>\s*(?:Access Denied|Just a moment|Attention Required)|_cf_chl_opt|errors\.edgesuite\.net/i;
const MAX_CONTAINERS = 200;
const MAX_ROWS = 500;

export const maerskPageUrl = number => `${MAERSK_PAGE}${number}`;
/** The lookup the page makes for one number, for Maersk's own carrier code. */
export const maerskLookupUrl = number => `${MAERSK_LOOKUP}${number}?${new URLSearchParams({ operator: 'MAEU' })}`;

export function maerskBrowserNumber(url, capture = {}) {
  let u; try { u = new URL(url); } catch { return null; }
  const number = u.pathname.startsWith('/tracking/') ? u.pathname.slice('/tracking/'.length) : '';
  return NUMBER.test(number) && url === maerskPageUrl(number) && capture.captureResponses?.length === 1
    && capture.captureResponses[0] === maerskLookupUrl(number) ? number : null;
}

/** The page's own lookup of this whole number. */
export function boundMaerskLookup(request, number, page) {
  return request.method() === 'GET' && request.url() === maerskLookupUrl(number) && (!page || request.frame() === page.mainFrame());
}

/**
 * The shipment's kind and number, the country it is bound for, its containers and their moves at each
 * place: vessels, voyages, parties and cargo stay behind. Lists keep one entry past the adapter's limits, so an overflow
 * still shows.
 */
export function projectMaerskReply(payload) {
  const record = x => !!x && typeof x === 'object' && !Array.isArray(x);
  const text = (x, n = 200) => typeof x === 'string' ? x.slice(0, n) : x === null || typeof x === 'number' || typeof x === 'boolean' ? x : null;
  const pick = (x, keys) => Object.fromEntries(keys.filter(k => Object.hasOwn(x, k)).map(k => [k, text(x[k])]));
  const list = (x, max, read) => Array.isArray(x) ? x.slice(0, max + 1).map(row => record(row) ? read(row) : null) : x === null || x === undefined ? x : 'unreadable';
  if (!record(payload)) return 'null';
  // The country the shipment, or one container of it, is bound for.
  const bound = x => record(x.destination) ? { destination: pick(x.destination, ['country_code']) } : {};
  const out = { ...pick(payload, ['is_container_search', 'tpdoc_num', 'is_cancelled_shipment', 'status', 'message', 'requestUri']), ...bound(payload) };
  if (Object.hasOwn(payload, 'containers')) {
    out.containers = list(payload.containers, MAX_CONTAINERS, container => {
      const kept = { ...pick(container, ['container_num', 'shipment_num']), ...bound(container) };
      if (Object.hasOwn(container, 'locations')) {
        kept.locations = list(container.locations, MAX_ROWS, location => {
          const place = pick(location, ['terminal', 'city', 'state', 'country', 'country_code']);
          if (Object.hasOwn(location, 'events')) {
            place.events = list(location.events, MAX_ROWS,
              row => pick(row, ['activity', 'event_time', 'event_time_type', 'stempty', 'actfor', 'transport_mode']));
          }
          return place;
        });
      }
      return kept;
    });
  }
  return JSON.stringify(out);
}

/**
 * The tracking page for one whole number in a fresh context. Akamai lets the page's own lookup
 * through with the sensor data its script sends; only that lookup, at most twice, reaches
 * Maersk's tracking API, and its reply is read decoded.
 */
export async function runMaerskBrowser({ url, capture, handle, tier, maxTimeout, signal, installPolicy }) {
  const number = maerskBrowserNumber(url, capture); if (!number) return undefined;
  signal?.throwIfAborted();
  const start = Date.now(), reserve = Math.min(2000, Math.max(25, Math.floor(maxTimeout / 10)));
  const deadline = start + maxTimeout - reserve, lookup = maerskLookupUrl(number);
  let page, onResponse, accepting = true, expired = false;
  let pageStatus = 0, runtimeFailed = false, lookups = 0;
  const rows = [], pending = new Set();
  const left = (cap = 60000) => { signal?.throwIfAborted(); const ms = Math.min(cap, deadline - Date.now());
    if (expired || ms <= 0) throw new Error('Maersk browser deadline'); return ms; };
  const result = () => ({ tier, status: 'success', durationMs: Date.now() - start, effectiveUrl: url,
    statusCode: pageStatus, html: '', body: new Uint8Array(), cookies: [], capturedResponses: rows,
    reason: rows.length ? 'maersk-reply' : runtimeFailed ? 'maersk-runtime' : 'maersk-capture_missing' });
  const work = async run => {
    page = run.page;
    // Lookups of other numbers, and a third of this one, stay in the browser.
    await page.route(/^https:\/\/api\.maersk\.com\/synergy\/tracking\//, async route => {
      if (!accepting || expired || !boundMaerskLookup(route.request(), number, page) || ++lookups > 2) return route.abort();
      return route.fallback();
    });
    onResponse = response => {
      if (!accepting || !boundMaerskLookup(response.request(), number, page)) return;
      const headers = response.headers();
      const row = { url: lookup, status: response.status(), trackingNumberSubmitted: number,
        headers: Object.fromEntries(['content-type', 'retry-after'].filter(k => headers[k]).map(k => [k, headers[k].slice(0, 100)])),
        body: null, error: null, truncated: false, base64Encoded: false };
      rows.push(row);
      // Only a reply and a not-found answer carry JSON the adapter reads; Akamai's refusal and the others keep their status.
      if (row.status !== 200 && row.status !== 404) { row.body = ''; return; }
      // The length of a compressed reply is that of its compressed bytes.
      const length = Number(headers['content-length'] ?? 0);
      if (!Number.isSafeInteger(length) || length < 0 || length > MAERSK_CAPTURE_BYTES) { row.truncated = true; return; }
      const task = (async () => {
        const bytes = await response.body(); if (!accepting) return;
        if (bytes.length > MAERSK_CAPTURE_BYTES) { row.truncated = true; return; }
        const text = bytes.toString('utf8');
        if (BLOCKED.test(text.slice(0, 64000))) { row.error = 'challenge-html'; return; }
        let payload; try { payload = JSON.parse(text); } catch {
          if (row.status === 200) row.error = 'invalid-json'; else row.body = '';
          return;
        }
        row.body = projectMaerskReply(payload);
      })().catch(() => { if (accepting) row.error = 'body-read'; }).finally(() => pending.delete(task));
      pending.add(task);
    };
    page.on('response', onResponse);
    pageStatus = (await page.goto(url, { waitUntil: 'domcontentloaded', timeout: left(25000) }))?.status() ?? 0;
    left(); if (new URL(page.url()).origin !== new URL(url).origin) { runtimeFailed = true; return result(); }
    // Akamai's refusal of the page itself: the page never asks.
    if (pageStatus !== 200) return result();
    await page.bringToFront().catch(() => {}); left();
    while (!rows.length) await page.waitForTimeout(Math.min(250, left()));
    if (pending.size) await Promise.all([...pending]);
    return result();
  };
  try {
    if (!Number.isFinite(maxTimeout) || maxTimeout < 1 || deadline <= start) { runtimeFailed = true; return result(); }
    return await withHelperContext({ handle, label: 'Maersk', timeoutMs: Math.max(1, deadline - Date.now()), signal, installPolicy,
      cleanupMs: Math.min(1500, reserve), check: () => left(), closeOnAbort: true,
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
    for (const row of rows) if (row.body === null && !row.error && !row.truncated) row.error = 'capture-incomplete';
    console.warn(JSON.stringify({ level: 'warn', event: 'maersk.lookup', lookups, page: pageStatus,
      status: rows.at(-1)?.status ?? 0, reason: result().reason }));
  }
}

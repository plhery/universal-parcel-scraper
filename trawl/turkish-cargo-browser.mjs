import { withHelperContext } from './helper-context.mjs';

const ORIGIN = 'https://www.turkishcargo.com';
const PAGE = '/en/cargo-tracking';
const API = `${ORIGIN}/api/proxy/onlineServices/shipmentTracking`;
const PREFIX = '235';
const MAX_BODY = 600_000;
const MAX_REPLIES = 5;

/** The serial of the one Turkish Cargo waybill a request names, else null. */
export function turkishCargoBrowserNumber(rawUrl, capture = {}) {
  let url;
  try { url = new URL(rawUrl); } catch { return null; }
  const serial = url.searchParams.get('awbNumber') ?? '';
  const valid = /^\d{8}$/.test(serial) && Number(serial.slice(0, 7)) % 7 === Number(serial[7]);
  if (url.origin !== ORIGIN || url.username || url.password || url.pathname !== PAGE || url.hash
    || [...url.searchParams].length !== 2 || url.searchParams.get('awbPrefix') !== PREFIX || !valid
    || capture.captureResponses?.length !== 1 || capture.captureResponses[0] !== API) return null;
  return serial;
}

/** Whether a request is the page's own search for exactly this waybill and nothing else. */
export function boundTurkishCargoSearch(request, serial) {
  let url, body;
  try { url = new URL(request.url()); body = JSON.parse(request.postData() ?? ''); } catch { return false; }
  const filters = body && typeof body === 'object' && !Array.isArray(body) ? body.trackingFilters : null;
  const filter = Array.isArray(filters) && filters.length === 1 ? filters[0] : null;
  return request.method() === 'POST' && url.origin + url.pathname === API && !url.search && !url.username && !url.password
    && Object.keys(body).length === 1 && !!filter && typeof filter === 'object'
    && Object.keys(filter).sort().join() === 'masterDocumentNumber,shipmentPrefix'
    && String(filter.shipmentPrefix) === PREFIX && filter.masterDocumentNumber === serial;
}

/**
 * The tracking page in one fresh context, through the request's proxy when it names one: the page
 * reads the waybill from its address and posts its search, whose reply is kept with the whole
 * waybill it was bound to. A PerimeterX refusal is kept as its status; the page does not search
 * again after one, so the first bound reply ends the run.
 */
export async function runTurkishCargoBrowser({ url, handle, tier, maxTimeout, capture, installPolicy, signal, openContext }) {
  const serial = turkishCargoBrowserNumber(url, capture);
  if (!serial) return undefined;
  const number = PREFIX + serial;
  const start = Date.now();
  let page, onResponse;
  let expired = false;
  let accepting = true;
  let replies = 0;
  let statusCode = 0;
  const entries = [];
  const remaining = () => Math.max(1, Math.floor(maxTimeout - (Date.now() - start)));
  const result = () => ({ tier, status: 'success', durationMs: Date.now() - start,
    // The rendered page is left out: the reply is the evidence the adapter reads.
    effectiveUrl: url, html: '', body: new Uint8Array(), statusCode, cookies: [], capturedResponses: entries });
  const failed = () => {
    if (signal?.aborted) signal.throwIfAborted();
    if (entries.length) return result();
    return { tier, status: 'error', durationMs: Date.now() - start,
      reason: expired ? 'Turkish Cargo browser budget exhausted' : 'Turkish Cargo browser retrieval failed' };
  };
  if (!Number.isFinite(maxTimeout) || maxTimeout < 1) return failed();
  return withHelperContext({ handle, label: 'Turkish Cargo', timeoutMs: maxTimeout, signal, openContext, installPolicy,
    closeOnAbort: true, onExpire: () => { expired = true; }, onFailure: failed,
    onStop: () => {
      accepting = false;
      expired = true;
      if (page && onResponse) page.off('response', onResponse);
    } }, async run => {
    page = run.page;
    let finish;
    const terminal = new Promise(resolve => { finish = resolve; });
    onResponse = response => {
      if (!accepting) return;
      const request = response.request();
      if (request.frame() !== page.mainFrame() || !boundTurkishCargoSearch(request, serial)) return;
      if (++replies > MAX_REPLIES) { accepting = false; finish(); return; }
      const headers = response.headers();
      const entry = { url: API, status: response.status(), body: null, trackingNumberSubmitted: number,
        headers: Object.fromEntries(['content-type', 'retry-after'].filter(key => headers[key])
          .map(key => [key, headers[key].slice(0, 100)])), truncated: false, base64Encoded: false, error: null };
      entries.push(entry);
      const length = Number(headers['content-length'] ?? 0);
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_BODY) { entry.truncated = true; finish(); return; }
      // A refusal is kept by its status alone: its body carries PerimeterX's tokens.
      if (entry.status !== 200) { finish(); return; }
      void response.body().then(body => {
        if (!accepting) return;
        if (body.length > MAX_BODY) entry.truncated = true;
        else entry.body = body.toString('utf8');
        finish();
      }).catch(() => {
        if (accepting) { entry.error = 'Turkish Cargo tracking response could not be read'; finish(); }
      });
    };
    page.on('response', onResponse);
    const navigation = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: remaining() });
    statusCode = navigation?.status() ?? 0;
    // A refused page never posts its search.
    if (statusCode >= 400 && !entries.length) return result();
    await terminal;
    return result();
  });
}

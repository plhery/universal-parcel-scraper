import { withHelperContext } from './helper-context.mjs';

const ORIGIN = 'https://www.afklcargo.com';
const PAGE = `${ORIGIN}/mycargo/shipment/detail/`;
const SEARCH = `${ORIGIN}/mycargo/shipment/singlesearch`;
const API_PATH = '/mycargo/api/tnt-api/shipments/';
const MAX_BODY = 1_000_000;
const ACCEPT_MS = 15_000;
const POLL_MS = 250;
// A reply about the waybill: its record, or the statuses the page reads as no information.
const ANSWERS = new Set([200, 404, 412]);

/** The whole air waybill a request names, for Air France (057), KLM (074) or Martinair (129), else null. */
export function airFranceKlmBrowserNumber(url, capture = {}) {
  if (typeof url !== 'string' || !url.startsWith(PAGE)) return null;
  const waybill = url.slice(PAGE.length);
  const serial = /^(?:057|074|129)(\d{8})$/.exec(waybill)?.[1];
  return serial && Number(serial.slice(0, 7)) % 7 === Number(serial[7])
    && capture.captureResponses?.length === 1 && capture.captureResponses[0] === ORIGIN + API_PATH + waybill ? waybill : null;
}

/** Whether Akamai has accepted the visit: its `_abck` cookie then says `~0~` where it said `~-1~`. */
export function akamaiAccepted(cookies) {
  return cookies.some(cookie => cookie.name === '_abck' && String(cookie.value).split('~')[1] === '0');
}

// Akamai's own cookies, of the last visit that got an answer and was still accepted after it. They name no
// shipment, and only this helper reads them.
const AKAMAI = new Set(['_abck', 'ak_bmsc', 'bm_sv', 'bm_sz']);
const lastVisit = { cookies: null };

/**
 * The tracker's search page in a fresh context, whose script then asks for the one waybill.
 * Akamai resets that request until it has accepted the visit, which it does once the pointer has
 * moved on the page, and refuses an address for minutes after a few resets. So the helper asks
 * only in an accepted visit, once, and starts from the cookies of the last one that got an answer.
 */
export async function runAirFranceKlmBrowser({ url, handle, tier, maxTimeout, capture, installPolicy, signal, openContext, visit = lastVisit }) {
  const waybill = airFranceKlmBrowserNumber(url, capture);
  if (!waybill) return undefined;
  const start = Date.now(), endpoint = ORIGIN + API_PATH + waybill;
  let page, onResponse;
  let expired = false;
  let accepting = true;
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
      reason: expired ? 'Air France KLM Cargo browser budget exhausted' : 'Air France KLM Cargo browser retrieval failed' };
  };
  if (!Number.isFinite(maxTimeout) || maxTimeout < 1) return failed();
  return withHelperContext({ handle, label: 'Air France KLM Cargo', timeoutMs: maxTimeout, signal, openContext, installPolicy,
    closeOnAbort: true, onExpire: () => { expired = true; }, onFailure: failed,
    onStop: () => {
      accepting = false;
      if (page && onResponse) page.off('response', onResponse);
    } }, async run => {
    page = run.page;
    let finish;
    const terminal = new Promise(resolve => { finish = resolve; });
    onResponse = response => {
      const request = response.request();
      if (!accepting || request.method() !== 'GET' || request.frame() !== page.mainFrame() || response.url() !== endpoint) return;
      accepting = false;
      const headers = response.headers();
      const entry = { url: endpoint, status: response.status(), body: null, trackingNumberSubmitted: waybill,
        headers: Object.fromEntries(['content-type', 'retry-after'].filter(key => headers[key])
          .map(key => [key, headers[key].slice(0, 100)])), truncated: false, base64Encoded: false, error: null };
      entries.push(entry);
      const length = Number(headers['content-length'] ?? 0);
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_BODY) { entry.truncated = true; finish(true); return; }
      // Only a record is read: every other answer is told by its status.
      if (entry.status !== 200) { finish(true); return; }
      void response.body().then(body => {
        if (body.length > MAX_BODY) entry.truncated = true;
        else entry.body = body.toString('utf8');
      }).catch(() => { entry.error = 'Air France KLM Cargo tracking response could not be read'; }).then(() => finish(true));
    };
    page.on('response', onResponse);
    const open = async () => {
      const navigation = await page.goto(SEARCH, { waitUntil: 'domcontentloaded', timeout: remaining() });
      statusCode = navigation?.status() ?? 0;
      return statusCode < 400;
    };
    // The listener reads the answer: the page only sends the request, and a reset one rejects.
    const ask = () => Promise.race([terminal, page.evaluate(path => fetch(path, { headers: { Accept: 'application/json' } })
      .then(() => true, () => false), API_PATH + waybill).then(sent => sent ? terminal : false)]);
    const cookies = () => run.context.cookies(ORIGIN);
    const accepted = async () => {
      for (let step = 0, until = Date.now() + ACCEPT_MS; Date.now() < until && !run.expired;) {
        if (akamaiAccepted(await cookies())) return true;
        for (let move = 0; move < 6; move++, step++) await page.mouse.move(420 + 260 * Math.sin(step / 5), 320 + 180 * Math.cos(step / 7));
        await page.waitForTimeout(POLL_MS);
      }
      return false;
    };

    const kept = visit.cookies;
    visit.cookies = null;
    if (kept) await run.context.addCookies(kept);
    if (!await open()) return result();
    let answered = await accepted() && await ask();
    // Cookies of an earlier visit can have lapsed: a new visit starts without them.
    if (!answered && kept) {
      await run.context.clearCookies();
      if (!await open()) return result();
      answered = await accepted() && await ask();
    }
    if (answered && ANSWERS.has(entries[0].status)) {
      const left = await cookies();
      if (akamaiAccepted(left)) visit.cookies = left.filter(cookie => AKAMAI.has(cookie.name));
    }
    return result();
  });
}

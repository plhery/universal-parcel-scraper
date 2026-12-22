import { withHelperContext } from './helper-context.mjs';

const ORIGIN = 'https://www.dhl.com';
const PAGE = '/global-en/home/tracking/tracking-parcel.html';
const API = `${ORIGIN}/utapi`;
const MAX_BODY = 1_000_000;
// DHL's check is a proof of work of some 4 s. Its cookie is good for three tracking requests, the one
// that waited for the check and two more, so the browser's next two lookups send it. A visit that goes
// on past a refused cookie can be refused for good: it starts over without one.
const CHECK_COOKIE = 'sec_cpt';
const CHECK_READS = 2;
const CHECK_MS = 60 * 60_000;
const checks = new WeakMap();

export function dhlExpressBrowserNumber(rawUrl, capture = {}) {
  let url;
  try { url = new URL(rawUrl); } catch { return null; }
  const number = url.searchParams.get('tracking-id') ?? '';
  const waybill = /^\d{10}$/.test(number) && Number(number.slice(0, 9)) % 7 === Number(number[9]);
  // An Express piece identifier, which the page resolves to its waybill.
  const piece = /^JD01\d{16}$/.test(number);
  if (url.origin !== ORIGIN || url.username || url.password || url.pathname !== PAGE || url.hash
    || [...url.searchParams].length !== 2 || url.searchParams.get('submit') !== '1' || !(waybill || piece)
    || capture.captureResponses?.length !== 1 || capture.captureResponses[0] !== API) return null;
  return number;
}

/** Let the public page finish its own SEC-CPT verification in one isolated context. */
export async function runDhlExpressBrowser({ url, handle, tier, maxTimeout, capture, installPolicy }) {
  const number = dhlExpressBrowserNumber(url, capture);
  if (!number) return undefined;
  const start = Date.now();
  let page, onResponse, kept;
  let expired = false;
  let accepting = true;
  let responseCount = 0;
  let totalBytes = 0;
  let statusCode = 0;
  const entries = [];
  const remaining = () => Math.max(1, Math.floor(maxTimeout - (Date.now() - start)));
  const result = () => ({ tier, status: 'success', durationMs: Date.now() - start,
    // TRAWL requires a body or HTML to forward captures. Omit the rendered page,
    // whose recipient details are unrelated to the requested tracking evidence.
    effectiveUrl: url, html: '', body: new Uint8Array(), statusCode, cookies: [], capturedResponses: entries });
  const failed = () => {
    // Preserve an observed challenge at the deadline for adapter classification.
    if (entries.length) return result();
    return { tier, status: 'error', durationMs: Date.now() - start,
      reason: expired ? 'DHL Express browser budget exhausted' : 'DHL Express browser retrieval failed' };
  };
  if (!Number.isFinite(maxTimeout) || maxTimeout < 1) return failed();
  return withHelperContext({ handle, label: 'DHL Express', timeoutMs: maxTimeout, installPolicy,
    onExpire: () => { expired = true; }, onFailure: failed,
    onStop: () => {
      accepting = false;
      expired = true;
      if (page && onResponse) page.off('response', onResponse);
    } }, async run => {
    page = run.page;
    let finish, startOver;
    const terminal = new Promise(resolve => { finish = resolve; });
    const refused = new Promise(resolve => { startOver = resolve; });
    onResponse = response => {
      if (!accepting) return;
      let responseUrl;
      try { responseUrl = new URL(response.url()); } catch { return; }
      if (responseUrl.origin + responseUrl.pathname !== API || responseUrl.username || responseUrl.password
        || responseUrl.searchParams.getAll('trackingNumber').length !== 1
        || responseUrl.searchParams.get('trackingNumber') !== number || response.request().method() !== 'GET'
        || response.status() === 204) return;
      if (++responseCount > 10) {
        entries.at(-1).error = 'DHL tracking response limit exceeded'; accepting = false; finish(); return;
      }
      const headers = response.headers();
      const entry = { url: response.url(), status: response.status(), body: null,
        headers: Object.fromEntries(['content-type', 'retry-after'].filter(key => headers[key])
          .map(key => [key, headers[key].slice(0, 100)])), truncated: false, base64Encoded: false, error: null };
      entries.push(entry);
      // The page receives a 428, runs its own proof of work, verifies it,
      // then repeats tracking. Keep the status, never the challenge tokens.
      if (entry.status === 428) { if (kept) startOver(true); return; }
      if (entry.status !== 200 && entry.status !== 404) { finish(); return; }
      const length = Number(headers['content-length'] ?? 0);
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_BODY || totalBytes >= 3 * MAX_BODY) {
        entry.truncated = true; finish(); return;
      }
      void response.body().then(body => {
        if (!accepting) return;
        totalBytes += body.length;
        if (body.length > MAX_BODY || totalBytes > 3 * MAX_BODY) entry.truncated = true;
        else entry.body = body.toString('utf8');
        finish();
      }).catch(() => {
        if (accepting) { entry.error = 'DHL tracking response could not be read'; finish(); }
      });
    };
    page.on('response', onResponse);
    const open = async () => {
      const navigation = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: remaining() });
      statusCode = navigation?.status() ?? 0;
    };
    // Two lookups at once never share a cookie: each takes it out for its own visit.
    kept = checks.get(handle.browser);
    checks.delete(handle.browser);
    if (kept && kept.until <= Date.now()) kept = undefined;
    if (kept) await run.context.addCookies([kept.cookie]);
    await open();
    if (await Promise.race([terminal, refused])) {
      kept = undefined;
      await run.context.clearCookies();
      await open();
      await terminal;
    }
    if ([200, 404].includes(entries.at(-1)?.status)) {
      const reads = kept ? kept.reads - 1 : entries.some(entry => entry.status === 428) ? CHECK_READS : 0;
      const cookie = reads && (await run.context.cookies(ORIGIN).catch(() => [])).find(({ name }) => name === CHECK_COOKIE);
      if (cookie) checks.set(handle.browser, { cookie, reads, until: kept?.until ?? Date.now() + CHECK_MS });
    }
    return result();
  });
}

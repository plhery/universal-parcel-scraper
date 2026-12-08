import { withHelperContext } from './helper-context.mjs';

export const DEPO_ORIGIN = 'https://depo.sk';
export const DEPO_CAPTURE_BYTES = 128000;
// The tracker takes digits only.
const NUMBER = /^\d{1,30}$/;
const PAGE = '/sledovanie-zasielky/';
const AJAX = '/engine/wp-admin/admin-ajax.php';
const ACTION = 'get_tracking_info';
const CHALLENGE = /_cf_chl_opt|cf-chl-|<title>\s*(?:Just a moment|Access Denied|Access Forbidden|Attention Required)/i;
// The tracker's answer to a missing token or one reCAPTCHA scores too low.
const REFUSED = 'recaptcha-failed';
const MAX_STATES = 301;
const FORM_NUMBER = '#depoTrackingForm input.tracking-no';
// Pointer moves hang in Camoufox, so the helper only waits before it submits.
const RESUBMIT_MS = 4000;

export const depoPageUrl = number => `${DEPO_ORIGIN}${PAGE}?${new URLSearchParams({ number })}`;
/** The address the page posts every number to, with the number and its reCAPTCHA token in the form. */
export const depoAjaxUrl = () => `${DEPO_ORIGIN}${AJAX}`;

export function depoBrowserNumber(url, capture = {}) {
  let u; try { u = new URL(url); } catch { return null; }
  const number = u.pathname === PAGE && u.searchParams.getAll('number').length === 1 ? u.searchParams.get('number') : '';
  return NUMBER.test(number) && url === depoPageUrl(number) && capture.captureResponses?.length === 1
    && capture.captureResponses[0] === depoAjaxUrl() ? number : null;
}

/** The page's own lookup of this number, with the reCAPTCHA token it obtained. */
export function boundDepoLookup(request, number, page) {
  if (request.method() !== 'POST' || request.url() !== depoAjaxUrl()) return false;
  let form; try { form = new URLSearchParams(request.postData() ?? ''); } catch { return false; }
  return form.getAll('tracking-no').length === 1 && form.get('tracking-no') === number
    && form.getAll('action').length === 1 && form.get('action') === ACTION && (!page || request.frame() === page.mainFrame());
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const char = code => code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
const text = (html, limit = 120) => html.replace(/<[^>]*>/g, ' ')
  .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi,
    (_, dec, hex, name) => dec ? char(Number(dec)) : hex ? char(parseInt(hex, 16)) : NAMED[name.toLowerCase()])
  .replace(/\s+/g, ' ').trim().slice(0, limit);
const field = (html, re, limit) => { const m = re.exec(html); return m ? text(m[1], limit) : null; };

/**
 * Tracking fields only, from the HTML the tracker answers with: the reply's type, each state's
 * name, time and place, and the number and message of an error. The sender and the cash on
 * delivery stay behind.
 */
export function projectDepoReply(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return 'null';
  const out = { type: typeof payload.type === 'string' ? payload.type.slice(0, 40) : null };
  const html = typeof payload.data === 'string' ? payload.data.slice(0, DEPO_CAPTURE_BYTES) : '';
  if (out.type === 'success') {
    const list = html.indexOf('<div class="trackingOrderStates"');
    out.states = list < 0 ? null : html.slice(list).split(/<div class="state(?:\s[^"]*)?">/).slice(1, MAX_STATES + 1).map(state => ({
      name: field(state, /<h3 class="stateName(?:\s[^"]*)?">([\s\S]*?)<\/h3>/),
      time: field(state, /<p class="stateTime(?:\s[^"]*)?">([\s\S]*?)<\/p>/, 40),
      place: field(state, /<p class="statePlace(?:\s[^"]*)?">([\s\S]*?)<\/p>/),
    }));
  } else {
    out.number = field(html, /<span class="number">([\s\S]*?)<\/span>/, 40);
    out.message = field(html, /<p class="msg">([\s\S]*?)<\/p>/, 200);
  }
  return JSON.stringify(out);
}

/** The tracker page's own reCAPTCHA and lookup, in a fresh context: one number, at most two lookups. */
export async function runDepoBrowser({ url, capture, handle, tier, maxTimeout, signal, installPolicy }) {
  const number = depoBrowserNumber(url, capture); if (!number) return undefined;
  signal?.throwIfAborted();
  const start = Date.now(), reserve = Math.min(2000, Math.max(25, Math.floor(maxTimeout / 10)));
  const deadline = start + maxTimeout - reserve, ajax = depoAjaxUrl();
  let page, onResponse, accepting = true, expired = false, finish;
  let pageStatus = 0, lookups = 0, runtimeFailed = false;
  const rows = [], pending = new Set();
  const left = (cap = 60000) => { signal?.throwIfAborted(); const ms = Math.min(cap, deadline - Date.now());
    if (expired || ms <= 0) throw new Error('Depo browser deadline'); return ms; };
  const result = () => ({ tier, status: 'success', durationMs: Date.now() - start, effectiveUrl: url,
    statusCode: pageStatus, html: '', body: new Uint8Array(), cookies: [], capturedResponses: rows,
    reason: rows.length ? 'depo-reply' : runtimeFailed ? 'depo-runtime' : 'depo-capture_missing' });
  const work = async run => {
    page = run.page;
    let terminal = new Promise(resolve => { finish = resolve; });
    // Only this number's lookup goes out; the site's other AJAX calls and other numbers do not.
    await page.route(/^https:\/\/depo\.sk\/engine\/wp-admin\/admin-ajax\.php(?:[?#]|$)/, async route => {
      const request = route.request();
      if (!accepting || expired || !boundDepoLookup(request, number, page) || ++lookups > 2) return route.abort();
      return route.fallback();
    });
    onResponse = response => {
      if (!accepting || !boundDepoLookup(response.request(), number, page)) return;
      const headers = response.headers();
      const row = { url: ajax, status: response.status(), trackingNumberSubmitted: number,
        headers: Object.fromEntries(['content-type', 'retry-after'].filter(k => headers[k]).map(k => [k, headers[k].slice(0, 100)])),
        body: null, error: null, truncated: false, base64Encoded: false };
      rows.push(row);
      if (row.status !== 200) { row.body = ''; finish(); return; }
      const length = Number(headers['content-length'] ?? 0);
      if (!Number.isSafeInteger(length) || length < 0 || length > DEPO_CAPTURE_BYTES) { row.truncated = true; finish(); return; }
      const task = (async () => {
        const bytes = await response.body(); if (!accepting) return;
        if (bytes.length > DEPO_CAPTURE_BYTES) { row.truncated = true; return; }
        const text = bytes.toString('utf8');
        if (CHALLENGE.test(text.slice(0, 64000))) { row.error = 'challenge-html'; return; }
        // The tracker sends its JSON as text/html.
        let payload; try { payload = JSON.parse(text); } catch { row.error = 'invalid-json'; return; }
        // A refused token says so and nothing else.
        if (payload?.type === REFUSED) { row.error = 'recaptcha-refused'; row.body = ''; return; }
        row.body = projectDepoReply(payload);
      })().catch(() => { if (accepting) row.error = 'body-read'; }).finally(() => { pending.delete(task); finish(); });
      pending.add(task);
    };
    page.on('response', onResponse);
    pageStatus = (await page.goto(url, { waitUntil: 'domcontentloaded', timeout: left(25000) }))?.status() ?? 0;
    left(); if (page.url() !== url) { runtimeFailed = true; return result(); }
    if (pageStatus !== 200) return result();
    await page.bringToFront().catch(() => {}); left();
    // The page reads the number from its address, asks reCAPTCHA for a token, then posts both.
    await terminal;
    if (pending.size) await Promise.all([...pending]);
    // The token the page asks for as it loads scores low. A few seconds later, the prefilled
    // form's own submit asks reCAPTCHA again, once.
    if (rows.at(-1)?.error === 'recaptcha-refused' && lookups < 2 && deadline - Date.now() > RESUBMIT_MS + 8000) {
      terminal = new Promise(resolve => { finish = resolve; });
      await page.waitForTimeout(RESUBMIT_MS); left();
      await page.locator(FORM_NUMBER).press('Enter', { timeout: left(5000) });
      await terminal;
      if (pending.size) await Promise.all([...pending]);
    }
    return result();
  };
  try {
    if (!Number.isFinite(maxTimeout) || maxTimeout < 1 || deadline <= start) { runtimeFailed = true; return result(); }
    return await withHelperContext({ handle, label: 'Depo', timeoutMs: Math.max(1, deadline - Date.now()), signal, installPolicy,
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
    for (const row of rows) if (row.status === 200 && row.body === null && !row.error && !row.truncated) row.error = 'capture-incomplete';
    console.warn(JSON.stringify({ level: 'warn', event: 'depo.lookup', lookups, status: rows.at(-1)?.status ?? 0,
      reason: result().reason }));
  }
}

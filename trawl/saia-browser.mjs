import { createDecipheriv } from 'node:crypto';
import { withHelperContext } from './helper-context.mjs';

export const SAIA_PAGE = 'https://www.saia.com/track/details;pro=';
export const SAIA_DETAILS_API = 'https://www.saia.com/api/v1/tracking/find-full-details';
export const SAIA_CAPTURE_BYTES = 1_000_000;
// The cipher key the tracker's script gives every visitor, the same for all.
const CIPHER_KEY = 'Xn2r5u8x/A?D(G+KbPdSgVkYp3s6v9y$'; // gitleaks:allow
const PRO = /^\d{11}$/;
const SEALED = /^[A-Za-z0-9+/=%]{16,512}$/;
const CHALLENGE = /_cf_chl_opt|cf-chl-|<title>\s*(?:Just a moment|Access Denied|Attention Required)/i;
const MAX_ROWS = 501;
const MAX_LOOKUPS = 2;

export const saiaPageUrl = pro => `${SAIA_PAGE}${pro}`;

export function saiaBrowserNumber(url, capture = {}) {
  if (typeof url !== 'string' || !url.startsWith(SAIA_PAGE)) return null;
  const pro = url.slice(SAIA_PAGE.length);
  return PRO.test(pro) && capture.captureResponses?.length === 1 && capture.captureResponses[0] === SAIA_DETAILS_API ? pro : null;
}

/**
 * The PRO a details request carries, opened with the tracker's shared key: the page seals it as
 * base64(encodeURIComponent(base64(ciphertext)) + ':' + encodeURIComponent(base64(iv))) under AES-256-CBC.
 */
export function saiaRequestPro(address) {
  let u; try { u = new URL(address); } catch { return null; }
  if (u.origin + u.pathname !== SAIA_DETAILS_API || !u.search.startsWith('?proNumber=')) return null;
  const sealed = u.search.slice('?proNumber='.length);
  if (!SEALED.test(sealed)) return null;
  try {
    const pair = Buffer.from(decodeURIComponent(sealed), 'base64').toString('latin1').split(':');
    if (pair.length !== 2) return null;
    const [text, iv] = pair.map(part => Buffer.from(decodeURIComponent(part), 'base64'));
    if (iv.length !== 16 || !text.length || text.length % 16) return null;
    const decipher = createDecipheriv('aes-256-cbc', Buffer.from(CIPHER_KEY, 'utf8'), iv);
    const pro = Buffer.concat([decipher.update(text), decipher.final()]).toString('utf8');
    return PRO.test(pro) ? pro : null;
  } catch { return null; }
}

/** The page's details request for the whole PRO alone, from its own frame. */
export function isSaiaLookup(request, pro, page) {
  if (request.method() !== 'GET' || (page && request.frame() !== page.mainFrame())) return false;
  return saiaRequestPro(request.url()) === pro;
}

/**
 * What the adapter reads: the PRO the reply names, its status and weight, the estimate, the delivery's day and hours, the signature,
 * the shipper's name, the consignee and the history rows; the shipper's address, references, line items,
 * driver, trailer and terminals stay behind. A refusal keeps only its error.
 */
export function projectSaiaReply(payload) {
  const record = x => !!x && typeof x === 'object' && !Array.isArray(x);
  const scalar = x => ['string', 'number', 'boolean'].includes(typeof x) || x === null ? x : null;
  const pick = (x, keys) => record(x) ? Object.fromEntries(keys.filter(k => Object.hasOwn(x, k)).map(k => [k, scalar(x[k])])) : scalar(x);
  if (!record(payload)) return 'null';
  if (Object.hasOwn(payload, 'error')) return JSON.stringify({ error: scalar(payload.error) });
  const out = pick(payload, ['proNumber']);
  if (record(payload.shipper)) out.shipper = pick(payload.shipper, ['name']);
  if (Object.hasOwn(payload, 'consignee')) out.consignee = pick(payload.consignee, ['name', 'addressLine1', 'addressLine2', 'city', 'state', 'zip']);
  if (Object.hasOwn(payload, 'shipmentInformation')) out.shipmentInformation = pick(payload.shipmentInformation, ['status', 'totalWeight']);
  if (Object.hasOwn(payload, 'deliveryInformation')) {
    const d = payload.deliveryInformation;
    out.deliveryInformation = record(d) ? { ...pick(d, ['expectedDeliveryDate', 'deliveryDate', 'signature']),
      ...Object.fromEntries(['expectedDeliveryTime', 'deliveryTime'].filter(k => Object.hasOwn(d, k)).map(k => [k, pick(d[k], ['from', 'to'])])) } : null;
  }
  if (Object.hasOwn(payload, 'history')) {
    out.history = Array.isArray(payload.history)
      ? payload.history.slice(0, MAX_ROWS).map(row => pick(row, ['activity', 'date', 'time', 'city', 'state'])) : null;
  }
  return JSON.stringify(out);
}

/** The tracker's details page for one PRO, its own Turnstile, and the page's details request with that pass. */
export async function runSaiaBrowser({ url, capture, handle, tier, maxTimeout, signal, installPolicy, nudgeAfterMs = 3000 }) {
  const pro = saiaBrowserNumber(url, capture); if (!pro) return undefined;
  signal?.throwIfAborted();
  const start = Date.now(), reserve = Math.min(2000, Math.max(25, Math.floor(maxTimeout / 10)));
  const deadline = start + maxTimeout - reserve;
  let page, onResponse, accepting = true, expired = false, done = false;
  let pageStatus = 0, runtimeFailed = false, lookups = 0, nudges = 0, lastNudge = 0, widgetAt = 0;
  const rows = [], pending = new Set();
  const left = (cap = 60000) => { signal?.throwIfAborted(); const ms = Math.min(cap, deadline - Date.now());
    if (expired || ms <= 0) throw new Error('Saia browser deadline'); return ms; };
  const result = () => ({ tier, status: 'success', durationMs: Date.now() - start, effectiveUrl: url,
    statusCode: pageStatus, html: '', body: new Uint8Array(), cookies: [], capturedResponses: rows.map(row => ({ ...row })),
    reason: rows.length ? 'saia-reply' : runtimeFailed ? 'saia-runtime' : 'saia-verification_unfinished' });
  // The widget's frame, once it shows its checkbox at the frame's left edge.
  const widget = async () => {
    const frame = page.frames().find(f => f.url().startsWith('https://challenges.cloudflare.com/') && f.parentFrame() === page.mainFrame());
    const element = await frame?.frameElement().catch(() => null), box = await element?.boundingBox().catch(() => null);
    return box && box.width >= 200 && box.width <= 700 && box.height >= 50 && box.height <= 100 ? box : null;
  };
  const work = async run => {
    page = run.page;
    await page.route(/^https:\/\/www\.saia\.com\/api\/v1\/tracking\/find-full-details(?:\?|$)/, route => {
      // The page's own request for this PRO, at most twice.
      if (!accepting || expired || !isSaiaLookup(route.request(), pro, page) || ++lookups > MAX_LOOKUPS) return route.abort();
      return route.fallback();
    });
    onResponse = response => {
      const request = response.request();
      if (!accepting || !isSaiaLookup(request, pro, page)) return;
      const headers = response.headers();
      const row = { url: SAIA_DETAILS_API, status: response.status(), trackingNumberSubmitted: pro,
        headers: Object.fromEntries(['content-type', 'retry-after'].filter(k => headers[k]).map(k => [k, headers[k].slice(0, 100)])),
        body: null, error: null, truncated: false, base64Encoded: false };
      rows.push(row);
      // A refusal keeps its status, never its page; the service's answer for a PRO keeps its error.
      if (row.status !== 200 && row.status !== 422) { done = true; return; }
      const length = Number(headers['content-length'] ?? 0);
      if (!Number.isSafeInteger(length) || length < 0 || length > SAIA_CAPTURE_BYTES) { row.truncated = true; done = true; return; }
      const task = (async () => {
        const bytes = await response.body(); if (!accepting) return;
        if (bytes.length > SAIA_CAPTURE_BYTES) { row.truncated = true; return; }
        const text = bytes.toString('utf8');
        if (CHALLENGE.test(text.slice(0, 64000))) { row.error = 'challenge-html'; return; }
        let payload; try { payload = JSON.parse(text); } catch { row.error = 'invalid-json'; return; }
        row.body = projectSaiaReply(payload);
      })().catch(() => { if (accepting) row.error ??= 'body-read'; })
        .finally(() => { pending.delete(task); done = true; });
      pending.add(task);
    };
    page.on('response', onResponse);
    pageStatus = (await page.goto(url, { waitUntil: 'domcontentloaded', timeout: left(25000) }))?.status() ?? 0;
    left();
    if (pageStatus !== 200) return result();
    if (page.url() !== url) { runtimeFailed = true; return result(); }
    await page.bringToFront().catch(() => {});
    while (accepting && !expired && !done) {
      left();
      // The managed widget waits for a click on its checkbox; give it a moment to pass by itself first.
      if (!rows.length && nudges < 3 && Date.now() - lastNudge > 6000) {
        const box = await widget();
        if (box) {
          widgetAt ||= Date.now();
          if (Date.now() - widgetAt >= nudgeAfterMs) {
            nudges++; lastNudge = Date.now();
            await page.mouse.click(box.x + Math.min(30, box.width * 0.12), box.y + box.height / 2);
          }
        }
      }
      await page.waitForTimeout(Math.min(250, left()));
    }
    if (pending.size) await Promise.allSettled([...pending]);
    return result();
  };
  try {
    if (!Number.isFinite(maxTimeout) || maxTimeout < 1 || deadline <= start) { runtimeFailed = true; return result(); }
    return await withHelperContext({ handle, label: 'Saia', timeoutMs: Math.max(1, deadline - Date.now()), signal, installPolicy,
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
    for (const row of rows) if ([200, 422].includes(row.status) && row.body === null && !row.error && !row.truncated) row.error = 'capture-incomplete';
    console.warn(JSON.stringify({ level: 'warn', event: 'saia.verification', lookups, nudges, pageStatus, reason: result().reason }));
  }
}

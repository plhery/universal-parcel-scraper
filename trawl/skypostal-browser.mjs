import { createDecipheriv, pbkdf2 } from 'node:crypto';
import { promisify } from 'node:util';
import { withHelperContext } from './helper-context.mjs';

export const SKYPOSTAL_API = 'https://gtw.skypostal.com/api/secure';
export const SKYPOSTAL_CAPTURE_BYTES = 1_048_576;
const PAGE = 'https://tracking.skypostal.com/';
// The passphrase the page's script seals every lookup and opens every reply with, the same for every visitor.
const PASSPHRASE = 'c5f033ba89ea2871ae61b2e72b7a4e3693a9080f0ae1b6bbc3c3a6ec3328cdf4'; // gitleaks:allow
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{8,40}$/;
const SEALED = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+$/;
const CHALLENGE = /_cf_chl_opt|cf-chl-|cf-turnstile|<title>\s*(?:Just a moment|Access Denied|Attention Required)/i;
// The fields of a scan the adapter reads.
const SCAN = ['trck_nmr_fol', 'entry_date_str', 'event_locality', 'iata_code', 'order_label', 'track_cdg', 'track_description', 'track_obs'];
const MAX_ROWS = 501;
const derive = promisify(pbkdf2);

export const skypostalPageUrl = number => `${PAGE}?trck_number=${number}&lng_code=ENG`;

export function skypostalBrowserNumber(url, capture = {}) {
  let u; try { u = new URL(url); } catch { return null; }
  const number = u.searchParams.get('trck_number');
  return NUMBER.test(number ?? '') && url === skypostalPageUrl(number)
    && capture.captureResponses?.length === 1 && capture.captureResponses[0] === SKYPOSTAL_API ? number : null;
}

/** The text behind one of the page's sealed fields (`salt.iv.ciphertext.tag`, AES-256-GCM under PBKDF2), or null. */
export async function openSkypostalSealed(sealed) {
  if (typeof sealed !== 'string' || sealed.length > 4 * SKYPOSTAL_CAPTURE_BYTES || !SEALED.test(sealed)) return null;
  const [salt, iv, body, tag] = sealed.split('.').map(part => Buffer.from(part, 'base64url'));
  if (salt.length < 8 || salt.length > 64 || iv.length !== 12 || tag.length !== 16) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', await derive(PASSPHRASE, salt, 100_000, 32, 'sha256'), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8');
  } catch { return null; }
}

/** The JSON a `{"payload": sealed}` envelope carries, or undefined. */
export async function openSkypostalEnvelope(text) {
  let envelope; try { envelope = JSON.parse(text); } catch { return undefined; }
  const opened = await openSkypostalSealed(envelope?.payload);
  if (opened === null) return undefined;
  try { return JSON.parse(opened); } catch { return undefined; }
}

/** Whether a request body is the page's single lookup of the whole number. */
export async function isSkypostalLookup(postData, number) {
  const lookup = typeof postData === 'string' && postData.length <= 64_000 ? await openSkypostalEnvelope(postData) : undefined;
  return lookup?.action === 'asyncSingleTracking' && lookup.trackingSearch === number;
}

/** What the adapter reads of the opened reply: the single lookup's error and scans, and whether a cargo view exists. */
export function projectSkypostalReply(payload) {
  const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
  const scalar = x => ['string', 'number', 'boolean'].includes(typeof x) || x === null ? x : {};
  const pick = (x, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(x, key)).map(key => [key, scalar(x[key])]));
  if (!record(payload) || !record(payload.shipmentSearchSingle)) return 'null';
  const single = payload.shipmentSearchSingle;
  const rows = Array.isArray(single.data) ? single.data.slice(0, MAX_ROWS).map(row => !record(row) ? scalar(row) : {
    ...pick(row, SCAN),
    ...(Object.hasOwn(row, 'error') ? { error: record(row.error) ? pick(row.error, ['error_code']) : scalar(row.error) } : {}),
  }) : null;
  const cargo = payload.shipmentSearchSingleCargo;
  return JSON.stringify({
    shipmentSearchSingle: { error: single.error === undefined || single.error === null ? null : 'error', data: rows },
    ...(Array.isArray(cargo) ? { shipmentSearchSingleCargo: cargo.length ? [{}] : [] } : {}),
  });
}

/** The page's Search, once its Turnstile widget has given it a token, and the gateway's reply to that lookup. */
export async function runSkypostalBrowser({ url, capture, handle, tier, maxTimeout, signal, installPolicy }) {
  const number = skypostalBrowserNumber(url, capture); if (!number) return undefined;
  signal?.throwIfAborted();
  const start = Date.now(), reserve = Math.min(2000, Math.max(25, Math.floor(maxTimeout / 10)));
  const deadline = start + maxTimeout - reserve;
  let page, onResponse, accepting = true, expired = false, done = false;
  const finish = () => { done = true; };
  let pageStatus = 0, submitted = false, runtimeFailed = false, tokenSeen = false, responses = 0, nudges = 0, lastNudge = 0, totalBytes = 0;
  const rows = [], pending = new Set();
  const left = (cap = 60000) => { signal?.throwIfAborted(); const ms = Math.min(cap, deadline - Date.now());
    if (expired || ms <= 0) throw new Error('SkyPostal browser deadline'); return ms; };
  const result = () => ({ tier, status: 'success', durationMs: Date.now() - start, effectiveUrl: url,
    statusCode: pageStatus, html: '', body: new Uint8Array(), cookies: [], capturedResponses: rows,
    reason: rows.length ? 'skypostal-reply' : runtimeFailed ? 'skypostal-runtime' : submitted ? 'skypostal-capture_missing'
      : 'skypostal-verification_unfinished' });
  const nudge = async () => {
    const frame = page.frames().find(f => f.url().startsWith('https://challenges.cloudflare.com/') && f.parentFrame() === page.mainFrame());
    const element = await frame?.frameElement().catch(() => null), box = await element?.boundingBox().catch(() => null);
    if (!box || box.width < 20 || box.height < 20) return;
    nudges++; lastNudge = Date.now();
    await page.mouse.click(box.x + Math.min(24, box.width * 0.12), box.y + box.height / 2);
  };
  const work = async run => {
    page = run.page;
    onResponse = response => {
      const request = response.request();
      if (!accepting || !submitted || response.url() !== SKYPOSTAL_API || request.method() !== 'POST' || request.frame() !== page.mainFrame()) return;
      if (++responses > 3) { if (rows.length) rows.at(-1).error = 'response-limit'; finish(); return; }
      const task = (async () => {
        // The lookup is sealed: only a request that opens to the page's single lookup of the whole number counts.
        if (!await isSkypostalLookup(request.postData(), number) || !accepting) return;
        const headers = response.headers();
        const row = { url: SKYPOSTAL_API, status: response.status(), trackingNumberSubmitted: number,
          headers: Object.fromEntries(['content-type', 'retry-after'].filter(k => headers[k]).map(k => [k, headers[k].slice(0, 100)])),
          body: null, error: null, truncated: false, base64Encoded: false };
        rows.push(row);
        // A refusal keeps its status, never its page.
        if (row.status !== 200) return;
        const length = Number(headers['content-length'] ?? 0);
        if (!Number.isSafeInteger(length) || length < 0 || length > SKYPOSTAL_CAPTURE_BYTES) { row.truncated = true; return; }
        const bytes = await response.body(); if (!accepting) return;
        totalBytes += bytes.length;
        if (bytes.length > SKYPOSTAL_CAPTURE_BYTES || totalBytes > 2 * SKYPOSTAL_CAPTURE_BYTES) { row.truncated = true; return; }
        const text = bytes.toString('utf8');
        if (CHALLENGE.test(text.slice(0, 64000))) { row.error = 'challenge-html'; return; }
        const payload = await openSkypostalEnvelope(text); if (!accepting) return;
        if (payload === undefined) row.error = 'invalid-reply'; else row.body = projectSkypostalReply(payload);
      })().catch(() => { if (accepting && rows.length) rows.at(-1).error ??= 'body-read'; })
        .finally(() => { pending.delete(task); if (rows.length && !pending.size) finish(); });
      pending.add(task);
    };
    page.on('response', onResponse);
    pageStatus = (await page.goto(url, { waitUntil: 'domcontentloaded', timeout: left(25000) }))?.status() ?? 0;
    left();
    if (pageStatus !== 200) return result();
    if (page.url() !== url) { runtimeFailed = true; return result(); }
    await page.bringToFront().catch(() => {});
    // The page reads the number from its address but searches only when asked, with the token its widget holds.
    while (accepting && !expired && !submitted) {
      left();
      const token = await page.locator('[name="cf-turnstile-response"]').first().inputValue().catch(() => '');
      if (token) {
        tokenSeen = true;
        if (await page.getByRole('textbox').first().inputValue().catch(() => '') !== number) { runtimeFailed = true; return result(); }
        submitted = true;
        await page.getByRole('button', { name: 'Search', exact: true }).click({ timeout: left(5000) });
        break;
      }
      if (Date.now() - start > 6000 && nudges < 3 && Date.now() - lastNudge > 6000) await nudge();
      await page.waitForTimeout(Math.min(250, left()));
    }
    while (accepting && !expired && !done) await page.waitForTimeout(Math.min(250, left()));
    return result();
  };
  try {
    if (!Number.isFinite(maxTimeout) || maxTimeout < 1 || deadline <= start) { runtimeFailed = true; return result(); }
    return await withHelperContext({ handle, label: 'SkyPostal', timeoutMs: Math.max(1, deadline - Date.now()), signal, installPolicy,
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
    console.warn(JSON.stringify({ level: 'warn', event: 'skypostal.verification', tokenSeen, nudges, submitted, responses, pageStatus,
      reason: result().reason }));
  }
}

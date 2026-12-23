import { withHelperContext } from './helper-context.mjs';

// Each Interparcel site issues references that open with its own two letters.
const SITES = new Map([['https://uk.interparcel.com', 'GB'], ['https://au.interparcel.com', 'AU']]);
const PAGE_PATH = /^\/tracking\/([A-Z]{2}\d{10})$/;

export function interparcelBrowserRequest(rawUrl, capture = {}) {
  let url;
  try { url = new URL(rawUrl); } catch { return null; }
  const number = PAGE_PATH.exec(url.pathname)?.[1];
  if (!number || SITES.get(url.origin) !== number.slice(0, 2) || url.username || url.password || url.search || url.hash
    || rawUrl !== `${url.origin}${url.pathname}`) return null;
  if (capture.captureResponses?.length !== 1 || capture.captureResponses[0] !== rawUrl) return null;
  return { number, page: rawUrl, path: url.pathname };
}

/**
 * Runs inside the page: its own address again, which names the page as referrer, read through a byte-bounded stream.
 * The page receives its source alone, so it names no module constant.
 */
export async function readInterparcelPage({ path, timeoutMs, maxBytes }) {
  if (!/^\/tracking\/[A-Z]{2}\d{10}$/.test(path) || location.pathname !== path
    || !Number.isInteger(timeoutMs) || timeoutMs < 1 || !Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 1_000_000) {
    return { status: 0, body: null, error: 'invalid-request' };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let reader;
  try {
    const response = await fetch(path, { headers: { Accept: 'text/html' }, credentials: 'same-origin',
      referrer: location.href, referrerPolicy: 'same-origin', signal: controller.signal });
    const actual = new URL(response.url, location.origin);
    if (actual.origin !== location.origin || actual.pathname !== path || actual.search) {
      await response.body?.cancel();
      return { status: response.status, body: null, error: 'different-response' };
    }
    const headers = { 'content-type': response.headers.get('content-type') ?? '' };
    const retry = response.headers.get('retry-after');
    if (retry && retry.length <= 100) headers['retry-after'] = retry;
    if (response.status !== 200) {
      await response.body?.cancel();
      return { status: response.status, headers, body: null, error: null };
    }
    if (!response.body) return { status: response.status, headers, body: '', error: null };
    reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0, body = '';
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel();
        return { status: response.status, headers, body: null, error: 'response-too-large', truncated: true };
      }
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
    // Cloudflare's own page in place of the tracking page.
    if (/_cf_chl_opt|cf-turnstile|cf-error-details|<title>\s*Just a moment|<title>\s*Attention Required/i.test(body.slice(0, 64_000))) return { status: response.status, headers, body: null, error: 'challenge' };
    return { status: response.status, headers, body, error: null };
  } catch {
    return { status: 0, body: null, error: controller.signal.aborted ? 'deadline' : 'response-unreadable' };
  } finally {
    clearTimeout(timer);
    reader?.releaseLock();
  }
}

/** Let the reference's page pass its checks, then make its same-origin GET of itself once. */
export async function runInterparcelBrowser({ url, capture, handle, tier, maxTimeout, installPolicy, signal }) {
  const request = interparcelBrowserRequest(url, capture);
  if (!request) return undefined;
  const started = Date.now(), entries = [];
  let expired = false, statusCode = 0;
  const remaining = () => {
    const left = Math.floor(maxTimeout - (Date.now() - started));
    if (expired || left < 1 || signal?.aborted) throw new Error('Interparcel browser ended');
    return left;
  };
  const result = () => ({ tier, status: statusCode || entries.length ? 'success' : 'error', statusCode,
    durationMs: Date.now() - started, effectiveUrl: url, html: '', body: new Uint8Array(), cookies: [],
    capturedResponses: entries, ...(!statusCode && !entries.length ? { reason: 'Interparcel tracking page did not answer' } : {}) });
  if (!Number.isFinite(maxTimeout) || maxTimeout < 1 || signal?.aborted) return result();
  return withHelperContext({ handle, label: 'Interparcel', timeoutMs: maxTimeout, signal, installPolicy,
    onExpire: () => { expired = true; }, onFailure: result,
    onStop: () => { expired = true; } }, async ({ page }) => {
    const navigation = await page.goto(request.page, { waitUntil: 'domcontentloaded', timeout: remaining() });
    statusCode = navigation?.status() ?? 0;
    // A Cloudflare check reloads the page once it passes; the track form or the scans follow.
    await page.locator('form.ip-tracking-form, #trackingPane').first().waitFor({ state: 'attached', timeout: remaining() });
    if (page.url() !== request.page) return result();
    statusCode = 200;
    const response = await page.evaluate(readInterparcelPage, { path: request.path, timeoutMs: remaining(), maxBytes: 1_000_000 });
    if (expired) return result();
    entries.push({ url: request.page, status: response.status, headers: response.headers ?? {},
      body: response.body, error: response.error, truncated: response.truncated === true,
      base64Encoded: false, trackingNumberSubmitted: request.number });
    return result();
  });
}

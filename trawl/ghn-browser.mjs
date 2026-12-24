import { withHelperContext } from './helper-context.mjs';

export const GHN_ORIGIN = 'https://donhang.ghn.vn';
/** The exchange of the page's Turnstile token for a pass, for one order code. */
export const GHN_VERIFY = 'https://fe-online-gateway.ghn.vn/order-tracking/public-api/captcha/verify';
export const GHN_CAPTURE_BYTES = 16_000;
const CODE = /^[A-Z0-9]{6,20}$/;
// Every route of GHN's gateways: only the bound verification leaves the browser.
const GATEWAY = /^https:\/\/(?:fe-)?online-gateway\.ghn\.vn\//;
const LOOKUP = /\/public-api\/(?:client|tools)\//;
const CHALLENGE = /_cf_chl_opt|cf-chl-|<title>\s*(?:Just a moment|Access Denied|Attention Required)/i;
// The form takes a phone or its last four digits before it verifies. This stands in for them: the lookup that
// would check it is aborted, so the parcel's digits never reach the browser.
const PLACEHOLDER = '0000';
const MAX_VERIFIES = 2;

export const ghnPageUrl = code => `${GHN_ORIGIN}/?${new URLSearchParams({ order_code: code })}`;

export function ghnBrowserNumber(url, capture = {}) {
  let u; try { u = new URL(url); } catch { return null; }
  const code = u.searchParams.get('order_code');
  return CODE.test(code ?? '') && url === ghnPageUrl(code)
    && capture.captureResponses?.length === 1 && capture.captureResponses[0] === GHN_VERIFY ? code : null;
}

/** The page's verification of this whole order code alone, with the token its Turnstile widget gave it. */
export function isGhnVerify(request, code, page) {
  if (request.method() !== 'POST' || request.url() !== GHN_VERIFY || (page && request.frame() !== page.mainFrame())) return false;
  const token = request.headers()['cloudflare-captcha-token'];
  if (typeof token !== 'string' || !token || token.length > 4096) return false;
  const post = request.postData();
  let body; try { body = typeof post === 'string' && post.length <= 256 ? JSON.parse(post) : undefined; } catch { return false; }
  return !!body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 1 && body.order_code === code;
}

/** The pass, its lifetime and a refusal's code; nothing else of the reply. */
export function projectGhnVerify(payload) {
  const record = x => !!x && typeof x === 'object' && !Array.isArray(x);
  const text = (x, max) => typeof x === 'string' && x.length <= max && /^[\x21-\x7e]*$/.test(x) ? x : null;
  if (!record(payload)) return 'null';
  const out = { code: Number.isSafeInteger(payload.code) ? payload.code : null, code_message: text(payload.code_message, 64) };
  if (record(payload.data)) {
    out.data = { captcha_pass: text(payload.data.captcha_pass, 4096),
      expires_in: Number.isFinite(payload.data.expires_in) ? payload.data.expires_in : null };
  }
  return JSON.stringify(out);
}

/**
 * The tracker page for one order code, its own Turnstile, and its exchange of the token for a pass. The form asks for
 * a phone before it verifies, so it gets a placeholder; every lookup the page then sends is aborted.
 */
export async function runGhnBrowser({ url, capture, handle, tier, maxTimeout, signal, installPolicy, waitCloudflare, nudgeAfterMs = 4000 }) {
  const code = ghnBrowserNumber(url, capture); if (!code) return undefined;
  signal?.throwIfAborted();
  const start = Date.now(), reserve = Math.min(2000, Math.max(25, Math.floor(maxTimeout / 10)));
  const deadline = start + maxTimeout - reserve;
  let page, onResponse, accepting = true, expired = false, done = false, phase = 'setup';
  let pageStatus = 0, verifies = 0, aborted = 0, submits = 0, nudges = 0, retries = 0, lastNudge = 0, readyAt = 0, userAgent;
  const rows = [], pending = new Set();
  const left = (cap = 60000) => { signal?.throwIfAborted(); const ms = Math.min(cap, deadline - Date.now());
    if (expired || ms <= 0) throw new Error('GHN browser deadline'); return ms; };
  const passed = () => rows.some(row => row.pass);
  const result = () => ({ tier, status: 'success', durationMs: Date.now() - start, effectiveUrl: url,
    statusCode: pageStatus, html: '', body: new Uint8Array(), cookies: [], ...(userAgent ? { userAgent } : {}),
    capturedResponses: rows.map(row => { const entry = { ...row }; delete entry.pass; return entry; }),
    reason: passed() ? 'ghn-pass' : rows.length ? 'ghn-refused' : `ghn-${phase}` });
  // A managed widget that asks for a click shows its checkbox at the frame's left edge.
  const nudge = async () => {
    const frame = page.frames().find(f => f.url().startsWith('https://challenges.cloudflare.com/') && f.parentFrame() === page.mainFrame());
    const element = await frame?.frameElement().catch(() => null), box = await element?.boundingBox().catch(() => null);
    if (!box || box.width < 200 || box.width > 700 || box.height < 50 || box.height > 100) return;
    nudges++; lastNudge = Date.now();
    await page.mouse.click(box.x + Math.min(30, box.width * 0.12), box.y + box.height / 2);
  };
  const work = async run => {
    page = run.page;
    await page.route(GATEWAY, route => {
      const request = route.request();
      // The page's verification of this code, at most twice; its lookups and anything else stay in the browser.
      if (accepting && !expired && !done && isGhnVerify(request, code, page) && ++verifies <= MAX_VERIFIES) return route.fallback();
      if (LOOKUP.test(request.url())) aborted++;
      return route.abort();
    });
    onResponse = response => {
      const request = response.request();
      if (!accepting || !isGhnVerify(request, code, page)) return;
      const headers = response.headers();
      const row = { url: GHN_VERIFY, status: response.status(), trackingNumberSubmitted: code,
        headers: Object.fromEntries(['content-type', 'retry-after', 'x-ratelimit-limit', 'x-ratelimit-remaining', 'x-ratelimit-reset']
          .filter(k => headers[k]).map(k => [k, headers[k].slice(0, 100)])),
        body: null, error: null, truncated: false, base64Encoded: false, pass: false };
      rows.push(row);
      const length = Number(headers['content-length'] ?? 0);
      if (!Number.isSafeInteger(length) || length < 0 || length > GHN_CAPTURE_BYTES) { row.truncated = true; done = true; return; }
      const task = (async () => {
        const bytes = await response.body(); if (!accepting) return;
        if (bytes.length > GHN_CAPTURE_BYTES) { row.truncated = true; return; }
        const text = bytes.toString('utf8');
        if (CHALLENGE.test(text)) { row.error = 'challenge-html'; return; }
        let payload; try { payload = JSON.parse(text); } catch { row.error = 'invalid-json'; return; }
        row.body = projectGhnVerify(payload);
        row.pass = row.status === 200 && !!JSON.parse(row.body)?.data?.captcha_pass;
      })().catch(() => { if (accepting) row.error ??= 'body-read'; })
        // A refused token gets one more from the widget; a pass, an error or a second refusal ends the run.
        .finally(() => { pending.delete(task); if (row.pass || row.error || row.truncated || ![200, 400].includes(row.status)
          || rows.length >= MAX_VERIFIES) done = true; });
      pending.add(task);
    };
    page.on('response', onResponse);
    phase = 'navigation';
    pageStatus = (await page.goto(url, { waitUntil: 'domcontentloaded', timeout: left(25000) }))?.status() ?? 0;
    left();
    if (pageStatus !== 200) {
      phase = 'page_unverified';
      if (await waitCloudflare(page, left(25000), url) !== 'ok') return result();
    }
    phase = 'runtime';
    let address; try { address = new URL(page.url()); } catch { return result(); }
    if (address.origin !== GHN_ORIGIN || address.pathname !== '/' || address.searchParams.get('order_code') !== code) return result();
    const field = page.locator('#tpOrderCode'), phone = page.locator('#tpPhone'), submit = page.locator('form.tp-search-form button.tp-primary-button[type="submit"]');
    await field.waitFor({ state: 'visible', timeout: left(15000) });
    // The page fills the code in from its address; a form holding anything else is not this lookup.
    if (await field.inputValue({ timeout: left(5000) }) !== code || await submit.count() !== 1 || await phone.count() !== 1) return result();
    pageStatus = 200; readyAt = Date.now(); phase = 'verification_unfinished';
    // The pass is the browser's: the lookup made with it presents the same browser.
    const agent = await page.evaluate(() => navigator.userAgent).catch(() => null);
    if (typeof agent === 'string' && /^[\x20-\x7e]{1,512}$/.test(agent)) userAgent = agent;
    await page.bringToFront().catch(() => {});
    while (accepting && !expired && !done) {
      left();
      const waiting = pending.size > 0 || rows.length < submits;
      if (!waiting && submits < MAX_VERIFIES && await submit.isEnabled({ timeout: left(2000) }).catch(() => false)) {
        // The button opens once the widget has given its token.
        if (!await phone.inputValue({ timeout: left(2000) })) await phone.fill(PLACEHOLDER, { timeout: left(5000) });
        submits++;
        await submit.click({ timeout: left(5000) });
      } else if (!waiting && Date.now() - readyAt >= nudgeAfterMs) {
        // A widget that could not load offers a retry; a managed one may ask for a click.
        const retry = page.locator('.captcha-widget-error button.captcha-widget-retry');
        if (retries < 1 && await retry.isVisible().catch(() => false)) { retries++; await retry.click({ timeout: left(3000) }).catch(() => {}); }
        else if (nudges < 3 && Date.now() - lastNudge > 6000) await nudge();
      }
      await page.waitForTimeout(Math.min(250, left()));
    }
    if (pending.size) await Promise.allSettled([...pending]);
    return result();
  };
  try {
    if (!Number.isFinite(maxTimeout) || maxTimeout < 1 || deadline <= start || typeof waitCloudflare !== 'function') {
      phase = 'runtime'; return result();
    }
    return await withHelperContext({ handle, label: 'GHN', timeoutMs: Math.max(1, deadline - Date.now()), signal, installPolicy,
      cleanupMs: Math.min(1500, reserve), check: () => left(), closeOnAbort: true,
      onExpire: () => { expired = true; },
      onFailure: () => {
        if (signal?.aborted) signal.throwIfAborted();
        if (!pageStatus) phase = 'runtime';
        return result();
      },
      onStop: () => {
        accepting = false; expired = true;
        if (page && onResponse) page.off('response', onResponse);
      } }, work);
  } finally {
    for (const row of rows) if (row.body === null && !row.error && !row.truncated) row.error = 'capture-incomplete';
    console.warn(JSON.stringify({ level: 'warn', event: 'ghn.verification', verifies, submits, aborted, nudges, retries, pageStatus,
      reason: result().reason }));
  }
}

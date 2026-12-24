import { withHelperContext } from './helper-context.mjs';

export const BEST_MY_PAGE = 'https://www.best-inc.my/track';
export const BEST_MY_API = 'https://www.best-inc.my/express-cc/express/expresslistinfo';
export const BEST_MY_CAPTURE_BYTES = 1_000_000;
const NUMBER = /^[A-Z0-9]{8,30}$/;
const CHALLENGE = /_cf_chl_opt|cf-chl-|<title>\s*(?:Just a moment|Access Denied|Attention Required)/i;
// The gateway's answer while it waits for the page's Turnstile token.
const RISK = 'risk_001';
const MAX_SCANS = 201;

export const bestMyPageUrl = number => `${BEST_MY_PAGE}?${new URLSearchParams({ bills: number })}`;

export function bestMyBrowserNumber(url, capture = {}) {
  let u; try { u = new URL(url); } catch { return null; }
  const number = u.searchParams.get('bills');
  return NUMBER.test(number ?? '') && url === bestMyPageUrl(number)
    && capture.captureResponses?.length === 1 && capture.captureResponses[0] === BEST_MY_API ? number : null;
}

/** The page's lookup of the whole number alone: before verification, or with the token its Turnstile widget gave it. */
export function isBestMyLookup(request, number, page) {
  let u; try { u = new URL(request.url()); } catch { return false; }
  if (request.method() !== 'POST' || u.origin + u.pathname !== BEST_MY_API || (page && request.frame() !== page.mainFrame())) return false;
  const keys = [...u.searchParams.keys()];
  if (keys.length && (keys.length !== 2 || u.searchParams.get('captchaProvider') !== 'cloudflare' || !u.searchParams.get('captchaToken'))) return false;
  const post = request.postData();
  let body; try { body = typeof post === 'string' && post.length <= 4096 ? JSON.parse(post) : undefined; } catch { return false; }
  return !!body && typeof body === 'object' && Object.keys(body).length === 1 && Array.isArray(body.expressIds)
    && body.expressIds.length === 1 && body.expressIds[0] === number;
}

/** What the adapter reads: the refusal code, and each waybill's id, state and scans; couriers' records and coordinates stay behind. */
export function projectBestMyReply(payload) {
  const record = x => !!x && typeof x === 'object' && !Array.isArray(x);
  const scalar = x => ['string', 'number', 'boolean'].includes(typeof x) || x === null ? x : null;
  const pick = (x, keys) => record(x) ? Object.fromEntries(keys.filter(k => Object.hasOwn(x, k)).map(k => [k, scalar(x[k])])) : null;
  if (!record(payload)) return 'null';
  const out = pick(payload, ['success', 'errorCode']);
  if (Object.hasOwn(payload, 'data')) {
    const d = payload.data;
    out.data = record(d) ? {
      ...(Object.hasOwn(d, 'expressList') ? { expressList: Array.isArray(d.expressList) ? d.expressList.slice(0, 11).map(e => record(e) ? {
        ...pick(e, ['expressId', 'currentScanType', 'currentScanTypeCode', 'isReturn']),
        ...(Object.hasOwn(e, 'expressUser') ? { expressUser: pick(e.expressUser, ['senderName', 'addresseeName', 'addresseeProvName']) } : {}),
        ...(Object.hasOwn(e, 'traceDetails') ? { traceDetails: Array.isArray(e.traceDetails) ? e.traceDetails.slice(0, MAX_SCANS)
          .map(s => record(s) ? pick(s, ['seqNum', 'acceptTime', 'acceptAddress', 'remark', 'scanTypeCode']) : null) : null } : {}),
      } : null) : null } : {}),
      ...(Object.hasOwn(d, 'notMatchCodeList') ? { notMatchCodeList: Array.isArray(d.notMatchCodeList) ? d.notMatchCodeList.slice(0, 11).map(scalar) : null } : {}),
    } : null;
  }
  return JSON.stringify(out);
}

/** The tracker page, which looks the number up from its address, its own Turnstile when the gateway asks, and that lookup's reply. */
export async function runBestMyBrowser({ url, capture, handle, tier, maxTimeout, signal, installPolicy, nudgeAfterMs = 2500 }) {
  const number = bestMyBrowserNumber(url, capture); if (!number) return undefined;
  signal?.throwIfAborted();
  const start = Date.now(), reserve = Math.min(2000, Math.max(25, Math.floor(maxTimeout / 10)));
  const deadline = start + maxTimeout - reserve;
  let page, onResponse, accepting = true, expired = false, done = false;
  let pageStatus = 0, runtimeFailed = false, lookups = 0, verified = 0, refused = 0, nudges = 0, lastNudge = 0, riskAt = 0, totalBytes = 0;
  const rows = [], pending = new Set();
  const left = (cap = 60000) => { signal?.throwIfAborted(); const ms = Math.min(cap, deadline - Date.now());
    if (expired || ms <= 0) throw new Error('BEST Express Malaysia browser deadline'); return ms; };
  const answered = () => rows.some(row => row.status !== 200 || row.error || row.truncated || (row.body !== null && !row.risk));
  const result = () => ({ tier, status: 'success', durationMs: Date.now() - start, effectiveUrl: url,
    statusCode: pageStatus, html: '', body: new Uint8Array(), cookies: [], capturedResponses: rows.map(row => { const entry = { ...row }; delete entry.risk; return entry; }),
    reason: answered() ? 'best-my-reply' : runtimeFailed ? 'best-my-runtime' : refused > 1 ? 'best-my-verification_refused'
      : 'best-my-verification_unfinished' });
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
    await page.route(/^https:\/\/www\.best-inc\.my\/express-cc\/express\/expresslistinfo(?:\?|$)/, route => {
      const request = route.request();
      // The page's own lookup of this number, at most once before and twice after verification.
      if (!accepting || expired || !isBestMyLookup(request, number, page) || ++lookups > 3) return route.abort();
      return route.fallback();
    });
    onResponse = response => {
      const request = response.request();
      if (!accepting || !isBestMyLookup(request, number, page)) return;
      if (new URL(request.url()).searchParams.has('captchaToken')) verified++;
      const headers = response.headers();
      const row = { url: BEST_MY_API, status: response.status(), trackingNumberSubmitted: number,
        headers: Object.fromEntries(['content-type', 'retry-after'].filter(k => headers[k]).map(k => [k, headers[k].slice(0, 100)])),
        body: null, error: null, truncated: false, base64Encoded: false, risk: false };
      rows.push(row);
      // A refusal keeps its status, never its page.
      if (row.status !== 200) { done = true; return; }
      const length = Number(headers['content-length'] ?? 0);
      if (!Number.isSafeInteger(length) || length < 0 || length > BEST_MY_CAPTURE_BYTES) { row.truncated = true; done = true; return; }
      const task = (async () => {
        const bytes = await response.body(); if (!accepting) return;
        totalBytes += bytes.length;
        if (bytes.length > BEST_MY_CAPTURE_BYTES || totalBytes > 2 * BEST_MY_CAPTURE_BYTES) { row.truncated = true; return; }
        const text = bytes.toString('utf8');
        if (CHALLENGE.test(text.slice(0, 64000))) { row.error = 'challenge-html'; return; }
        let payload; try { payload = JSON.parse(text); } catch { row.error = 'invalid-json'; return; }
        row.body = projectBestMyReply(payload);
        row.risk = !!payload && typeof payload === 'object' && payload.success === false && payload.errorCode === RISK;
        if (row.risk) riskAt ||= Date.now();
        // A token the gateway refuses after verification ends the lookup at the second refusal.
        if (row.risk && new URL(request.url()).searchParams.has('captchaToken') && ++refused > 1) done = true;
      })().catch(() => { if (accepting) row.error ??= 'body-read'; })
        .finally(() => { pending.delete(task); if (answered()) done = true; });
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
      // The widget shows once the gateway has refused the first lookup; give it a moment to pass by itself.
      if (riskAt && nudges < 3 && Date.now() - riskAt >= nudgeAfterMs && Date.now() - lastNudge > 6000) await nudge();
      await page.waitForTimeout(Math.min(250, left()));
    }
    if (pending.size) await Promise.allSettled([...pending]);
    return result();
  };
  try {
    if (!Number.isFinite(maxTimeout) || maxTimeout < 1 || deadline <= start) { runtimeFailed = true; return result(); }
    return await withHelperContext({ handle, label: 'BEST Express Malaysia', timeoutMs: Math.max(1, deadline - Date.now()), signal, installPolicy,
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
    for (const row of rows) if (row.status === 200 && row.body === null && !row.error && !row.truncated) row.error = 'capture-incomplete';
    console.warn(JSON.stringify({ level: 'warn', event: 'best-my.verification', lookups, verified, refused, nudges, pageStatus,
      reason: result().reason }));
  }
}

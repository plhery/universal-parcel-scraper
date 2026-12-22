import { withHelperContext } from './helper-context.mjs';

const MAX_BODY = 1_000_000;
const ACCEPT_MS = 15_000;
const POLL_MS = 250;

/** Whether Akamai has accepted the visit: its `_abck` cookie then says `~0~` where it said `~-1~`. */
export function akamaiAccepted(cookies) {
  return cookies.some(cookie => cookie.name === '_abck' && String(cookie.value).split('~')[1] === '0');
}

// Akamai's own cookies. They name no shipment, and only this helper reads them.
const AKAMAI = new Set(['_abck', 'ak_bmsc', 'bm_mi', 'bm_sv', 'bm_sz']);

/**
 * A tracker's page in a fresh context, whose script then sends the one request of its number.
 * Akamai resets that request until it has accepted the visit, which it does once the pointer has
 * moved on the page, and refuses an address for minutes after a few resets. So the helper asks
 * only in an accepted visit, once, and starts from the cookies of the last one that got an answer
 * and was still accepted after it, which the caller holds in `visit`.
 *
 * `tracker` gives the carrier's `label`, the `page` to open, which asks nothing itself, the
 * `endpoint` with the `request` its script sends, and the statuses that answer for the number
 * (`answers`) and whose body the adapter reads (`bodies`).
 */
export async function runAkamaiVisit(tracker, number, { url, handle, tier, maxTimeout, installPolicy, signal, openContext, visit }) {
  const { label, endpoint, request: init, answers, bodies } = tracker;
  const { origin } = new URL(tracker.page);
  const start = Date.now();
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
    return { tier, status: 'error', durationMs: Date.now() - start, reason: `${label} browser ${expired ? 'budget exhausted' : 'retrieval failed'}` };
  };
  if (!Number.isFinite(maxTimeout) || maxTimeout < 1) return failed();
  return withHelperContext({ handle, label, timeoutMs: maxTimeout, signal, openContext, installPolicy,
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
      if (!accepting || request.method() !== init.method || request.frame() !== page.mainFrame() || response.url() !== endpoint
        || (init.body !== undefined && request.postData() !== init.body)) return;
      accepting = false;
      const headers = response.headers();
      const entry = { url: endpoint, status: response.status(), body: null, trackingNumberSubmitted: number,
        headers: Object.fromEntries(['content-type', 'retry-after'].filter(key => headers[key])
          .map(key => [key, headers[key].slice(0, 100)])), truncated: false, base64Encoded: false, error: null };
      entries.push(entry);
      const length = Number(headers['content-length'] ?? 0);
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_BODY) { entry.truncated = true; finish(true); return; }
      // Every other answer is told by its status.
      if (!bodies.has(entry.status)) { finish(true); return; }
      void response.body().then(body => {
        if (body.length > MAX_BODY) entry.truncated = true;
        else entry.body = body.toString('utf8');
      }).catch(() => { entry.error = `${label} tracking response could not be read`; }).then(() => finish(true));
    };
    page.on('response', onResponse);
    const open = async () => {
      const navigation = await page.goto(tracker.page, { waitUntil: 'domcontentloaded', timeout: remaining() });
      statusCode = navigation?.status() ?? 0;
      return statusCode < 400;
    };
    // The listener reads the answer: the page only sends the request, and a reset one rejects.
    const ask = () => Promise.race([terminal, page.evaluate(([target, options]) => fetch(target, options).then(() => true, () => false),
      [endpoint, init]).then(sent => sent ? terminal : false)]);
    const cookies = () => run.context.cookies(origin);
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
    if (answered && answers.has(entries[0].status)) {
      const left = await cookies();
      if (akamaiAccepted(left)) visit.cookies = left.filter(cookie => AKAMAI.has(cookie.name));
    }
    return result();
  });
}

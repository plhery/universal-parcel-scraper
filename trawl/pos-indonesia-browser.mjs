import { withHelperContext } from './helper-context.mjs';

// Pos Indonesia's tracking page reads the number from its address, runs its own Turnstile and sends the
// number with the widget's token to a Next.js server action, posted to the page's own address. The helper
// opens that page for the one number, lets the page do both, clicks the widget's checkbox when Turnstile
// asks for it, and captures the page's action reply for that number.
export const POS_INDONESIA_ORIGIN = 'https://www.posindonesia.co.id';
export const POS_INDONESIA_CAPTURE_BYTES = 256000;
const CONTAINER = '#cf-turnstile';
const DECLINE = 'button:text-is("Decline")';
const STATE = 'data-pos-indonesia-native-state';
// A waybill, an older eleven-digit barcode or an S10 item code, as the adapter reads them.
const NUMBER = /^(?:P\d{13}|\d{11}|[A-Z]{2}\d{9}[A-Z]{2})$/;
// The page names its action by a hash, which changes with each release of the site.
const ACTION = /^[0-9a-f]{40,64}$/;
const CHALLENGE = /_cf_chl_opt|cf-chl-|<title>\s*(?:Just a moment|Access Denied|Attention Required)/i;
export const posIndonesiaPageUrl = number => `${POS_INDONESIA_ORIGIN}/en/tracking/${number}`;

export function posIndonesiaBrowserNumber(url, capture = {}) {
  let u; try { u = new URL(url); } catch { return null; }
  const number = /^\/en\/tracking\/([A-Z0-9]+)$/.exec(u.pathname)?.[1] ?? '';
  return NUMBER.test(number) && url === posIndonesiaPageUrl(number)
    && capture.captureResponses?.length === 1 && capture.captureResponses[0] === url ? number : null;
}

/** The page's own action: a post to its address naming an action, with the whole number and a token, nothing else. */
export function boundPosIndonesiaAction(request, number, page) {
  if (request.method() !== 'POST' || request.url() !== posIndonesiaPageUrl(number) || (page && request.frame() !== page.mainFrame())) return false;
  if (!ACTION.test(request.headers()['next-action'] ?? '')) return false;
  let body; try { body = JSON.parse(request.postData() ?? ''); } catch { return false; }
  return Array.isArray(body) && body.length === 2 && body[0] === number
    && typeof body[1] === 'string' && body[1].length > 0 && body[1].length <= 4096;
}

/**
 * The action's value in its React reply: the first row names the row that holds it, as `["$@<row>", …]` or, since the
 * site moved to a newer Next.js, as `{"a":"$@<row>", …}`. Anything else is not a reply this helper reads.
 */
export function posIndonesiaActionValue(text) {
  const rows = new Map();
  for (const line of text.split('\n')) {
    const match = /^([0-9a-f]{1,4}):(.*)$/s.exec(line);
    if (match && !rows.has(match[1])) rows.set(match[1], match[2]);
  }
  let head; try { head = JSON.parse(rows.get('0') ?? ''); } catch { return { error: 'invalid-reply' }; }
  const named = Array.isArray(head) ? head[0] : head !== null && typeof head === 'object' ? head.a : undefined;
  const ref = typeof named === 'string' ? /^\$@([0-9a-f]{1,4})$/.exec(named)?.[1] : undefined;
  if (!ref || !rows.has(ref)) return { error: 'invalid-reply' };
  try { return { value: JSON.parse(rows.get(ref)) }; } catch { return { error: 'invalid-reply' }; }
}

/**
 * The action's answer: nothing for a number it holds nothing for, a code such as `CAPTCHA_INVALID` for a
 * refused token, or the item's number, product, posting time, scans, and the recipient's name and
 * address as the reply masks them. The sender's name and address and the scans' links stay behind; the
 * key names of the item, its details and its first scan leave, so a field the projection leaves out shows.
 */
export function projectPosIndonesiaReply(value) {
  const record = x => !!x && typeof x === 'object' && !Array.isArray(x);
  const string = (x, max) => typeof x === 'string' ? x.slice(0, max) : x === null || x === undefined ? null : 'unreadable';
  const names = x => record(x) ? Object.keys(x).filter(k => /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(k)).sort().slice(0, 40) : null;
  if (value === null || value === undefined || value === false || value === '') return JSON.stringify({ result: 'none' });
  if (typeof value === 'string') return JSON.stringify(/^[A-Z][A-Z0-9_]{0,39}$/.test(value) ? { result: 'code', code: value } : { result: 'unreadable' });
  if (!record(value)) return JSON.stringify({ result: 'unreadable' });
  const journey = value.journey;
  // Words are the only thing a reader may take for a name, so anything else is left out rather than marked.
  const recipient = (key, max) => record(value.details) && typeof value.details[key] === 'string' ? value.details[key].slice(0, max) : null;
  return JSON.stringify({ result: 'shipment', receiptId: string(value.receiptId, 64), product: string(value.product, 120),
    shipmentDate: record(value.details) ? string(value.details.shipmentDate, 40) : null,
    receiverName: recipient('receiverName', 160), receiverAddress: recipient('receiverAddress', 300),
    journey: Array.isArray(journey) ? journey.slice(0, 501).map(e => record(e)
      ? { date: string(e.date, 40), description: string(e.description, 600) } : null) : journey === null || journey === undefined ? null : 'unreadable',
    keys: names(value), detailKeys: names(value.details), eventKeys: Array.isArray(journey) ? names(journey[0]) : null });
}

/** Turnstile's own messages to the page: whether it asks for the checkbox, finished, or failed with a code. */
export function installPosIndonesiaNativeBridge() {
  if (location.origin !== 'https://www.posindonesia.co.id' || !/^\/en\/tracking\/[A-Z0-9]+$/.test(location.pathname)) return;
  let ticks = 0;
  const start = () => {
    if (!document.documentElement) { if (++ticks < 200) setTimeout(start, 20); return; }
    const script = document.createElement('script');
    script.textContent = `(${function posIndonesiaNativeState() {
      const state = { interactive: false, complete: false, code: null };
      window.addEventListener('message', e => {
        if (e.origin !== 'https://challenges.cloudflare.com' || !e.data || typeof e.data !== 'object') return;
        const d = e.data;
        if (d.event === 'interactiveBegin') state.interactive = true;
        if (d.event === 'interactiveEnd' || d.event === 'complete') state.interactive = false;
        if (d.event === 'complete') state.complete = true;
        const code = String(d.code ?? d.errorCode ?? '');
        if (['fail', 'error'].includes(d.event) && /^\d{3,7}$/.test(code)) state.code = code;
        document.documentElement.setAttribute('data-pos-indonesia-native-state', JSON.stringify(state));
      });
    }.toString()})();`;
    document.documentElement.appendChild(script); script.remove();
  }; start();
}

/** The page owns its single-use token; the helper only clicks the checkbox Turnstile shows, at most three times. */
export async function runPosIndonesiaBrowser({ url, capture, handle, tier, maxTimeout, signal, installPolicy }) {
  const number = posIndonesiaBrowserNumber(url, capture); if (!number) return undefined;
  signal?.throwIfAborted();
  const start = Date.now(), reserve = Math.min(2000, Math.max(25, Math.floor(maxTimeout / 10)));
  const deadline = start + maxTimeout - reserve;
  let page, onResponse, accepting = true, expired = false, finish;
  let pageStatus = 0, requests = 0, responses = 0, clicks = 0, lastClick = 0, totalBytes = 0;
  let runtimeFailed = false, nativeCode = null, interactiveSeen = false, completed = false, consentAttempts = 0;
  const rows = [], pending = new Set();
  const left = (cap = 60000) => { signal?.throwIfAborted(); const ms = Math.min(cap, deadline - Date.now());
    if (expired || ms <= 0) throw new Error('Pos Indonesia browser deadline'); return ms; };
  const result = () => ({ tier, status: 'success', durationMs: Date.now() - start, effectiveUrl: url,
    statusCode: pageStatus, html: '', body: new Uint8Array(), cookies: [], capturedResponses: rows,
    reason: rows.length ? 'pos-indonesia-reply' : runtimeFailed ? 'pos-indonesia-runtime' : requests ? 'pos-indonesia-capture_missing'
      : nativeCode ? `pos-indonesia-verification_${nativeCode}` : 'pos-indonesia-verification_unfinished' });
  const work = async run => {
    page = run.page;
    await page.addInitScript(installPosIndonesiaNativeBridge); left();
    const terminal = new Promise(resolve => { finish = resolve; });
    // Only this number's action goes out from the page's address; the page itself loads as usual.
    await page.route(target => target.href === url, async route => {
      const request = route.request();
      if (request.method() === 'GET') return route.fallback();
      if (!accepting || expired || !boundPosIndonesiaAction(request, number, page) || ++requests > 2) return route.abort();
      return route.fallback();
    });
    onResponse = response => {
      if (!accepting || !boundPosIndonesiaAction(response.request(), number, page)) return;
      if (++responses > 2) { if (rows.length) rows.at(-1).error = 'response-limit'; finish(); return; }
      const headers = response.headers();
      const row = { url, status: response.status(), trackingNumberSubmitted: number,
        headers: Object.fromEntries(['content-type', 'retry-after'].filter(k => headers[k]).map(k => [k, headers[k].slice(0, 100)])),
        body: null, error: null, truncated: false, base64Encoded: false };
      rows.push(row);
      // The action answers 200 for every number; a refused request or an outage keeps its status alone.
      if (row.status !== 200) { finish(); return; }
      const length = Number(headers['content-length'] ?? 0);
      if (!Number.isSafeInteger(length) || length < 0 || length > POS_INDONESIA_CAPTURE_BYTES) { row.truncated = true; finish(); return; }
      const task = (async () => {
        const bytes = await response.body(); if (!accepting) return;
        totalBytes += bytes.length;
        if (bytes.length > POS_INDONESIA_CAPTURE_BYTES || totalBytes > 2 * POS_INDONESIA_CAPTURE_BYTES) { row.truncated = true; return; }
        const text = bytes.toString('utf8');
        if (CHALLENGE.test(text.slice(0, 64000)) || /^\s*</.test(text)) { row.error = 'challenge-html'; return; }
        const read = posIndonesiaActionValue(text);
        if (read.error) row.error = read.error; else row.body = projectPosIndonesiaReply(read.value);
      })().catch(() => { if (accepting) row.error = 'body-read'; }).finally(() => { pending.delete(task); finish(); });
      pending.add(task);
    };
    page.on('response', onResponse);
    pageStatus = (await page.goto(url, { waitUntil: 'domcontentloaded', timeout: left(25000) }))?.status() ?? 0;
    left(); if (page.url() !== url) { runtimeFailed = true; return result(); }
    if (pageStatus !== 200) return result();
    await page.bringToFront().catch(() => {}); left();
    while (accepting && !expired && !rows.length) {
      left();
      const decline = page.locator(DECLINE);
      if (consentAttempts < 2 && await decline.isVisible().catch(() => false)) {
        consentAttempts++; await decline.click({ timeout: left(1000) }).catch(() => {});
      }
      let state; try { state = JSON.parse(await page.locator('html').getAttribute(STATE) ?? 'null'); } catch { /* Not ready yet. */ }
      interactiveSeen ||= state?.interactive === true; completed ||= state?.complete === true;
      nativeCode = typeof state?.code === 'string' && /^\d{3,7}$/.test(state.code) ? state.code : null;
      if (nativeCode) break;
      if (state?.interactive === true && !completed && clicks < 3 && Date.now() - lastClick >= 5000) {
        await page.locator(CONTAINER).scrollIntoViewIfNeeded({ timeout: left(2000) }).catch(() => {});
        for (const frame of page.frames()) {
          let origin; try { origin = new URL(frame.url()).origin; } catch { continue; }
          if (origin !== 'https://challenges.cloudflare.com' || frame.parentFrame() !== page.mainFrame()) continue;
          const element = await frame.frameElement().catch(() => null), box = await element?.boundingBox().catch(() => null);
          if (!box || box.width < 295 || box.width > 310 || box.height < 60 || box.height > 100) continue;
          const point = { x: box.x + 22, y: box.y + box.height / 2 };
          const exposed = await page.evaluate(({ x, y, container }) => { const root = document.querySelector(container);
            const e = document.elementFromPoint(x, y); return !!root && !!e && root.contains(e); }, { ...point, container: CONTAINER });
          if (!exposed) continue;
          left(); lastClick = Date.now(); clicks++; await page.mouse.click(point.x, point.y); break;
        }
      }
      await page.waitForTimeout(Math.min(250, left()));
    }
    if (rows.length && pending.size) await terminal;
    return result();
  };
  try {
    if (!Number.isFinite(maxTimeout) || maxTimeout < 1 || deadline <= start) { runtimeFailed = true; return result(); }
    return await withHelperContext({ handle, label: 'Pos Indonesia', timeoutMs: Math.max(1, deadline - Date.now()), signal, installPolicy,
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
    console.warn(JSON.stringify({ level: 'warn', event: 'pos_indonesia.verification', interactive: interactiveSeen, completed, clicks,
      requests, responses, consentAttempts, nativeCode, page: pageStatus, reason: result().reason }));
  }
}

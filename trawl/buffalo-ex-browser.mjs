import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { withHelperContext } from './helper-context.mjs';

const ORIGIN = 'https://www.buffaloex.com';
export const BUFFALO_PAGE = `${ORIGIN}/tracks.html`;
export const BUFFALO_CAPTURE_BYTES = 1_000_000;
const NUMBER = /^[A-Z0-9]{6,25}$/;
const MAX_SUBMITS = 4;
const MAX_IMAGES = 8;
const MAX_IMAGE_BYTES = 150_000;
const WORKER = fileURLToPath(new URL('./buffalo-ex-ocr.py', import.meta.url));
// The form's fields; the page posts the code's fields only while it shows one, and the token only with Turnstile.
const FIELDS = new Set(['_csrf', 'order', 'phone', 'captcha', 'captcha_id', 'turnstile_token']);
// The page's analytics and chat, which would read the page's address and add nothing to the lookup.
const ANALYTICS = /^https:\/\/(?:connect\.facebook\.net|www\.facebook\.com|www\.googletagmanager\.com|(?:[a-z0-9-]+\.)?google-analytics\.com|chat\.quickcep\.com|(?:[a-z0-9-]+\.)*7moor\.my)\//;

export const buffaloPageUrl = number => `${BUFFALO_PAGE}?${new URLSearchParams({ order: number })}`;

/**
 * The whole number and the recipient's phone digits a lookup supplies, the digits in the address's
 * fragment, which no request carries: null for any other address or capture.
 */
export function buffaloBrowserRequest(url, capture = {}) {
  let u; try { u = new URL(url); } catch { return null; }
  const number = u.searchParams.get('order') ?? '';
  const digits = /^#trawl-phone-digits=(\d{4})$/.exec(u.hash)?.[1];
  return NUMBER.test(number) && digits && url === `${buffaloPageUrl(number)}#trawl-phone-digits=${digits}`
    && capture.captureResponses?.length === 1 && capture.captureResponses[0] === BUFFALO_PAGE ? { number, digits } : null;
}

/** The page's own form posting the whole number and these digits, as the top document's navigation. */
export function isBuffaloLookup(request, number, digits, page) {
  if (request.method() !== 'POST' || request.url() !== BUFFALO_PAGE || (page && request.frame() !== page.mainFrame())
    || !request.isNavigationRequest()) return false;
  const post = request.postData();
  if (typeof post !== 'string' || post.length > 8192) return false;
  const form = new URLSearchParams(post), keys = [...form.keys()];
  return new Set(keys).size === keys.length && keys.every(key => FIELDS.has(key)) && ['_csrf', 'order', 'phone'].every(key => form.has(key))
    && form.get('order') === number && form.get('phone') === digits;
}

/** What a reply shows: the form refusing its code or its Turnstile token, or anything else, which the adapter reads. */
export function buffaloReplyKind(html) {
  const shown = [...html.matchAll(/<div class="tracking_tips(?: ([A-Za-z_]+))?"(?: style="([^"]*)")?>([^<]{0,300})<\/div>/g)]
    .filter(([, , style = '', text]) => !/display\s*:\s*none/i.test(style) && text.trim()).map(([, kind]) => kind);
  if (shown.includes('tracking_captcha_tip')) return 'captcha';
  if (shown.includes('tracking_turnstile_tip')) return 'turnstile';
  return 'reply';
}

/** The reply without the values the form posted back: the phone digits, the session token, the code and Turnstile's token. */
export function redactBuffaloReply(html) {
  return html.replace(/<input\b[^>]*>/gi, tag => /\bname="(?:phone|_csrf|captcha|captcha_id|turnstile_token)"/i.test(tag)
    ? tag.replace(/\bvalue="[^"]*"/i, 'value=""') : tag);
}

let active = 0;

/** The code in one image, read by a short local OCR process; null when it is busy, fails or reads no five characters. */
export function readBuffaloCode(image, signal, timeoutMs, { spawnWorker = spawn, executable = '/opt/zto-ocr/bin/python' } = {}) {
  if (active >= 3 || signal?.aborted || timeoutMs < 1500 || !Buffer.isBuffer(image) || !image.length || image.length > MAX_IMAGE_BYTES) {
    return Promise.resolve(null);
  }
  active++;
  return new Promise(resolve => {
    let output = '', invalid = false, settled = false, child;
    const stop = () => { invalid = true; child?.kill('SIGKILL'); };
    const finish = code => {
      if (settled) return;
      settled = true; active--;
      clearTimeout(timer); signal?.removeEventListener('abort', stop);
      let answer; try { answer = !invalid && code === 0 ? JSON.parse(output) : null; } catch { answer = null; }
      resolve(typeof answer === 'string' && /^[a-z0-9]{5}$/.test(answer) ? answer : null);
    };
    const timer = setTimeout(stop, Math.min(10000, timeoutMs));
    try {
      child = spawnWorker(executable, [WORKER], { stdio: ['pipe', 'pipe', 'ignore'],
        env: { PATH: process.env.PATH ?? '', LANG: 'C.UTF-8', OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' } });
    } catch { invalid = true; finish(null); return; }
    signal?.addEventListener('abort', stop, { once: true });
    child.stdout.on('data', part => { output += part.toString(); if (output.length > 64) stop(); });
    child.stdin.on('error', () => {});
    child.on('error', () => { invalid = true; finish(null); });
    child.on('close', code => finish(code));
    if (signal?.aborted) stop();
    else child.stdin.end(JSON.stringify(image.toString('base64')));
  });
}

/**
 * The tracking form with the whole number and the recipient's phone digits: its image code read
 * locally, its Turnstile check when the page asks for one, and the replies to the page's own posts.
 */
export async function runBuffaloBrowser({ url, capture, handle, tier, maxTimeout, signal, installPolicy,
  readCode = readBuffaloCode, nudgeAfterMs = 2500 }) {
  const lookup = buffaloBrowserRequest(url, capture); if (!lookup) return undefined;
  const { number, digits } = lookup;
  signal?.throwIfAborted();
  const start = Date.now(), reserve = Math.min(2000, Math.max(25, Math.floor(maxTimeout / 10)));
  const deadline = start + maxTimeout - reserve;
  let page, onResponse, accepting = true, expired = false, pageStatus = 0, runtimeFailed = false;
  let submits = 0, images = 0, unreadable = 0, captchaRefused = 0, turnstileRefused = 0, nudges = 0, statusSeq = 0, totalBytes = 0;
  let status = null;
  const rows = [], pending = new Set(), codes = new Map();
  const left = (cap = 60000) => { signal?.throwIfAborted(); const ms = Math.min(cap, deadline - Date.now());
    if (expired || ms <= 0) throw new Error('BUFFALO browser deadline'); return ms; };
  const track = task => { pending.add(task); task.finally(() => pending.delete(task)); };
  const until = async (ready, cap) => {
    const end = Date.now() + Math.min(cap, left());
    while (!ready()) { if (Date.now() >= end) return false; await page.waitForTimeout(Math.min(100, left())); }
    return true;
  };
  const reason = () => {
    const row = rows.at(-1);
    if (row && (row.status !== 200 || row.error || row.truncated || row.kind === 'reply')) return 'buffalo-ex-reply';
    if (runtimeFailed) return 'buffalo-ex-runtime';
    if (row?.kind === 'captcha') return 'buffalo-ex-captcha_refused';
    if (!submits && unreadable) return 'buffalo-ex-captcha_unreadable';
    return 'buffalo-ex-verification_unfinished';
  };
  const result = () => ({ tier, status: 'success', durationMs: Date.now() - start, effectiveUrl: buffaloPageUrl(number),
    statusCode: pageStatus, html: '', body: new Uint8Array(), cookies: [],
    capturedResponses: rows.map(row => { const entry = { ...row }; delete entry.kind; return entry; }), reason: reason() });
  // A managed widget that asks for a click shows its checkbox at the frame's left edge.
  const nudge = async () => {
    const frame = page.frames().find(f => f.url().startsWith('https://challenges.cloudflare.com/') && f.parentFrame() === page.mainFrame());
    const element = await frame?.frameElement().catch(() => null), box = await element?.boundingBox().catch(() => null);
    if (!box || box.width < 200 || box.width > 700 || box.height < 50 || box.height > 100) return;
    nudges++;
    await page.mouse.click(box.x + Math.min(30, box.width * 0.12), box.y + box.height / 2);
  };
  const work = async run => {
    page = run.page;
    await page.route(ANALYTICS, route => route.abort());
    await page.route(/^https:\/\/www\.buffaloex\.com\/tracks\.html(?:[?#]|$)/, route => {
      const request = route.request();
      if (request.method() === 'GET') return route.fallback();
      // The page's own post of this number and these digits, at most four times.
      if (!accepting || expired || !isBuffaloLookup(request, number, digits, page) || ++submits > MAX_SUBMITS) return route.abort();
      return route.fallback();
    });
    onResponse = response => {
      if (!accepting) return;
      const request = response.request();
      let u; try { u = new URL(request.url()); } catch { return; }
      if (u.origin !== ORIGIN || request.method() !== (u.pathname === '/tracks.html' ? 'POST' : 'GET')) return;
      if (u.pathname === '/track-captcha-status.html') {
        track(response.json().then(value => {
          if (!accepting) return;
          const record = !!value && typeof value === 'object' && !Array.isArray(value);
          status = record ? { captchaRequired: value.captchaRequired === true, turnstileRequired: value.turnstileRequired === true,
            captchaId: typeof value.captchaId === 'string' && /^[0-9a-f]{16,64}$/.test(value.captchaId) ? value.captchaId : null } : null;
          statusSeq++;
        }, () => { if (accepting) { status = null; statusSeq++; } }));
        return;
      }
      if (u.pathname === '/track-captcha-image.html') {
        const id = u.searchParams.get('captcha_id');
        if (!id || response.status() !== 200) return;
        track(response.body().then(bytes => {
          if (!accepting || bytes.length > MAX_IMAGE_BYTES) return;
          codes.set(id, bytes);
          if (codes.size > 4) codes.delete(codes.keys().next().value);
        }, () => {}));
        return;
      }
      if (!isBuffaloLookup(request, number, digits, page)) return;
      const headers = response.headers();
      const row = { url: BUFFALO_PAGE, status: response.status(), trackingNumberSubmitted: number, phoneDigitsSubmitted: true,
        headers: Object.fromEntries(['content-type', 'retry-after'].filter(k => headers[k]).map(k => [k, headers[k].slice(0, 100)])),
        body: null, error: null, truncated: false, base64Encoded: false, kind: null };
      rows.push(row);
      // A refusal keeps its status, never its page.
      if (row.status !== 200) return;
      track(response.body().then(bytes => {
        if (!accepting) return;
        totalBytes += bytes.length;
        if (bytes.length > BUFFALO_CAPTURE_BYTES || totalBytes > 4 * BUFFALO_CAPTURE_BYTES) { row.truncated = true; return; }
        const html = bytes.toString('utf8');
        row.kind = buffaloReplyKind(html);
        row.body = redactBuffaloReply(html);
      }, () => { if (accepting) row.error ??= 'body-read'; }));
    };
    page.on('response', onResponse);
    let seen = statusSeq;
    const open = async () => {
      seen = statusSeq;
      pageStatus = (await page.goto(BUFFALO_PAGE, { waitUntil: 'domcontentloaded', timeout: left(25000) }))?.status() ?? 0;
      left();
      return pageStatus === 200 && page.url() === BUFFALO_PAGE;
    };
    if (!await open()) { if (pageStatus === 200) runtimeFailed = true; return result(); }
    await page.bringToFront().catch(() => {});
    while (accepting && !expired && submits < MAX_SUBMITS) {
      // The page asks whether it needs a code and Turnstile as it opens, after each post and on refresh.
      if (!await until(() => statusSeq > seen, 15000) || !status) { runtimeFailed = true; break; }
      seen = statusSeq;
      const now = status;
      let answer = '';
      if (now.captchaRequired) {
        const id = now.captchaId;
        const shown = async () => await page.$eval('#tracking-captcha input[name="captcha_id"]', el => el.value).catch(() => null) === id;
        if (!id || !await until(() => codes.has(id), 10000) || !await shown()) { runtimeFailed = true; break; }
        images++;
        answer = await readCode(codes.get(id), signal, left(12000)) ?? '';
        signal?.throwIfAborted();
        if (!answer) {
          unreadable++;
          if (images >= MAX_IMAGES) break;
          await page.click('#tracking-captcha-refresh', { timeout: left(5000) });
          continue;
        }
      }
      await page.fill('#so-order', number, { timeout: left(5000) });
      await page.fill('#tracking-phone', digits, { timeout: left(5000) });
      if (now.captchaRequired) await page.fill('.tracking-captcha-answer', answer, { timeout: left(5000) });
      const before = rows.length, clicked = Date.now();
      let lastNudge = 0;
      await page.click('.so-order-sub', { timeout: left(5000), noWaitAfter: true });
      while (rows.length === before) {
        left();
        if (now.turnstileRequired && nudges < 3 && Date.now() - clicked >= nudgeAfterMs && Date.now() - lastNudge > 6000) {
          lastNudge = Date.now();
          await nudge();
        }
        // The page's own word that Turnstile failed or expired before it posted anything.
        const refusedByPage = await page.$eval('.tracking_turnstile_tip', el => getComputedStyle(el).display !== 'none' && !!el.textContent.trim())
          .catch(() => false);
        if (refusedByPage) break;
        await page.waitForTimeout(Math.min(250, left()));
      }
      if (rows.length === before) {
        if (++turnstileRefused > 1 || !await open()) break;
        continue;
      }
      await Promise.allSettled([...pending]);
      const row = rows.at(-1);
      if (row.kind === 'captcha') { captchaRefused++; continue; }
      if (row.kind === 'turnstile' && ++turnstileRefused <= 1) continue;
      break;
    }
    await Promise.allSettled([...pending]);
    return result();
  };
  try {
    if (!Number.isFinite(maxTimeout) || maxTimeout < 1 || deadline <= start) { runtimeFailed = true; return result(); }
    return await withHelperContext({ handle, label: 'BUFFALO', timeoutMs: Math.max(1, deadline - Date.now()), signal, installPolicy,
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
    console.warn(JSON.stringify({ level: 'warn', event: 'buffalo-ex.lookup', submits, images, unreadable, captchaRefused, turnstileRefused,
      nudges, pageStatus, reason: reason() }));
  }
}

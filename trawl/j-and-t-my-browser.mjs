import { withHelperContext } from './helper-context.mjs';
import { keptFiles } from './kept-files.mjs';
import { locateJtSlider } from './j-and-t-br-slider.mjs';
import { readFramedDragState, readFramedSlider } from './j-and-t-my-slider.mjs';

/** The tracker: it writes the waybill in its address into its form and presses its own "GO" half a second later. */
export const JT_MY_PAGE = 'https://www.jtexpress.my/tracking/';
export const JT_MY_LOOKUP = 'https://www.jtexpress.my/track';
export const JT_MY_CAPTURE_BYTES = 1_000_000;
const NUMBER = /^(?=.*\d)[A-Z0-9]{8,30}$/;
const SUBMIT = '#btn-form-tracking-submit';
const CHALLENGE = /_cf_chl_opt|cf-chl-|<title>\s*(?:Just a moment|Access Denied|Attention Required)/i;
const VERDICT = /^https:\/\/(?:[a-z0-9-]+\.)*captcha\.qcloud\.com\/cap_union_new_verify(?:\?|$)/;
const FRAME = /^https:\/\/(?:[a-z0-9-]+\.)*captcha\.(?:gtimg|qcloud)\.com\//;
const MAX_DRAGS = 3;
const MAX_PUZZLES = 5;
// What the lookup needs of the page's own files, kept between lookups for as long as their servers allow.
const kept = keptFiles({ match: /^https:\/\/(?:cdn\.jsdelivr\.net|cdnjs\.cloudflare\.com|global\.captcha\.gtimg\.com|sg\.captcha\.qcloud\.com\/TCaptcha-global\.js)[\w./@-]{0,200}(?:\.js|\.css|\.html)?$/ });
// The page's pictures, fonts and measurement, which no lookup reads. The puzzle's own pictures come from Tencent.
const UNREAD = /^https:\/\/(?:www\.jtexpress\.my\/(?:img|icon|storage)\/|cms\.jtexpress\.my\/|fonts\.(?:googleapis|gstatic)\.com\/|www\.googletagmanager\.com\/|lf3-data\.volccdn\.com\/|snssdk\.jtexpress\.my\/)/;

export const jtMyPageUrl = number => `${JT_MY_PAGE}${number}`;

export function jAndTMyBrowserNumber(url, capture = {}) {
  let u; try { u = new URL(url); } catch { return null; }
  const number = u.pathname.startsWith('/tracking/') ? u.pathname.slice('/tracking/'.length) : '';
  return NUMBER.test(number) && url === jtMyPageUrl(number)
    && capture.captureResponses?.length === 1 && capture.captureResponses[0] === JT_MY_LOOKUP ? number : null;
}

/** The page's lookup of the whole waybill alone, with the pass its verification gave it. */
export function isJtMyLookup(request, number, page) {
  if (request.url() !== JT_MY_LOOKUP || request.method() !== 'POST' || (page && request.frame() !== page.mainFrame())) return false;
  const post = request.postData();
  if (typeof post !== 'string' || post.length > 8192) return false;
  const fields = [...new URLSearchParams(post)], values = Object.fromEntries(fields);
  return fields.length === 4 && values.wb === number && [values._token, values.randstr, values.ticket].every(value => !!value);
}

const INSPECT = `(async()=>{${readFramedDragState}\n${readFramedSlider}\n${locateJtSlider}\nconst c=await readFramedSlider();`
  + 'return c?{generation:c.generation,at:c.geometry,plan:locateJtSlider(c)}:null;})()';

/** The tracker's page for one waybill, the puzzle its verification asks for, and the lookup the page then makes. */
export async function runJAndTMyBrowser({ url, capture, handle, tier, maxTimeout, signal, installPolicy, paceMs = 16 }) {
  const number = jAndTMyBrowserNumber(url, capture); if (!number) return undefined;
  signal?.throwIfAborted();
  const start = Date.now(), reserve = Math.min(2000, Math.max(25, Math.floor(maxTimeout / 10)));
  const deadline = start + maxTimeout - reserve;
  let page, onResponse, accepting = true, expired = false, done = false;
  let pageStatus = 0, runtimeFailed = false, lookups = 0, presses = 0, drags = 0, puzzles = 0, verdicts = 0, verified = false, unread = false;
  const rows = [], pending = new Set();
  const left = (cap = 60000) => { signal?.throwIfAborted(); const ms = Math.min(cap, deadline - Date.now());
    if (expired || ms <= 0) throw new Error('J&T Malaysia browser deadline'); return ms; };
  const pause = ms => page.waitForTimeout(Math.min(ms, left()));
  const result = () => ({ tier, status: 'success', durationMs: Date.now() - start, effectiveUrl: url,
    statusCode: pageStatus, html: '', body: new Uint8Array(), cookies: [], capturedResponses: rows,
    reason: rows.length ? 'jt-my-reply' : runtimeFailed ? 'jt-my-runtime' : verified ? 'jt-my-capture_missing'
      : unread && !drags ? 'jt-my-ambiguous_image' : 'jt-my-verification_unfinished' });
  const track = task => { const owned = task.catch(() => {}).finally(() => pending.delete(owned)); pending.add(owned); };
  /** One puzzle: read once it stands still, then dragged from its knob to its gap. True when the drag was let go. */
  const solve = async frame => {
    const still = (await frame.evaluate(readFramedDragState))?.generation;
    if (!still) return false;
    await pause(300);
    const read = await frame.evaluate(INSPECT);
    if (!read || read.generation !== still) return false;
    puzzles++;
    unread = !read.plan.ok;
    const box = await (await frame.frameElement()).boundingBox();
    if (unread || !box) {
      // Another picture of the same puzzle; without the button the verification stays unfinished.
      await frame.locator('#reload, .tc-action--refresh').first().click({ timeout: left(1500) }).catch(() => { puzzles = MAX_PUZZLES; });
      await pause(800);
      return false;
    }
    const x = box.x + read.plan.start.x, y = box.y + read.plan.start.y;
    await page.mouse.move(x - 40, y - 24); await pause(4 * paceMs);
    await page.mouse.move(x, y); await pause(4 * paceMs);
    await page.mouse.down();
    drags++;
    const first = Math.min(12, read.plan.distance / 3);
    await page.mouse.move(x + first, y); await pause(8 * paceMs);
    const moved = await frame.evaluate(readFramedDragState);
    // The piece can run faster or slower than the knob: the first pixels say by how much.
    const ratio = moved?.generation === still ? (moved.at.piece.x - read.at.piece.x) / first : NaN;
    if (!(ratio > .5 && ratio < 2)) { await page.mouse.up(); return false; }
    const distance = Math.min(read.plan.distance / ratio, read.plan.remaining);
    for (let step = 1; step <= 24; step++) {
      const part = 1 - (1 - step / 24) ** 3;
      await page.mouse.move(x + first + (distance - first) * part, y + Math.sin(step / 4)); await pause(paceMs + (step % 5) * 3);
    }
    await pause(12 * paceMs);
    await page.mouse.up();
    return true;
  };
  const work = async run => {
    page = run.page;
    await page.route(UNREAD, route => route.abort());
    await page.route(JT_MY_LOOKUP, route => {
      // The page's own lookup of this waybill, and one repeat.
      if (!accepting || expired || !isJtMyLookup(route.request(), number, page) || ++lookups > 2) return route.abort();
      return route.fallback();
    });
    await kept.install(page);
    onResponse = response => {
      if (!accepting) return;
      const request = response.request();
      if (VERDICT.test(response.url())) {
        track((async () => {
          const text = (await response.body()).toString('utf8').slice(0, 20_000);
          if (/"errorCode"\s*:\s*"?0"?\s*[,}]/.test(text)) verified = true;
          verdicts++;
        })());
        return;
      }
      if (!isJtMyLookup(request, number, page)) return;
      const headers = response.headers();
      const row = { url: JT_MY_LOOKUP, status: response.status(), trackingNumberSubmitted: number,
        headers: Object.fromEntries(['content-type', 'retry-after'].filter(k => headers[k]).map(k => [k, headers[k].slice(0, 100)])),
        body: null, error: null, truncated: false, base64Encoded: false };
      rows.push(row);
      // A refusal keeps its status, never its page.
      if (row.status !== 200) { row.body = ''; done = true; return; }
      const length = Number(headers['content-length'] ?? 0);
      if (!Number.isSafeInteger(length) || length < 0 || length > JT_MY_CAPTURE_BYTES) { row.truncated = true; done = true; return; }
      track((async () => {
        const bytes = await response.body(); if (!accepting) return;
        if (bytes.length > JT_MY_CAPTURE_BYTES) { row.truncated = true; return; }
        const text = bytes.toString('utf8');
        if (CHALLENGE.test(text.slice(0, 64_000))) row.error = 'challenge-html'; else row.body = text;
      })().catch(() => { if (accepting) row.error = 'body-read'; }).finally(() => { done = true; }));
    };
    page.on('response', onResponse);
    pageStatus = (await page.goto(url, { waitUntil: 'load', timeout: left(30000) }))?.status() ?? 0;
    left();
    if (pageStatus !== 200) return result();
    if (page.url() !== url) { runtimeFailed = true; return result(); }
    await page.bringToFront().catch(() => {});
    let waitedSince = Date.now();
    while (accepting && !expired && !done) {
      left();
      const frame = verified ? undefined : page.frames().find(f => f !== page.mainFrame() && FRAME.test(f.url()));
      if (frame) {
        if (drags >= MAX_DRAGS || puzzles >= MAX_PUZZLES) return result();
        const before = verdicts;
        // A puzzle that closes or refreshes under the drag is read again.
        if (await solve(frame).catch(() => { left(); return false; })) {
          for (let waited = 0; waited < 40 && verdicts === before && !done; waited++) await pause(200);
          if (!verified && !done) await pause(1200);
        }
      } else if (!verified && Date.now() - waitedSince > 6000 && presses < 3) {
        // The page's own press does nothing while the verification's script is still loading.
        presses++; waitedSince = Date.now();
        await page.locator(SUBMIT).click({ timeout: left(5000) }).catch(() => {});
      }
      await pause(200);
    }
    if (pending.size) await Promise.all([...pending]);
    return result();
  };
  try {
    if (!Number.isFinite(maxTimeout) || maxTimeout < 1 || deadline <= start) { runtimeFailed = true; return result(); }
    return await withHelperContext({ handle, label: 'J&T Malaysia', timeoutMs: Math.max(1, deadline - Date.now()), signal, installPolicy,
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
    for (const row of rows) if (row.body === null && !row.error && !row.truncated) row.error = 'capture-incomplete';
    console.warn(JSON.stringify({ level: 'warn', event: 'j-and-t-my.verification', puzzles, drags, verified, lookups, pageStatus,
      status: rows.at(-1)?.status ?? 0, reason: result().reason }));
  }
}

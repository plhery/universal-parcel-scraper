import { attachTrackingCapture, australiaPostClientKnown } from './tracking-capture.mjs';

/**
 * Through a proxy, whose traffic is paid by the byte, the page loads only the tracking page's
 * document, DataDome's tag, reports and device check, the tracking request, and the application
 * module while this process has not read its key. Images, fonts, styles, analytics, chat and
 * account frames are refused: a full page costs about 4 MB, this one about 0.1 MB.
 */
export function australiaPostProxyAllows(request, pageUrl) {
  let url;
  try { url = new URL(request.url()); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password) return false;
  // DataDome: the tag, its reports and the device check that clears the tracking request.
  if (url.origin === 'https://dd.auspost.com.au' || /^(?:[a-z0-9-]+\.)?captcha-delivery\.com$/.test(url.hostname) && !url.port) return true;
  if (url.origin === 'https://digitalapi.auspost.com.au') return url.pathname === '/shipments-gateway/v1/watchlist/shipments';
  if (url.origin !== 'https://auspost.com.au') return false;
  if (request.resourceType() === 'document') return request.isNavigationRequest() && url.href === pageUrl;
  return request.resourceType() === 'script' && /^\/mypost\/track\/assets\/index-[\w-]+\.js$/.test(url.pathname)
    && !url.search && !australiaPostClientKnown(url.pathname);
}

/** Only the carrier's public detail page and its exact anonymous query opt in. */
export function australiaPostBrowserRequest(rawUrl, capture = {}, { proxied = false } = {}) {
  // Stateful or explicitly awaited proxy reads keep the generic context behavior.
  if (proxied && (capture.cookies?.length || capture.sessionStorage?.size || capture.sessionPage
    || capture.contentWaitForSelector || capture.followMetaRefresh)) return false;
  let url;
  try { url = new URL(rawUrl); } catch { return false; }
  if (url.origin !== 'https://auspost.com.au' || url.username || url.password || url.search || url.hash) return false;
  const number = /^\/mypost\/track\/details\/((?=[A-Z0-9]*\d)[A-Z0-9]{10,34})\/?$/.exec(url.pathname)?.[1];
  const api = `https://digitalapi.auspost.com.au/shipments-gateway/v1/watchlist/shipments?trackingIds=${number}`;
  return Boolean(number && capture.captureResponses?.length === 1 && capture.captureResponses[0] === api);
}

// DataDome's slider: a handle dragged along a short track onto a target box, in a frame on
// geo.captcha-delivery.com. The widget flags a pass in its own markup; its image puzzle variant is
// not dragged.
const SLIDER_FRAME = /^https:\/\/geo\.captcha-delivery\.com\/captcha\//;
const SLIDER_HANDLE = '#captcha__element div.slider';
const SLIDER_TARGET = '#captcha__element div.sliderTarget';
const SLIDER_PUZZLE = '#captcha__puzzle canvas';
const SLIDER_PASSED = '#analyticsCaptchaPassed[data-analytics-captcha-passed="true"]';
const SLIDER_RESTRICTED = /temporarily restricted|temporairement restreint|vorübergehend eingeschränkt|temporalmente restringido/i;
/** Browser time a drag needs: the widget's load, the drag, DataDome's verdict and the repeated request. */
export const SLIDER_MIN_MS = 7_000;
const SLIDER_PACE = { frame: 4_000, look: [300, 700], hover: [120, 380], hold: [90, 240], release: [80, 220], verdict: 5_000,
  step: [8, 22] };

const visible = (frame, selector) => frame.locator(selector).first().isVisible().catch(() => false);

/**
 * The points a hand moves the pointer through from one place to another, in `steps` steps: eased along the
 * way (`ease`), bowed `bend` pixels to one side and unsteady by up to `wobble` pixels, both most at the middle.
 * The last point is the destination itself.
 */
export function pointerPath(from, to, { steps, ease = t => t, bend = 0, wobble = 0, random = Math.random }) {
  const dx = to.x - from.x, dy = to.y - from.y, length = Math.hypot(dx, dy) || 1;
  const points = [];
  for (let step = 1; step < steps; step++) {
    const t = step / steps, along = ease(t), arc = Math.sin(Math.PI * t);
    const aside = bend * arc + (random() - 0.5) * 2 * wobble * arc;
    points.push({ x: from.x + dx * along - dy / length * aside, y: from.y + dy * along + dx / length * aside });
  }
  points.push({ x: to.x, y: to.y });
  return points;
}

const smooth = t => t * t * (3 - 2 * t);
const slowing = t => 1 - (1 - t) ** 2.2;

async function sliderFrame(page, until, pause) {
  for (;;) {
    for (const frame of page.frames()) {
      let address = '';
      try { address = frame.url(); } catch { /* A detached frame has no address. */ }
      if (SLIDER_FRAME.test(address) && await visible(frame, SLIDER_HANDLE)) return frame;
    }
    if (Date.now() >= until) return undefined;
    await pause(150);
  }
}

/**
 * Drags DataDome's slider as a person does: the pointer comes from elsewhere on the page, presses
 * the handle, drags it onto the target and lets go, so the widget records the gesture and sends
 * its own check. Camoufox moves the pointer straight to each point it is given, so the drag makes
 * its own path in small steps a few milliseconds apart: curved on the way to the handle, then along
 * the track fast at first and slowing onto the target, now and then a little past it and back.
 * DataDome's tag then repeats the request it held. Returns what the drag came to, in fixed words.
 */
export async function solveAustraliaPostSlider(page, { timeoutMs, signal, random = Math.random,
  pause = ms => new Promise(resolve => setTimeout(resolve, Math.max(0, ms))), pace = SLIDER_PACE } = {}) {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  const left = () => deadline - Date.now();
  const between = ([min, max]) => min + random() * (max - min);
  const stopped = () => signal?.aborted || left() <= 0;
  const frame = await sliderFrame(page, Math.min(deadline, Date.now() + pace.frame), pause);
  if (!frame) return 'absent';
  if (stopped()) return 'no_time';
  const puzzle = await frame.evaluate(selector => [...document.querySelectorAll(selector)]
    .some(canvas => canvas.getBoundingClientRect().height > 0), SLIDER_PUZZLE).catch(() => false);
  if (puzzle) return 'puzzle';
  const handle = await frame.locator(SLIDER_HANDLE).first().boundingBox().catch(() => null);
  const target = await frame.locator(SLIDER_TARGET).first().boundingBox().catch(() => null);
  if (!handle || !target || target.x <= handle.x) return 'failed';
  const grab = { x: handle.x + handle.width * (0.35 + random() * 0.3), y: handle.y + handle.height * (0.3 + random() * 0.4) };
  const drop = { x: grab.x + target.x + target.width / 2 - (handle.x + handle.width / 2), y: grab.y + (random() - 0.5) * 6 };
  const side = () => (random() < 0.5 ? -1 : 1);
  const start = { x: grab.x - (80 + random() * 160), y: grab.y + side() * (30 + random() * 70) };
  const approach = pointerPath(start, grab, { steps: 10 + Math.floor(random() * 7), ease: smooth,
    bend: side() * (10 + random() * 30), wobble: 1.5, random });
  const past = random() < 0.6 ? 3 + random() * 4 : 0;
  const along = pointerPath(grab, { x: drop.x + past, y: drop.y }, { steps: 24 + Math.floor(random() * 13), ease: slowing,
    bend: (random() - 0.5) * 4, wobble: 1, random });
  const back = past ? pointerPath({ x: drop.x + past, y: drop.y }, drop, { steps: 2 + Math.floor(random() * 2), random }) : [];
  const walk = async points => {
    for (const point of points) {
      if (signal?.aborted) return false;
      await page.mouse.move(point.x, point.y);
      await pause(between(pace.step));
    }
    return true;
  };
  let pressed = false;
  try {
    await pause(between(pace.look));
    if (stopped()) return 'no_time';
    await page.mouse.move(start.x, start.y);
    if (!await walk(approach)) return 'no_time';
    await pause(between(pace.hover));
    if (stopped()) return 'no_time';
    await page.mouse.down();
    pressed = true;
    await pause(between(pace.hold));
    if (!await walk(along) || !await walk(back)) return 'no_time';
    await pause(between(pace.release));
  } catch {
    return 'failed';
  } finally {
    // A held button would swallow every later click on the page.
    if (pressed) await Promise.resolve().then(() => page.mouse.up()).catch(() => {});
  }
  const until = Math.min(deadline, Date.now() + pace.verdict);
  while (!signal?.aborted) {
    if (await frame.locator(SLIDER_PASSED).count().catch(() => 0) > 0) return 'passed';
    if (frame.isDetached()) return await sliderFrame(page, Date.now(), pause) ? 'failed' : 'passed';
    const text = await frame.locator('body').textContent({ timeout: 500 }).catch(() => '');
    if (SLIDER_RESTRICTED.test(text ?? '')) return 'restricted';
    if (Date.now() >= until) break;
    await pause(200);
  }
  return 'failed';
}

// Browser exceptions can contain private request URLs and proxy credentials.
// Return only an allowlisted category; an HTTP-looking message alone proves no response.
function failureCategory(error) {
  try {
    const name = typeof error?.name === 'string' ? error.name : '';
    const code = typeof error?.code === 'string' ? error.code : '';
    const message = typeof error?.message === 'string' ? error.message.slice(0, 2048) : '';
    if (name === 'AbortError' || code === 'ABORT_ERR') return 'aborted';
    if (name === 'TimeoutError' || ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT'].includes(code)) return 'timeout';
    if (/Target page, context or browser has been closed|Browser has been closed|browserContext\.newPage: Target closed/.test(message)) return 'context_closed';
    if (/net::ERR_(?:PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED)\b/.test(message)) return 'proxy';
    if (['ENOTFOUND', 'EAI_AGAIN'].includes(code) || /net::ERR_NAME_NOT_RESOLVED\b/.test(message)) return 'dns';
    if (['ECONNRESET', 'ECONNREFUSED', 'UND_ERR_SOCKET'].includes(code)
      || /net::ERR_CONNECTION_(?:CLOSED|RESET|REFUSED|TIMED_OUT)\b/.test(message)) return 'connection';
    if (['CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'].includes(code)
      || /net::ERR_CERT_(?:AUTHORITY_INVALID|DATE_INVALID|COMMON_NAME_INVALID)\b/.test(message)) return 'tls';
  } catch { /* A thrown value need not be a native Error. */ }
  return 'unknown';
}

// What the capture saw, in fixed words and HTTP statuses: never the number, key, cookies or bodies.
function captureDiagnostics(pageCapture) {
  try {
    const seen = pageCapture?.diagnose?.();
    if (!seen) return undefined;
    const word = value => typeof value === 'string' && /^[a-z0-9_,]{1,40}$/.test(value) ? value : 'unknown';
    return { api: word(seen.api), report: word(seen.report), key: word(seen.key), refusal: word(seen.refusal),
      ...(seen.slider ? { slider: word(seen.slider) } : {}),
      ...(Number.isSafeInteger(seen.heldMs) ? { heldMs: seen.heldMs } : {}), ...(seen.ended ? { ended: word(seen.ended) } : {}) };
  } catch { return undefined; }
}

// One line for each read that met a refusal of the tracking request (`refusal`): its kind and how the read
// ended. A read that a kept cookie carried past DataDome gets one too (`kept`), so the two can be compared.
function report(event, fields) {
  try { console.warn(JSON.stringify({ level: 'warn', event: `australia-post.${event}`, host: 'auspost.com.au', ...fields })); }
  catch { /* Logging never fails a lookup. */ }
}

/** How long a kept cookie is sent, from the read that earned it. */
export const VISITOR_MAX_AGE_MS = 30 * 60_000;
const MAX_VISITORS = 16;
/**
 * DataDome's cookies for the browsers it let through, one per user agent: it takes one from another browser with
 * the same user agent and from another address, so a cookie outlives the pool's browsers and serves every exit.
 */
const visitors = new Map();

function visitorOf(userAgent) {
  const visitor = visitors.get(userAgent);
  if (visitor && Date.now() - visitor.since < VISITOR_MAX_AGE_MS) return visitor;
  visitors.delete(userAgent);
  return undefined;
}

async function keepVisitor(userAgent, context, { browser, exit, since }) {
  const cookie = (await context.cookies('https://auspost.com.au/')).find(({ name }) => name === 'datadome');
  if (!cookie?.value) return;
  visitors.delete(userAgent);
  visitors.set(userAgent, { cookie, since, exit, browser: new WeakRef(browser) });
  if (visitors.size > MAX_VISITORS) visitors.delete(visitors.keys().next().value);
}

/** At most `ms` for a step the read can do without; undefined when it fails or takes longer. */
async function briefly(ms, step) {
  let timer;
  try { return await Promise.race([step(), new Promise(resolve => { timer = setTimeout(resolve, ms); })]); }
  catch { return undefined; }
  finally { clearTimeout(timer); }
}

/**
 * A fresh context on the leased browser; an injected context retains its proxy and fingerprint. DataDome refuses a
 * new visitor's first tracking request and checks the browser for some 5 s, so the cookie of an answered read is sent
 * with the next ones and dropped once a read with it ends without an answer. `exit` names the route, only to tell
 * whether a cookie crossed to another one: it is neither logged nor returned.
 */
export async function runAustraliaPostBrowser({ url, handle, tier, maxTimeout, capture, installPolicy, openContext, signal, exit,
  keepsCookie = process.env.AUSTRALIA_POST_KEEP_COOKIE !== 'off',
  locale = process.env.AUSTRALIA_POST_BROWSER_LOCALE || 'de-DE',
  filterProxied = process.env.AUSTRALIA_POST_PROXY_FILTER !== 'off' }) {
  const start = Date.now();
  let context;
  let pageCapture;
  let timer;
  let abort;
  let expired = false;
  let phase = 'validation';
  let outcome = 'error';
  let answered = false;
  let userAgent;
  let visitor;
  let crossed;
  const remaining = () => Math.max(1, maxTimeout - (Date.now() - start));
  const close = async target => {
    let finished = false;
    let cleanupTimer;
    try {
      await Promise.race([
        Promise.resolve().then(() => target.close()).then(() => { finished = true; }).catch(() => {}),
        new Promise(resolve => { cleanupTimer = setTimeout(resolve, 1500); }),
      ]);
    } finally {
      clearTimeout(cleanupTimer);
      if (!finished) handle.requestBrowserReplacement?.('Australia Post context cleanup timed out');
    }
  };
  try {
    if (!Number.isFinite(maxTimeout) || maxTimeout <= 0) { expired = true; throw new Error('Australia Post browser budget exhausted'); }
    if (signal?.aborted) { expired = true; signal.throwIfAborted(); }
    return await Promise.race([
      (async () => {
        // Match the verified network locale without changing the shared pool.
        // Carrier event offsets and the API's status vocabulary are independent.
        phase = 'context_creation';
        const created = openContext ? await openContext() : await handle.browser.newContext({ viewport: null, locale });
        phase = 'context_accounting';
        try { if (!openContext) handle.noteTemporaryContext?.(); }
        catch (error) { await close(created); throw error; }
        if (expired) { await close(created); throw new Error('Australia Post context arrived after its deadline'); }
        context = created;
        phase = 'page_creation';
        const page = await context.newPage();
        phase = 'policy_installation';
        await installPolicy(page);
        if (openContext && filterProxied) {
          phase = 'proxy_filter_installation';
          await page.route('**/*', route => australiaPostProxyAllows(route.request(), url)
            ? route.fallback() : route.abort('blockedbyclient'));
        }
        if (keepsCookie) {
          phase = 'cookie_restore';
          const agent = await briefly(1_000, () => page.evaluate(() => navigator.userAgent));
          if (typeof agent === 'string' && agent) userAgent = agent;
          const kept = userAgent ? visitorOf(userAgent) : undefined;
          if (kept && await briefly(1_000, async () => { await context.addCookies([kept.cookie]); return true; })) {
            visitor = kept;
            crossed = { sameBrowser: kept.browser.deref() === handle.browser, sameExit: kept.exit === exit };
          }
        }
        phase = 'capture_attachment';
        // DataDome's slider is dragged when the read can still wait for the request it repeats.
        const australiaPostSlider = target => remaining() < SLIDER_MIN_MS ? 'no_time'
          : solveAustraliaPostSlider(target, { timeoutMs: remaining() - 2_000, signal });
        pageCapture = await attachTrackingCapture(page, url, { ...capture, australiaPostSlider });
        phase = 'navigation';
        const navigation = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: remaining() });
        phase = 'capture_preparation';
        await pageCapture.prepare(remaining());
        phase = 'capture_settle';
        await pageCapture.settle(remaining());
        phase = 'capture_drain';
        const evidence = await pageCapture.drain();
        phase = 'page_content';
        const html = await page.content();
        phase = 'response_metadata';
        const reply = { tier, status: 'success', durationMs: Date.now() - start,
          html, statusCode: navigation?.status() ?? 0, effectiveUrl: page.url(),
          cookies: [], userAgent: await page.evaluate(() => navigator.userAgent), ...evidence };
        outcome = 'success';
        answered = captureDiagnostics(pageCapture)?.api.split(',').at(-1) === '200';
        return reply;
      })(),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => { expired = true; reject(new Error('Australia Post browser budget exhausted')); }, maxTimeout);
      }),
      ...(signal ? [new Promise((_, reject) => {
        abort = () => { expired = true; reject(new Error('Australia Post browser interrupted')); };
        signal.addEventListener('abort', abort, { once: true });
        if (signal.aborted) abort();
      })] : []),
    ]);
  } catch (error) {
    const category = expired ? signal?.aborted ? 'aborted' : 'budget_exhausted' : failureCategory(error);
    // TRAWL's reply keeps only the reason, so it names the phase the deadline reached and what
    // the capture saw: the API's statuses, DataDome's first report, the key and the refusal's kind.
    const seen = captureDiagnostics(pageCapture);
    const details = seen ? `; api=${seen.api}; report=${seen.report}; key=${seen.key}; refusal=${seen.refusal}`
      + (seen.slider ? `; slider=${seen.slider}` : '') : '';
    return { tier, status: 'error', durationMs: Date.now() - start,
      reason: expired ? `Australia Post browser budget exhausted (phase=${phase}${details})`
        : `Australia Post browser retrieval failed (phase=${phase}; category=${category}${details})`,
      diagnostic: { phase, category, ...(seen ? { api: seen.api, report: seen.report, key: seen.key, refusal: seen.refusal,
        ...(seen.slider ? { slider: seen.slider } : {}) } : {}) } };
  } finally {
    clearTimeout(timer);
    if (abort) signal.removeEventListener('abort', abort);
    expired = true;
    const seen = captureDiagnostics(pageCapture);
    const refused = Boolean(seen && seen.refusal !== 'none');
    if (refused || visitor) {
      report(refused ? 'refusal' : 'kept', { status: outcome, phase, proxied: Boolean(openContext), kept: Boolean(visitor), ...crossed,
        durationMs: Date.now() - start, ...seen });
    }
    await pageCapture?.drain().catch(() => {});
    if (answered && userAgent) {
      // A cookie refused and cleared again is a new visitor's; any other keeps the age of the read that earned it.
      await briefly(500, () => keepVisitor(userAgent, context, { browser: handle.browser, exit,
        since: visitor && !refused ? visitor.since : Date.now() }));
    } else if (visitor && visitors.get(userAgent) === visitor) visitors.delete(userAgent);
    if (context) await close(context);
  }
}

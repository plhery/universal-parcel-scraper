import { withHelperContext } from './helper-context.mjs';
import { keptFiles } from './kept-files.mjs';

const ORIGIN = 'https://rastreamento.correios.com.br';
const PAGE = `${ORIGIN}/app/index.php`;
const API = `${ORIGIN}/app/resultado.php`;
const MAX_BODY = 1_000_000;
// Nearly every token comes within seven seconds of the page. A widget Turnstile fails runs again by itself
// some seconds later; past this long after the page's first word of a failure it has not been seen to pass.
const AFTER_REFUSAL_MS = 10_000;
// The tracker's versioned scripts and styles: its server takes over a second for each, and a
// fresh context would read them all again before the page can show its form. The page loads
// more than fifty, and a new release of it as many under new addresses.
const kept = keptFiles({ match: /^https:\/\/rastreamento\.correios\.com\.br\/(?:static|lib|core\/(?:templates|js)|app)\/[\w./-]{1,200}\.(?:js|css)(?:\?[\w.]{1,20})?$/,
  maxFiles: 120 });
const reportVerification = fields => console.warn(JSON.stringify({ level: 'warn', event: 'correios.verification', ...fields }));

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);
const pick = (row, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(row, key)).map(key => [key, row[key]]));

// The scans of an item waiting for collection, under which the page shows the unit's name and address. Its kind stands
// for a name it doesn't have.
const WAITING = new Set(['LDI/01', 'LDI/02', 'LDI/03']);

/** A scan's unit: its town, and the name, kind and address of one an item waits at. */
function unit(event) {
  const waits = WAITING.has(`${event.codigo}/${event.tipo}`);
  return { ...(waits ? pick(event.unidade, ['nome', 'tipo']) : {}),
    endereco: pick(event.unidade.endereco, waits ? ['logradouro', 'numero', 'complemento', 'bairro', 'cidade', 'uf'] : ['cidade', 'uf']) };
}

/** The fields the adapter reads. Locker pickup codes, delivery receipts and the recipient's documents stay out. */
function trackingData(bytes) {
  let payload;
  try { payload = JSON.parse(bytes.toString('utf8')); } catch { return 'null'; }
  if (!isObject(payload)) return 'null';
  const scan = event => isObject(event) ? {
    ...pick(event, ['codigo', 'tipo', 'descricao', 'primeiroNomeRecebedor', 'dataLimiteRetirada']),
    ...(Object.hasOwn(event, 'dtHrCriado')
      ? { dtHrCriado: isObject(event.dtHrCriado) ? pick(event.dtHrCriado, ['date', 'timezone_type', 'timezone']) : event.dtHrCriado } : {}),
    ...(isObject(event.unidade) && isObject(event.unidade.endereco)
      ? { unidade: unit(event) } : {}),
  } : null;
  return JSON.stringify({ ...pick(payload, ['codObjeto', 'erro', 'mensagem', 'situacao', 'atrasado', 'dtPrevista']),
    ...(isObject(payload.tipoPostal) ? { tipoPostal: pick(payload.tipoPostal, ['categoria']) } : {}),
    ...(Array.isArray(payload.eventos) ? { eventos: payload.eventos.map(scan) } : {}) });
}

/**
 * A failure's kind, in fixed words: browser messages can hold the number or a proxy's credentials.
 * TRAWL's reply keeps only the reason, so a closed browser keeps Playwright's words, which the
 * client's dead-browser retry reads (`TrawlClient.scrape`), and a read out of time says so, as the
 * client's `trawlOutOfTime` reads it.
 */
export function correiosFailureReason(error, timedOut) {
  if (timedOut) return 'Correios browser budget exhausted';
  let message = '';
  try { message = typeof error?.message === 'string' ? error.message.slice(0, 2048) : ''; } catch { /* Not a native Error. */ }
  if (/Target page, context or browser has been closed|Browser has been closed|Target closed/.test(message)) {
    return 'Correios browser retrieval failed: Target page, context or browser has been closed';
  }
  if (/net::ERR_(?:PROXY_CONNECTION_FAILED|TUNNEL_CONNECTION_FAILED)\b/.test(message)) return 'Correios browser retrieval failed: proxy connection failed';
  return 'Correios browser retrieval failed';
}

/** The tracker's own share link for one S10 number, which fills in its search field. */
export function correiosBrowserNumber(rawUrl, capture = {}) {
  let url;
  try { url = new URL(rawUrl); } catch { return null; }
  const number = url.searchParams.get('objetos') ?? '';
  if (url.origin !== ORIGIN || url.username || url.password || url.origin + url.pathname !== PAGE || url.hash
    || [...url.searchParams].length !== 1 || !/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(number)
    || capture.captureResponses?.length !== 1 || capture.captureResponses[0] !== API) return null;
  return number;
}

/** Search through the tracker's form once Turnstile has given the page its token. */
export async function runCorreiosBrowser({ url, capture, handle, tier, maxTimeout, installPolicy, openContext, onVerification = reportVerification }) {
  const number = correiosBrowserNumber(url, capture);
  if (!number) return undefined;
  const start = Date.now();
  let page, onResponse;
  let expired = false, accepting = true, statusCode = 0, widget = false, searched = false, tokenReceived = false, timedOut = false;
  let responseCount = 0, totalBytes = 0, lastClick = 0, pendingBodies = 0, clicks = 0, refusedAt = 0;
  // Phase offsets from the start, for the diagnostic; a phase that was not reached stays null.
  const marks = { loadMs: null, tokenMs: null, replyMs: null };
  const mark = name => { marks[name] ??= Date.now() - start; };
  const entries = [];
  const remaining = () => Math.max(1, maxTimeout - (Date.now() - start));
  // TRAWL forwards captures only beside a body or HTML; the rendered page holds no evidence the reply lacks.
  const result = () => ({ tier, status: 'success', durationMs: Date.now() - start,
    effectiveUrl: url, html: '', body: new Uint8Array(), statusCode, cookies: [], capturedResponses: entries });
  const failed = error => {
    // An unresolved widget or a refused reply is a challenge for the adapter, not a missing parcel.
    if (entries.length || statusCode >= 400 || statusCode === 200 && widget) return result();
    return { tier, status: 'error', durationMs: Date.now() - start, reason: correiosFailureReason(error, timedOut) };
  };
  try {
    if (!Number.isFinite(maxTimeout) || maxTimeout < 1) { timedOut = true; return failed(); }
    // A request's proxy opens the whole context there (`openContext`), never falling back to the service's own address.
    return await withHelperContext({ handle, label: 'Correios', timeoutMs: maxTimeout, installPolicy, openContext,
      onExpire: () => { timedOut = expired = true; }, onFailure: failed,
      onStop: () => {
        accepting = false;
        expired = true;
        if (page && onResponse) page.off('response', onResponse);
      } }, async run => {
      page = run.page;
      let finish;
      const terminal = new Promise(resolve => { finish = resolve; });
      // The widget only shows itself when Cloudflare wants an interaction, as it does in the service's
      // Firefox: the token follows a click on its checkbox, which may need a few tries while it renders.
      // Its frame is attached a few seconds before it has a size; until then nothing is clicked, and the
      // next poll tries again instead of waiting as after a click.
      const nudge = async () => {
        const frame = page.frames().find(frame => frame.url().startsWith('https://challenges.cloudflare.com/'));
        if (!frame) return;
        const checkbox = frame.locator('[role="checkbox"], input[type="checkbox"], .ctp-checkbox-label').first();
        if (await checkbox.isVisible().catch(() => false)) {
          lastClick = Date.now();
          clicks++;
          await checkbox.click({ timeout: Math.min(2000, remaining()) }).catch(() => {});
        } else {
          const element = await frame.frameElement().catch(() => null);
          const box = await element?.boundingBox().catch(() => null);
          if (box && box.width > 20 && box.height > 20) {
            lastClick = Date.now();
            clicks++;
            await page.mouse.click(box.x + Math.min(24, box.width * 0.12), box.y + box.height / 2);
          }
        }
      };
      onResponse = response => {
        if (!accepting || response.url() !== API) return;
        const request = response.request();
        if (request.method() !== 'POST') return;
        const form = new URLSearchParams(request.postData() ?? '');
        if (form.getAll('objeto').length !== 1 || form.get('objeto') !== number) return;
        if (++responseCount > 10) {
          entries.at(-1).error = 'Correios tracking response limit exceeded'; accepting = false; finish(); return;
        }
        const headers = response.headers();
        mark('replyMs');
        const entry = { url: API, status: response.status(), body: null, trackingNumberSubmitted: number,
          headers: Object.fromEntries(['content-type', 'retry-after'].filter(key => headers[key])
            .map(key => [key, headers[key].slice(0, 100)])), truncated: false, base64Encoded: false, error: null };
        entries.push(entry);
        // A refused check keeps its status, never the verification token.
        if (entry.status !== 200) { finish(); return; }
        const length = Number(headers['content-length'] ?? 0);
        if (!Number.isSafeInteger(length) || length < 0 || length > MAX_BODY || totalBytes >= 3 * MAX_BODY) {
          entry.truncated = true; finish(); return;
        }
        pendingBodies++;
        void response.body().then(bytes => {
          if (!accepting) return;
          totalBytes += bytes.length;
          if (bytes.length > MAX_BODY || totalBytes > 3 * MAX_BODY) entry.truncated = true;
          else entry.body = trackingData(bytes);
          finish();
        }).catch(() => { if (accepting) { entry.error = 'Correios tracking response could not be read'; finish(); } })
          .finally(() => { pendingBodies--; });
      };
      await kept.install(page);
      page.on('response', onResponse);
      const navigation = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: remaining() });
      statusCode = navigation?.status() ?? 0;
      const loaded = Date.now();
      mark('loadMs');
      const field = page.locator('#objeto');
      while (accepting && !expired && statusCode === 200) {
        widget ||= await page.locator('#form-rastreamento .cf-turnstile').count().catch(() => 0) > 0;
        const token = widget ? await page.locator('#form-rastreamento [name="cf-turnstile-response"]').inputValue().catch(() => '') : '';
        if (token) {
          tokenReceived = true;
          mark('tokenMs');
          if (await field.inputValue().catch(() => '') !== number) await field.fill(number, { timeout: Math.min(5000, remaining()) });
          // The page searches on Enter as on its button. A key needs no cursor, which the service's
          // browser moves at human speed.
          await field.press('Enter', { timeout: Math.min(5000, remaining()) });
          searched = true;
          break;
        }
        // The page writes a line under the widget when Turnstile fails, and clears it with a token.
        if (widget && !refusedAt && await page.locator('#form-rastreamento .campo:has(#captcha) .mensagem:not(:empty)').count().catch(() => 0) > 0) {
          refusedAt = Date.now();
        }
        // A lookup given up on early leaves its caller the time to ask someone else.
        if (refusedAt && Date.now() - refusedAt > AFTER_REFUSAL_MS) break;
        if (widget && Date.now() - loaded > 1000 && Date.now() - lastClick > 3000) await nudge();
        await page.waitForTimeout(Math.min(250, remaining()));
      }
      if (!searched) return result();
      await terminal;
      // Keep the bounded sequence if the page repeats a refused or unreadable request at
      // once. It does not repeat one that returned its JSON.
      const last = entries.at(-1);
      if (last?.status !== 200 || last.truncated || last.error || !last.body || last.body === 'null') {
        await page.waitForTimeout(Math.min(300, remaining()));
      }
      return result();
    });
  } finally {
    const last = entries.at(-1);
    try {
      onVerification({ nativeOutcome: tokenReceived ? 'token_received' : refusedAt ? 'refused' : widget ? 'waiting' : 'not_started',
        searched, responses: entries.length, pending: pendingBodies,
        pageStatus: Number.isInteger(statusCode) && statusCode >= 100 && statusCode <= 599 ? statusCode : 0,
        apiStatus: Number.isInteger(last?.status) && last.status >= 100 && last.status <= 599 ? last.status : 0,
        outcome: !last ? timedOut ? 'timeout' : 'not_submitted'
          : [400, 401, 403].includes(last.status) ? 'challenge' : last.status === 429 ? 'rate_limited'
            : last.error || last.truncated || last.status === 200 && (!last.body || last.body === 'null') ? 'incomplete' : 'http_response',
        clicks, proxied: Boolean(openContext), ...marks, durationMs: Date.now() - start });
    } catch { /* Diagnostics must not change the tracking result or cleanup. */ }
  }
}

// Static files a helper serves again from memory in a later lookup's fresh context, as a browser
// that had made the lookup before would have them in its cache. Each is kept for as long as its own
// cache headers allow and a day at most, or less where the helper says so, and answers only requests that
// send the headers it varies by as the first did. Replies, other methods and anything the server marks
// private, uncacheable or varying by cookie stay on the network.
const DAY_MS = 24 * 3600_000;
const HEADERS = ['content-type', 'access-control-allow-origin'];
// Request headers a file may vary by and still be reused by any request, and the ones that make it personal.
const SHARED = new Set(['accept-encoding', 'origin']);
const PERSONAL = new Set(['*', 'cookie', 'authorization']);

/** How long a reply's headers let a cache reuse it, in milliseconds; zero when they do not. */
function lifetime(headers, now) {
  const control = headers['cache-control'] ?? '';
  if (/no-store|no-cache|private/i.test(control)) return 0;
  // A file can carry more than one lifetime; the shortest holds.
  const ages = [...control.matchAll(/(?:^|[\s,])max-age=(\d{1,9})(?=$|[\s,])/gi)].map(found => Number(found[1]));
  if (ages.length) return Math.min(Math.min(...ages) * 1000, DAY_MS);
  const served = Date.parse(headers.date ?? '') || now;
  if ('expires' in headers) {
    const until = Date.parse(headers.expires);
    return until > served ? Math.min(until - served, DAY_MS) : 0;
  }
  // Without a stated lifetime a browser reuses a file for a tenth of the time since it last changed.
  const changed = Date.parse(headers['last-modified'] ?? '');
  return changed < served ? Math.min((served - changed) / 10, DAY_MS) : 0;
}

const reportDrop = fields => console.warn(JSON.stringify({ level: 'warn', event: 'kept-files.dropped', ...fields }));

/** A bounded store for the files whose address matches `match`, with the route that serves them. */
export function keptFiles({ match, maxBytes = 2_000_000, maxFiles = 16, maxTotal = maxBytes * maxFiles, longest = DAY_MS, report = reportDrop }) {
  const kept = new Map();
  const total = () => [...kept.values()].reduce((sum, file) => sum + file.body.length, 0);
  // A store too small for its page is said once per bound: the page then waits for those files again in every lookup.
  const said = new Set();
  const dropped = (reason, url, fields) => {
    if (said.has(reason)) return;
    said.add(reason);
    report({ host: new URL(url).host, reason, ...fields });
  };
  /** The kept copy of a file, while it may still be used. */
  const get = (url, now = Date.now()) => {
    const file = kept.get(url);
    if (file && file.until <= now) kept.delete(url);
    return kept.get(url) ?? null;
  };
  /** Whether a request may be answered with a kept file: it sends what the file varies by as the one that read it did. */
  const serves = async (request, file) => {
    if (!file.varies.length) return true;
    try {
      const sent = await request.allHeaders();
      return file.varies.every(([name, value]) => sent[name] === value);
    } catch { return false; }
  };
  /** Keeps a file the browser read whole, when its reply says for how long it may be reused. */
  const keep = async (response, now = Date.now()) => {
    const url = response.url();
    const request = response.request();
    if (!match.test(url) || request.method() !== 'GET' || response.status() !== 200) return;
    const before = get(url, now);
    if (before && await serves(request, before)) return;
    const headers = response.headers();
    const ms = Math.min(lifetime(headers, now), longest);
    if (ms <= 0) return;
    const names = (headers.vary ?? '').split(',').map(name => name.trim().toLowerCase())
      .filter(name => name && !SHARED.has(name));
    if (names.some(name => PERSONAL.has(name))) return;
    let sent = {};
    if (names.length) try { sent = await request.allHeaders(); } catch { return; }
    const varies = names.map(name => [name, sent[name]]);
    let body;
    try { body = await response.body(); } catch { return; }
    if (body.length > maxBytes) dropped('size', url, { bytes: body.length, maxBytes });
    if (!body.length || body.length > maxBytes) return;
    kept.set(url, { until: now + ms, body, varies,
      headers: Object.fromEntries(HEADERS.filter(name => headers[name]).map(name => [name, headers[name]])) });
    // Files past their lifetime make room first, and without a word.
    const full = () => kept.size > maxFiles ? 'count' : total() > maxTotal ? 'total' : null;
    if (full()) for (const [address, file] of kept) if (file.until <= now) kept.delete(address);
    for (let reason; (reason = full());) {
      kept.delete(kept.keys().next().value);
      dropped(reason, url, reason === 'count' ? { maxFiles } : { maxTotal });
    }
  };
  /** Serves kept files to the page and keeps the ones it reads. */
  const install = async page => {
    await page.route(match, async route => {
      const request = route.request();
      const file = request.method() === 'GET' ? get(request.url()) : null;
      return file && await serves(request, file)
        ? route.fulfill({ status: 200, headers: file.headers, body: file.body }) : route.fallback();
    });
    page.on('response', response => { void keep(response); });
  };
  return { get, keep, install };
}

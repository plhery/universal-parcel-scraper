import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import { exitOutcome, exitRoutes, parseExitRoutes, routeExits, throughExit } from './exit-routes.mjs';

const ONE = 'http://one.example.test:8001', TWO = 'http://reader:s3cret@two.example.test:8002';
const config = JSON.stringify({ exits: { one: ONE, two: TWO }, hosts: { 'tracking.example.com': ['one', 'two'], 'www.example.org': ['two'] } });
const answered = { status: 'success', tier: 3, durationMs: 900, capturedResponses: [{ status: 200 }] };
const silent = { status: 'success', tier: 3, durationMs: 900, html: '<p>', capturedResponses: [] };
const refused = { status: 'blocked', tier: 3, durationMs: 900, statusCode: 403 };
const setup = () => {
  const clock = { now: 1_000 }, lines = [];
  return { clock, lines, routes: exitRoutes(config, { now: () => clock.now, report: line => lines.push(line), files: {} }) };
};

test('nothing is routed without a setting, and a mistake in it is named without a proxy\'s address', () => {
  assert.equal(parseExitRoutes(undefined).size, 0);
  assert.equal(parseExitRoutes(' ').size, 0);
  const cases = [['{', /not valid JSON/], ['[]', /needs "exits" and "hosts"/],
    [JSON.stringify({ exits: { one: 'one.example.test:s3cret' }, hosts: {} }), /exit "one" is not a proxy/],
    [JSON.stringify({ exits: { one: '//s3cret' }, hosts: {} }), /exit "one" is not a URL/],
    [JSON.stringify({ exits: { one: TWO }, hosts: { 'https://example.com/': ['one'] } }), /a host is a lower-case name/],
    [JSON.stringify({ exits: { one: TWO }, hosts: { 'example.com': [] } }), /needs a list of exits/],
    [JSON.stringify({ exits: { one: TWO }, hosts: { 'example.com': ['one', 'one'] } }), /needs a list of exits/],
    [JSON.stringify({ exits: { one: TWO }, hosts: { 'example.com': ['three'] } }), /names an unknown exit/]];
  for (const [value, message] of cases) {
    assert.throws(() => parseExitRoutes(value), error => message.test(error.message) && !error.message.includes('s3cret'));
  }
});

test('only a routed host\'s own requests take its exits', () => {
  const { routes } = setup();
  assert.equal(routes.forRequest({}, 'tracking.example.com').next(), ONE);
  assert.equal(routes.forRequest({}, 'www.example.org').next(), TWO);
  assert.equal(routes.forRequest({}, 'example.com'), undefined);
  assert.equal(routes.forRequest({ proxy: 'http://other.example.test:1' }, 'tracking.example.com'), undefined);
  assert.equal(routes.forRequest({ sessionId: 'kept' }, 'tracking.example.com'), undefined);
  assert.equal(routes.owned(ONE), ONE);
  assert.equal(routes.owned('http://other.example.test:1'), undefined);
  assert.equal(routes.owned(undefined), undefined);
});

test('a read\'s outcome says whether the address was turned away', () => {
  assert.equal(exitOutcome(answered, true), 'answered');
  assert.equal(exitOutcome(silent, true), 'unanswered');
  assert.equal(exitOutcome(silent, false), 'answered');
  assert.equal(exitOutcome(refused, true), 'refused');
  assert.equal(exitOutcome({ status: 'timeout', reason: 'challenge-persisted (Cloudflare access wall remained)' }, true), 'refused');
  assert.equal(exitOutcome({ status: 'timeout', reason: 'page timed out' }, true), 'unanswered');
  assert.equal(exitOutcome({ status: 'success', capturedResponses: [{ status: 429 }] }, true), 'refused');
  assert.equal(exitOutcome({ status: 'success', capturedResponses: [{ status: 403 }, { status: 200 }] }, true), 'answered');
  assert.equal(exitOutcome({ status: 'success', statusCode: 403, html: '<p>' }, true), 'refused');
  assert.equal(exitOutcome({ status: 'success', statusCode: 503, html: '<p>' }, false), 'refused');
  assert.equal(exitOutcome({ status: 'success', statusCode: 503, capturedResponses: [{ status: 503 }] }, true), 'answered');
  assert.equal(exitOutcome({ status: 'success', capturedResponses: [{ status: 404 }] }, true), 'answered');
  for (const reason of ['proxy-connection-failed', 'NS_ERROR_PROXY_CONNECTION_REFUSED', 'Example browser retrieval failed: proxy connection failed']) {
    assert.equal(exitOutcome({ status: 'error', reason }, true), 'unreachable');
  }
  // A helper that names no cause: with nothing read so early, the exit never opened the page.
  const early = (fields) => exitOutcome({ status: 'error', reason: 'Example browser retrieval failed', durationMs: 1200, ...fields }, true);
  assert.equal(early({}), 'unreachable');
  assert.equal(early({ durationMs: 9000 }), 'unanswered');
  assert.equal(early({ statusCode: 200 }), 'unanswered');
  assert.equal(early({ reason: 'Example browser retrieval failed: Target page, context or browser has been closed' }), 'unanswered');
});

test('an exit a site refuses rests for that site alone, and the next one takes over', () => {
  const { clock, lines, routes } = setup();
  const site = routes.forRequest({}, 'tracking.example.com');
  assert.equal(site.retries(refused, true, 60_000), true);
  assert.equal(site.retries(refused, true, 5_000), false);
  assert.equal(site.retries(silent, true, 60_000), false);
  site.note(ONE, refused, true);
  assert.equal(site.next(), TWO);
  assert.equal(site.resolve(createHash('sha256').update(ONE).digest('hex')), undefined);
  assert.equal(site.resolve(createHash('sha256').update(TWO).digest('hex')), TWO);
  clock.now += 60_000;
  site.note(TWO, refused, true);
  // Both rest: the one whose rest ends first is asked rather than none.
  assert.equal(site.hasAvailable(), false);
  assert.equal(site.next(), ONE);
  assert.equal(routes.forRequest({}, 'www.example.org').next(), TWO);
  assert.equal(routes.forRequest({}, 'www.example.org').hasAvailable(), true);
  clock.now += 10 * 60_000;
  assert.equal(site.hasAvailable(), true);
  assert.deepEqual(lines[0], { host: 'tracking.example.com', exit: 'one', tier: 3, outcome: 'refused', durationMs: 900, status: 403 });
  assert.doesNotMatch(JSON.stringify(lines), /example\.test|s3cret/);
});

test('an exit rests after three reads in a row without an answer', () => {
  const { clock, routes } = setup();
  const site = routes.forRequest({}, 'tracking.example.com');
  for (const result of [silent, silent, answered, silent, silent]) site.note(ONE, result, true);
  assert.equal(site.next(), ONE);
  site.note(ONE, silent, true);
  assert.equal(site.next(), TWO);
  clock.now += 30 * 60_000;
  assert.equal(site.next(), ONE);
});

test('an exit that keeps failing rests twice as long each time, until it answers', () => {
  const { clock, routes } = setup();
  const site = routes.forRequest({}, 'tracking.example.com');
  const rests = () => { let minutes = 0; for (const from = clock.now; site.next() === TWO; minutes++) clock.now = from + (minutes + 1) * 60_000; return minutes; };
  site.note(ONE, refused, true);
  // Reads that ran beside the refused one say nothing new.
  site.note(ONE, refused, true); site.markBad(ONE);
  assert.equal(rests(), 10);
  site.note(ONE, refused, true);
  assert.equal(rests(), 20);
  for (let spell = 0; spell < 6; spell++) { site.note(ONE, refused, true); assert.ok(rests() <= 360); }
  site.note(ONE, refused, true);
  assert.equal(rests(), 360);
  site.note(ONE, answered, true);
  site.note(ONE, refused, true); clock.now += 1000; site.note(ONE, answered, true);
  assert.equal(site.next(), ONE);
});

test('a helper\'s own context opens through the exit, with the options it asks for', async () => {
  const opened = [];
  class Browser {
    #open = true;
    isConnected() { return this.#open; }
    async newContext(options) { opened.push([this.#open, options]); return 'context'; }
  }
  const handle = { browser: new Browser(), noted: 0, noteTemporaryContext() { this.noted++; } };
  assert.equal(throughExit(handle, undefined), handle);
  const routed = throughExit(handle, TWO);
  assert.equal(await routed.browser.newContext({ locale: 'pt-BR' }), 'context');
  await throughExit(handle, ONE).browser.newContext();
  assert.deepEqual(opened, [[true, { locale: 'pt-BR', proxy: { server: 'http://two.example.test:8002', username: 'reader', password: 's3cret' } }],
    [true, { proxy: { server: 'http://one.example.test:8001' } }]]);
  assert.equal(routed.browser.isConnected(), true);
  routed.noteTemporaryContext();
  assert.equal(handle.noted, 1);
});

// TRAWL's orchestrator, reduced to the lines the routes change, as upstream writes them.
const upstream = `async function scrapeWithinBudget(req: any, deps: any, runners: any, budget: any) {
  const totalStart = Date.now()
  const domain = extractDomain(req.url)
  const explicitProxy = req.proxy
  const callerProxy = deps.proxyFromPool ? undefined : explicitProxy
  const proxyId = explicitProxy ? "caller" : undefined
  const crossed2 = undefined, crossedTiming = undefined
  const attempts: any[] = []
  const emit = (r: any) => attempts.push(r)
  const readSessionForRequest = async () => {
    const entry = await deps.loadSession(domain)
    if (!entry) return { missed: true }
    if (explicitProxy && entry.proxyId !== proxyId) return { missed: false }
    return { missed: false, session: entry, proxy: entry.proxyId && deps.proxyPool?.resolve(entry.proxyId) }
  }
  const { session, proxy: sessionProxy } = await readSessionForRequest() as any
  const replayProxy = session?.proxyId ? sessionProxy : undefined
  const httpSession =
    (session?.proxyId ? replayProxy !== undefined : !explicitProxy && !deps.proxyPool) &&
    session
  if (httpSession) {
    const t1 = await runners.tier1(replayProxy)
    emit(t1)
    if (t1.status === "success") return attempts
  }
  if (session) {
      const t2 = await runners.tier2(sessionProxy)
      emit(crossed2 ? crossedTiming(t2, crossed2) : t2)
      if (t2.status === "success") return attempts
  }
  let proxy3 = req.proxy ?? deps.proxyPool?.next(domain) ?? undefined
      let t3: any
      for (let attempt = 0; ; attempt++) {
        t3 = await runners.tier3(proxy3)
        const pool = deps.proxyPool
        if (t3.status !== "blocked" || callerProxy || !proxy3 || !pool || attempt + 1 >= 2) break
        pool.markBad(proxy3)
        const next = pool.next(domain)
        if (!next || next === proxy3) break
        proxy3 = next
      }
  emit(t3)
  return attempts
}`;

const scrape = async (siteExits, { request = {}, session, tier1, tier2, tier3 }) => {
  const source = routeExits(upstream).replace(/^import .*\n/, '');
  const run = new Function('siteExits', 'extractDomain', `${stripTypeScriptTypes(source)}\nreturn scrapeWithinBudget`)(siteExits, url => new URL(url).hostname);
  const asked = [];
  const runner = replies => async proxy => { asked.push(proxy); return replies.shift(); };
  await run({ url: 'https://tracking.example.com/', captureResponses: ['x'], ...request }, { loadSession: async () => session },
    { tier1: runner(tier1 ?? []), tier2: runner(tier2 ?? []), tier3: runner(tier3 ?? []) }, { remaining: () => 60_000 });
  return asked;
};

test('the orchestrator reads a routed site through its exits, and moves on within a read when one is refused', async () => {
  const { lines, routes } = setup();
  assert.deepEqual(await scrape(routes, { tier3: [refused, answered] }), [ONE, TWO]);
  assert.deepEqual(lines.map(line => [line.exit, line.outcome]), [['one', 'refused'], ['two', 'answered']]);
  assert.deepEqual(await scrape(routes, { tier3: [answered] }), [TWO]);
  assert.deepEqual(await scrape(routes, { request: { url: 'https://other.example.com/' }, tier3: [refused] }), [undefined]);
  assert.deepEqual(await scrape(routes, { request: { proxy: 'http://own.example.test:1' }, tier3: [refused] }), ['http://own.example.test:1']);
});

test('a routed site\'s session is used again only through the exit it was made with', async () => {
  const { routes } = setup();
  assert.deepEqual(await scrape(routes, { session: { cookies: [] }, tier3: [answered] }), [ONE]);
  assert.deepEqual(await scrape(routes, { session: { proxyId: createHash('sha256').update(TWO).digest('hex') }, tier2: [answered] }), [TWO]);
  assert.throws(() => routeExits(upstream.replace('const domain', 'const site')), /review the exit routes/);
});

test('a stored session is tried over plain HTTP first, except on a routed site', async () => {
  const { lines, routes } = setup();
  const refusal = { status: 'blocked', tier: 1 };
  assert.deepEqual(await scrape(routes, { session: { proxyId: createHash('sha256').update(TWO).digest('hex') }, tier1: [refusal], tier2: [answered] }), [TWO]);
  assert.deepEqual(lines.map(line => [line.exit, line.outcome]), [['two', 'answered']]);
  const request = { url: 'https://other.example.com/' };
  assert.deepEqual(await scrape(routes, { request, session: { cookies: [] }, tier1: [refusal], tier2: [answered] }), [undefined, undefined]);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAERSK_CAPTURE_BYTES, MAERSK_LOOKUP, MAERSK_PAGE, boundMaerskLookup, maerskBrowserNumber, maerskLookupUrl, maerskPageUrl,
  projectMaerskReply, runMaerskBrowser } from './maersk-browser.mjs';

// Synthetic: a bill of lading in the page's nine characters.
const number = '000000001', url = maerskPageUrl(number), capture = { captureResponses: [maerskLookupUrl(number)] }, frame = {};
const payload = { is_container_search: false, tpdoc_num: number, is_cancelled_shipment: false, origin: { city: 'PRIVATE' },
  destination: { terminal: 'PRIVATE', city: 'PRIVATE', country: 'PRIVATE', country_code: 'US' },
  containers: [{ container_num: 'ZZZU0000023', shipment_num: number, container_size: 'PRIVATE',
    destination: { terminal: 'PRIVATE', city: 'PRIVATE', country: 'PRIVATE', country_code: 'US' }, locations: [
    { terminal: 'APM Terminals', city: 'Rotterdam', country: 'Netherlands', country_code: 'NL', site_type: 'PRIVATE', events: [
      { activity: 'LOAD', event_time: '2026-01-08T22:15:00.000', event_time_type: 'ACTUAL', stempty: false, actfor: 'EXP',
        transport_mode: 'MVS', vessel_name: 'PRIVATE', voyage_num: 'PRIVATE' }] }] }] };
const lookup = (extra = {}) => ({ method: () => 'GET', url: () => maerskLookupUrl(number), frame: () => frame, ...extra });

function fixture({ body = JSON.stringify(payload), status = 200, pageStatus = 200, landed = url, respond = true, timeout = 1000, delay = 1,
  others = [], together = false, length } = {}) {
  const handlers = {}, state = { closed: 0, read: 0, policy: 0, fallback: 0, aborted: 0, replacement: 0, route: null };
  // The runner returns once a reply has arrived, so replies on timers of their own race it. `together` sends every
  // let-through lookup's reply in one timer callback.
  const queued = [], answer = () => {
    if (!together) { setTimeout(() => handlers.response?.(reply), delay); return; }
    if (queued.push(reply) === 1) setTimeout(() => { for (const r of queued.splice(0)) handlers.response?.(r); }, delay);
  };
  const reply = { request: () => lookup(), url: () => maerskLookupUrl(number), status: () => status,
    headers: () => ({ 'content-type': 'application/json', 'content-encoding': 'gzip', 'set-cookie': 'PRIVATE', 'retry-after': '60',
      'content-length': String(length ?? Buffer.byteLength(body)) }),
    body: async () => { state.read++; return Buffer.from(body); } };
  const route = async request => state.route({ request: () => request,
    fallback: async () => { state.fallback++; answer(); },
    abort: async () => { state.aborted++; } });
  const page = { mainFrame: () => frame, on: (e, f) => { handlers[e] = f; }, off: e => { delete handlers[e]; }, url: () => landed,
    route: async (re, f) => { assert.ok(re.test(maerskLookupUrl(number))); assert.equal(re.test(url), false); state.route = f; },
    goto: async target => { assert.equal(target, url); if (respond && pageStatus === 200) { for (const r of others) await route(r); await route(lookup()); }
      return { status: () => pageStatus }; },
    bringToFront: async () => {}, waitForTimeout: ms => new Promise(r => setTimeout(r, Math.min(5, ms))),
  };
  const context = { newPage: async () => page, close: async () => { state.closed++; } };
  const handle = { browser: { newContext: async () => context }, requestBrowserReplacement: () => { state.replacement++; } };
  return { options: { url, capture, handle, tier: 3, maxTimeout: timeout, installPolicy: async () => { state.policy++; } }, state, handlers, context };
}

test('scopes recovery to the tracking page for a whole number and its exact lookup', () => {
  assert.equal(maerskBrowserNumber(url, capture), number);
  for (const n of ['ZZZU0000023', 'ABC123456', '2600000AB']) assert.equal(maerskBrowserNumber(maerskPageUrl(n), { captureResponses: [maerskLookupUrl(n)] }), n);
  for (const u of [url.replace('https:', 'http:'), url + '/x', url + '?x=1', url.replace('www.', ''), url.replace('/tracking/', '/tracking/x/'),
    maerskPageUrl('ABCDEFGHI'), maerskPageUrl('00000001'), maerskPageUrl('MAEU000000001'), maerskPageUrl('zzzu0000023'), maerskPageUrl('')])
    assert.equal(maerskBrowserNumber(u, capture), null);
  for (const c of [{}, { captureResponses: [MAERSK_LOOKUP] }, { captureResponses: [maerskLookupUrl(number), maerskLookupUrl(number)] },
    { captureResponses: [maerskLookupUrl('000000002')] }, { captureResponses: [`${MAERSK_LOOKUP}${number}`] }]) assert.equal(maerskBrowserNumber(url, c), null);
  assert.equal(boundMaerskLookup(lookup(), number, { mainFrame: () => frame }), true);
  for (const r of [lookup({ method: () => 'POST' }), lookup({ url: () => maerskLookupUrl(number) + '&x=1' }), lookup({ url: () => maerskLookupUrl('000000002') }),
    lookup({ frame: () => ({}) })]) assert.equal(boundMaerskLookup(r, number, { mainFrame: () => frame }), false);
  assert.equal(MAERSK_PAGE, 'https://www.maersk.com/tracking/');
});

test('projects the shipment, the country it is bound for, its containers and their moves only, keeping malformed fields visible', () => {
  const x = JSON.parse(projectMaerskReply(payload));
  assert.deepEqual(x, { is_container_search: false, tpdoc_num: number, is_cancelled_shipment: false, destination: { country_code: 'US' }, containers: [{ container_num: 'ZZZU0000023',
    shipment_num: number, destination: { country_code: 'US' }, locations: [{ terminal: 'APM Terminals', city: 'Rotterdam', country: 'Netherlands', country_code: 'NL', events: [
      { activity: 'LOAD', event_time: '2026-01-08T22:15:00.000', event_time_type: 'ACTUAL', stempty: false, actfor: 'EXP', transport_mode: 'MVS' }] }] }] });
  assert.equal(JSON.stringify(x).includes('PRIVATE'), false);
  const missing = { status: 404, message: `No tracking data found for: ${number}`, requestUri: `/synergy/tracking/${number}`, timestamp: 'PRIVATE' };
  assert.deepEqual(JSON.parse(projectMaerskReply(missing)), { status: 404, message: missing.message, requestUri: missing.requestUri });
  for (const p of [null, [], 'x']) assert.equal(projectMaerskReply(p), 'null');
  assert.equal(JSON.parse(projectMaerskReply({ containers: {} })).containers, 'unreadable');
  assert.deepEqual(JSON.parse(projectMaerskReply({ destination: 'PRIVATE', containers: [{ destination: null }] })), { containers: [{}] });
  assert.equal(JSON.parse(projectMaerskReply({ containers: [{ locations: 7 }] })).containers[0].locations, 'unreadable');
  assert.deepEqual(JSON.parse(projectMaerskReply({ containers: [7, { locations: [7, { events: [7, { event_time: {} }] }] }] })).containers,
    [null, { locations: [null, { events: [null, { event_time: null }] }] }]);
  assert.equal(JSON.parse(projectMaerskReply({ containers: Array.from({ length: 300 }, () => ({})) })).containers.length, 201);
  assert.equal(JSON.parse(projectMaerskReply({ containers: [{ locations: [{ events: Array.from({ length: 900 }, () => ({})) }] }] }))
    .containers[0].locations[0].events.length, 501);
});

test('observes before navigation, lets only the bound lookup out, reads it decoded and closes its context', async () => {
  const f = fixture({ others: [lookup({ url: () => maerskLookupUrl('000000002') }), lookup({ frame: () => ({}) })], length: 10 });
  const r = await runMaerskBrowser(f.options);
  assert.equal(r.reason, 'maersk-reply'); assert.equal(r.statusCode, 200);
  assert.equal(r.capturedResponses.length, 1); assert.equal(r.capturedResponses[0].url, maerskLookupUrl(number));
  assert.equal(r.capturedResponses[0].trackingNumberSubmitted, number);
  assert.equal(JSON.parse(r.capturedResponses[0].body).containers[0].locations[0].events.length, 1);
  assert.equal(JSON.stringify(r).includes('PRIVATE'), false); assert.equal(r.capturedResponses[0].headers['content-encoding'], undefined);
  assert.equal(f.state.aborted, 2); assert.equal(f.state.fallback, 1); assert.equal(f.state.policy, 1);
  assert.equal(f.state.closed, 1); assert.deepEqual(f.handlers, {});
});

test('aborts a third lookup of the same number', async () => {
  const f = fixture({ others: [lookup(), lookup()], delay: 20, together: true }); const r = await runMaerskBrowser(f.options);
  assert.equal(f.state.fallback, 2); assert.equal(f.state.aborted, 1); assert.equal(r.capturedResponses.length, 2);
});

test('keeps a not-found answer and the statuses of refusals without their bodies or cookies', async () => {
  const missing = fixture({ status: 404, body: JSON.stringify({ status: 404, message: `No tracking data found for: ${number}`, requestUri: `/synergy/tracking/${number}`, path: 'PRIVATE' }) });
  const x = (await runMaerskBrowser(missing.options)).capturedResponses[0];
  assert.equal(x.status, 404); assert.equal(JSON.parse(x.body).requestUri, `/synergy/tracking/${number}`); assert.equal(x.body.includes('PRIVATE'), false);
  assert.equal((await runMaerskBrowser(fixture({ status: 404, body: '<html>PRIVATE</html>' }).options)).capturedResponses[0].body, '');
  for (const status of [403, 429, 502]) {
    const f = fixture({ status, body: 'PRIVATE' }); const y = (await runMaerskBrowser(f.options)).capturedResponses[0];
    assert.equal(y.status, status); assert.equal(y.body, ''); assert.equal(y.error, null); assert.equal(y.headers['retry-after'], '60');
    assert.equal(y.headers['set-cookie'], undefined); assert.equal(f.state.read, 0);
  }
});

test('keeps invalid JSON, a block page and an oversized body distinct', async () => {
  for (const [body, error, truncated, length] of [['bad', 'invalid-json', false], ['<title>Access Denied</title>', 'challenge-html', false],
    ['x'.repeat(MAERSK_CAPTURE_BYTES + 1), null, true, 10], ['{}', null, true, MAERSK_CAPTURE_BYTES + 1]]) {
    const f = fixture({ body, length }); const x = (await runMaerskBrowser(f.options)).capturedResponses[0];
    assert.equal(x.error, error); assert.equal(x.truncated, truncated); assert.equal(x.body, null);
  }
});

test('keeps a refused page or one that left the site, without waiting for a lookup', async () => {
  const refused = fixture({ pageStatus: 403, timeout: 5000 }); const r = await runMaerskBrowser(refused.options);
  assert.equal(r.statusCode, 403); assert.equal(r.capturedResponses.length, 0); assert.equal(r.reason, 'maersk-capture_missing');
  assert.ok(r.durationMs < 1000); assert.equal(refused.state.closed, 1);
  const away = fixture({ landed: 'https://example.com/', respond: false, timeout: 5000 }); const s = await runMaerskBrowser(away.options);
  assert.equal(s.reason, 'maersk-runtime'); assert.equal(s.capturedResponses.length, 0);
  const silent = fixture({ respond: false, timeout: 80 }); const t = await runMaerskBrowser(silent.options);
  assert.equal(t.reason, 'maersk-capture_missing'); assert.equal(t.statusCode, 200); assert.equal(silent.state.closed, 1);
});

test('cancels before opening and while waiting, and replaces a late context', async () => {
  const f = fixture(), c = new AbortController(); c.abort();
  await assert.rejects(runMaerskBrowser({ ...f.options, signal: c.signal }), { name: 'AbortError' }); assert.equal(f.state.closed, 0);
  const g = fixture({ respond: false }), d = new AbortController(); const p = runMaerskBrowser({ ...g.options, signal: d.signal });
  setTimeout(() => d.abort(), 10);
  await assert.rejects(p, { name: 'AbortError' }); assert.equal(g.state.closed, 1); assert.deepEqual(g.handlers, {});
  const late = fixture({ timeout: 50 }); late.options.handle.browser.newContext = () => new Promise(r => setTimeout(() => r(late.context), 80));
  await runMaerskBrowser(late.options); await new Promise(r => setTimeout(r, 80));
  assert.equal(late.state.closed, 1); assert.equal(late.state.replacement, 1);
});

test('leaves other pages to the generic tiers', async () => {
  assert.equal(await runMaerskBrowser({ ...fixture().options, url: MAERSK_PAGE }), undefined);
  assert.equal(await runMaerskBrowser({ ...fixture().options, capture: {} }), undefined);
});

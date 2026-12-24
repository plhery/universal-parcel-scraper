import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EASYSHIP_API, easyshipPageUrl, easyshipLookupUrl, easyshipBrowserNumber, boundEasyshipLookup, projectEasyshipReply,
  runEasyshipBrowser } from './easyship-browser.mjs';

const number = 'ESZZ000000001', url = easyshipPageUrl(number), lookupUrl = easyshipLookupUrl(number);
const capture = { captureResponses: [lookupUrl] }, frame = {};
const payload = { easyship_company_id: 'PRIVATE', easyship_shipment_id: number, tracking_number: '00000000000000000001',
  local_tracking_number: null, courier_name: 'USPS', courier_service: 'FirstClassLetter', no_postal_tracking: false,
  courier_tracking_url: 'https://tools.usps.com/go/TrackConfirmAction?tLabels=00000000000000000001', expected_delivery_date: '2025-03-06',
  min_delivery_time: '1', max_delivery_time: '3', origin_country: 'United States', company_name: 'PRIVATE', company_footnote: 'PRIVATE',
  insurance_payment_portal_url: 'PRIVATE', estimated_import_duty: 'PRIVATE', destination_city: 'PRIVATE',
  destination_country: { name: 'United States', extra: 'PRIVATE' },
  last_status_message: { id: 15, name: 'Delivered', subtitle: 'Your package has been delivered.', progress_bar_class: '4-delivered',
    status_color: 'PRIVATE' },
  track_dates: { dispatched: '2025-03-03T09:00:00.000Z', pending: null, out_for_delivery: null, delivered: '2025-03-05T14:00:00.000Z',
    expired: null, extra: 'PRIVATE' },
  checkpoints: [
    { order_number: 2, handler: 'PRIVATE', message: 'Delivered', location: 'EXAMPLE, ZZ', city: 'EXAMPLE', state: 'ZZ',
      country_name: 'United States', country_iso3: 'USA', zip: 'PRIVATE', coordinates: 'PRIVATE', checkpoint_time: '2025-03-05T14:00:00.000Z',
      display_checkpoint_time: 'Mar 5, 2025  2:00 PM', handler_created_at: 'PRIVATE', status_message_id: 15 },
    { order_number: 1, message: 'Origin Processing', location: 'EXAMPLE, ZZ', checkpoint_time: '2025-03-03T09:00:00.000Z',
      status_message_id: 12 },
  ] };
const notFound = { status: 'Shipment is not found' };
const refused = { status: 404, body: JSON.stringify({ status: 'Something went wrong. Please refresh the page and try again' }) };
const lookup = (extra = {}) => ({ method: () => 'GET', url: () => lookupUrl, frame: () => frame, ...extra });

function fixture({ body = JSON.stringify(payload), status = 200, timeout = 1000, respond: answer = true, answers = [{ status, body }],
  pageStatus = 200 } = {}) {
  const handlers = {}, state = { closed: 0, policy: 0, aborted: [], fallback: [], loads: 0 };
  let route;
  const respond = (request, s, headers, text = '') => handlers.response?.({ request: () => request, status: () => s, headers: () => headers,
    body: async () => Buffer.from(text) });
  const send = request => route({ request: () => request, fallback: async () => { state.fallback.push(request.method()); },
    abort: async () => { state.aborted.push(request.url()); } });
  // Each load of the page sends its preflight and its lookup once, with the next answer.
  const load = () => {
    const n = state.loads++, next = answers[n];
    if (answer && next) setTimeout(async () => {
      const other = lookup({ url: () => easyshipLookupUrl('ESZZ000000002') });
      const preview = lookup({ url: () => `${EASYSHIP_API}preview/${number}` });
      const survey = lookup({ method: () => 'PATCH', url: () => 'https://api.easyship.com/api/v1/delivery_time_surveys/1' });
      if (!n) for (const request of [other, preview, survey]) await send(request);
      await send(lookup({ method: () => 'OPTIONS' }));
      const get = lookup();
      await send(get);
      if (!n) respond(other, 200, { 'content-type': 'application/json' }, JSON.stringify({ ...payload, easyship_shipment_id: 'ESZZ000000002' }));
      respond(get, next.status, { 'content-type': 'application/json; charset=utf-8', 'content-encoding': 'br', 'set-cookie': 'PRIVATE' },
        next.body);
    }, 2);
    return { status: () => pageStatus };
  };
  const page = { mainFrame: () => frame, on: (e, f) => { handlers[e] = f; }, off: e => { delete handlers[e]; },
    route: async (re, f) => { assert.ok(re.test(lookupUrl)); assert.ok(re.test('https://api.easyship.com/api/v1/shopify/x'));
      assert.equal(re.test('https://www.recaptcha.net/recaptcha/api.js'), false); route = f; },
    goto: async () => load(), reload: async () => load(), bringToFront: async () => {},
  };
  const context = { newPage: async () => page, close: async () => { state.closed++; } };
  const handle = { browser: { newContext: async () => context }, requestBrowserReplacement: () => {} };
  return { options: { url, capture, handle, tier: 3, maxTimeout: timeout, installPolicy: async () => { state.policy++; } }, state, handlers };
}

test('takes only the tracking page for one whole shipment id with its own lookup capture', () => {
  assert.equal(url, 'https://www.trackmyshipment.co/shipment-tracking/ESZZ000000001');
  assert.equal(lookupUrl, 'https://api.easyship.com/api/v1/track/ESZZ000000001');
  assert.equal(easyshipBrowserNumber(url, capture), number);
  for (const u of [url.replace('https:', 'http:'), `${url}?x=1`, `${url}#x`, `${url}/`, url.replace('www.trackmyshipment.co', 'example.test'),
    url.replace('www.', ''), easyshipPageUrl('ESZZ00001'), easyshipPageUrl('eszz000000001'), easyshipPageUrl('ES0000000001'),
    easyshipPageUrl('ESZZ0000000000000001')]) {
    assert.equal(easyshipBrowserNumber(u, capture), null, u);
  }
  assert.equal(easyshipBrowserNumber(url, { captureResponses: [easyshipLookupUrl('ESZZ000000002')] }), null);
  assert.equal(easyshipBrowserNumber(url, { captureResponses: [`${EASYSHIP_API}preview/${number}`] }), null);
  assert.equal(easyshipBrowserNumber(url, { captureResponses: [lookupUrl, lookupUrl] }), null);
});

test('binds the lookup to the whole shipment id', () => {
  const page = { mainFrame: () => frame };
  assert.equal(boundEasyshipLookup(lookup(), number, page), true);
  for (const r of [lookup({ method: () => 'POST' }), lookup({ method: () => 'OPTIONS' }), lookup({ url: () => `${lookupUrl}0` }),
    lookup({ url: () => `${lookupUrl}?x=1` }), lookup({ url: () => `${EASYSHIP_API}preview/${number}` }),
    lookup({ url: () => lookupUrl.replace('api.easyship.com', 'example.test') }), lookup({ frame: () => ({}) })]) {
    assert.equal(boundEasyshipLookup(r, number, page), false);
  }
});

test('passes on tracking fields only', () => {
  const x = JSON.parse(projectEasyshipReply(payload));
  assert.equal(JSON.stringify(x).includes('PRIVATE'), false);
  assert.deepEqual(x.last_status_message, { id: 15, name: 'Delivered', subtitle: 'Your package has been delivered.', progress_bar_class: '4-delivered' });
  assert.deepEqual(x.destination_country, { name: 'United States' });
  assert.equal(x.tracking_number, '00000000000000000001'); assert.equal(x.courier_name, 'USPS');
  assert.deepEqual(x.checkpoints[0], { order_number: 2, message: 'Delivered', location: 'EXAMPLE, ZZ', city: 'EXAMPLE', state: 'ZZ',
    country_name: 'United States', country_iso3: 'USA', checkpoint_time: '2025-03-05T14:00:00.000Z',
    display_checkpoint_time: 'Mar 5, 2025  2:00 PM', status_message_id: 15 });
  for (const y of [null, [], 'x']) assert.equal(projectEasyshipReply(y), 'null');
  assert.deepEqual(JSON.parse(projectEasyshipReply(notFound)), notFound);
  assert.equal(JSON.parse(projectEasyshipReply({ easyship_shipment_id: number, checkpoints: {} })).checkpoints, null);
});

test('captures the page’s own lookup, lets its preflight through and stops everything else on the API', async () => {
  const f = fixture(); const r = await runEasyshipBrowser(f.options);
  assert.equal(r.reason, 'easyship-reply'); assert.deepEqual(f.state.fallback, ['OPTIONS', 'GET']);
  assert.deepEqual(f.state.aborted, [easyshipLookupUrl('ESZZ000000002'), `${EASYSHIP_API}preview/${number}`,
    'https://api.easyship.com/api/v1/delivery_time_surveys/1']);
  assert.equal(r.capturedResponses.length, 1); assert.equal(r.capturedResponses[0].trackingNumberSubmitted, number);
  assert.equal(r.capturedResponses[0].url, lookupUrl);
  assert.equal(JSON.parse(r.capturedResponses[0].body).checkpoints.length, 2);
  assert.equal(JSON.stringify(r).includes('PRIVATE'), false); assert.equal(f.state.policy, 1);
  assert.equal(f.state.closed, 1); assert.deepEqual(f.handlers, {});
});

test('keeps the API’s answer for an unknown shipment and marks a page that is not JSON', async () => {
  const unknown = await runEasyshipBrowser(fixture({ status: 404, body: JSON.stringify(notFound) }).options);
  assert.equal(unknown.capturedResponses[0].status, 404); assert.deepEqual(JSON.parse(unknown.capturedResponses[0].body), notFound);
  const html = await runEasyshipBrowser(fixture({ body: '<html>PRIVATE</html>' }).options);
  assert.equal(html.capturedResponses[0].error, 'invalid-json'); assert.equal(JSON.stringify(html).includes('PRIVATE'), false);
  const challenge = await runEasyshipBrowser(fixture({ status: 404, body: '<title>Just a moment...</title>PRIVATE' }).options);
  assert.equal(challenge.capturedResponses[0].error, 'challenge-html');
  const blocked = await runEasyshipBrowser(fixture({ status: 403, body: 'PRIVATE' }).options);
  assert.equal(blocked.capturedResponses[0].status, 403); assert.equal(blocked.capturedResponses[0].body, '');
});

test('reloads the page once for a new token when the API refuses the first', async () => {
  const once = fixture({ timeout: 20000, answers: [refused, { status: 200, body: JSON.stringify(payload) }] });
  const r = await runEasyshipBrowser(once.options);
  assert.equal(once.state.loads, 2); assert.equal(r.capturedResponses.length, 2);
  assert.equal(r.capturedResponses[0].error, 'recaptcha-refused'); assert.equal(r.capturedResponses[0].body, '');
  assert.equal(r.capturedResponses[1].status, 200); assert.equal(JSON.parse(r.capturedResponses[1].body).easyship_shipment_id, number);
  const twice = fixture({ timeout: 20000, answers: [refused, refused, refused] });
  const t = await runEasyshipBrowser(twice.options);
  assert.equal(twice.state.loads, 2); assert.deepEqual(t.capturedResponses.map(x => x.error), ['recaptcha-refused', 'recaptcha-refused']);
  const late = fixture({ answers: [refused, refused] });
  assert.equal((await runEasyshipBrowser(late.options)).capturedResponses.length, 1); assert.equal(late.state.loads, 1);
});

test('a lookup read after Cloudflare’s check makes the answer a good one, a refused lookup does not', async () => {
  const read = await runEasyshipBrowser(fixture({ pageStatus: 403 }).options);
  assert.equal(read.statusCode, 200); assert.ok(read.capturedResponses[0].body);
  const refused = await runEasyshipBrowser(fixture({ pageStatus: 403, status: 403, body: '' }).options);
  assert.equal(refused.statusCode, 403); assert.equal(refused.capturedResponses[0].status, 403);
});

test('reports a lookup that never came and closes the context', async () => {
  const f = fixture({ respond: false, timeout: 300 }); const r = await runEasyshipBrowser(f.options);
  assert.equal(r.reason, 'easyship-capture_missing'); assert.equal(r.statusCode, 200); assert.equal(r.capturedResponses.length, 0);
  assert.equal(f.state.closed, 1); assert.deepEqual(f.handlers, {});
});

test('leaves other pages to the generic tiers', async () => {
  assert.equal(await runEasyshipBrowser({ ...fixture().options, url: `${url}?x=1` }), undefined);
});

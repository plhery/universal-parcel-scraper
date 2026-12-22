import { test } from 'node:test';
import assert from 'node:assert/strict';
import { airFranceKlmBrowserNumber, akamaiAccepted, runAirFranceKlmBrowser } from './air-france-klm-cargo-browser.mjs';

const waybill = '07412345675';
const page0 = 'https://www.afklcargo.com/mycargo/shipment/detail/';
const api = 'https://www.afklcargo.com/mycargo/api/tnt-api/shipments/';
const capture = { captureResponses: [api + waybill] };
const body = JSON.stringify([{ shipment: { airWaybillNumber: '074-12345675' } }]);
const mainFrame = {};
const cookies = state => [{ name: '_abck', value: `PRIVATE~${state}~YAAQ~-1` }, { name: 'bm_sz', value: 'PRIVATE' }];
const response = (status = 200, overrides = {}) => ({
  status: () => status, url: () => api + waybill, request: () => ({ method: () => 'GET', frame: () => mainFrame }),
  headers: () => ({ 'content-type': 'application/json', 'set-cookie': 'PRIVATE' }), body: async () => Buffer.from(body), ...overrides,
});

/**
 * A page whose visit Akamai accepts after `rounds` looks at its cookies, until `rejects` requests, and which answers
 * `replies` in turn; null is a reset.
 */
function fixture({ rounds = 2, rejects = Infinity, replies = [response()], visit = { cookies: null } } = {}) {
  const handlers = {};
  const state = { closed: 0, opened: 0, asked: [], added: [], cleared: 0, moved: 0, looks: 0 };
  const page = { on: (name, handler) => { handlers[name] = handler; }, off: name => { delete handlers[name]; }, mainFrame: () => mainFrame,
    goto: async () => { state.opened++; return { status: () => 200 }; },
    mouse: { move: async () => { state.moved++; } }, waitForTimeout: () => new Promise(resolve => { setTimeout(resolve, 1); }),
    evaluate: async (_send, path) => {
      state.asked.push(path);
      const reply = replies.shift();
      if (reply) handlers.response(reply);
      return !!reply;
    },
  };
  const context = { newPage: async () => page, close: async () => { state.closed++; },
    cookies: async () => [...cookies(++state.looks >= rounds && state.asked.length < rejects ? 0 : -1), { name: 'JSESSIONID', value: 'PRIVATE' }],
    addCookies: async list => { state.added.push(list); }, clearCookies: async () => { state.cleared++; } };
  const options = { url: page0 + waybill, capture, tier: 3, maxTimeout: 1000, visit,
    handle: { browser: { newContext: async () => context }, noteTemporaryContext: () => {} }, installPolicy: async () => {} };
  return { handlers, state, page, context, options, visit };
}

test('Air France KLM Cargo runner requires the exact page, a valid waybill of the group and its own endpoint', () => {
  assert.equal(airFranceKlmBrowserNumber(page0 + waybill, capture), waybill);
  for (const number of ['05712345675', '12912345675']) assert.equal(airFranceKlmBrowserNumber(page0 + number, { captureResponses: [api + number] }), number);
  for (const number of ['07412345676', '16012345675', '0741234567', '074-12345675', `${waybill}?x=1`, `${waybill}/`]) {
    assert.equal(airFranceKlmBrowserNumber(page0 + number, { captureResponses: [api + number] }), null, number);
  }
  assert.equal(airFranceKlmBrowserNumber(page0 + waybill, { captureResponses: [`${api}05712345675`] }), null);
  assert.equal(airFranceKlmBrowserNumber(page0 + waybill, { captureResponses: [api + waybill, api + waybill] }), null);
  assert.equal(airFranceKlmBrowserNumber(`https://example.test/${waybill}`, capture), null);
});

test('reads Akamai\'s verdict from its cookie', () => {
  assert.equal(akamaiAccepted(cookies(0)), true);
  assert.equal(akamaiAccepted(cookies(-1)), false);
  assert.equal(akamaiAccepted([{ name: 'bm_sz', value: 'x~0~y' }]), false);
});

test('moves the pointer until the visit is accepted, asks once and keeps the visit\'s cookies', async () => {
  const { handlers, state, options, visit } = fixture({ rounds: 3 });
  const result = await runAirFranceKlmBrowser(options);
  assert.deepEqual(state.asked, [`/mycargo/api/tnt-api/shipments/${waybill}`]);
  assert.equal(state.moved, 12);
  assert.deepEqual(result.capturedResponses, [{ url: api + waybill, status: 200, body, trackingNumberSubmitted: waybill,
    headers: { 'content-type': 'application/json' }, truncated: false, base64Encoded: false, error: null }]);
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  assert.deepEqual(visit.cookies, cookies(0));
  assert.equal(state.closed, 1);
  assert.deepEqual(handlers, {});
});

test('starts from the last visit\'s cookies without moving the pointer', async () => {
  const { state, options, visit } = fixture({ rounds: 1, visit: { cookies: cookies(0) } });
  const result = await runAirFranceKlmBrowser(options);
  assert.equal(result.capturedResponses[0].status, 200);
  assert.deepEqual([state.added.length, state.opened, state.moved, state.asked.length], [1, 1, 0, 1]);
  assert.deepEqual(visit.cookies, cookies(0));
});

test('drops kept cookies whose request is reset, and asks once more as a new visit', async () => {
  const { state, options, visit } = fixture({ rounds: 1, replies: [null, response(412)], visit: { cookies: cookies(0) } });
  const result = await runAirFranceKlmBrowser(options);
  assert.deepEqual([state.cleared, state.opened, state.asked.length], [1, 2, 2]);
  // A waybill without information is told by its status alone.
  assert.deepEqual([result.capturedResponses[0].status, result.capturedResponses[0].body], [412, null]);
  assert.deepEqual(visit.cookies, cookies(0));
});

test('does not keep a visit Akamai no longer accepts after its answer', async () => {
  const { options, visit } = fixture({ rejects: 1 });
  assert.equal((await runAirFranceKlmBrowser(options)).capturedResponses[0].status, 200);
  assert.equal(visit.cookies, null);
});

test('does not ask again after a reset in an accepted visit', async () => {
  const { state, options, visit } = fixture({ replies: [null, response()] });
  const result = await runAirFranceKlmBrowser(options);
  assert.equal(result.status, 'success');
  assert.deepEqual(result.capturedResponses, []);
  assert.equal(state.asked.length, 1);
  assert.equal(visit.cookies, null);
});

test('never asks in a visit Akamai has not accepted', async () => {
  const { state, options } = fixture({ rounds: Infinity });
  const result = await runAirFranceKlmBrowser({ ...options, maxTimeout: 30 });
  assert.equal(result.status, 'error');
  assert.match(result.reason, /budget exhausted/);
  assert.deepEqual(state.asked, []);
  assert.equal(state.closed, 1);
});

test('keeps a refusal by its status, without its cookies, and ends when the page itself is refused', async () => {
  const refused = fixture({ replies: [response(403, { body: async () => { throw new Error('A refusal body must not be read'); } })] });
  const result = await runAirFranceKlmBrowser(refused.options);
  assert.deepEqual([result.capturedResponses[0].status, result.capturedResponses[0].body, refused.visit.cookies], [403, null, null]);
  const { page, state, options } = fixture();
  page.goto = async () => ({ status: () => 403 });
  const denied = await runAirFranceKlmBrowser(options);
  assert.deepEqual([denied.status, denied.statusCode, denied.capturedResponses.length, state.asked.length], ['success', 403, 0, 0]);
});

test('ignores other waybills, frames and methods', async () => {
  const { handlers, page, options } = fixture();
  page.evaluate = async () => {
    handlers.response(response(200, { url: () => `${api}05712345675` }));
    handlers.response(response(200, { request: () => ({ method: () => 'GET', frame: () => ({}) }) }));
    handlers.response(response(200, { request: () => ({ method: () => 'OPTIONS', frame: () => mainFrame }) }));
    handlers.response(response(404));
    return true;
  };
  assert.deepEqual((await runAirFranceKlmBrowser(options)).capturedResponses.map(entry => entry.status), [404]);
});

test('rejects oversized replies before reading and after decompression', async () => {
  for (const declared of [true, false]) {
    const { options } = fixture({ replies: [response(200, { headers: () => ({ 'content-length': declared ? '1000001' : '20' }),
      body: async () => { assert.equal(declared, false); return Buffer.alloc(1_000_001); } })] });
    assert.equal((await runAirFranceKlmBrowser(options)).capturedResponses[0].truncated, true);
  }
});

test('cleans up a hung navigation without a reply', async () => {
  const { page, state, options } = fixture();
  page.goto = () => new Promise(() => {});
  assert.equal((await runAirFranceKlmBrowser({ ...options, maxTimeout: 10 })).status, 'error');
  assert.equal(state.closed, 1);
});

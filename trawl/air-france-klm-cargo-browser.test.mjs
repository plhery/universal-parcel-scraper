import { test } from 'node:test';
import assert from 'node:assert/strict';
import { airFranceKlmBrowserNumber, runAirFranceKlmBrowser } from './air-france-klm-cargo-browser.mjs';

const waybill = '07412345675';
const page0 = 'https://www.afklcargo.com/mycargo/shipment/detail/';
const api = 'https://www.afklcargo.com/mycargo/api/tnt-api/shipments/';
const capture = { captureResponses: [api + waybill] };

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

test('asks the tracker for the one waybill from its search page', async () => {
  const body = JSON.stringify([{ shipment: { airWaybillNumber: '074-12345675' } }]), mainFrame = {}, seen = [];
  let onResponse;
  const page = { on: (_name, handler) => { onResponse = handler; }, off: () => {}, mainFrame: () => mainFrame,
    goto: async url => { seen.push(url); return { status: () => 200 }; },
    evaluate: async (_send, asked) => {
      seen.push(asked);
      onResponse({ status: () => 200, url: () => api + waybill, headers: () => ({ 'content-type': 'application/json' }), body: async () => Buffer.from(body),
        request: () => ({ method: () => 'GET', frame: () => mainFrame, postData: () => null }) });
      return true;
    } };
  const context = { newPage: async () => page, close: async () => {}, cookies: async () => [{ name: '_abck', value: 'x~0~y' }] };
  const result = await runAirFranceKlmBrowser({ url: page0 + waybill, capture, tier: 3, maxTimeout: 1000, visit: { cookies: null },
    handle: { browser: { newContext: async () => context }, noteTemporaryContext: () => {} }, installPolicy: async () => {} });
  assert.deepEqual(seen, ['https://www.afklcargo.com/mycargo/shipment/singlesearch', [api + waybill, { method: 'GET', headers: { Accept: 'application/json' } }]]);
  assert.deepEqual(result.capturedResponses.map(entry => [entry.trackingNumberSubmitted, entry.body]), [[waybill, body]]);
  assert.equal(await runAirFranceKlmBrowser({ url: page0, capture }), undefined);
});

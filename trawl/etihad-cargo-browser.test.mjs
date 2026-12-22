import { test } from 'node:test';
import assert from 'node:assert/strict';
import { etihadBrowserNumber, runEtihadBrowser } from './etihad-cargo-browser.mjs';

const waybill = '60712345675';
const page0 = 'https://www.etihadcargo.com/en/e-services/shipment-tracking?awb=';
const api = 'https://www.etihadcargo.com/ada-services/eycargo-trackntrace/v1/track-and-trace';
const capture = { captureResponses: [api] };

test('Etihad Cargo runner requires the exact page, a valid waybill and its own endpoint', () => {
  assert.equal(etihadBrowserNumber(page0 + waybill, capture), waybill);
  for (const number of ['60712345676', '07412345675', '6071234567', '607-12345675', `${waybill}&x=1`]) {
    assert.equal(etihadBrowserNumber(page0 + number, capture), null, number);
  }
  assert.equal(etihadBrowserNumber(page0 + waybill, { captureResponses: [`${api}/`] }), null);
  assert.equal(etihadBrowserNumber(page0 + waybill, { captureResponses: [api, api] }), null);
  assert.equal(etihadBrowserNumber(`https://example.test/?awb=${waybill}`, capture), null);
});

test('posts the one waybill from the empty search page and keeps the reply that says it is unknown', async () => {
  const body = '{"apiErrors":[{"type":"error","code":"2002","message":"No records found"}]}', mainFrame = {}, seen = [];
  let onResponse;
  const page = { on: (_name, handler) => { onResponse = handler; }, off: () => {}, mainFrame: () => mainFrame,
    goto: async url => { seen.push(url); return { status: () => 200 }; },
    evaluate: async (_send, [endpoint, init]) => {
      seen.push(endpoint, init.method, JSON.parse(init.body));
      onResponse({ status: () => 400, url: () => endpoint, headers: () => ({ 'content-type': 'application/json' }), body: async () => Buffer.from(body),
        request: () => ({ method: () => 'POST', frame: () => mainFrame, postData: () => init.body }) });
      return true;
    } };
  const context = { newPage: async () => page, close: async () => {}, cookies: async () => [{ name: '_abck', value: 'x~0~y' }] };
  const result = await runEtihadBrowser({ url: page0 + waybill, capture, tier: 3, maxTimeout: 1000, visit: { cookies: null },
    handle: { browser: { newContext: async () => context }, noteTemporaryContext: () => {} }, installPolicy: async () => {} });
  assert.deepEqual(seen, ['https://www.etihadcargo.com/en/e-services/track-shipment', api, 'POST',
    { shipmentPrefix: '607', masterDocumentNumber: '12345675', language: 'en' }]);
  assert.deepEqual(result.capturedResponses.map(entry => [entry.status, entry.trackingNumberSubmitted, entry.body]), [[400, waybill, body]]);
  assert.equal(await runEtihadBrowser({ url: page0, capture }), undefined);
});

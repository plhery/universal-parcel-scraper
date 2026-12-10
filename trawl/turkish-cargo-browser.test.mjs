import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boundTurkishCargoSearch, runTurkishCargoBrowser, turkishCargoBrowserNumber } from './turkish-cargo-browser.mjs';

const serial = '38699150';
const api = 'https://www.turkishcargo.com/api/proxy/onlineServices/shipmentTracking';
const url = `https://www.turkishcargo.com/en/cargo-tracking?awbPrefix=235&awbNumber=${serial}`;
const capture = { captureResponses: [api] };
const search = (number = serial, prefix = 235) => JSON.stringify({ trackingFilters: [{ shipmentPrefix: prefix, masterDocumentNumber: number }] });
const body = JSON.stringify({ status: 'SUCCESS', result: { shipmentTrackings: [] } });
const mainFrame = {};
const request = (overrides = {}) => ({ url: () => api, method: () => 'POST', postData: () => search(), frame: () => mainFrame, ...overrides });
const response = (status = 200, overrides = {}) => ({
  status: () => status, request: () => request(),
  headers: () => ({ 'content-type': 'application/json', 'set-cookie': 'PRIVATE' }),
  body: async () => Buffer.from(body), ...overrides,
});

function fixture() {
  const handlers = {};
  const state = { closed: 0, counted: 0, policy: 0, replacements: 0 };
  const page = { on: (name, handler) => { handlers[name] = handler; }, off: name => { delete handlers[name]; },
    mainFrame: () => mainFrame,
    goto: async () => { handlers.response(response()); return { status: () => 200 }; },
  };
  const context = { newPage: async () => page, close: async () => { state.closed++; } };
  const options = { url, capture, tier: 3, maxTimeout: 500,
    handle: { browser: { newContext: async () => context }, noteTemporaryContext: () => { state.counted++; }, requestBrowserReplacement: () => { state.replacements++; } },
    installPolicy: async () => { state.policy++; },
  };
  return { handlers, state, page, context, options };
}

test('Turkish Cargo runner requires the exact page, a valid waybill and the capture endpoint', () => {
  assert.equal(turkishCargoBrowserNumber(url, capture), serial);
  for (const candidate of [url + '#extra', url + '&extra=1', url.replace(serial, '38699151'), url.replace('awbPrefix=235', 'awbPrefix=020'),
    url.replace('www.turkishcargo.com', 'example.test'), url.replace('www.turkishcargo.com', 'user@www.turkishcargo.com'),
    url.replace('/en/', '/tr/'), url.replace(serial, `${serial},${serial}`)]) {
    assert.equal(turkishCargoBrowserNumber(candidate, capture), null);
  }
  assert.equal(turkishCargoBrowserNumber(url, { captureResponses: [api, 'https://example.test'] }), null);
});

test('binds the search to its body naming the whole waybill alone', () => {
  assert.equal(boundTurkishCargoSearch(request(), serial), true);
  assert.equal(boundTurkishCargoSearch(request({ postData: () => search(serial, '235') }), serial), true);
  for (const other of [
    request({ postData: () => search('38699161') }), request({ postData: () => search(serial, 20) }),
    request({ postData: () => JSON.stringify({ trackingFilters: [JSON.parse(search()).trackingFilters[0], JSON.parse(search()).trackingFilters[0]] }) }),
    request({ postData: () => JSON.stringify({ trackingFilters: [{ shipmentPrefix: 235, masterDocumentNumber: serial, houseDocumentNumber: 'X' }] }) }),
    request({ postData: () => 'not json' }), request({ method: () => 'GET' }), request({ url: () => `${api}?x=1` }),
    request({ url: () => 'https://example.test/api/proxy/onlineServices/shipmentTracking' }),
  ]) assert.equal(boundTurkishCargoSearch(other, serial), false);
});

test('captures the bound reply with its whole waybill, without cookies, and closes', async () => {
  const { handlers, state, options } = fixture();
  const result = await runTurkishCargoBrowser(options);
  assert.equal(result.status, 'success');
  assert.equal(result.capturedResponses.length, 1);
  assert.deepEqual({ ...result.capturedResponses[0], headers: undefined }, { url: api, status: 200, body, trackingNumberSubmitted: `235${serial}`,
    headers: undefined, truncated: false, base64Encoded: false, error: null });
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  assert.equal(state.closed, 1);
  assert.equal(state.policy, 1);
  assert.equal(state.counted, 1);
  assert.deepEqual(handlers, {});
});

test('keeps a PerimeterX refusal by its status alone and ends there', async () => {
  const { handlers, page, options } = fixture();
  page.goto = async () => {
    handlers.response(response(403, { body: async () => { throw new Error('A refusal body must not be read'); } }));
    return { status: () => 200 };
  };
  const result = await runTurkishCargoBrowser(options);
  assert.equal(result.capturedResponses.length, 1);
  assert.equal(result.capturedResponses[0].status, 403);
  assert.equal(result.capturedResponses[0].body, null);
});

test('ends at once when the page itself is refused', async () => {
  const { page, options } = fixture();
  page.goto = async () => ({ status: () => 403 });
  const result = await runTurkishCargoBrowser({ ...options, maxTimeout: 5000 });
  assert.equal(result.status, 'success');
  assert.equal(result.statusCode, 403);
  assert.equal(result.capturedResponses.length, 0);
});

test('ignores other waybills, frames and requests', async () => {
  const { handlers, page, options } = fixture();
  page.goto = async () => {
    handlers.response(response(200, { request: () => request({ postData: () => search('38699161') }) }));
    handlers.response(response(200, { request: () => request({ frame: () => ({}) }) }));
    handlers.response(response());
    return { status: () => 200 };
  };
  assert.equal((await runTurkishCargoBrowser(options)).capturedResponses.length, 1);
});

test('rejects oversized replies before reading and after decompression', async () => {
  for (const declared of [true, false]) {
    const { handlers, page, options } = fixture();
    page.goto = async () => {
      handlers.response(response(200, {
        headers: () => ({ 'content-length': declared ? '600001' : '20' }),
        body: async () => { assert.equal(declared, false); return Buffer.alloc(600_001); },
      }));
      return { status: () => 200 };
    };
    assert.equal((await runTurkishCargoBrowser(options)).capturedResponses[0].truncated, true);
  }
});

test('opens the context through the request proxy when given one', async () => {
  const { context, options, state } = fixture();
  let opened = 0;
  const result = await runTurkishCargoBrowser({ ...options, openContext: async () => { opened++; return context; } });
  assert.equal(result.capturedResponses.length, 1);
  assert.equal(opened, 1);
  assert.equal(state.counted, 0);
});

test('cleans up a hung navigation without a reply', async () => {
  const { page, state, options } = fixture();
  page.goto = () => new Promise(() => {});
  assert.equal((await runTurkishCargoBrowser({ ...options, maxTimeout: 10 })).status, 'error');
  assert.equal(state.closed, 1);
});

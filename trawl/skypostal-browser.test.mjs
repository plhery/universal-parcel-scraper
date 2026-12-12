import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';
import { isSkypostalLookup, projectSkypostalReply, runSkypostalBrowser, SKYPOSTAL_API, skypostalBrowserNumber, skypostalPageUrl } from './skypostal-browser.mjs';

const number = 'SKAMZUS0000000001';
const url = skypostalPageUrl(number);
const capture = { captureResponses: [SKYPOSTAL_API] };
const PASSPHRASE = 'c5f033ba89ea2871ae61b2e72b7a4e3693a9080f0ae1b6bbc3c3a6ec3328cdf4'; // gitleaks:allow
function seal(value) {
  const salt = randomBytes(16), iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', pbkdf2Sync(PASSPHRASE, salt, 100_000, 32, 'sha256'), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return JSON.stringify({ payload: [salt, iv, body, cipher.getAuthTag()].map(part => part.toString('base64url')).join('.') });
}
const lookup = (trackingSearch = number, action = 'asyncSingleTracking') =>
  seal({ action, userInfo: { userCode: 'x', userKey: 'x', appKey: 'x' }, trackingSearch, lngCode: 'ENG' });
const scan = { trck_nmr_fol: 1, entry_date_str: '2026-01-02 03:04:05', event_locality: '', iata_code: 'MIA', order_label: number,
  track_cdg: 'DEL', track_description: 'DELIVERED', track_obs: '', pod_image: 'PRIVATE', consignee: { name: 'PRIVATE' } };
const reply = seal({ shipmentSearchSingle: { error: null, data: [scan], consignee: 'PRIVATE' },
  shipmentSearchSingleCargo: [{ awb: 'PRIVATE' }], visitor: 'PRIVATE' });

function fixture({ textbox = number, requests = [[lookup(), 200, reply]] } = {}) {
  const handlers = {}, state = { closed: 0, clicked: 0, policy: 0 };
  const mainFrame = {};
  const response = ([post, status, body]) => ({ url: () => SKYPOSTAL_API, status: () => status, headers: () => ({ 'set-cookie': 'PRIVATE' }),
    request: () => ({ method: () => 'POST', frame: () => mainFrame, postData: () => post }), body: async () => Buffer.from(body) });
  const page = { on: (name, fn) => { handlers[name] = fn; }, off: name => { delete handlers[name]; },
    goto: async () => ({ status: () => 200 }), url: () => url, bringToFront: async () => {}, mainFrame: () => mainFrame,
    locator: () => ({ first: () => ({ inputValue: async () => 'TOKEN' }) }),
    getByRole: role => role === 'textbox' ? { first: () => ({ inputValue: async () => textbox }) } : {
      click: async () => { state.clicked++; for (const request of requests) handlers.response(response(request)); },
    },
    frames: () => [], waitForTimeout: async ms => { await new Promise(resolve => setTimeout(resolve, Math.min(ms, 20))); },
  };
  const options = { url, capture, tier: 3, maxTimeout: 20_000,
    handle: { browser: { newContext: async () => ({ newPage: async () => page, close: async () => { state.closed++; } }) } },
    installPolicy: async () => { state.policy++; } };
  return { options, handlers, state };
}

test('accepts only the whole identifier on the official page and exact API', () => {
  assert.equal(skypostalBrowserNumber(url, capture), number);
  for (const candidate of [url + '&extra=1', url + '#x', url.replace('&lng_code=ENG', ''), url.replace(number, 'ONLYLETTERS'),
    url.replace('tracking.skypostal.com', 'example.test'), url.replace(number, number.toLowerCase()), url.replace('https:', 'http:')]) {
    assert.equal(skypostalBrowserNumber(candidate, capture), null);
  }
  assert.equal(skypostalBrowserNumber(url, { captureResponses: [SKYPOSTAL_API + '?x=1'] }), null);
  assert.equal(skypostalBrowserNumber(url, { captureResponses: [SKYPOSTAL_API, SKYPOSTAL_API] }), null);
});

test('reads only the sealed single lookup of the whole number', async () => {
  assert.equal(await isSkypostalLookup(lookup(), number), true);
  assert.equal(await isSkypostalLookup(lookup('SKAMZUS0000000002'), number), false);
  assert.equal(await isSkypostalLookup(lookup(number, 'shipmentSearchMultipleSkp'), number), false);
  assert.equal(await isSkypostalLookup(JSON.stringify({ payload: 'a.b.c.d' }), number), false);
  assert.equal(await isSkypostalLookup(undefined, number), false);
});

test('keeps the scans the adapter reads and nothing else', () => {
  const projected = JSON.parse(projectSkypostalReply({ shipmentSearchSingle: { error: { message: 'PRIVATE' }, data: [scan, { error: { error_code: '10001', detail: 'PRIVATE' } }] },
    shipmentSearchSingleCargo: [{ awb: 'PRIVATE' }] }));
  assert.equal(JSON.stringify(projected).includes('PRIVATE'), false);
  assert.equal(projected.shipmentSearchSingle.error, 'error');
  assert.deepEqual(projected.shipmentSearchSingle.data[1], { error: { error_code: '10001' } });
  assert.equal(projected.shipmentSearchSingle.data[0].track_cdg, 'DEL');
  assert.deepEqual(projected.shipmentSearchSingleCargo, [{}]);
  assert.equal(projectSkypostalReply({ other: 1 }), 'null');
});

test('searches once the widget holds a token, binds the sealed request and opens the reply', async () => {
  const active = fixture();
  const result = await runSkypostalBrowser(active.options);
  assert.equal(result.reason, 'skypostal-reply');
  assert.equal(result.capturedResponses.length, 1);
  const [row] = result.capturedResponses;
  assert.equal(row.trackingNumberSubmitted, number);
  assert.equal(JSON.parse(row.body).shipmentSearchSingle.data[0].order_label, number);
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  assert.equal(active.state.clicked, 1); assert.equal(active.state.closed, 1); assert.equal(active.state.policy, 1);
  assert.deepEqual(active.handlers, {});
});

test('ignores lookups of another number and keeps a refusal without its page', async () => {
  const active = fixture({ requests: [[lookup('SKAMZUS0000000002'), 200, reply], [lookup(), 403, '<title>Attention Required! PRIVATE']] });
  const result = await runSkypostalBrowser(active.options);
  assert.equal(result.capturedResponses.length, 1);
  assert.equal(result.capturedResponses[0].status, 403);
  assert.equal(result.capturedResponses[0].body, null);
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
});

test('does not search when the page holds another number', async () => {
  const active = fixture({ textbox: 'SKAMZUS0000000002' });
  const result = await runSkypostalBrowser(active.options);
  assert.equal(result.reason, 'skypostal-runtime');
  assert.equal(active.state.clicked, 0);
  assert.equal(result.capturedResponses.length, 0);
});

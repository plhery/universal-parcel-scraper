import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';
import { isSkypostalLookup, isSkypostalSummaryLookup, projectSkypostalReply, projectSkypostalSummary, runSkypostalBrowser, SKYPOSTAL_API,
  skypostalBrowserNumber, skypostalNeedsSummary, skypostalPageUrl } from './skypostal-browser.mjs';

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
const scan = { trck_nmr_fol: 1, entry_date_str: '2026-01-02 03:04:05', event_locality: '', country_iso_code: 'US', iata_code: 'MIA', order_label: number,
  track_cdg: 'DEL', track_description: 'DELIVERED', track_obs: '', pod_image: 'PRIVATE', consignee: { name: 'PRIVATE' } };
const reply = seal({ shipmentSearchSingle: { error: null, data: [scan], consignee: 'PRIVATE' },
  shipmentSearchSingleCargo: [{ awb: 'PRIVATE' }], visitor: 'PRIVATE' });
// Scans that carry only SkyPostal's own label, and the summary that names the number for their waybill.
const hubScan = { ...scan, order_label: 'SP000000000001BR', track_cdg: 'CEN', track_description: 'CUSTOMS ENTRY' };
const unnamed = seal({ shipmentSearchSingle: { error: null, data: [hubScan, { ...hubScan, order_label: '' }] }, shipmentSearchSingleCargo: [] });
const summaryLookup = (trackingSearch = [number]) => lookup(trackingSearch, 'shipmentSearchMultipleSkp');
const summaryRow = { trck_nmr_fol: 1, external_tracking: number, order_label: 'SP000000000001BR', tracking_searched: number,
  dert_name: 'PRIVATE', consignee: { name: 'PRIVATE' } };

function fixture({ textbox = number, requests = [[lookup(), 200, reply]], summaries = [], renewed = true, maxTimeout = 20_000 } = {}) {
  const handlers = {}, state = { closed: 0, clicked: 0, policy: 0, token: 'TOKEN', mode: 'Single', multiple: '' };
  const mainFrame = {};
  const response = ([post, status, body]) => ({ url: () => SKYPOSTAL_API, status: () => status, headers: () => ({ 'set-cookie': 'PRIVATE' }),
    request: () => ({ method: () => 'POST', frame: () => mainFrame, postData: () => post }), body: async () => Buffer.from(body) });
  const page = { on: (name, fn) => { handlers[name] = fn; }, off: name => { delete handlers[name]; },
    goto: async () => ({ status: () => 200 }), url: () => url, bringToFront: async () => {}, mainFrame: () => mainFrame,
    locator: selector => selector === 'textarea#multiple'
      ? { fill: async value => { state.multiple = value; }, inputValue: async () => state.multiple }
      : { first: () => ({ inputValue: async () => state.token }) },
    getByRole: (role, { name } = {}) => role === 'textbox' ? { first: () => ({ inputValue: async () => textbox }) }
      : role === 'radio' ? { check: async () => { state.mode = name; } } : {
        click: async () => {
          state.clicked++;
          if (state.mode === 'Multiple') { for (const request of summaries) handlers.response(response(request)); return; }
          for (const request of requests) handlers.response(response(request));
          // The page resets its widget after a search, which then gives a new token.
          setTimeout(() => { state.token = ''; if (renewed) setTimeout(() => { state.token = 'TOKEN2'; }, 30); }, 5);
        },
      },
    frames: () => [], waitForTimeout: async ms => { await new Promise(resolve => setTimeout(resolve, Math.min(ms, 20))); },
  };
  const options = { url, capture, tier: 3, maxTimeout,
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
  assert.equal(projected.shipmentSearchSingle.data[0].country_iso_code, 'US');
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

test('asks the summary only when the scans leave the number unnamed', async () => {
  const unnamedPayload = { shipmentSearchSingle: { error: null, data: [hubScan, { ...hubScan, order_label: '' }] } };
  assert.equal(skypostalNeedsSummary(unnamedPayload, number), true);
  assert.equal(skypostalNeedsSummary({ shipmentSearchSingle: { error: null, data: [hubScan, scan] } }, number), false);
  assert.equal(skypostalNeedsSummary(unnamedPayload, '1'), false);
  assert.equal(skypostalNeedsSummary({ shipmentSearchSingle: { error: null, data: [hubScan, { ...hubScan, trck_nmr_fol: 2 }] } }, number), false);
  assert.equal(skypostalNeedsSummary({ shipmentSearchSingle: { error: null, data: [{ error: { error_code: '10001' } }] } }, number), false);
  assert.equal(skypostalNeedsSummary({ shipmentSearchSingle: { error: 'x', data: [hubScan] } }, number), false);
  assert.equal(skypostalNeedsSummary({ shipmentSearchSingle: { error: null, data: [] } }, number), false);
  assert.equal(await isSkypostalSummaryLookup(summaryLookup(), number), true);
  assert.equal(await isSkypostalSummaryLookup(summaryLookup([number, 'SKAMZUS0000000002']), number), false);
  assert.equal(await isSkypostalSummaryLookup(summaryLookup(number), number), false);
  assert.equal(await isSkypostalSummaryLookup(lookup(), number), false);
  assert.deepEqual(projectSkypostalSummary([summaryRow, 'x']), [{ trck_nmr_fol: 1, external_tracking: number, order_label: 'SP000000000001BR' }, 'x']);
  assert.equal(projectSkypostalSummary({ rows: [] }), null);
});

test('searches the number alone in the summary once the widget holds a new token, and passes the summary on with the reply', async () => {
  const active = fixture({ requests: [[lookup(), 200, unnamed]], summaries: [[summaryLookup(['SKAMZUS0000000002']), 200, seal([])],
    [summaryLookup(), 200, seal([summaryRow])]] });
  const result = await runSkypostalBrowser(active.options);
  assert.equal(result.reason, 'skypostal-reply');
  assert.equal(result.capturedResponses.length, 1);
  const body = JSON.parse(result.capturedResponses[0].body);
  assert.equal(body.shipmentSearchSingle.data[0].order_label, 'SP000000000001BR');
  assert.deepEqual(body.summary, { status: 200, error: null, data: [{ trck_nmr_fol: 1, external_tracking: number, order_label: 'SP000000000001BR' }] });
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  assert.equal(active.state.clicked, 2); assert.equal(active.state.mode, 'Multiple'); assert.equal(active.state.multiple, number);
  assert.equal(active.state.closed, 1); assert.deepEqual(active.handlers, {});
});

test('keeps a refused summary\'s status without its page, and a widget that gives no new token as unfinished', async () => {
  const refused = await runSkypostalBrowser(fixture({ requests: [[lookup(), 200, unnamed]],
    summaries: [[summaryLookup(), 429, '<title>Attention Required! PRIVATE']] }).options);
  assert.deepEqual(JSON.parse(refused.capturedResponses[0].body).summary, { status: 429, error: null, data: null });
  assert.equal(JSON.stringify(refused).includes('PRIVATE'), false);
  const stalled = fixture({ requests: [[lookup(), 200, unnamed]], renewed: false, maxTimeout: 1500 });
  const unfinished = await runSkypostalBrowser(stalled.options);
  assert.equal(unfinished.reason, 'skypostal-reply');
  assert.deepEqual(JSON.parse(unfinished.capturedResponses[0].body).summary, { status: 0, error: 'verification_unfinished', data: null });
  assert.equal(stalled.state.clicked, 1); assert.equal(stalled.state.closed, 1);
});

test('gives up on a widget that gives no token after its last click', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 });
  const active = fixture({ maxTimeout: 90_000 }), clicks = [];
  const { newContext } = active.options.handle.browser;
  active.options.handle.browser.newContext = async () => {
    const context = await newContext(), page = await context.newPage();
    const element = { boundingBox: async () => ({ x: 10, y: 10, width: 300, height: 65 }) };
    page.frames = () => [{ url: () => 'https://challenges.cloudflare.com/turnstile', parentFrame: () => page.mainFrame(), frameElement: async () => element }];
    page.mouse = { click: async () => { clicks.push(Date.now() - 1_000_000); } };
    page.waitForTimeout = async ms => { t.mock.timers.tick(ms); };
    return { ...context, newPage: async () => page };
  };
  active.state.token = '';
  const result = await runSkypostalBrowser(active.options);
  assert.equal(result.reason, 'skypostal-verification_unfinished');
  assert.deepEqual(result.capturedResponses, []);
  assert.equal(clicks.length, 3); assert.equal(active.state.clicked, 0);
  assert.ok(result.durationMs < 30_000, String(result.durationMs));
});

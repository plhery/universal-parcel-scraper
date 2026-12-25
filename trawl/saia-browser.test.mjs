import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCipheriv } from 'node:crypto';
import { SAIA_DETAILS_API, isSaiaLookup, projectSaiaReply, runSaiaBrowser, saiaBrowserNumber, saiaPageUrl, saiaRequestPro } from './saia-browser.mjs';

const pro = '10000000010';
const url = saiaPageUrl(pro);
const capture = { captureResponses: [SAIA_DETAILS_API] };
const KEY = 'Xn2r5u8x/A?D(G+KbPdSgVkYp3s6v9y$'; // gitleaks:allow
// The page's sealing of a PRO, as Saia's tracker does it.
function sealed(value, iv = Buffer.alloc(16, 7)) {
  const cipher = createCipheriv('aes-256-cbc', Buffer.from(KEY, 'utf8'), iv);
  const text = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.from(`${encodeURIComponent(text.toString('base64'))}:${encodeURIComponent(iv.toString('base64'))}`, 'latin1').toString('base64');
}
const lookup = (value = pro) => `${SAIA_DETAILS_API}?proNumber=${sealed(value)}`;
const REPLY = JSON.stringify({ proNumber: pro, shipper: { name: 'EXAMPLE SHIPPER', city: 'PRIVATE' },
  consignee: { name: 'ACME', addressLine1: '', addressLine2: '', city: 'MIAMISBURG', state: 'OH', zip: '45342' },
  referenceNumbers: { customerBOLNumber: 'PRIVATE' }, lineItems: [{ description: 'PRIVATE' }],
  deliveryInformation: { expectedDeliveryDate: '2026-07-09', expectedDeliveryTime: { from: '08:00', to: '12:00' },
    deliveryDate: '2026-07-09', deliveryTime: { from: '11:00', to: '11:30', driver: 'PRIVATE' }, signature: 'J DOE', deliveryAppointmentDate: 'PRIVATE' },
  shipmentInformation: { status: 'Delivered', totalWeight: '1961', driverNumber: 'PRIVATE', trailerNumber: 'PRIVATE' },
  history: [{ activity: 'Delivered', city: 'DAYTON', date: '2026-07-09', state: 'OH', time: '11:09 am', display: true }],
  terminalInformation: { destinationTerminal: { manager: 'PRIVATE', telephone: 'PRIVATE' } } });
const UNKNOWN = JSON.stringify({ error: `The Shipment was not found for PRO Number: ${pro}` });

function fixture({ answer = [lookup(), 200, REPLY], widget = true, passes = true } = {}) {
  const handlers = {}, state = { closed: 0, clicks: 0, policy: 0, aborted: 0, routed: 0 };
  const mainFrame = {};
  let route;
  const request = address => ({ url: () => address, method: () => 'GET', frame: () => mainFrame });
  // The page's own details request passes its route first, as the browser would send it.
  const send = async ([address, status, text]) => {
    let allowed = true;
    await route({ request: () => request(address), abort: async () => { allowed = false; state.aborted++; }, fallback: async () => { state.routed++; } });
    if (allowed) handlers.response({ url: () => address, status: () => status, headers: () => ({ 'set-cookie': 'PRIVATE' }),
      request: () => request(address), body: async () => Buffer.from(text) });
  };
  const frame = { url: () => 'https://challenges.cloudflare.com/cdn-cgi/challenge-platform/x', parentFrame: () => mainFrame,
    frameElement: async () => ({ boundingBox: async () => ({ x: 500, y: 330, width: 300, height: 65 }) }) };
  const page = { on: (name, fn) => { handlers[name] = fn; }, off: name => { delete handlers[name]; },
    route: async (_pattern, fn) => { route = fn; },
    goto: async () => ({ status: () => 200 }),
    url: () => url, bringToFront: async () => {}, mainFrame: () => mainFrame, frames: () => widget ? [frame] : [],
    mouse: { click: async () => { state.clicks++; if (passes) await send(answer); } },
    waitForTimeout: async ms => { await new Promise(resolve => setTimeout(resolve, Math.min(ms, 20))); },
  };
  const options = { url, capture, tier: 3, maxTimeout: 3000, nudgeAfterMs: 0,
    handle: { browser: { newContext: async () => ({ newPage: async () => page, close: async () => { state.closed++; } }) } },
    installPolicy: async () => { state.policy++; } };
  return { options, handlers, state };
}

test('accepts only the whole PRO on the official details page and exact API', () => {
  assert.equal(saiaBrowserNumber(url, capture), pro);
  for (const candidate of [url + '&x=1', url + '#x', url + '0', url.slice(0, -1), url.replace('www.saia.com', 'example.test'),
    url.replace('https:', 'http:'), url.replace('details;pro=', 'details?pro='), url.replace(pro, '1000000001x')]) {
    assert.equal(saiaBrowserNumber(candidate, capture), null);
  }
  assert.equal(saiaBrowserNumber(url, { captureResponses: [SAIA_DETAILS_API + '?x=1'] }), null);
  assert.equal(saiaBrowserNumber(url, { captureResponses: [SAIA_DETAILS_API, SAIA_DETAILS_API] }), null);
});

test('opens the sealed PRO of the page\'s details request', () => {
  assert.equal(saiaRequestPro(lookup()), pro);
  assert.equal(saiaRequestPro(`${SAIA_DETAILS_API}?proNumber=${encodeURIComponent(sealed(pro))}`), pro);
  for (const candidate of [`${SAIA_DETAILS_API}?proNumber=${sealed(pro)}&x=1`, `${SAIA_DETAILS_API}?x=1&proNumber=${sealed(pro)}`,
    `${SAIA_DETAILS_API}?proNumber=${sealed('1000000001')}`, `${SAIA_DETAILS_API}?proNumber=${sealed(pro + '0')}`,
    `${SAIA_DETAILS_API}?proNumber=${pro}`, `${SAIA_DETAILS_API}/x?proNumber=${sealed(pro)}`, `${SAIA_DETAILS_API}?proNumber=%zz`,
    `${SAIA_DETAILS_API}?proNumber=${Buffer.from('a:b').toString('base64')}`]) {
    assert.equal(saiaRequestPro(candidate), null);
  }
});

test('binds only the page\'s GET of the whole PRO from its own frame', () => {
  const mainFrame = {}, page = { mainFrame: () => mainFrame };
  const request = (address, method = 'GET', frame = mainFrame) => ({ url: () => address, method: () => method, frame: () => frame });
  assert.equal(isSaiaLookup(request(lookup()), pro, page), true);
  assert.equal(isSaiaLookup(request(lookup('10000000020')), pro, page), false);
  assert.equal(isSaiaLookup(request(lookup(), 'POST'), pro, page), false);
  assert.equal(isSaiaLookup(request(lookup(), 'GET', {}), pro, page), false);
});

test('keeps what the adapter reads and nothing else', () => {
  const projected = projectSaiaReply(JSON.parse(REPLY));
  assert.equal(projected.includes('PRIVATE'), false);
  const reply = JSON.parse(projected);
  assert.equal(reply.proNumber, pro);
  assert.deepEqual(reply.history, [{ activity: 'Delivered', date: '2026-07-09', time: '11:09 am', city: 'DAYTON', state: 'OH' }]);
  assert.deepEqual(reply.deliveryInformation, { expectedDeliveryDate: '2026-07-09', deliveryDate: '2026-07-09', signature: 'J DOE',
    expectedDeliveryTime: { from: '08:00', to: '12:00' }, deliveryTime: { from: '11:00', to: '11:30' } });
  assert.deepEqual(reply.shipmentInformation, { status: 'Delivered', totalWeight: '1961' });
  assert.deepEqual(reply.shipper, { name: 'EXAMPLE SHIPPER' });
  assert.deepEqual(JSON.parse(projectSaiaReply({ ...JSON.parse(REPLY), deliveryInformation: { expectedDeliveryTime: '' } })).deliveryInformation,
    { expectedDeliveryTime: '' });
  assert.deepEqual(JSON.parse(projectSaiaReply(JSON.parse(UNKNOWN))), JSON.parse(UNKNOWN));
  assert.equal(projectSaiaReply([]), 'null');
});

test('clicks the waiting widget and captures the details request it lets through', async () => {
  const active = fixture();
  const result = await runSaiaBrowser(active.options);
  assert.equal(result.reason, 'saia-reply');
  assert.equal(result.capturedResponses.length, 1);
  const row = result.capturedResponses[0];
  assert.equal(row.trackingNumberSubmitted, pro);
  assert.equal(JSON.parse(row.body).proNumber, pro);
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  assert.equal(active.state.clicks, 1); assert.equal(active.state.closed, 1); assert.equal(active.state.policy, 1);
  assert.deepEqual(Object.keys(active.handlers), []);
});

test('keeps the service\'s answer for an unknown PRO', async () => {
  const result = await runSaiaBrowser(fixture({ answer: [lookup(), 422, UNKNOWN] }).options);
  assert.equal(result.capturedResponses[0].status, 422);
  assert.deepEqual(JSON.parse(result.capturedResponses[0].body), JSON.parse(UNKNOWN));
});

test('lets no request for another PRO through', async () => {
  const active = fixture({ answer: [lookup('10000000020'), 200, REPLY] });
  const result = await runSaiaBrowser(active.options);
  assert.equal(active.state.aborted, 1);
  assert.equal(result.capturedResponses.length, 0);
  assert.equal(result.reason, 'saia-verification_unfinished');
});

test('keeps a refusal\'s status without its page', async () => {
  const result = await runSaiaBrowser(fixture({ answer: [lookup(), 401, '<title>Just a moment PRIVATE'] }).options);
  assert.equal(result.capturedResponses[0].status, 401);
  assert.equal(result.capturedResponses[0].body, null);
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
});

test('ends unfinished when no widget shows', async () => {
  const active = fixture({ widget: false });
  const result = await runSaiaBrowser(active.options);
  assert.equal(active.state.clicks, 0);
  assert.equal(result.reason, 'saia-verification_unfinished');
  assert.equal(result.capturedResponses.length, 0);
});

test('ignores a page outside the details form', async () => {
  assert.equal(await runSaiaBrowser({ ...fixture().options, url: 'https://www.saia.com/track' }), undefined);
});

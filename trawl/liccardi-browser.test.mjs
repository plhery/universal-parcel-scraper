import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boundLiccardiLookup, LICCARDI_API, liccardiBrowserNumber, liccardiPageUrl, projectLiccardiReply, runLiccardiBrowser } from './liccardi-browser.mjs';

const number = '90000002';
const url = liccardiPageUrl(number);
// The page's token: its version, a time and signed parts, here made up.
const lookup = `${LICCARDI_API}${number}?geocode=true&t=v1.1700000000.c3ludGhldGlj-c2lnbmVk_X0.aGVhZGVy.c2lnbmF0dXJlLXBhcnQ`;
const capture = { captureResponses: [LICCARDI_API] };
const reply = { status: { code: 200, message: 'OK' }, tracking: {
  ldv: 90000002, courierLdv: '6609000000200', codEvento: 3, dateTimeEv: '2026-03-29T08:00:00Z', descEvento: 'IN CONSEGNA',
  rifMittente: 'PRIVATE', rsm: 'Sample Shop', rsd: 'Jane Example', indirizzoDest: 'Via Esempio 1', capDest: '00000', localitaDest: 'Prova', provinciaDest: 'XX', latitudine: 40.8, estimatedArrivalDate: '2026-03-30', externalCourierCode: null,
  colli: [{ barcode: 'PRIVATE', esiti: [{ eventDateTime: '2026-03-29T08:00:00Z', codEsito: 3, descEsito: 'IN CONSEGNA', descFiliale: 'NAPOLI',
    filiale: 'NA', autistaId: 'PRIVATE', autista: 'Sample Driver', note: 'Lasciato in portineria' }] }],
  ritiro: { colli: ['PRIVATE'] } } };
const body = JSON.stringify(reply);
const mainFrame = {};
const request = (overrides = {}) => ({ url: () => lookup, method: () => 'GET', frame: () => mainFrame, ...overrides });
const response = (status = 200, overrides = {}) => ({
  status: () => status, request: () => request(),
  headers: () => ({ 'content-type': 'application/json', 'content-length': '900', 'set-cookie': 'PRIVATE' }),
  body: async () => Buffer.from(body), ...overrides,
});

function fixture() {
  const handlers = {};
  const state = { closed: 0, counted: 0, policy: 0 };
  const page = { on: (name, handler) => { handlers[name] = handler; }, off: name => { delete handlers[name]; },
    mainFrame: () => mainFrame,
    goto: async () => { handlers.response(response()); return { status: () => 200 }; },
  };
  const context = { newPage: async () => page, close: async () => { state.closed++; } };
  const options = { url, capture, tier: 3, maxTimeout: 500,
    handle: { browser: { newContext: async () => context }, noteTemporaryContext: () => { state.counted++; }, requestBrowserReplacement: () => {} },
    installPolicy: async () => { state.policy++; },
  };
  return { handlers, state, page, context, options };
}

test('Liccardi runner requires the exact page, a whole number and the capture endpoint', () => {
  assert.equal(liccardiBrowserNumber(url, capture), number);
  assert.equal(liccardiBrowserNumber(liccardiPageUrl('6609000000200'), capture), '6609000000200');
  for (const candidate of [url + '#extra', url + '&extra=1', url.replace(number, '900000021'), url.replace(number, '9000002A'),
    liccardiPageUrl('7709000000200'), url.replace('my.liccarditrasporti.com', 'example.test'),
    url.replace('my.liccarditrasporti.com', 'user@my.liccarditrasporti.com'), url.replace('/segui', '/segui/'),
    url.replace('ldv=', 'LDV='), `${url}&ldv=${number}`]) {
    assert.equal(liccardiBrowserNumber(candidate, capture), null, candidate);
  }
  assert.equal(liccardiBrowserNumber(url, { captureResponses: [LICCARDI_API, 'https://example.test'] }), null);
  assert.equal(liccardiBrowserNumber(url, { captureResponses: [`${LICCARDI_API}${number}`] }), null);
});

test('binds the lookup to the whole number and the page’s own query', () => {
  assert.equal(boundLiccardiLookup(request(), number), true);
  assert.equal(boundLiccardiLookup(request({ url: () => `${LICCARDI_API}${number}` }), number), true);
  for (const other of [
    request({ url: () => `${LICCARDI_API}900000021?geocode=true&t=v1.1700000000.c2lnbmVk` }), request({ url: () => `${LICCARDI_API}9000000?geocode=true` }),
    request({ url: () => `${lookup}&extra=1` }), request({ url: () => `${lookup}&t=v1.2` }), request({ url: () => `${LICCARDI_API}${number}?geocode=maybe` }),
    request({ url: () => `${LICCARDI_API}${number}?t=token` }), request({ url: () => `${LICCARDI_API}${number}?t=v1.${'a'.repeat(1001)}` }),
    request({ url: () => lookup.replace('operativo.', 'example.') }), request({ method: () => 'POST' }), request({ url: () => 'not a url' }),
  ]) assert.equal(boundLiccardiLookup(other, number), false);
  assert.equal(boundLiccardiLookup(request({ frame: () => ({}) }), number, { mainFrame: () => mainFrame }), false);
});

test('keeps only the fields the adapter reads', () => {
  const projected = JSON.parse(projectLiccardiReply(reply));
  assert.deepEqual(projected, { status: { code: 200 }, tracking: {
    ldv: 90000002, courierLdv: '6609000000200', codEvento: 3, dateTimeEv: '2026-03-29T08:00:00Z', descEvento: 'IN CONSEGNA',
    estimatedArrivalDate: '2026-03-30', externalCourierCode: null,
    rsm: 'Sample Shop', rsd: 'Jane Example', indirizzoDest: 'Via Esempio 1', capDest: '00000', localitaDest: 'Prova', provinciaDest: 'XX',
    colli: [{ esiti: [{ eventDateTime: '2026-03-29T08:00:00Z', codEsito: 3, descEsito: 'IN CONSEGNA', descFiliale: 'NAPOLI', filiale: 'NA',
      note: 'Lasciato in portineria', autista: 'Sample Driver' }] }] } });
  assert.deepEqual(JSON.parse(projectLiccardiReply({ status: 404, message: 'Shipment not found', path: '/PRIVATE' })),
    { status: 404, message: 'Shipment not found' });
  assert.equal(projectLiccardiReply([]), 'null');
  assert.equal(projectLiccardiReply({ tracking: { colli: 'x' } }), JSON.stringify({ tracking: { colli: 'x' } }));
});

test('captures the bound reply with its whole number, without cookies or private fields, and closes', async () => {
  const { handlers, state, options } = fixture();
  const result = await runLiccardiBrowser(options);
  assert.equal(result.status, 'success');
  assert.equal(result.statusCode, 200);
  assert.equal(result.capturedResponses.length, 1);
  assert.deepEqual({ ...result.capturedResponses[0], headers: undefined }, { url: LICCARDI_API, status: 200, body: projectLiccardiReply(reply),
    trackingNumberSubmitted: number, headers: undefined, truncated: false, base64Encoded: false, error: null });
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  assert.equal(state.closed, 1);
  assert.equal(state.policy, 1);
  assert.equal(state.counted, 1);
  assert.deepEqual(handlers, {});
});

test('waits past SafeLine’s check for the reloaded page’s lookup', async () => {
  const { handlers, page, options } = fixture();
  page.goto = async () => {
    setTimeout(() => handlers.response(response()), 20);
    return { status: () => 468 };
  };
  const result = await runLiccardiBrowser(options);
  assert.equal(result.statusCode, 200);
  assert.equal(result.capturedResponses[0].status, 200);
});

test('reads the service’s answer for an unknown number', async () => {
  const { handlers, page, options } = fixture();
  page.goto = async () => {
    handlers.response(response(404, { body: async () => Buffer.from(JSON.stringify({ status: 404, message: 'Shipment not found' })) }));
    return { status: () => 200 };
  };
  const result = await runLiccardiBrowser(options);
  assert.equal(result.capturedResponses[0].status, 404);
  assert.deepEqual(JSON.parse(result.capturedResponses[0].body), { status: 404, message: 'Shipment not found' });
});

test('keeps a refused lookup by its status alone, and a check page in place of JSON as one', async () => {
  const { handlers, page, options } = fixture();
  page.goto = async () => {
    handlers.response(response(403, { body: async () => { throw new Error('A refusal body must not be read'); } }));
    return { status: () => 200 };
  };
  const refused = await runLiccardiBrowser(options);
  assert.equal(refused.capturedResponses[0].status, 403);
  assert.equal(refused.capturedResponses[0].body, null);
  const second = fixture();
  second.page.goto = async () => {
    second.handlers.response(response(200, { body: async () => Buffer.from('<html><title>Controllo di Sicurezza</title>safeline</html>') }));
    return { status: () => 200 };
  };
  assert.equal((await runLiccardiBrowser(second.options)).capturedResponses[0].error, 'challenge-html');
});

test('reads a reply whose own note holds the word a check page is known by', async () => {
  const { handlers, page, options } = fixture();
  const noted = structuredClone(reply);
  noted.tracking.colli[0].esiti[0].note = 'Consegnato a Safeline Srl';
  page.goto = async () => {
    handlers.response(response(200, { body: async () => Buffer.from(JSON.stringify(noted)) }));
    return { status: () => 200 };
  };
  const [entry] = (await runLiccardiBrowser(options)).capturedResponses;
  assert.equal(entry.error, null);
  assert.equal(JSON.parse(entry.body).tracking.colli[0].esiti[0].note, 'Consegnato a Safeline Srl');
});

test('ends at once when the page itself is refused, and waits out a check that never passes', async () => {
  const { page, options } = fixture();
  page.goto = async () => ({ status: () => 403 });
  const refused = await runLiccardiBrowser({ ...options, maxTimeout: 5000 });
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.capturedResponses.length, 0);
  const held = fixture();
  held.page.goto = async () => ({ status: () => 468 });
  const checked = await runLiccardiBrowser({ ...held.options, maxTimeout: 50 });
  assert.equal(checked.statusCode, 468);
  assert.equal(checked.capturedResponses.length, 0);
  assert.equal(held.state.closed, 1);
});

test('ignores other numbers, frames and requests', async () => {
  const { handlers, page, options } = fixture();
  page.goto = async () => {
    handlers.response(response(200, { request: () => request({ url: () => `${LICCARDI_API}90000003?geocode=true` }) }));
    handlers.response(response(200, { request: () => request({ frame: () => ({}) }) }));
    handlers.response(response());
    return { status: () => 200 };
  };
  assert.equal((await runLiccardiBrowser(options)).capturedResponses.length, 1);
});

test('rejects oversized replies before reading and after decompression', async () => {
  for (const declared of [true, false]) {
    const { handlers, page, options } = fixture();
    page.goto = async () => {
      handlers.response(response(200, {
        headers: () => ({ 'content-length': declared ? String(2 * 1024 * 1024 + 1) : '20' }),
        body: async () => { assert.equal(declared, false); return Buffer.alloc(2 * 1024 * 1024 + 1); },
      }));
      return { status: () => 200 };
    };
    assert.equal((await runLiccardiBrowser(options)).capturedResponses[0].truncated, true);
  }
});

test('opens the context through the request proxy when given one', async () => {
  const { context, options, state } = fixture();
  let opened = 0;
  const result = await runLiccardiBrowser({ ...options, openContext: async () => { opened++; return context; } });
  assert.equal(result.capturedResponses.length, 1);
  assert.equal(opened, 1);
  assert.equal(state.counted, 0);
});

test('cleans up a hung navigation without a reply', async () => {
  const { page, state, options } = fixture();
  page.goto = () => new Promise(() => {});
  assert.equal((await runLiccardiBrowser({ ...options, maxTimeout: 10 })).status, 'error');
  assert.equal(state.closed, 1);
});

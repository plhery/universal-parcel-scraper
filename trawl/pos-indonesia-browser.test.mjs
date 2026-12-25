import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { POS_INDONESIA_CAPTURE_BYTES, posIndonesiaPageUrl, posIndonesiaBrowserNumber, boundPosIndonesiaAction, posIndonesiaActionValue,
  projectPosIndonesiaReply, installPosIndonesiaNativeBridge, runPosIndonesiaBrowser } from './pos-indonesia-browser.mjs';
// A synthetic S10 item code.
const number = 'LP000000000ID', url = posIndonesiaPageUrl(number);
const capture = { captureResponses: [url] }, frame = {};
const action = 'a'.repeat(40);
const shipment = { receiptId: number, product: 'EPacket', details: { shipmentDate: '2026-03-12 06:41:20', senderName: 'PRIVATE',
  receiverName: 'J*** E******', senderAddress: 'PRIVATE', receiverAddress: 'JL. CONTOH ***, JAKARTA' },
  journey: [{ date: '2026-03-12 06:41:20', description: 'Accepted at Post Office | Paket diterima di Cabang CONTOH', link: 'https://private.test/x' }] };
const reply = value => `0:["$@1",["build",null]]\n1:${JSON.stringify(value)}\n`;
const post = (body = [number, 'token']) => JSON.stringify(body);
const request = (extra = {}) => ({ method: () => 'POST', url: () => url, headers: () => ({ 'next-action': action }), postData: () => post(),
  frame: () => frame, ...extra });
function fixture({ body = reply(shipment), status = 200, response = true, interactive = false, covered = false,
  width = 300, timeout = 1000, delay = 1, lateConsent = false } = {}) {
  const handlers = {}, state = { closed: 0, clicks: 0, read: 0, policy: 0, fallback: 0, aborted: 0, replacement: 0 };
  const answer = { request, status: () => status, headers: () => ({ 'content-type': 'text/x-component', 'set-cookie': 'PRIVATE', 'retry-after': '60' }),
    body: async () => { state.read++; return Buffer.from(body); } };
  const emit = async () => {
    await state.route({ request: () => request(), fallback: async () => { state.fallback++; setTimeout(() => handlers.response?.(answer), delay); },
      abort: async () => { state.aborted++; } });
  };
  let consentUp = lateConsent;
  const page = { mainFrame: () => frame, on: (e, f) => { handlers[e] = f; }, off: e => { delete handlers[e]; },
    addInitScript: async f => { assert.equal(f, installPosIndonesiaNativeBridge); },
    route: async (match, f) => { assert.equal(match(new URL(url)), true); assert.equal(match(new URL(`${url}?_rsc=x`)), false); state.route = f; },
    goto: async () => { if (response && !interactive) await emit(); return { status: () => 200 }; }, url: () => url,
    bringToFront: async () => {}, waitForTimeout: ms => new Promise(r => setTimeout(r, Math.min(5, ms))),
    locator: s => ({ isVisible: async () => s === 'button:text-is("Decline")' && consentUp, click: async () => { consentUp = false; },
      getAttribute: async () => JSON.stringify({ interactive, complete: false, code: null }), scrollIntoViewIfNeeded: async () => {} }),
    frames: () => [{ url: () => 'https://challenges.cloudflare.com/turnstile/widget', parentFrame: () => frame,
      frameElement: async () => ({ boundingBox: async () => ({ x: 10, y: 20, width, height: 65 }) }) }],
    evaluate: async () => !covered && !consentUp, mouse: { click: async () => { state.clicks++; if (response) await emit(); } },
  };
  const context = { newPage: async () => page, close: async () => { state.closed++; } };
  const handle = { browser: { newContext: async () => context }, requestBrowserReplacement: () => { state.replacement++; } };
  return { options: { url, capture, handle, tier: 3, maxTimeout: timeout, installPolicy: async () => { state.policy++; } }, state, page, context, handlers };
}
test('scopes recovery to the English tracking page of one number and its own action', () => {
  assert.equal(posIndonesiaBrowserNumber(url, capture), number);
  for (const other of ['P2603120000001', '12345678901']) {
    const u = posIndonesiaPageUrl(other); assert.equal(posIndonesiaBrowserNumber(u, { captureResponses: [u] }), other);
  }
  for (const u of [url.replace('https:', 'http:'), `${url}?x=1`, `${url}#x`, url.replace('/en/', '/id/'), url.replace('www.', ''),
    url.replace('posindonesia.co.id', 'example.test'), `${url}/`, posIndonesiaPageUrl(number.toLowerCase()), posIndonesiaPageUrl(`${number}0`),
    posIndonesiaPageUrl('P26031200000011')]) assert.equal(posIndonesiaBrowserNumber(u, { captureResponses: [u] }), null);
  assert.equal(posIndonesiaBrowserNumber(url, { captureResponses: [`${url}?x=1`] }), null);
  assert.equal(posIndonesiaBrowserNumber(url, { captureResponses: [url, url] }), null);
  const page = { mainFrame: () => frame };
  assert.equal(boundPosIndonesiaAction(request(), number, page), true);
  for (const r of [request({ method: () => 'GET' }), request({ url: () => `${url}?x=1` }), request({ frame: () => ({}) }),
    request({ headers: () => ({}) }), request({ headers: () => ({ 'next-action': 'x' }) }),
    request({ postData: () => post([`${number}0`, 'token']) }), request({ postData: () => post([number]) }), request({ postData: () => post([number, '']) }),
    request({ postData: () => post([number, 'token', 'x']) }), request({ postData: () => post({ receiptId: number, token: 'token' }) }),
    request({ postData: () => 'not json' }), request({ postData: () => null })]) assert.equal(boundPosIndonesiaAction(r, number, page), false);
});
test('reads the value the reply’s first row names', () => {
  assert.deepEqual(posIndonesiaActionValue(reply(shipment)), { value: shipment });
  assert.deepEqual(posIndonesiaActionValue(reply(null)), { value: null });
  assert.deepEqual(posIndonesiaActionValue('0:["$@2",["build",null]]\n1:"other"\n2:"CAPTCHA_INVALID"\n'), { value: 'CAPTCHA_INVALID' });
  // The first row as the site's newer Next.js writes it.
  assert.deepEqual(posIndonesiaActionValue(`0:{"a":"$@1","q":"","i":false,"b":"build"}\n1:${JSON.stringify(shipment)}\n`), { value: shipment });
  for (const bad of ['', 'not a reply', '0:["$@1",null]\n', '0:{}\n1:null\n', '0:["$@1"]\n1:{bad\n', '0:["x"]\n1:null\n',
    '0:{"a":"x"}\n1:null\n', '0:{"a":"$@2"}\n1:null\n', '0:{"b":"$@1"}\n1:null\n', '0:null\n1:null\n'])
    assert.equal(posIndonesiaActionValue(bad).error, 'invalid-reply');
});
test('projects the item’s number, product, posting time, scans and recipient, without the sender or links', () => {
  const x = JSON.parse(projectPosIndonesiaReply(shipment));
  assert.equal(x.result, 'shipment'); assert.equal(x.receiptId, number); assert.equal(x.product, 'EPacket'); assert.equal(x.shipmentDate, '2026-03-12 06:41:20');
  assert.deepEqual(x.journey, [{ date: '2026-03-12 06:41:20', description: 'Accepted at Post Office | Paket diterima di Cabang CONTOH' }]);
  assert.equal(x.receiverName, 'J*** E******'); assert.equal(x.receiverAddress, 'JL. CONTOH ***, JAKARTA');
  assert.equal(x.detailKeys.includes('senderName'), true); assert.equal(x.eventKeys.includes('link'), true);
  assert.equal(JSON.stringify(x).includes('PRIVATE'), false); assert.equal(JSON.stringify(x).includes('private.test'), false);
  assert.deepEqual(JSON.parse(projectPosIndonesiaReply(null)), { result: 'none' });
  assert.deepEqual(JSON.parse(projectPosIndonesiaReply('CAPTCHA_INVALID')), { result: 'code', code: 'CAPTCHA_INVALID' });
  for (const details of [null, {}, { receiverName: null, receiverAddress: 7 }]) {
    const none = JSON.parse(projectPosIndonesiaReply({ ...shipment, details }));
    assert.equal(none.receiverName, null); assert.equal(none.receiverAddress, null);
  }
  for (const bad of ['some words', 1, [], true]) assert.deepEqual(JSON.parse(projectPosIndonesiaReply(bad)), { result: 'unreadable' });
  assert.equal(JSON.parse(projectPosIndonesiaReply({ ...shipment, journey: {} })).journey, 'unreadable');
  assert.equal(JSON.parse(projectPosIndonesiaReply({ ...shipment, journey: [{ date: {} }] })).journey[0].date, 'unreadable');
});
test('observes before navigation, binds the whole action, keeps the outbound policy and closes', async () => {
  const f = fixture(); const r = await runPosIndonesiaBrowser(f.options);
  assert.equal(r.reason, 'pos-indonesia-reply'); assert.equal(r.capturedResponses.length, 1);
  assert.equal(r.capturedResponses[0].trackingNumberSubmitted, number); assert.equal(r.capturedResponses[0].url, url);
  assert.equal(JSON.parse(r.capturedResponses[0].body).result, 'shipment');
  assert.equal(JSON.stringify(r).includes('PRIVATE'), false); assert.equal(JSON.stringify(r).includes('token'), false);
  assert.equal(f.state.policy, 1); assert.equal(f.state.fallback, 1); assert.equal(f.state.closed, 1); assert.deepEqual(f.handlers, {});
});
test('keeps a refused token’s code and an unknown number’s empty answer', async () => {
  for (const [value, expected] of [['CAPTCHA_INVALID', { result: 'code', code: 'CAPTCHA_INVALID' }], [null, { result: 'none' }]]) {
    const r = await runPosIndonesiaBrowser(fixture({ body: reply(value) }).options);
    assert.deepEqual(JSON.parse(r.capturedResponses[0].body), expected);
  }
});
test('clicks only the exposed interactive widget and waits for its asynchronous reply', async () => {
  const f = fixture({ interactive: true, delay: 20 }); const r = await runPosIndonesiaBrowser(f.options);
  assert.equal(f.state.clicks, 1); assert.equal(r.capturedResponses.length, 1); assert.equal(f.state.closed, 1);
  for (const variant of [{ covered: true }, { width: 1000 }]) {
    const blocked = fixture({ ...variant, interactive: true, timeout: 70 });
    assert.equal((await runPosIndonesiaBrowser(blocked.options)).capturedResponses.length, 0); assert.equal(blocked.state.clicks, 0);
  }
});
test('declines a cookie notice that covers the widget before clicking it', async () => {
  const f = fixture({ interactive: true, lateConsent: true });
  const r = await runPosIndonesiaBrowser(f.options); assert.equal(f.state.clicks, 1); assert.equal(r.capturedResponses.length, 1);
});
test('never clicks a widget that has not asked, and stops after bounded attempts', async () => {
  const f = fixture({ response: false, timeout: 70 });
  assert.equal((await runPosIndonesiaBrowser(f.options)).reason, 'pos-indonesia-verification_unfinished'); assert.equal(f.state.clicks, 0);
  const g = fixture({ response: false, interactive: true, timeout: 70 }); await runPosIndonesiaBrowser(g.options); assert.equal(g.state.clicks, 1);
});
test('keeps refused, rate-limited and failed statuses without cookies or bodies', async () => {
  for (const status of [403, 429, 500]) {
    const f = fixture({ status, body: 'PRIVATE' }); const r = await runPosIndonesiaBrowser(f.options);
    assert.equal(r.capturedResponses[0].status, status); assert.equal(r.capturedResponses[0].headers['retry-after'], '60');
    assert.equal(f.state.read, 0); assert.equal(JSON.stringify(r).includes('PRIVATE'), false);
  }
});
test('keeps unreadable replies, blocked HTML and oversized bodies distinct', async () => {
  for (const [body, error, truncated] of [['bad', 'invalid-reply', false], ['<title>Just a moment</title>', 'challenge-html', false],
    ['x'.repeat(POS_INDONESIA_CAPTURE_BYTES + 1), null, true]]) {
    const f = fixture({ body }); const r = await runPosIndonesiaBrowser(f.options);
    assert.equal(r.capturedResponses[0].error, error); assert.equal(r.capturedResponses[0].truncated, truncated);
  }
});
test('cancels before opening and during verification and collects late contexts', async () => {
  const f = fixture(), c = new AbortController(); c.abort();
  await assert.rejects(runPosIndonesiaBrowser({ ...f.options, signal: c.signal }), { name: 'AbortError' }); assert.equal(f.state.closed, 0);
  const g = fixture({ response: false }), d = new AbortController(); const p = runPosIndonesiaBrowser({ ...g.options, signal: d.signal });
  setTimeout(() => d.abort(), 10);
  await assert.rejects(p, { name: 'AbortError' }); assert.equal(g.state.closed, 1); assert.deepEqual(g.handlers, {});
  const late = fixture({ timeout: 50 }); late.options.handle.browser.newContext = () => new Promise(r => setTimeout(() => r(late.context), 80));
  await runPosIndonesiaBrowser(late.options); await new Promise(r => setTimeout(r, 80)); assert.equal(late.state.closed, 1); assert.equal(late.state.replacement, 1);
});
test('native bridge keeps only fixed state and numeric error codes on a tracking page', () => {
  let listener, script, state; const root = { appendChild: s => { script = s.textContent; }, setAttribute: (_, v) => { state = JSON.parse(v); } };
  const sandbox = { location: { origin: 'https://www.posindonesia.co.id', pathname: `/en/tracking/${number}` },
    document: { documentElement: root, createElement: () => ({ remove() {} }) }, window: { addEventListener: (_, f) => { listener = f; } } };
  vm.runInNewContext(`(${installPosIndonesiaNativeBridge.toString()})()`, sandbox); vm.runInNewContext(script, sandbox);
  listener({ origin: 'https://evil.test', data: { event: 'interactiveBegin' } }); assert.equal(state, undefined);
  listener({ origin: 'https://challenges.cloudflare.com', data: { event: 'interactiveBegin', token: 'PRIVATE' } }); assert.equal(state.interactive, true);
  listener({ origin: 'https://challenges.cloudflare.com', data: { event: 'complete', token: 'PRIVATE' } });
  assert.equal(state.interactive, false); assert.equal(state.complete, true);
  assert.equal(JSON.stringify(state).includes('PRIVATE'), false);
  let other; vm.runInNewContext(`(${installPosIndonesiaNativeBridge.toString()})()`, { ...sandbox, location: { origin: 'https://www.posindonesia.co.id', pathname: '/en' },
    document: { documentElement: { appendChild: () => { other = true; } }, createElement: () => ({ remove() {} }) } });
  assert.equal(other, undefined);
});

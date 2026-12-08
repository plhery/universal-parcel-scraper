import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEPO_ORIGIN, depoPageUrl, depoAjaxUrl, depoBrowserNumber, boundDepoLookup, projectDepoReply, runDepoBrowser } from './depo-browser.mjs';

const number = '0000000000001', url = depoPageUrl(number), ajax = depoAjaxUrl();
const capture = { captureResponses: [ajax] }, frame = {};
// The layout of the tracker's answer, with a sender and cash on delivery that must stay behind.
const found = { type: 'success', data: `
  <div class="trackingResultsInnerContainer">
    <div class="trackingResultsHeader">
      <div class="row sender"><div class="col title"><h3>Odosielateľ</h3></div><div class="col data"><p>PRIVATE</p></div></div>
      <div class="row cod"><div class="col title"><h3>Dobierka</h3></div><div class="col data"><p>PRIVATE EUR</p></div></div>
    </div>
    <div class="trackingResultsBody"><div class="trackingOrderStates">
      <div class="state">
        <h3 class="stateName">registrovaná</h3>
        <div class="stateMeta"><p class="stateTime">20.07.2017 14:51</p><p class="statePlace"></p></div>
      </div>
      <div class="state">
        <h3 class="stateName">doručená&nbsp;na &amp; výdajné miesto</h3>
        <div class="stateMeta"><p class="stateTime">21.07.2017 09:05</p><p class="statePlace">Bratislava &#8211; <b>Nivy</b></p></div>
      </div>
    </div></div>
  </div>` };
const missing = { type: 'error', data: `<div class="error msgWrapper"><i class="far fa-times-circle"></i><div class="msgContent">
  <p class="msg">Ľutujeme, ale zásielku s číslom <span class="number">${number}</span> sme nenašli.</p>
  <p class="msg small">Skontrolujte prosím zadané číslo a skúste znovu.</p></div></div>` };
const refused = { type: 'recaptcha-failed', data: '<p class="msg">Overovanie požiadavky zlyhalo.</p>',
  recaptcha: { success: false, 'error-codes': ['invalid-input-response'] } };
const wire = data => JSON.stringify(data);
const lookup = (extra = {}) => ({ method: () => 'POST', url: () => ajax, frame: () => frame,
  postData: () => `tracking-no=${number}&recaptcha_response=PRIVATE&action=get_tracking_info&nonce=PRIVATE`, ...extra });

function fixture({ body = wire(found), status = 200, timeout = 1000, respond: answer = true, answers = [{ status, body }] } = {}) {
  const handlers = {}, state = { closed: 0, policy: 0, aborted: 0, fallback: 0, loads: 0, waited: 0, submits: [] };
  let route;
  const respond = (request, s, headers, text = '') => handlers.response?.({ request: () => request, status: () => s, headers: () => headers,
    body: async () => Buffer.from(text) });
  // Each load of the page posts the number once, with the next answer.
  const load = () => {
    const n = state.loads++, next = answers[n];
    if (answer && next) setTimeout(async () => {
      const other = lookup({ postData: () => 'tracking-no=0000000000002&recaptcha_response=PRIVATE&action=get_tracking_info&nonce=PRIVATE' });
      if (!n) await route({ request: () => other, fallback: async () => { state.fallback++; }, abort: async () => { state.aborted++; } });
      const post = lookup();
      await route({ request: () => post, fallback: async () => { state.fallback++; }, abort: async () => { state.aborted++; } });
      if (!n) respond(other, 200, { 'content-type': 'text/html; charset=UTF-8' }, wire(found));
      respond(post, next.status, { 'content-type': 'text/html; charset=UTF-8', 'set-cookie': 'PRIVATE' }, next.body);
    }, 2);
    return { status: () => 200 };
  };
  const page = { mainFrame: () => frame, on: (e, f) => { handlers[e] = f; }, off: e => { delete handlers[e]; },
    route: async (re, f) => { assert.ok(re.test(ajax)); assert.ok(re.test(`${ajax}?action=heartbeat`));
      assert.equal(re.test(`${DEPO_ORIGIN}/engine/wp-content/themes/depo/assets/js/ajaxes/tracking-form.js`), false); route = f; },
    goto: async () => load(), waitForTimeout: async ms => { state.waited += ms; },
    // Submitting the prefilled form posts the number again.
    locator: selector => ({ press: async key => { state.submits.push([selector, key]); load(); } }),
    url: () => url, bringToFront: async () => {},
  };
  const context = { newPage: async () => page, close: async () => { state.closed++; } };
  const handle = { browser: { newContext: async () => context }, requestBrowserReplacement: () => {} };
  return { options: { url, capture, handle, tier: 3, maxTimeout: timeout, installPolicy: async () => { state.policy++; } }, state, handlers };
}

test('takes only the tracker page for one whole number with its own lookup capture', () => {
  assert.equal(url, 'https://depo.sk/sledovanie-zasielky/?number=0000000000001');
  assert.equal(depoBrowserNumber(url, capture), number);
  for (const u of [url.replace('https:', 'http:'), `${url}&x=1`, `${url}&number=0000000000002`, url.replace('/sledovanie-zasielky/?', '/sledovanie-zasielky?'),
    url.replace('depo.sk', 'www.depo.sk'), `${DEPO_ORIGIN}/sledovanie-zasielky/`, depoPageUrl('000 0001'), depoPageUrl('DEPO0001'), depoPageUrl('1'.repeat(31))]) {
    assert.equal(depoBrowserNumber(u, capture), null, u);
  }
  assert.equal(depoBrowserNumber(url, { captureResponses: [`${ajax}?x=1`] }), null);
  assert.equal(depoBrowserNumber(url, { captureResponses: [ajax, ajax] }), null);
});

test('binds the lookup to the whole number', () => {
  const page = { mainFrame: () => frame };
  assert.equal(boundDepoLookup(lookup(), number, page), true);
  assert.equal(boundDepoLookup(lookup({ postData: () => `action=get_tracking_info&tracking-no=${number}` }), number, page), true);
  for (const r of [lookup({ method: () => 'GET' }), lookup({ postData: () => `tracking-no=${number}0&action=get_tracking_info` }),
    lookup({ postData: () => `tracking-no=${number}&tracking-no=${number}&action=get_tracking_info` }), lookup({ postData: () => null }),
    lookup({ postData: () => `tracking-no=${number}&action=heartbeat` }), lookup({ postData: () => `tracking-no=${number}` }),
    lookup({ url: () => `${ajax}?action=get_tracking_info` }), lookup({ url: () => ajax.replace('depo.sk', 'example.test') }),
    lookup({ frame: () => ({}) })]) {
    assert.equal(boundDepoLookup(r, number, page), false);
  }
});

test('passes on the states and an error’s number and message alone', () => {
  const x = JSON.parse(projectDepoReply(found));
  assert.equal(JSON.stringify(x).includes('PRIVATE'), false);
  assert.deepEqual(x, { type: 'success', states: [
    { name: 'registrovaná', time: '20.07.2017 14:51', place: '' },
    { name: 'doručená na & výdajné miesto', time: '21.07.2017 09:05', place: 'Bratislava – Nivy' },
  ] });
  assert.deepEqual(JSON.parse(projectDepoReply(missing)), { type: 'error', number,
    message: `Ľutujeme, ale zásielku s číslom ${number} sme nenašli.` });
  assert.deepEqual(JSON.parse(projectDepoReply({ type: 'success', data: '<div class="trackingResultsHeader"></div>' })), { type: 'success', states: null });
  assert.deepEqual(JSON.parse(projectDepoReply({ type: 'success', data: '<div class="trackingOrderStates"><div class="state"><p>x</p></div></div>' })),
    { type: 'success', states: [{ name: null, time: null, place: null }] });
  for (const y of [null, [], 'x']) assert.equal(projectDepoReply(y), 'null');
});

test('captures the page’s own lookup and stops other numbers', async () => {
  const f = fixture(); const r = await runDepoBrowser(f.options);
  assert.equal(r.reason, 'depo-reply'); assert.equal(f.state.aborted, 1); assert.equal(f.state.fallback, 1);
  assert.equal(r.capturedResponses.length, 1); assert.equal(r.capturedResponses[0].trackingNumberSubmitted, number);
  assert.equal(r.capturedResponses[0].url, ajax);
  assert.equal(JSON.parse(r.capturedResponses[0].body).states.length, 2);
  assert.equal(JSON.stringify(r).includes('PRIVATE'), false); assert.equal(f.state.policy, 1);
  assert.equal(f.state.closed, 1); assert.deepEqual(f.handlers, {});
});

test('keeps the tracker’s answer for an unknown number and marks a page that is not JSON', async () => {
  const unknown = await runDepoBrowser(fixture({ body: wire(missing) }).options);
  assert.equal(JSON.parse(unknown.capturedResponses[0].body).number, number);
  const html = await runDepoBrowser(fixture({ body: '<html>PRIVATE</html>' }).options);
  assert.equal(html.capturedResponses[0].error, 'invalid-json'); assert.equal(JSON.stringify(html).includes('PRIVATE'), false);
  const wall = await runDepoBrowser(fixture({ body: '<html><head><title>Access Forbidden</title></head>PRIVATE</html>' }).options);
  assert.equal(wall.capturedResponses[0].error, 'challenge-html'); assert.equal(JSON.stringify(wall).includes('PRIVATE'), false);
  const blocked = await runDepoBrowser(fixture({ status: 466, body: 'PRIVATE' }).options);
  assert.equal(blocked.capturedResponses[0].status, 466); assert.equal(blocked.capturedResponses[0].body, '');
});

test('submits the form once more for a new token when reCAPTCHA refuses the first', async () => {
  const no = { status: 200, body: wire(refused) };
  const once = fixture({ timeout: 20000, answers: [no, { status: 200, body: wire(found) }] });
  const r = await runDepoBrowser(once.options);
  assert.equal(once.state.loads, 2); assert.equal(r.capturedResponses.length, 2);
  assert.ok(once.state.waited >= 4000); assert.deepEqual(once.state.submits, [['#depoTrackingForm input.tracking-no', 'Enter']]);
  assert.equal(r.capturedResponses[0].error, 'recaptcha-refused'); assert.equal(r.capturedResponses[0].body, '');
  assert.equal(r.capturedResponses[1].status, 200); assert.equal(JSON.parse(r.capturedResponses[1].body).type, 'success');
  const twice = fixture({ timeout: 20000, answers: [no, no, no] });
  const t = await runDepoBrowser(twice.options);
  assert.equal(twice.state.loads, 2); assert.deepEqual(t.capturedResponses.map(x => x.error), ['recaptcha-refused', 'recaptcha-refused']);
  const late = fixture({ answers: [no, no] });
  assert.equal((await runDepoBrowser(late.options)).capturedResponses.length, 1); assert.equal(late.state.loads, 1);
  assert.equal(late.state.submits.length, 0);
});

test('reports a lookup that never came', async () => {
  const f = fixture({ respond: false, timeout: 300 }); const r = await runDepoBrowser(f.options);
  assert.equal(r.reason, 'depo-capture_missing'); assert.equal(r.capturedResponses.length, 0); assert.equal(f.state.closed, 1);
});

test('leaves other pages to the generic tiers', async () => {
  assert.equal(await runDepoBrowser({ ...fixture().options, url: `${DEPO_ORIGIN}/sledovanie-zasielky/` }), undefined);
});

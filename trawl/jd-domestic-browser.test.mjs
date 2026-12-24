import assert from 'node:assert/strict';
import { test } from 'node:test';
import { jdCheckAnswer, jdDomesticNumber, jdDomesticReply, jdDisplayedPuzzle, jdPhoneDigits, jdRefreshGeometry, JD_PHONE_CONFIRM,
  JD_PHONE_INPUT, runJdDomestic } from './jd-domestic-browser.mjs';
import { jdIconGeometry } from './jd-icon.mjs';

const number = 'JDJ146283975062', other = 'JDJ257394086173';
const pageUrl = 'https://www.jdl.com/orderSearch/';
const track = 'https://www.jdl.com/waybill/trackNoPin';
const proxy = 'https://api.jdl.com/waybillQuery/trackWaybill';
const verify = 'https://api.jdl.com/waybillQuery/needVerify';
const sessionUrl = 'https://www.jdl.com/ecology/getSession';
const trackNew = 'https://www.jdl.com/waybill/trackNoPinNew';
const trackNewApi = 'https://api.jdl.com/waybill/trackNoPinNew';
const checkUrl = 'https://api.jdl.com/batchQueryWaybillCheckResult';
const url = `${pageUrl}?waybillCodes=${number}`, capture = { captureResponses: [track, proxy] };
const captureNew = { captureResponses: [track, proxy, trackNew] };
const digits = '4821', digitsUrl = `${url}#trawl-phone-digits=${digits}`;
// CHECK's answers: the waybill may be searched without a phone, or the page asks for one.
const passed = { code: 0, success: true, fail: false, message: '', data: { allNotPassedByNoData: false, allPassed: true, allPassedByOwner: false,
  notPassedCodes: [], passedCodes: [number], traceId: 'PRIVATE' } };
const phone = { code: 0, success: true, fail: false, message: '', data: { allNotPassedByNoData: false, allPassed: false, allPassedByOwner: false,
  notPassedCodes: [number], passedCodes: [], traceId: 'PRIVATE' } };
const puzzle = { scene: 'data:image/png;base64,AA==', tip: 'data:image/png;base64,AQ==' };
// The puzzle each refresh displays: a new scene and prompt every time.
const puzzleAt = n => n ? { scene: `data:image/png;base64,S${n}==`, tip: `data:image/png;base64,T${n}==` } : puzzle;
const payloadNew = () => ({ code: 1, msg: 'PRIVATE', obj: { passedCodes: [number], trackData: [{ rawWaybillCode: number, receiverName: '示例收件人',
  traceAllVoList: [{ categoryName: 'In transit', traceVoList: [{ operateMessage: 'In transit', trackDay: '2026-04-03', trackTime: '12:00:00', phone: 'PRIVATE' }] }] }] } });
const payload = () => ({ code: 1, token: 'PRIVATE', obj: [{ rawWaybillCode: number, exists: true, receiverName: '示例收件人', map: 'PRIVATE',
  traceAllVoList: [{ categoryName: 'In transit', traceVoList: [{ operateMessage: 'In transit', trackDay: '2026-04-03', trackTime: '12:00:00',
    recipientName: 'PRIVATE', phone: 'PRIVATE', attachments: ['PRIVATE'] }] }] }] });

function fixture({ plan = { x: 30, y: 40 }, verified = true, restarted = false, wrongRequest = false, wrongSession = false, proof = 'PRIVATE-PROOF', body, status = 200, stale = false, plans, decline = 'unreadable', refreshStale = false, refreshSession = false,
  fresh = false, checked = passed, searched = {}, dialog = true, newSearch = trackNew } = {}) {
  body ??= fresh ? payloadNew() : payload();
  const state = { contexts: 0, closed: 0, plans: 0, clicks: 0, requests: 0, blocked: 0, started: 0, captures: [], refreshes: 0 };
  const listeners = new Map();
  const request = (target, method = 'GET', data) => ({ url: () => target, method: () => method, postDataJSON: () => data });
  const emit = async (target, value, code = 200, req = request(target)) => {
    listeners.get('response')?.({ request: () => req, url: () => target, status: () => code,
      body: async () => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value)) });
    await new Promise(resolve => setImmediate(resolve));
  };
  // The newer page: CHECK after the answer, then the search without a phone when CHECK lets it.
  const search = async (phoneLast4) => {
    if (phoneLast4 === undefined) await emit(checkUrl, checked, 200, request(checkUrl, 'POST', [{ waybillCodes: [number] }]));
    if (checked !== passed && phoneLast4 === undefined) return;
    const req = request(newSearch, 'POST', [{ waybillCodes: wrongRequest ? other : number, sessionId: wrongSession ? 'PRIVATE-OTHER' : 'PRIVATE-SESSION',
      verifyCode: proof, phoneLast4, groupFlag: true, ...searched }]);
    // The page's request reaches the service either way; only a watched address goes through the helper.
    if (!state.matcher(new URL(newSearch))) { state.unseen = true; return; }
    await state.route({ request: () => req,
      fallback: async () => { state.requests++; await emit(newSearch, body, status, req); },
      abort: async () => { state.blocked++; },
    });
  };
  const history = async () => {
    if (fresh) return search();
    const target = verified ? `${track}?${new URLSearchParams({ waybillCodes: wrongRequest ? other : number,
      sessionId: wrongSession ? 'PRIVATE-OTHER' : 'PRIVATE-SESSION', verifyCode: proof, type: '2', groupFlag: 'true' })}` : proxy;
    const req = request(target, verified ? 'GET' : 'POST', [{ waybillCodes: wrongRequest ? other : number, type: 2, pin: '' }]);
    await state.route({ request: () => req,
      fallback: async () => { state.requests++; await emit(target, body, status, req); },
      abort: async () => { state.blocked++; },
    });
  };
  const tab = {
    route: async (matcher, handler) => { state.route = handler; state.matcher = matcher; assert.equal(matcher(new URL(track)), true); },
    on: (event, fn) => listeners.set(event, fn), off: event => listeners.delete(event),
    goto: async target => {
      assert.equal(target, url); state.started++;
      if (!fresh) await emit(verify, { code: 1, obj: verified });
      if (verified) {
        await emit(sessionUrl, { code: 1, obj: 'PRIVATE-SESSION' });
        if (restarted) await emit(sessionUrl, { code: 1, obj: 'PRIVATE-RESTART' });
      } else await history();
      return { status: () => 200 };
    },
    evaluate: async fn => {
      if (fn === jdDisplayedPuzzle) { state.shown ??= Date.now(); return puzzleAt(refreshStale ? 0 : state.refreshes); }
      if (fn === jdRefreshGeometry) return { x: 500, y: 20 };
      if (fn === jdIconGeometry) return stale ? null : { x: 30, y: 40 };
      throw new Error('Unexpected page operation');
    },
    // The dialog that asks the last four digits of a phone.
    fill: async (selector, value) => {
      if (!dialog) throw new Error('No dialog');
      assert.equal(selector, JD_PHONE_INPUT); state.typed = value;
    },
    click: async selector => { assert.equal(selector, JD_PHONE_CONFIRM); state.confirmed = (state.confirmed ?? 0) + 1; await search(state.typed); },
    mouse: { click: async x => {
      if (x === 500) {
        state.refreshedAfter ??= Date.now() - state.shown;
        state.refreshes++;
        if (refreshSession) await emit(sessionUrl, { code: 1, obj: 'PRIVATE-NEW-SESSION' });
      } else { state.clicks++; await history(); }
    } },
  };
  const context = { newPage: async () => tab, close: async () => { state.closed++; } };
  const options = { url, capture: fresh ? captureNew : capture, tier: 3, maxTimeout: 8000, refreshDwellMs: 0,
    handle: { browser: { newContext: async () => { state.contexts++; return context; } } },
    installPolicy: async () => {}, locate: async (input, _signal, budget, report) => {
      const selected = plans ? plans[state.plans] : plan;
      state.plans++; assert.deepEqual(input, puzzleAt(state.refreshes)); assert.ok(budget <= 3000);
      report(selected ? 'planned' : decline); return selected;
    }, onVerification: event => state.captures.push(event) };
  return { state, options, tab };
}

test('the helper is scoped to whole JD waybills outside the international series and both official capture endpoints', () => {
  assert.equal(jdDomesticNumber(url, capture), number);
  for (const series of ['JD0146283975062', 'JDV146283975062', 'JDVA14628397506', 'JDAP14628397506', 'JDAZ14628397506', 'JDQ146283975062']) {
    assert.equal(jdDomesticNumber(url.replace(number, series), capture), series);
  }
  for (const target of [url + '&waybillCodes=' + other, url + '#extra', url.replace(number, 'JDW146283975062'),
    url.replace(number, 'JD14628397506'), url.replace(number, 'VG14628397506'),
    url.replace('www.jdl.com', 'example.test'), url.replace('www.jdl.com', 'user@www.jdl.com')]) assert.equal(jdDomesticNumber(target, capture), null);
  assert.equal(jdDomesticNumber(url, { captureResponses: [track] }), null);
});

test('abstention closes immediately without a click, refresh, tracking request or private output', async () => {
  const active = fixture({ plan: null });
  const result = await runJdDomestic(active.options);
  assert.equal(active.state.plans, 1); assert.equal(active.state.clicks, 0); assert.equal(active.state.requests, 0);
  assert.equal(active.state.refreshes, 0); assert.equal(active.state.closed, 1);
  assert.equal(result.capturedResponses[0].error, 'jd-domestic-unreadable');
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
});

test('foreground abstention logs only its rejected count without a tracking request', async () => {
  for (const count of [0, 59, 901, 3888, -1, 1.5, 60, 900, 3889, '901', undefined]) {
    const active = fixture({ plan: null });
    active.options.locate = async (_input, _signal, _budget, report) => { report('foreground', count); return null; };
    await runJdDomestic(active.options);
    const event = active.state.captures[0];
    assert.equal(event.analysis, 'foreground');
    if ([0, 59, 901, 3888].includes(count)) assert.equal(event.foregroundPixels, count);
    else assert.equal('foregroundPixels' in event, false);
    assert.equal(active.state.clicks, 0); assert.equal(active.state.requests, 0);
    assert.equal(active.state.refreshes, 0); assert.equal(active.state.closed, 1);
    assert.equal(JSON.stringify(event).includes('PRIVATE'), false);
    assert.equal(JSON.stringify(event).includes('image'), false);
  }
});

test('accepted original-session verification retains only the whole-bound tracking fields', async () => {
  const active = fixture(), result = await runJdDomestic(active.options);
  assert.equal(active.state.requests, 1); assert.equal(active.state.clicks, 1); assert.equal(active.state.closed, 1);
  assert.equal(result.capturedResponses[0].trackingNumberSubmitted, number);
  assert.deepEqual(JSON.parse(result.capturedResponses[0].body), jdDomesticReply(payload()));
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  assert.deepEqual(active.state.captures.map(x => x.outcome), ['response']);
});

test('a replacement guest session or stale image never submits tracking', async () => {
  for (const setup of [{ restarted: true }, { stale: true }]) {
    const active = fixture(setup), result = await runJdDomestic(active.options);
    assert.equal(active.state.requests, 0); assert.equal(active.state.clicks, 0); assert.equal(active.state.closed, 1);
    assert.equal(result.capturedResponses[0].body, null);
    assert.ok(result.durationMs < 500, 'Declined or changed state must not wait out the lookup budget');
  }
});

test('a mismatched tracking request is aborted instead of being captured', async () => {
  for (const setup of [{ wrongRequest: true }, { wrongSession: true }, { proof: '' }]) {
    const active = fixture(setup), result = await runJdDomestic(active.options);
    assert.equal(active.state.requests, 0); assert.equal(active.state.blocked, 1);
    assert.equal(result.capturedResponses[0].error, 'jd-domestic-verification_refused');
  }
});

test('only the service-selected no-verification branch can submit the official proxy query', async () => {
  const active = fixture({ verified: false }), result = await runJdDomestic(active.options);
  assert.equal(active.state.plans, 0); assert.equal(active.state.clicks, 0); assert.equal(active.state.requests, 1);
  assert.equal(result.capturedResponses[0].url, proxy);
});

test('HTTP refusal and malformed final bodies are retained, never rewritten as a successful history', async () => {
  for (const setup of [{ status: 403 }, { body: '<html>PRIVATE block</html>' }]) {
    const active = fixture(setup), result = await runJdDomestic(active.options);
    assert.equal(result.capturedResponses.length, 1);
    assert.equal(result.capturedResponses[0].status, setup.status ?? 200);
    assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
    if (setup.body) assert.match(result.capturedResponses[0].error, /not JSON/);
  }
});

test('a spent budget or cancelled caller opens no browser', async () => {
  const signal = AbortSignal.abort();
  for (const extra of [{ maxTimeout: 1000 }, { signal }]) {
    const active = fixture(), result = await runJdDomestic({ ...active.options, ...extra });
    assert.equal(active.state.contexts, 0); assert.equal(result.capturedResponses[0].error, 'jd-domestic-budget');
  }
});

test('cancelling a pending navigation returns promptly and closes its context', async () => {
  const active = fixture(), abort = new AbortController();
  let release, entered;
  const begun = new Promise(resolve => { entered = resolve; });
  active.tab.goto = async () => { entered(); return new Promise(resolve => { release = () => resolve({ status: () => 200 }); }); };
  const lookup = runJdDomestic({ ...active.options, signal: abort.signal });
  await begun; abort.abort();
  const result = await Promise.race([lookup, new Promise(resolve => setTimeout(resolve, 150, null))]);
  release(); await lookup;
  assert.ok(result, 'Cancellation must not wait for the navigation timeout');
  assert.equal(active.state.closed, 1); assert.equal(active.state.requests, 0);
});

test('a context created after caller cancellation is closed without opening a page', async () => {
  const active = fixture(), abort = new AbortController();
  const original = active.options.handle.browser.newContext;
  let release, entered;
  const begun = new Promise(resolve => { entered = resolve; });
  active.options.handle.browser.newContext = () => {
    entered(); return new Promise(resolve => { release = async () => resolve(await original()); });
  };
  const lookup = runJdDomestic({ ...active.options, signal: abort.signal });
  await begun; abort.abort();
  const result = await Promise.race([lookup, new Promise(resolve => setTimeout(resolve, 150, null))]);
  await release(); await lookup; await new Promise(resolve => setImmediate(resolve));
  assert.ok(result); assert.equal(active.state.closed, 1);
  assert.equal(active.state.started, 0); assert.equal(active.state.requests, 0);
});


test('a visual abstention refreshes in the same session and captures accepted history', async () => {
  const active = fixture({ plans: [null, { x: 30, y: 40 }], decline: 'ambiguous' });
  const result = await runJdDomestic({ ...active.options, maxTimeout: 40000 });
  assert.equal(active.state.plans, 2); assert.equal(active.state.refreshes, 1);
  assert.equal(active.state.started, 1); assert.equal(active.state.contexts, 1); assert.equal(active.state.closed, 1);
  assert.equal(active.state.clicks, 1); assert.equal(active.state.requests, 1);
  assert.equal(JSON.parse(result.capturedResponses[0].body).obj[0].rawWaybillCode, number);
  assert.deepEqual(active.state.captures[0].attempts, ['ambiguous', 'planned']);
  assert.equal(active.state.captures[0].puzzles, 2);
});

test('a fourth puzzle is answered after three refreshes in the same session', async () => {
  const active = fixture({ plans: [null, null, null, { x: 30, y: 40 }], decline: 'foreground' });
  const result = await runJdDomestic({ ...active.options, maxTimeout: 40000 });
  assert.equal(active.state.plans, 4); assert.equal(active.state.refreshes, 3);
  assert.equal(active.state.started, 1); assert.equal(active.state.contexts, 1);
  assert.equal(active.state.clicks, 1); assert.equal(active.state.requests, 1);
  assert.equal(JSON.parse(result.capturedResponses[0].body).obj[0].rawWaybillCode, number);
  assert.deepEqual(active.state.captures[0].attempts, ['foreground', 'foreground', 'foreground', 'planned']);
  assert.equal(active.state.captures[0].refreshes, 3);
});

test('a refresh waits a second after its puzzle appeared', async () => {
  const active = fixture({ plans: [null, { x: 30, y: 40 }], decline: 'ambiguous' });
  await runJdDomestic({ ...active.options, maxTimeout: 40000, refreshDwellMs: undefined });
  assert.equal(active.state.refreshes, 1); assert.equal(active.state.requests, 1);
  assert.ok(active.state.refreshedAfter >= 990, `refreshed after ${active.state.refreshedAfter} ms`);
});

test('four visual abstentions stop after three refreshes without submitting an answer', async () => {
  for (const decline of ['foreground', 'matching', 'ambiguous']) {
    const active = fixture({ plan: null, decline });
    const result = await runJdDomestic({ ...active.options, maxTimeout: 40000 });
    assert.equal(active.state.plans, 4); assert.equal(active.state.refreshes, 3);
    assert.equal(active.state.clicks, 0); assert.equal(active.state.requests, 0); assert.equal(active.state.closed, 1);
    assert.equal(result.capturedResponses[0].error, 'jd-domestic-unreadable');
  }
});

test('worker failures and insufficient headroom never refresh', async () => {
  for (const decline of ['capacity', 'cancelled', 'timeout', 'worker_error', 'input_or_budget', 'image', 'geometry', 'unreadable']) {
    const active = fixture({ plan: null, decline });
    await runJdDomestic({ ...active.options, maxTimeout: 40000 });
    assert.equal(active.state.plans, 1); assert.equal(active.state.refreshes, 0); assert.equal(active.state.closed, 1);
  }
  const active = fixture({ plan: null, decline: 'ambiguous' });
  await runJdDomestic({ ...active.options, maxTimeout: 13000 });
  assert.equal(active.state.plans, 1); assert.equal(active.state.refreshes, 0);
});

test('a session replacement during refresh prevents a second analysis or answer', async () => {
  const active = fixture({ plan: null, decline: 'ambiguous', refreshSession: true });
  const result = await runJdDomestic({ ...active.options, maxTimeout: 40000 });
  assert.equal(active.state.plans, 1); assert.equal(active.state.refreshes, 1); assert.equal(active.state.clicks, 0);
  assert.equal(result.capturedResponses[0].error, 'jd-domestic-guest_session_changed');
});

test('a stale generation cannot start a second analysis and cancellation closes promptly', async () => {
  const active = fixture({ plan: null, decline: 'ambiguous', refreshStale: true }), abort = new AbortController();
  const evaluate = active.tab.evaluate;
  let staleReads = 0;
  active.tab.evaluate = async fn => {
    if (fn === jdDisplayedPuzzle && active.state.refreshes && ++staleReads === 3) abort.abort();
    return evaluate(fn);
  };
  const result = await runJdDomestic({ ...active.options, maxTimeout: 40000, signal: abort.signal });
  assert.equal(active.state.plans, 1); assert.equal(active.state.refreshes, 1); assert.equal(active.state.clicks, 0);
  assert.equal(active.state.closed, 1); assert.equal(result.capturedResponses[0].error, 'jd-domestic-budget');
  assert.ok(result.durationMs < 1000);
});

test('a submitted answer is never refreshed after a tracking refusal', async () => {
  const active = fixture({ status: 403 });
  const result = await runJdDomestic({ ...active.options, maxTimeout: 40000 });
  assert.equal(result.capturedResponses[0].status, 403);
  assert.equal(active.state.plans, 1); assert.equal(active.state.refreshes, 0); assert.equal(active.state.clicks, 1);
});


test('an unchanged puzzle expires its refresh wait without a second analysis', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const active = fixture({ plan: null, decline: 'ambiguous', refreshStale: true });
  const evaluate = active.tab.evaluate;
  active.tab.evaluate = async fn => {
    const value = await evaluate(fn);
    if (fn === jdDisplayedPuzzle && active.state.refreshes) t.mock.timers.tick(5001);
    return value;
  };
  const result = await runJdDomestic({ ...active.options, maxTimeout: 40000 });
  assert.equal(result.capturedResponses[0].error, 'jd-domestic-stale_puzzle');
  assert.equal(active.state.plans, 1); assert.equal(active.state.refreshes, 1);
  assert.equal(active.state.clicks, 0); assert.equal(active.state.closed, 1);
});

test('the newer adapter lists the new search third; any other list is refused', () => {
  assert.equal(jdDomesticNumber(url, captureNew), number);
  for (const list of [[track, proxy, sessionUrl], [track, proxy, trackNew, trackNew], [proxy, track, trackNew], [track, trackNew]]) {
    assert.equal(jdDomesticNumber(url, { captureResponses: list }), null);
  }
});

test('the page that opens the puzzle at once searches without a phone once CHECK lets it', async () => {
  const active = fixture({ fresh: true }), result = await runJdDomestic(active.options);
  assert.equal(active.state.clicks, 1); assert.equal(active.state.requests, 1); assert.equal(active.state.closed, 1);
  const [entry] = result.capturedResponses;
  assert.equal(entry.url, trackNew); assert.equal(entry.trackingNumberSubmitted, number);
  assert.deepEqual(JSON.parse(entry.body), jdDomesticReply(payloadNew()));
  assert.equal(JSON.parse(entry.body).obj.trackData[0].traceAllVoList[0].traceVoList[0].operateMessage, 'In transit');
  assert.equal(JSON.parse(entry.body).obj.trackData[0].receiverName, '示例收件人');
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  assert.deepEqual(active.state.captures.map(x => [x.outcome, x.check]), [['response', 'passed']]);
});

test('a waybill CHECK keeps for the last digits of a phone ends at once without a search', async () => {
  const active = fixture({ fresh: true, checked: phone }), result = await runJdDomestic({ ...active.options, maxTimeout: 40000 });
  assert.equal(active.state.clicks, 1); assert.equal(active.state.requests, 0); assert.equal(active.state.closed, 1);
  assert.equal(result.capturedResponses[0].error, 'jd-domestic-phone_required');
  assert.ok(result.durationMs < 1000, 'The phone dialog must not wait out the lookup budget');
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  assert.equal(active.state.captures[0].check, 'phone');
});

test('the new search is aborted unless it carries the whole waybill, the session, the proof and no phone', async () => {
  for (const setup of [{ wrongRequest: true }, { wrongSession: true }, { proof: '' }, { searched: { phoneLast4: '0000' } },
    { searched: { pin: 'PRIVATE' } }, { searched: { groupFlag: false } }]) {
    const active = fixture({ fresh: true, ...setup }), result = await runJdDomestic(active.options);
    assert.equal(active.state.requests, 0); assert.equal(active.state.blocked, 1);
    assert.equal(result.capturedResponses[0].error, 'jd-domestic-verification_refused');
  }
});

test('an adapter that does not capture the new search never lets it through', async () => {
  const active = fixture({ fresh: true });
  const result = await runJdDomestic({ ...active.options, capture });
  assert.equal(active.state.requests, 0); assert.equal(active.state.blocked, 1);
  assert.equal(result.capturedResponses[0].error, 'jd-domestic-verification_refused');
});

test('CHECK answers only for the request of the whole waybill alone', () => {
  assert.equal(jdCheckAnswer([{ waybillCodes: [number] }], passed, number), 'passed');
  assert.equal(jdCheckAnswer([{ waybillCodes: [number] }], phone, number), 'phone');
  assert.equal(jdCheckAnswer([{ waybillCodes: [number] }], { ...phone, data: { ...phone.data, allNotPassedByNoData: true } }, number), 'passed');
  for (const body of [[{ waybillCodes: [other] }], [{ waybillCodes: [number, other] }], [{ packageCodes: [number] }], [{ waybillCodes: [number], phoneLast4: '' }], {}]) {
    assert.equal(jdCheckAnswer(body, passed, number), null);
  }
  for (const reply of [{ ...passed, success: false }, { success: true, data: { passedCodes: [other], notPassedCodes: [other] } }, null]) {
    assert.equal(jdCheckAnswer([{ waybillCodes: [number] }], reply, number), null);
  }
});

test('phone digits come only as four digits in the fragment, for the new search alone', () => {
  assert.equal(jdPhoneDigits(digitsUrl), digits); assert.equal(jdDomesticNumber(digitsUrl, captureNew), number);
  assert.equal(jdDomesticNumber(digitsUrl, capture), null);
  for (const hash of ['#trawl-phone-digits=482', '#trawl-phone-digits=48210', '#trawl-phone-digits=48a1', `#trawl-phone-digits=${digits}&x=1`, '#extra']) {
    assert.equal(jdPhoneDigits(url + hash), undefined, hash); assert.equal(jdDomesticNumber(url + hash, captureNew), null, hash);
  }
});

test('given phone digits answer the dialog once, and no log or address keeps them', async () => {
  const active = fixture({ fresh: true, checked: phone });
  const result = await runJdDomestic({ ...active.options, url: digitsUrl, maxTimeout: 40000 });
  assert.equal(active.state.typed, digits); assert.equal(active.state.confirmed, 1);
  assert.equal(active.state.requests, 1); assert.equal(active.state.blocked, 0); assert.equal(active.state.closed, 1);
  const [entry] = result.capturedResponses;
  assert.equal(entry.phoneDigitsSubmitted, true); assert.equal(entry.trackingNumberSubmitted, number);
  assert.deepEqual(JSON.parse(entry.body).obj.passedCodes, [number]);
  assert.equal(result.effectiveUrl, url);
  assert.equal(JSON.stringify(result).includes(digits), false); assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  assert.equal(JSON.stringify(active.state.captures).includes(digits), false);
  assert.deepEqual(active.state.captures.map(x => [x.outcome, x.check, x.digitsTyped]), [['response', 'phone', true]]);
});

test('the new search at the address the page uses now is let out under the same terms and handed over under the captured one', async () => {
  const active = fixture({ fresh: true, checked: phone, newSearch: trackNewApi });
  const result = await runJdDomestic({ ...active.options, url: digitsUrl, maxTimeout: 40000 });
  assert.equal(active.state.unseen, undefined); assert.equal(active.state.requests, 1); assert.equal(active.state.blocked, 0);
  const [entry] = result.capturedResponses;
  assert.equal(entry.url, trackNew); assert.equal(entry.phoneDigitsSubmitted, true);
  assert.deepEqual(JSON.parse(entry.body).obj.passedCodes, [number]);
  assert.ok(result.durationMs < 2000);
  const other = fixture({ fresh: true, newSearch: trackNewApi, wrongRequest: true });
  await runJdDomestic(other.options); assert.equal(other.state.requests, 0); assert.equal(other.state.blocked, 1);
});

test('refused phone digits end the lookup with the page\'s verdict and no second try', async () => {
  const active = fixture({ fresh: true, checked: phone, body: { code: 1, msg: 'PRIVATE', obj: { trackData: null, passedCodes: [],
    notPassedCodes: [number, 'PRIVATE'], allNotPassedByNoData: false, allPassedByOwner: false } } });
  const result = await runJdDomestic({ ...active.options, url: digitsUrl, maxTimeout: 40000 });
  assert.equal(active.state.confirmed, 1); assert.equal(active.state.requests, 1);
  const [entry] = result.capturedResponses;
  assert.equal(entry.phoneDigitsSubmitted, true);
  assert.deepEqual(JSON.parse(entry.body), { code: 1, obj: { passedCodes: [], notPassedCodes: [number], allNotPassedByNoData: false } });
  assert.ok(result.durationMs < 2000);
});

test('a waybill CHECK lets through is searched without the digits it was given', async () => {
  const active = fixture({ fresh: true }), result = await runJdDomestic({ ...active.options, url: digitsUrl });
  assert.equal(active.state.typed, undefined); assert.equal(active.state.requests, 1);
  assert.equal('phoneDigitsSubmitted' in result.capturedResponses[0], false);
});

test('a search with other digits than the given ones is aborted, and a missing dialog sends nothing', async () => {
  const active = fixture({ fresh: true, checked: phone, searched: { phoneLast4: '1111' } });
  const result = await runJdDomestic({ ...active.options, url: digitsUrl, maxTimeout: 40000 });
  assert.equal(active.state.requests, 0); assert.equal(active.state.blocked, 1);
  assert.equal(result.capturedResponses[0].error, 'jd-domestic-verification_refused');
  const absent = fixture({ fresh: true, checked: phone, dialog: false });
  const without = await runJdDomestic({ ...absent.options, url: digitsUrl, maxTimeout: 40000 });
  assert.equal(absent.state.requests, 0); assert.equal(absent.state.closed, 1);
  assert.equal(without.capturedResponses[0].error, 'jd-domestic-phone_dialog');
});

test('a browser that never opens a context is replaced', async () => {
  const stopped = fixture(), asked = [];
  stopped.options.handle.browser.newContext = () => new Promise(() => {});
  stopped.options.handle.requestBrowserReplacement = reason => { asked.push(reason); };
  await runJdDomestic({ ...stopped.options, signal: AbortSignal.timeout(20) });
  assert.deepEqual(asked, ['JD domestic context arrived after its deadline']);
  const fine = fixture(); fine.options.handle.requestBrowserReplacement = reason => { asked.push(reason); };
  await runJdDomestic(fine.options); assert.equal(asked.length, 1);
});

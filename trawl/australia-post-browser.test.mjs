import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { australiaPostBrowserRequest, australiaPostProxyAllows, pointerPath, runAustraliaPostBrowser, SLIDER_MIN_MS, solveAustraliaPostSlider, VISITOR_MAX_AGE_MS } from './australia-post-browser.mjs';

const number = '7T0000000000000000001';
const url = `https://auspost.com.au/mypost/track/details/${number}`;
const api = `https://digitalapi.auspost.com.au/shipments-gateway/v1/watchlist/shipments?trackingIds=${number}`;
const capture = { captureResponses: [api], settleTimeout: 20 };

test('dedicated context only serves the exact Australia Post page and one query', () => {
  assert.equal(australiaPostBrowserRequest(url, capture), true);
  for (const candidate of [url + '?extra=1', url + '#test', url.replace('auspost.com.au', 'example.test'),
    url.replace(number, 'LETTERSLETTERS'), url.replace('/details/', '/search/'),
    url.replace('https://', 'https://user:password@')]) {
    assert.equal(australiaPostBrowserRequest(candidate, capture), false);
  }
  assert.equal(australiaPostBrowserRequest(url, { captureResponses: [api, 'https://example.test'] }), false);
  assert.equal(australiaPostBrowserRequest(url, { captureResponses: [api + 'OTHER'] }), false);
});

function fixture() {
  const handlers = {};
  const emit = async (event, value) => { for (const handler of handlers[event] ?? []) await handler(value); };
  const state = { closed: 0, counted: 0, replacements: 0, policy: 0, detached: 0, options: undefined, routes: [], evaluated: [] };
  const body = JSON.stringify([{ trackingIds: [number], status: 200, shipment: { articles: [{ articleId: number }] } }]);
  const page = {
    on(event, handler) { (handlers[event] ??= []).push(handler); }, off() { state.detached++; },
    route: async (pattern, handler) => { state.routes.push({ pattern, handler }); },
    goto: async () => ({ status: () => 200 }), content: async () => '<html>Australia Post</html>', url: () => url,
    evaluate: async (_callback, args) => {
      if (!args) return 'synthetic-browser';
      state.evaluated.push(args);
      await emit('response', { url: () => api, status: () => 200, request: () => ({ method: () => 'GET' }),
        headers: () => ({ 'content-type': 'application/json' }), body: async () => Buffer.from(body) });
    },
  };
  const context = { newPage: async () => page, close: async () => { state.closed++; } };
  const handle = { browser: { newContext: async options => { state.options = options; return context; } },
    noteTemporaryContext: () => { state.counted++; }, requestBrowserReplacement: () => { state.replacements++; } };
  const options = { url, handle, tier: 3, maxTimeout: 1000, capture,
    locale: 'de-DE', installPolicy: async () => { state.policy++; } };
  return { options, context, page, handle, state, emit };
}

test('uses a fresh scoped locale context, preserves outbound policy, returns actual capture and closes', async () => {
  const { options, state } = fixture();
  const result = await runAustraliaPostBrowser(options);
  assert.equal(result.status, 'success');
  assert.deepEqual(state.options, { viewport: null, locale: 'de-DE' });
  assert.equal(state.policy, 1);
  assert.equal(state.counted, 1);
  assert.equal(state.closed, 1);
  assert.equal(state.replacements, 0);
  assert.ok(state.detached > 0);
  assert.equal(result.capturedResponses[0].url, api);
  assert.deepEqual(result.cookies, []);
  assert.equal(result.statusCode, 200);
  assert.equal(state.routes.length, 0);
});

test('cached and fresh tiers use the same isolated context path', async () => {
  for (const tier of [2, 3]) {
    const { options, state } = fixture();
    const result = await runAustraliaPostBrowser({ ...options, tier, locale: 'en-GB' });
    assert.equal(result.tier, tier);
    assert.equal(state.options.locale, 'en-GB');
    assert.equal(state.closed, 1);
  }
});

test('closes on failed or timed-out navigation and does not expose arbitrary error text', async () => {
  for (const hanging of [false, true]) {
    const { options, page, state } = fixture();
    page.goto = () => hanging ? new Promise(() => {}) : Promise.reject(new Error('PRIVATE_TEST_ERROR'));
    const result = await runAustraliaPostBrowser({ ...options, maxTimeout: 10 });
    assert.equal(result.status, 'error');
    assert.equal(JSON.stringify(result).includes('PRIVATE_TEST_ERROR'), false);
    assert.equal(state.closed, 1);
  }
});

test('closes a context that finishes creation after its request deadline', async () => {
  const { options, handle, context, state } = fixture();
  let release;
  handle.browser.newContext = () => new Promise(resolve => { release = resolve; });
  const result = await runAustraliaPostBrowser({ ...options, maxTimeout: 5 });
  assert.equal(result.status, 'error');
  release(context);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(state.closed, 1);
});

test('asks the pool to replace a browser when context cleanup fails', async () => {
  const { options, context, state } = fixture();
  context.close = () => Promise.reject(new Error('cleanup failed'));
  const result = await runAustraliaPostBrowser(options);
  assert.equal(result.status, 'success');
  assert.equal(state.replacements, 1);
});

test('injected proxy context keeps its options and owns the temporary-context count', async () => {
  const { options, handle, state } = fixture();
  const proxyOptions = { viewport: null, proxy: { server: 'http://proxy.example' } };
  const result = await runAustraliaPostBrowser({ ...options, openContext: async () => {
    const created = await handle.browser.newContext(proxyOptions);
    handle.noteTemporaryContext();
    return created;
  } });
  assert.equal(result.status, 'success');
  assert.deepEqual(state.options, proxyOptions);
  assert.equal(state.counted, 1);
  assert.equal(state.closed, 1);
  assert.equal(state.policy, 1);
  assert.equal(state.replacements, 0);
  assert.equal(state.routes.length, 1);
  const routed = [];
  const route = (address, type) => ({ request: () => request(address, type),
    fallback: async () => { routed.push('fallback'); }, abort: async reason => { routed.push(reason); } });
  await state.routes[0].handler(route(url, 'document'));
  await state.routes[0].handler(route('https://auspost.com.au/content/logo.png', 'image'));
  assert.deepEqual(routed, ['fallback', 'blockedbyclient']);
});

test('a proxied page loads everything when its filter is switched off', async () => {
  const { options, handle, state } = fixture();
  const result = await runAustraliaPostBrowser({ ...options, filterProxied: false,
    openContext: async () => handle.browser.newContext({ viewport: null, proxy: { server: 'http://proxy.example' } }) });
  assert.equal(result.status, 'success');
  assert.equal(state.routes.length, 0);
  assert.equal(state.closed, 1);
});

const request = (address, type, navigation = type === 'document') => ({
  url: () => address, resourceType: () => type, isNavigationRequest: () => navigation });

test('a proxied page loads only its document, the bot check, the tracking request and an unread module', () => {
  const module = 'https://auspost.com.au/mypost/track/assets/index-unread.js';
  for (const [address, type, navigation] of [[url, 'document'], ['https://dd.auspost.com.au/tags.js', 'script'],
    ['https://dd.auspost.com.au/js/', 'xhr'], ['https://ct.captcha-delivery.com/i.js', 'script'],
    ['https://geo.captcha-delivery.com/interstitial/', 'document', false], [api, 'fetch'], [module, 'script']]) {
    assert.equal(australiaPostProxyAllows(request(address, type, navigation), url), true, address);
  }
  for (const [address, type, navigation] of [[url, 'document', false], [url + '/', 'document'],
    ['https://welcome.auspost.com.au/authorize', 'document'], ['https://geo.captcha-delivery.com:8443/captcha/', 'document'],
    ['https://captcha-delivery.com.other.test/i.js', 'script'], ['https://othercaptcha-delivery.com/i.js', 'script'],
    ['https://auspost.com.au/mypost/track/assets/index-71370bcf.css', 'stylesheet'],
    ['https://auspost.com.au/mypost/auspoststaticassets/assets/fonts/APTypeProText-Bold.woff2', 'font'],
    ['https://auspost.com.au/auth0-ui-integration-module/module.js', 'script'], [module + '?v=1', 'script'],
    [module.replace('https:', 'http:'), 'script'], ['https://assets.adobedtm.com/satelliteLib.js', 'script'],
    ['https://auspost.my.site.com/ESWReceiverWeb/chat.js', 'script'], ['https://bam.nr-data.net/events', 'xhr'],
    ['https://digitalapi.auspost.com.au/other', 'fetch'], ['https://user:pass@dd.auspost.com.au/tags.js', 'script'], ['not a url', 'script']]) {
    assert.equal(australiaPostProxyAllows(request(address, type, navigation), url), false, address);
  }
});

test('a proxied page stops loading the application module once its key has been read', async () => {
  const { options, handle, emit, page, state } = fixture();
  const modulePath = '/mypost/track/assets/index-read-once.js';
  const module = `https://auspost.com.au${modulePath}`;
  page.goto = async () => {
    await emit('response', { url: () => module, status: () => 200, request: () => ({ method: () => 'GET' }),
      headers: () => ({ 'content-type': 'application/javascript' }), body: async () => Buffer.from('a={shipmentsGateway:"synthetic-public-client-config"}') });
    return { status: () => 200 };
  };
  assert.equal(australiaPostProxyAllows(request(module, 'script'), url), true);
  const result = await runAustraliaPostBrowser({ ...options, openContext: async () => {
    handle.noteTemporaryContext(); return handle.browser.newContext({ viewport: null });
  } });
  assert.equal(result.status, 'success');
  assert.equal(state.evaluated[0].clients[modulePath], 'synthetic-public-client-config');
  assert.equal(australiaPostProxyAllows(request(module, 'script'), url), false);
  assert.equal(australiaPostProxyAllows(request(module.replace('read-once', 'next-release'), 'script'), url), true);
});

test('a rejected factory cannot open a direct context or expose its message', async () => {
  const { options, handle, state } = fixture();
  handle.browser.newContext = () => { throw new Error('Direct fallback is forbidden'); };
  const result = await runAustraliaPostBrowser({ ...options, openContext: async () => {
    throw new Error('PRIVATE_PROXY_FACTORY_ERROR');
  } });
  assert.equal(result.status, 'error');
  assert.equal(state.counted, 0);
  assert.equal(state.options, undefined);
  assert.equal(JSON.stringify(result).includes('PRIVATE_PROXY_FACTORY_ERROR'), false);
});

test('cancellation closes an injected context that completes after the cancelled read', async () => {
  const { options, context, handle, state } = fixture();
  const controller = new AbortController();
  let release;
  const result = runAustraliaPostBrowser({ ...options, signal: controller.signal,
    openContext: () => new Promise(resolve => { release = () => {
      handle.noteTemporaryContext(); resolve(context);
    }; }) });
  controller.abort();
  assert.equal((await result).status, 'error');
  assert.equal(state.closed, 0);
  release();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(state.counted, 1);
  assert.equal(state.closed, 1);
  assert.equal(state.policy, 0);
});

test('a pre-aborted proxy read never invokes its context factory', async () => {
  const { options, state } = fixture();
  const controller = new AbortController();
  controller.abort();
  let opens = 0;
  const result = await runAustraliaPostBrowser({ ...options, signal: controller.signal,
    openContext: async () => { opens++; throw new Error('Cancelled factory'); } });
  assert.equal(result.status, 'error');
  assert.equal(opens, 0);
  assert.equal(state.counted, 0);
  assert.equal(state.closed, 0);
});

test('in-flight proxy cancellation closes the context and detaches capture', async () => {
  const { options, context, page, handle, state } = fixture();
  const controller = new AbortController();
  page.goto = () => new Promise(() => {});
  const result = runAustraliaPostBrowser({ ...options, signal: controller.signal,
    openContext: async () => { handle.noteTemporaryContext(); return context; } });
  setTimeout(() => controller.abort(), 5);
  assert.equal((await result).status, 'error');
  assert.equal(state.closed, 1);
  assert.equal(state.counted, 1);
  assert.ok(state.detached > 0);
});

test('proxy-only custom state stays generic without changing default request eligibility', () => {
  for (const options of [{ cookies: [{ name: 'fixture', value: 'opaque' }] },
    { sessionStorage: new Map([['fixture', 'opaque']]) }, { sessionPage: {} },
    { contentWaitForSelector: '#fixture-ready' }, { followMetaRefresh: true }]) {
    assert.equal(australiaPostBrowserRequest(url, { ...capture, ...options }, { proxied: true }), false);
    assert.equal(australiaPostBrowserRequest(url, { ...capture, ...options }), true);
  }
  assert.equal(australiaPostBrowserRequest(url, { ...capture, cookies: [], sessionStorage: new Map() }, { proxied: true }), true);
});

test('an exhausted or invalid budget cannot open an injected context', async () => {
  for (const maxTimeout of [0, -1, Infinity, NaN]) {
    const { options, state } = fixture(); let opened = 0;
    const answer = await runAustraliaPostBrowser({ ...options, maxTimeout,
      openContext: async () => { opened++; throw new Error('Unexpected context'); } });
    assert.equal(answer.status, 'error'); assert.equal(opened, 0); assert.equal(state.counted, 0);
  }
});

// DataDome's refusal of the tracking request in its public JSON shape, with synthetic session values.
const refusal = (path, verdict) => JSON.stringify({ url: `https://geo.captcha-delivery.com/${path}/?initialCid=synthetic&cid=synthetic${verdict ? `&t=${verdict}` : ''}` });
function refuseAndHold(state, emit, body) {
  return async (_callback, args) => {
    if (!args) return 'synthetic-browser';
    state.evaluated.push(args);
    await emit('response', { url: () => api, status: () => 403, request: () => ({ method: () => 'GET' }),
      headers: () => ({ 'content-type': 'application/json;charset=utf-8', 'content-length': String(body.length) }),
      body: async () => Buffer.from(body) });
    // DataDome's tag holds the refused request while its challenge shows.
    return new Promise(() => {});
  };
}
function warnings() {
  const lines = [];
  const spy = mock.method(console, 'warn', line => { lines.push(String(line)); });
  return { lines, restore: () => spy.mock.restore() };
}

test('a block DataDome holds returns the captured refusal at once, without waiting for the held request', async () => {
  const { options, page, state, emit } = fixture();
  page.evaluate = refuseAndHold(state, emit, refusal('captcha', 'bv'));
  page.goto = async () => { await emit('requestfinished', { url: () => 'https://dd.auspost.com.au/js/' }); return { status: () => 200 }; };
  const log = warnings();
  try {
    const result = await runAustraliaPostBrowser({ ...options, maxTimeout: 5000 });
    assert.equal(result.status, 'success');
    assert.ok(result.durationMs < 2000);
    assert.deepEqual(result.capturedResponses.map(row => [row.status, row.body]), [[403, null]]);
    assert.equal(state.closed, 1);
    const [line, ...rest] = log.lines.map(text => JSON.parse(text)).filter(row => row.event === 'australia-post.refusal');
    assert.equal(rest.length, 0);
    const { durationMs, heldMs, ...fields } = line;
    assert.ok(durationMs < 2000 && heldMs >= 0);
    assert.deepEqual(fields, { level: 'warn', event: 'australia-post.refusal', host: 'auspost.com.au', status: 'success',
      phase: 'response_metadata', proxied: false, kept: false, api: '403', report: 'answered', key: 'none', refusal: 'block', ended: 'at_once' });
    assert.doesNotMatch(log.lines.join('\n'), new RegExp(`${number}|synthetic`));
  } finally { log.restore(); }
});

test('a deadline in capture preparation names what the capture saw', async () => {
  for (const [body, words] of [[undefined, 'api=none; report=none; key=none; refusal=none'],
    [refusal('interstitial'), 'api=403; report=none; key=none; refusal=device_check']]) {
    const { options, page, state, emit } = fixture();
    page.evaluate = body ? refuseAndHold(state, emit, body)
      : async (_callback, args) => args ? new Promise(() => {}) : 'synthetic-browser';
    const log = warnings();
    try {
      const result = await runAustraliaPostBrowser({ ...options, maxTimeout: 800 });
      assert.equal(result.status, 'error');
      assert.equal(result.reason, `Australia Post browser budget exhausted (phase=capture_preparation; ${words})`);
      assert.equal(result.diagnostic.phase, 'capture_preparation');
      assert.equal(result.diagnostic.refusal, body ? 'device_check' : 'none');
      assert.equal(state.closed, 1);
      const lines = log.lines.map(text => JSON.parse(text)).filter(row => row.event === 'australia-post.refusal');
      assert.equal(lines.length, body ? 1 : 0);
      if (body) {
        assert.equal(lines[0].status, 'error');
        assert.equal(lines[0].refusal, 'device_check');
        assert.equal(Object.hasOwn(lines[0], 'ended'), false);
      }
      assert.doesNotMatch(JSON.stringify(result) + log.lines.join('\n'), new RegExp(`${number}|synthetic`));
    } finally { log.restore(); }
  }
});

// DataDome's slider widget as the drag sees it: a frame on geo.captcha-delivery.com, its handle and target, and the
// pass flag its markup sets. `verdict` says what the widget does once the handle is let go.
function sliderPage({ verdict = 'passed', puzzle = false, frameUrl = 'https://geo.captcha-delivery.com/captcha/?initialCid=synthetic&t=fe',
  failMove = false } = {}) {
  const events = [];
  let released = false;
  const boxes = { '#captcha__element div.slider': { x: 460, y: 394, width: 63, height: 40 },
    '#captcha__element div.sliderTarget': { x: 682, y: 394, width: 63, height: 40 } };
  const frame = {
    url: () => frameUrl,
    isDetached: () => released && verdict === 'detached',
    evaluate: async () => puzzle,
    locator: selector => ({ first() { return this; },
      isVisible: async () => selector in boxes,
      boundingBox: async () => boxes[selector] ?? null,
      count: async () => selector.startsWith('#analyticsCaptchaPassed') && released && verdict === 'passed' ? 1 : 0,
      textContent: async () => released && verdict === 'restricted' ? 'Access is temporarily restricted' : 'Slide right to secure your access' }),
  };
  const page = {
    frames: () => [{ url: () => 'https://auspost.com.au/mypost/track/details/synthetic' }, ...(verdict === 'detached' && released ? [] : [frame])],
    mouse: {
      move: async (x, y) => { if (failMove && events.some(([kind]) => kind === 'down')) throw new Error('PRIVATE_MOVE'); events.push(['move', x, y]); },
      down: async () => { events.push(['down']); },
      up: async () => { events.push(['up']); released = true; },
    },
  };
  return { page, events };
}
const quick = { pause: async () => {}, pace: { frame: 20, look: [0, 0], hover: [0, 0], hold: [0, 0], release: [0, 0], verdict: 50, step: [0, 0] } };

test('drags DataDome\'s slider along a path of its own, from elsewhere onto the handle and across to its target', async () => {
  for (const verdict of ['passed', 'detached']) {
    for (const seed of [0.1, 0.5, 0.9]) {
      const { page, events } = sliderPage({ verdict });
      let draw = seed;
      const random = () => (draw = (draw * 9301 + 49297) % 233280 / 233280);
      assert.equal(await solveAustraliaPostSlider(page, { timeoutMs: 5000, random, ...quick }), 'passed');
      const down = events.findIndex(([kind]) => kind === 'down');
      const before = events.slice(0, down), during = events.slice(down + 1, -1);
      assert.deepEqual(events.at(-1), ['up']);
      assert.ok(before.length >= 10 && during.length >= 24 && [...before, ...during].every(([kind]) => kind === 'move'));
      const [, grabX, grabY] = before.at(-1), [, dropX] = during.at(-1);
      // The pointer comes from outside the handle, is pressed inside it and lets go with the handle's centre over the target's.
      assert.ok(!(before[0][1] > 460 && before[0][1] < 523 && before[0][2] > 394 && before[0][2] < 434));
      assert.ok(grabX > 460 && grabX < 523 && grabY > 394 && grabY < 434);
      assert.ok(Math.abs(dropX - grabX - 222) < 1e-9);
      // Along the track it stays on the track's line, never more than a few pixels past the target.
      assert.ok(during.every(([, x, y]) => x >= grabX - 1 && x <= dropX + 8 && Math.abs(y - grabY) <= 6));
    }
  }
});

test('a hand\'s pointer path ends at its destination, eased, bowed and unsteady only between its ends', () => {
  const path = pointerPath({ x: 0, y: 0 }, { x: 100, y: 0 }, { steps: 10, ease: t => t * t, bend: 5, wobble: 0, random: () => 0.5 });
  assert.equal(path.length, 10);
  assert.deepEqual(path.at(-1), { x: 100, y: 0 });
  assert.ok(Math.abs(path[0].x - 1) < 1e-9 && Math.abs(path[4].x - 25) < 1e-9);
  assert.ok(Math.abs(path[4].y - 5) < 1e-9 && path.every(({ y }) => y >= 0 && y <= 5));
  assert.deepEqual(pointerPath({ x: 3, y: 4 }, { x: 3, y: 4 }, { steps: 1 }), [{ x: 3, y: 4 }]);
});

test('reports a slider turned away, restricted, missing or shown as a picture, and always lets the button go', async () => {
  // The kinds of pointer events after the last move before the button went down.
  const pressing = events => events.slice(events.findLastIndex(([kind], index) => kind === 'move' && events[index + 1]?.[0] === 'down') + 1)
    .map(([kind]) => kind).filter((kind, index, kinds) => kind !== 'move' || kinds[index - 1] !== 'move');
  for (const [options, outcome, kinds] of [[{ verdict: 'stays' }, 'failed', ['down', 'move', 'up']],
    [{ verdict: 'restricted' }, 'restricted', ['down', 'move', 'up']],
    [{ failMove: true }, 'failed', ['down', 'up']],
    [{ puzzle: true }, 'puzzle', []],
    [{ frameUrl: 'https://geo.captcha-delivery.com/interstitial/?initialCid=synthetic' }, 'absent', []],
    [{ frameUrl: 'https://geo.captcha-delivery.com.other.test/captcha/' }, 'absent', []]]) {
    const { page, events } = sliderPage(options);
    assert.equal(await solveAustraliaPostSlider(page, { timeoutMs: 5000, ...quick }), outcome, JSON.stringify(options));
    assert.deepEqual(kinds.length ? pressing(events) : events, kinds, JSON.stringify(options));
  }
  const controller = new AbortController();
  controller.abort();
  const { page, events } = sliderPage();
  assert.equal(await solveAustraliaPostSlider(page, { timeoutMs: 5000, signal: controller.signal, ...quick }), 'no_time');
  assert.deepEqual(events, []);
});

test('a read with too little time left for the slider ends at once on it, and says so', async () => {
  assert.ok(SLIDER_MIN_MS > 5000);
  const { options, page, state, emit } = fixture();
  page.evaluate = refuseAndHold(state, emit, refusal('captcha', 'fe'));
  page.goto = async () => { await emit('requestfinished', { url: () => 'https://dd.auspost.com.au/js/' }); return { status: () => 200 }; };
  const log = warnings();
  try {
    const result = await runAustraliaPostBrowser({ ...options, maxTimeout: 5000 });
    assert.equal(result.status, 'success');
    assert.ok(result.durationMs < 2000);
    const [line] = log.lines.map(text => JSON.parse(text)).filter(row => row.event === 'australia-post.refusal');
    assert.equal(line.refusal, 'captcha');
    assert.equal(line.slider, 'no_time');
    assert.equal(line.ended, 'slider');
  } finally { log.restore(); }
});

// DataDome's cookie, kept from an answered read. Each test has a user agent of its own, as the store outlives a read.
function visit(userAgent, { cookie = 'earned', ...rest } = {}) {
  const f = fixture();
  const evaluate = f.page.evaluate;
  f.page.evaluate = (callback, args) => args ? evaluate(callback, args) : Promise.resolve(userAgent);
  f.sent = [];
  f.context.addCookies = async cookies => { f.sent.push(...cookies); };
  f.context.cookies = async () => [{ name: 'session', value: 'other' }, { name: 'datadome', value: cookie, domain: '.auspost.com.au', path: '/' }];
  Object.assign(f.options, rest);
  return f;
}
const refusedVisit = (userAgent, body, rest) => {
  const f = visit(userAgent, rest);
  const evaluate = refuseAndHold(f.state, f.emit, body);
  f.page.evaluate = (callback, args) => args ? evaluate(callback, args) : Promise.resolve(userAgent);
  return f;
};

test('the cookie of an answered read goes with the next one of that user agent, in another browser and through another exit', async () => {
  const first = visit('agent-a', { exit: 'http://user:secret@one.invalid' });
  const log = warnings();
  try {
    assert.equal((await runAustraliaPostBrowser(first.options)).status, 'success');
    assert.deepEqual(first.sent, []);
    assert.deepEqual(log.lines, []);
    const other = visit('agent-b');
    await runAustraliaPostBrowser(other.options);
    assert.deepEqual(other.sent, []);
    const next = visit('agent-a', { cookie: 'renewed', exit: 'http://user:secret@two.invalid' });
    const result = await runAustraliaPostBrowser(next.options);
    // The DataDome cookie alone, never the session's own.
    assert.deepEqual(next.sent.map(({ name, value }) => [name, value]), [['datadome', 'earned']]);
    const again = visit('agent-a', { exit: 'http://user:secret@two.invalid' });
    again.options.handle = next.options.handle;
    next.context.addCookies = again.context.addCookies;
    await runAustraliaPostBrowser(again.options);
    assert.deepEqual(again.sent.map(({ value }) => value), ['renewed']);
    const lines = log.lines.map(text => JSON.parse(text));
    assert.deepEqual(lines.map(({ event, kept, sameBrowser, sameExit, api: seen, refusal: kind }) => [event, kept, sameBrowser, sameExit, seen, kind]),
      [['australia-post.kept', true, false, false, '200', 'none'], ['australia-post.kept', true, true, true, '200', 'none']]);
    assert.deepEqual(result.cookies, []);
    assert.doesNotMatch(JSON.stringify(result) + log.lines.join('\n'), /earned|renewed|secret|invalid/);
    assert.doesNotMatch(log.lines.join('\n'), /agent-/);
  } finally { log.restore(); }
});

test('a kept cookie is dropped after a read without an answer, or once it is too old', async () => {
  const log = warnings();
  const now = Date.now();
  try {
    await runAustraliaPostBrowser(visit('agent-c').options);
    const blocked = refusedVisit('agent-c', refusal('captcha', 'bv'), { maxTimeout: 5000 });
    await runAustraliaPostBrowser(blocked.options);
    assert.equal(blocked.sent.length, 1);
    const line = JSON.parse(log.lines.at(-1));
    assert.deepEqual([line.event, line.kept, line.refusal], ['australia-post.refusal', true, 'block']);
    const after = visit('agent-c');
    await runAustraliaPostBrowser(after.options);
    assert.deepEqual(after.sent, []);
    // Reads with the cookie do not make it younger.
    const clock = mock.method(Date, 'now', () => now + VISITOR_MAX_AGE_MS / 2);
    try {
      const young = visit('agent-c');
      await runAustraliaPostBrowser(young.options);
      assert.equal(young.sent.length, 1);
      clock.mock.mockImplementation(() => now + VISITOR_MAX_AGE_MS + 60_000);
      const old = visit('agent-c');
      await runAustraliaPostBrowser(old.options);
      assert.deepEqual(old.sent, []);
    } finally { clock.mock.restore(); }
  } finally { log.restore(); }
});

test('a read goes on as a new visitor when the cookie cannot be used, and keeps none when switched off', async () => {
  const log = warnings();
  try {
    await runAustraliaPostBrowser(visit('agent-d').options);
    const broken = visit('agent-d');
    broken.context.addCookies = async () => { throw new Error('PRIVATE'); };
    assert.equal((await runAustraliaPostBrowser(broken.options)).status, 'success');
    assert.deepEqual(log.lines, []);
    const off = visit('agent-e', { keepsCookie: false });
    await runAustraliaPostBrowser(off.options);
    const next = visit('agent-e');
    await runAustraliaPostBrowser(next.options);
    assert.deepEqual(next.sent, []);
  } finally { log.restore(); }
});

import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { australiaPostBrowserRequest, australiaPostProxyAllows, runAustraliaPostBrowser } from './australia-post-browser.mjs';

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
      phase: 'response_metadata', proxied: false, api: '403', report: 'answered', key: 'none', refusal: 'block', ended: 'at_once' });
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

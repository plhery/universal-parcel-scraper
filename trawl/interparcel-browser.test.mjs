import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { interparcelBrowserRequest, readInterparcelPage as moduleReader, runInterparcelBrowser } from './interparcel-browser.mjs';

// The page receives the reader's source alone, without the module around it.
const readInterparcelPage = new Function(`return (${moduleReader.toString()})`)();

const number = 'GB5206570633';
const path = `/tracking/${number}`;
const url = `https://uk.interparcel.com${path}`;
const capture = { captureResponses: [url] };

test('Interparcel binds a site’s whole tracking address to its own page', () => {
  assert.deepEqual(interparcelBrowserRequest(url, capture), { number, page: url, path });
  for (const bad of [url.replace('uk.interparcel.com', 'uk.interparcel.com.example.invalid'), `${url}?x=1`, `${url}#other`,
    'https://uk.interparcel.com/tracking/AU1234567890', url.replace(number, `${number}0`)]) {
    assert.equal(interparcelBrowserRequest(bad, { captureResponses: [bad] }), null);
  }
  assert.equal(interparcelBrowserRequest(url, { captureResponses: [`${url}0`] }), null);
});

test('Interparcel reads its page through a bounded stream', async () => {
  const previous = { fetch: globalThis.fetch, location: globalThis.location };
  const body = '<div id="trackingPane">scans</div>';
  let sent;
  globalThis.location = { origin: 'https://uk.interparcel.com', pathname: path, href: url };
  globalThis.fetch = async (_, init) => {
    sent = init;
    const response = new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
    Object.defineProperty(response, 'url', { value: url });
    return response;
  };
  try {
    const value = await readInterparcelPage({ path, timeoutMs: 1000, maxBytes: 1000 });
    assert.equal(value.status, 200);
    assert.equal(value.error, null);
    assert.equal(value.body, body);
    assert.deepEqual([sent.referrer, sent.referrerPolicy], [url, 'same-origin']);
  } finally { Object.assign(globalThis, previous); }
});

test('Interparcel returns a refusal or Cloudflare’s page as its status alone', async () => {
  const previous = { fetch: globalThis.fetch, location: globalThis.location };
  globalThis.location = { origin: 'https://uk.interparcel.com', pathname: path };
  const values = [
    { status: 403, body: 'PRIVATE', error: null },
    { status: 200, body: '<title>Just a moment...</title><script>window._cf_chl_opt={}</script>PRIVATE', error: 'challenge' },
    { status: 200, body: '<title>Attention Required! | Cloudflare</title><div id="cf-error-details">PRIVATE</div>', error: 'challenge' },
  ];
  try {
    for (const value of values) {
      globalThis.fetch = async () => {
        const response = new Response(value.body, { status: value.status, headers: { 'set-cookie': 'PRIVATE' } });
        Object.defineProperty(response, 'url', { value: url }); return response;
      };
      const result = await readInterparcelPage({ path, timeoutMs: 1000, maxBytes: 1000 });
      assert.ok(!JSON.stringify(result).includes('PRIVATE'));
      assert.deepEqual([result.status, result.body, result.error], [value.status, null, value.error]);
    }
  } finally { Object.assign(globalThis, previous); }
});

// The stream never ends, so a reader without the cap would wait for ever: the time limit fails it.
test('Interparcel stops a response stream at its byte cap without returning a partial page', { timeout: 1000 }, async () => {
  const previous = { fetch: globalThis.fetch, location: globalThis.location };
  let cancelled = false;
  globalThis.location = { origin: 'https://uk.interparcel.com', pathname: path };
  globalThis.fetch = async () => ({ url, status: 200, headers: new Headers(), body: new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('x'.repeat(101))); },
    cancel() { cancelled = true; },
  }) });
  try {
    assert.deepEqual(await readInterparcelPage({ path, timeoutMs: 1000, maxBytes: 100 }),
      { status: 200, headers: { 'content-type': '' }, body: null, error: 'response-too-large', truncated: true });
    assert.equal(cancelled, true);
  } finally { Object.assign(globalThis, previous); }
});

test('Interparcel refuses a redirect to another page before reading it', async () => {
  const previous = { fetch: globalThis.fetch, location: globalThis.location };
  let cancelled = false;
  globalThis.location = { origin: 'https://uk.interparcel.com', pathname: path };
  globalThis.fetch = async () => ({ url: 'https://uk.interparcel.com/', status: 200, body: { async cancel() { cancelled = true; } } });
  try {
    assert.deepEqual(await readInterparcelPage({ path, timeoutMs: 1000, maxBytes: 1000 }),
      { status: 200, body: null, error: 'different-response' });
    assert.equal(cancelled, true);
  } finally { Object.assign(globalThis, previous); }
});

test('Interparcel invalid paths make no request', async () => {
  const previous = { fetch: globalThis.fetch, location: globalThis.location };
  globalThis.location = { origin: 'https://uk.interparcel.com', pathname: path };
  globalThis.fetch = async () => { throw new Error('unexpected transport'); };
  try {
    assert.equal((await readInterparcelPage({ path: `${path}?other=1`, timeoutMs: 1000, maxBytes: 1000 })).error, 'invalid-request');
  } finally { Object.assign(globalThis, previous); }
});

test('Interparcel cancellation before setup opens no browser context', async () => {
  const signal = AbortSignal.abort();
  const result = await runInterparcelBrowser({ url, capture, handle: { browser: { newContext() { throw new Error('unexpected context'); } } },
    tier: 3, maxTimeout: 100, signal });
  assert.equal(result.status, 'error');
  assert.deepEqual(result.capturedResponses, []);
});

test('Interparcel deadline closes a context that arrives after the operation ended', async () => {
  let closed = 0;
  const result = await runInterparcelBrowser({ url, capture, handle: { browser: { async newContext() {
    await new Promise(resolve => setTimeout(resolve, 25));
    return { async close() { closed++; } };
  } } }, tier: 3, maxTimeout: 5 });
  assert.equal(result.status, 'error');
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(closed, 1);
});

test('Interparcel requests its page from the page once it is ready and returns that reply bound to the number', async () => {
  const order = [];
  let closed = 0;
  const page = {
    async goto() { order.push('navigate'); return { status: () => 403 }; },
    locator() { return { first() { return this; }, async waitFor() { order.push('ready'); } }; },
    url: () => url,
    async evaluate(reader, args) {
      assert.equal(reader, moduleReader);
      assert.equal(args.path, path);
      return { status: 200, headers: { 'content-type': 'text/html' }, body: '<div id="trackingPane"></div>', error: null };
    },
  };
  const result = await runInterparcelBrowser({ url, capture, handle: { browser: { async newContext() {
    return { async newPage() { return page; }, async close() { closed++; } };
  } } }, tier: 3, maxTimeout: 1000, signal: new AbortController().signal });
  assert.deepEqual(order, ['navigate', 'ready']);
  assert.equal(closed, 1);
  assert.deepEqual(result.capturedResponses.map(row => row.status), [200]);
  assert.equal(result.capturedResponses[0].trackingNumberSubmitted, number);
  assert.equal(result.html, '');
  assert.deepEqual(result.cookies, []);
});

test('Interparcel keeps the page’s answer when its check never passes', async () => {
  let closed = 0;
  const page = {
    async goto() { return { status: () => 403 }; },
    locator() { return { first() { return this; }, async waitFor() { throw new Error('Timeout'); } }; },
    async evaluate() { throw new Error('unexpected request'); },
  };
  const result = await runInterparcelBrowser({ url, capture, handle: { browser: { async newContext() {
    return { async newPage() { return page; }, async close() { closed++; } };
  } } }, tier: 3, maxTimeout: 1000, signal: new AbortController().signal });
  assert.equal(closed, 1);
  assert.equal(result.status, 'success');
  assert.equal(result.statusCode, 403);
  assert.deepEqual(result.capturedResponses, []);
});

test('Interparcel is installed in both browser tiers and copied into the image', () => {
  const install = readFileSync(new URL('./install.mjs', import.meta.url), 'utf8');
  assert.match(install, /if \(carrierPage && interparcelBrowserRequest\(url, capture\)\) return await runInterparcelBrowser\(\{ \.\.\.carrierRun, signal: budget\.signal \}\)/);
  assert.ok(install.includes('import { interparcelBrowserRequest, runInterparcelBrowser } from "../utils/interparcel-browser.mjs"'));
  assert.ok(readFileSync(new URL('./Dockerfile', import.meta.url), 'utf8')
    .includes('COPY interparcel-browser.mjs /app/packages/tiers/src/utils/interparcel-browser.mjs'));
});

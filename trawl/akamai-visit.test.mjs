import { test } from 'node:test';
import assert from 'node:assert/strict';
import { akamaiAccepted, runAkamaiVisit } from './akamai-visit.mjs';

const number = '07412345675';
const api = 'https://tracker.example/api/';
const request = { method: 'GET', headers: { Accept: 'application/json' } };
const tracker = { label: 'Example Cargo', page: 'https://tracker.example/search', endpoint: api + number, request,
  answers: new Set([200, 404]), bodies: new Set([200]) };
const body = JSON.stringify({ number });
const mainFrame = {};
const cookies = state => [{ name: '_abck', value: `PRIVATE~${state}~YAAQ~-1` }, { name: 'bm_sz', value: 'PRIVATE' }];
const response = (status = 200, overrides = {}) => ({
  status: () => status, url: () => api + number, request: () => ({ method: () => 'GET', frame: () => mainFrame, postData: () => null }),
  headers: () => ({ 'content-type': 'application/json', 'set-cookie': 'PRIVATE' }), body: async () => Buffer.from(body), ...overrides,
});

/**
 * A page whose visit Akamai accepts after `rounds` looks at its cookies, until `rejects` requests, and which answers
 * `replies` in turn; null is a reset.
 */
function fixture({ rounds = 2, rejects = Infinity, replies = [response()], visit = { cookies: null } } = {}) {
  const handlers = {};
  const state = { closed: 0, opened: 0, asked: [], added: [], cleared: 0, moved: 0, looks: 0 };
  const page = { on: (name, handler) => { handlers[name] = handler; }, off: name => { delete handlers[name]; }, mainFrame: () => mainFrame,
    goto: async () => { state.opened++; return { status: () => 200 }; },
    mouse: { move: async () => { state.moved++; } }, waitForTimeout: () => new Promise(resolve => { setTimeout(resolve, 1); }),
    evaluate: async (_send, asked) => {
      state.asked.push(asked);
      const reply = replies.shift();
      if (reply) handlers.response(reply);
      return !!reply;
    },
  };
  const context = { newPage: async () => page, close: async () => { state.closed++; },
    cookies: async () => [...cookies(++state.looks >= rounds && state.asked.length < rejects ? 0 : -1), { name: 'JSESSIONID', value: 'PRIVATE' }],
    addCookies: async list => { state.added.push(list); }, clearCookies: async () => { state.cleared++; } };
  const options = { url: `https://tracker.example/${number}`, tier: 3, maxTimeout: 1000, visit,
    handle: { browser: { newContext: async () => context }, noteTemporaryContext: () => {} }, installPolicy: async () => {} };
  return { handlers, state, page, context, options, visit };
}

test('reads Akamai\'s verdict from its cookie', () => {
  assert.equal(akamaiAccepted(cookies(0)), true);
  assert.equal(akamaiAccepted(cookies(-1)), false);
  assert.equal(akamaiAccepted([{ name: 'bm_sz', value: 'x~0~y' }]), false);
});

test('moves the pointer until the visit is accepted, asks once and keeps the visit\'s cookies', async () => {
  const { handlers, state, options, visit } = fixture({ rounds: 3 });
  const result = await runAkamaiVisit(tracker, number, options);
  assert.deepEqual(state.asked, [[api + number, request]]);
  assert.equal(state.moved, 12);
  assert.deepEqual(result.capturedResponses, [{ url: api + number, status: 200, body, trackingNumberSubmitted: number,
    headers: { 'content-type': 'application/json' }, truncated: false, base64Encoded: false, error: null }]);
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  assert.deepEqual(visit.cookies, cookies(0));
  assert.equal(state.closed, 1);
  assert.deepEqual(handlers, {});
});

test('starts from the last visit\'s cookies without moving the pointer', async () => {
  const { state, options, visit } = fixture({ rounds: 1, visit: { cookies: cookies(0) } });
  const result = await runAkamaiVisit(tracker, number, options);
  assert.equal(result.capturedResponses[0].status, 200);
  assert.deepEqual([state.added.length, state.opened, state.moved, state.asked.length], [1, 1, 0, 1]);
  assert.deepEqual(visit.cookies, cookies(0));
});

test('drops kept cookies whose request is reset, and asks once more as a new visit', async () => {
  const { state, options, visit } = fixture({ rounds: 1, replies: [null, response(404)], visit: { cookies: cookies(0) } });
  const result = await runAkamaiVisit(tracker, number, options);
  assert.deepEqual([state.cleared, state.opened, state.asked.length], [1, 2, 2]);
  // An answer whose body nobody reads is told by its status alone.
  assert.deepEqual([result.capturedResponses[0].status, result.capturedResponses[0].body], [404, null]);
  assert.deepEqual(visit.cookies, cookies(0));
});

test('does not keep a visit Akamai no longer accepts after its answer', async () => {
  const { options, visit } = fixture({ rejects: 1 });
  assert.equal((await runAkamaiVisit(tracker, number, options)).capturedResponses[0].status, 200);
  assert.equal(visit.cookies, null);
});

test('does not ask again after a reset in an accepted visit', async () => {
  const { state, options, visit } = fixture({ replies: [null, response()] });
  const result = await runAkamaiVisit(tracker, number, options);
  assert.equal(result.status, 'success');
  assert.deepEqual(result.capturedResponses, []);
  assert.equal(state.asked.length, 1);
  assert.equal(visit.cookies, null);
});

test('never asks in a visit Akamai has not accepted', async () => {
  const { state, options } = fixture({ rounds: Infinity });
  const result = await runAkamaiVisit(tracker, number, { ...options, maxTimeout: 30 });
  assert.equal(result.status, 'error');
  assert.match(result.reason, /budget exhausted/);
  assert.deepEqual(state.asked, []);
  assert.equal(state.closed, 1);
});

test('keeps a refusal by its status, without its cookies, and ends when the page itself is refused', async () => {
  const refused = fixture({ replies: [response(403, { body: async () => { throw new Error('A refusal body must not be read'); } })] });
  const result = await runAkamaiVisit(tracker, number, refused.options);
  assert.deepEqual([result.capturedResponses[0].status, result.capturedResponses[0].body, refused.visit.cookies], [403, null, null]);
  const { page, state, options } = fixture();
  page.goto = async () => ({ status: () => 403 });
  const denied = await runAkamaiVisit(tracker, number, options);
  assert.deepEqual([denied.status, denied.statusCode, denied.capturedResponses.length, state.asked.length], ['success', 403, 0, 0]);
});

test('ignores other numbers, frames and methods', async () => {
  const { handlers, page, options } = fixture();
  page.evaluate = async () => {
    handlers.response(response(200, { url: () => `${api}05712345675` }));
    handlers.response(response(200, { request: () => ({ method: () => 'GET', frame: () => ({}) }) }));
    handlers.response(response(200, { request: () => ({ method: () => 'OPTIONS', frame: () => mainFrame }) }));
    handlers.response(response(404));
    return true;
  };
  assert.deepEqual((await runAkamaiVisit(tracker, number, options)).capturedResponses.map(entry => entry.status), [404]);
});

test('binds a posted request by its whole body, and reads the body of each status the adapter does', async () => {
  const posted = JSON.stringify({ number }), post = { ...tracker, request: { method: 'POST', body: posted }, answers: new Set([200, 400]), bodies: new Set([200, 400]) };
  const { handlers, page, options, visit } = fixture();
  const sent = data => ({ request: () => ({ method: () => 'POST', frame: () => mainFrame, postData: () => data }) });
  page.evaluate = async () => {
    handlers.response(response(200, sent(JSON.stringify({ number: '05712345675' }))));
    handlers.response(response(400, sent(posted)));
    return true;
  };
  const result = await runAkamaiVisit(post, number, options);
  assert.deepEqual(result.capturedResponses.map(entry => [entry.status, entry.body]), [[400, body]]);
  assert.deepEqual(visit.cookies, cookies(0));
});

test('rejects oversized replies before reading and after decompression', async () => {
  for (const declared of [true, false]) {
    const { options } = fixture({ replies: [response(200, { headers: () => ({ 'content-length': declared ? '1000001' : '20' }),
      body: async () => { assert.equal(declared, false); return Buffer.alloc(1_000_001); } })] });
    assert.equal((await runAkamaiVisit(tracker, number, options)).capturedResponses[0].truncated, true);
  }
});

test('cleans up a hung navigation without a reply', async () => {
  const { page, state, options } = fixture();
  page.goto = () => new Promise(() => {});
  assert.equal((await runAkamaiVisit(tracker, number, { ...options, maxTimeout: 10 })).status, 'error');
  assert.equal(state.closed, 1);
});

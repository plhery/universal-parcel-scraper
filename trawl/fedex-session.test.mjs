import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { FEDEX_HOLD_MAX_AGE_MS, FEDEX_HOLD_MAX_LOOKUPS, FEDEX_HOLD_MAX_MEMORY_SHARE, FEDEX_SESSION_IDLE_MS,
  FEDEX_NEW_PAGE_MS, FEDEX_PACE_AFTER, FEDEX_PAGE_MS, FEDEX_SESSION_MAX_AGE_MS, FEDEX_STUCK_AFTER, FedExSessions, fedexBrowserPool, fedexSessionNumber, fedexSessions } from './fedex-session.mjs';

const API = 'https://api.fedex.com/track/v2/shipments';
const NUMBER = '999999999999';
const OTHER = '999999999998';
const capture = { captureResponses: [API] };
const url = number => `https://www.fedex.com/fedextrack/?trknbr=${number}`;
const payload = number => JSON.stringify({ output: { packages: [{ trackingNbr: number, keyStatus: 'Delivered' }] } });
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(replies = [], settings = {}) {
  const browser = new EventEmitter();
  const contexts = [], requests = [], replacements = [];
  let policies = 0, navigations = 0;
  browser.newContext = async () => {
    const page = new EventEmitter();
    const context = { closed: false, async close() { this.closed = true; }, async newPage() { return page; } };
    contexts.push(context);
    page.isClosed = () => context.closed;
    page.goto = async (target, { timeout }) => { navigations++; settings.pageTimeouts?.push(timeout);
      assert.equal(target, 'https://www.fedex.com/fedextrack/'); await settings.navigationGate; };
    page.content = async () => '<html><body>Tracking</body></html>';
    let entered, opened = false;
    page.locator = () => ({ first: () => ({
      fill: async number => { entered = number; },
      inputValue: async () => entered,
      isVisible: async () => opened,
    }) });
    page.getByRole = (_, { name }) => {
      const act = async () => {
      if (name === 'Track Another Shipment') { opened = true; return; }
      if (!(name instanceof RegExp)) return;
      const spec = replies.shift() ?? {};
      const request = number => ({ url: () => API, method: () => 'POST',
        postDataJSON: () => ({ trackingInfo: [{ trackNumberInfo: { trackingNumber: number } }] }) });
      const response = (req, body, part = spec) => ({ request: () => req,
        status: () => part.status ?? 200,
        headers: () => ({ 'content-type': 'application/json', ...part.headers }),
        body: async () => { await part.bodyGate; return Buffer.from(body); },
      });
      requests.push(entered);
      const req = request(entered);
      if (spec.stale) page.emit('response', response(request(entered), 'stale response'));
      page.emit('request', req);
      if (spec.unrelated) {
        const unrelated = request(OTHER);
        page.emit('request', unrelated);
        page.emit('response', response(unrelated, payload(OTHER)));
      }
      page.emit('response', response(req, spec.body ?? payload(entered)));
      const submittedNumber = entered;
      for (const following of spec.following ?? []) setTimeout(() => {
        if (context.closed) return;
        const next = request(following.number ?? submittedNumber);
        page.emit('request', next);
        if (following.pending) return;
        if (following.failed) page.emit('requestfailed', next);
        else page.emit('response', response(next, following.body ?? payload(submittedNumber), following));
      }, following.after ?? 0);
      opened = false;
      };
      return { evaluate: act, isVisible: async () => name === 'REJECT OPTIONAL COOKIES' && Boolean(settings.consentShown?.()), click: async () => {
        if (name === 'REJECT OPTIONAL COOKIES') settings.consentClicks?.push(entered);
        if (settings.mouseStallsBeforeSubmit && name instanceof RegExp) throw new Error('Mouse stalled');
        if (settings.mouseStallsBeforeMenu && name === 'Track Another Shipment') throw new Error('Mouse stalled');
        if (settings.consentAbsent && name === 'REJECT OPTIONAL COOKIES') throw new Error('Not found');
        await act();
        if (settings.mouseStallsAfterSubmit && name instanceof RegExp) throw new Error('Mouse stalled');
      } };
    };
    return context;
  };
  const sessions = settings.sessions ?? new FedExSessions({ settleMs: 0, incompleteSettleMs: 0, onRefusal: () => {}, onSessionEnd: () => {}, onSession: () => {}, ...settings });
  const handle = { browser, requestBrowserReplacement: reason => replacements.push(reason) };
  const run = (number = NUMBER, options = {}) => sessions.run({ url: url(number), handle, tier: 3,
    maxTimeout: 1000, capture, installPolicy: async () => { policies++; }, ...options });
  const close = async () => { browser.emit('disconnected'); await tick(); };
  return { browser, sessions, contexts, requests, replacements, run, close, policies: () => policies, navigations: () => navigations };
}

test('session route requires the exact FedEx page, one number and one capture endpoint', () => {
  assert.equal(fedexSessionNumber(url(NUMBER), capture), NUMBER);
  assert.equal(fedexSessionNumber(url(NUMBER).replace('/fedextrack/', '/wtrk/track/'), capture), NUMBER);
  // A made-up twenty-digit Ground Economy number.
  assert.equal(fedexSessionNumber(url('61299999999900000010'), capture), '61299999999900000010');
  for (const candidate of [url(NUMBER).replace('www.fedex.com', 'other.test'),
    url(NUMBER).replace('/fedextrack/', '/other/'), url('wrong'), url(NUMBER) + '&trknbr=' + OTHER,
    url('6129999999990000001'), url('612999999999000000100')]) {
    assert.equal(fedexSessionNumber(candidate, capture), null);
  }
  assert.equal(fedexSessionNumber(url(NUMBER), { captureResponses: [API, 'https://other.test'] }), null);
  assert.equal(fedexSessionNumber(url(NUMBER)), null);
});

test('keeps a verified context across tiers and makes a new request for each number', async () => {
  const f = fixture([{}, { unrelated: true }]);
  const cold = await f.run();
  const warm = await f.run(OTHER, { tier: 2 });
  assert.equal(cold.reason, 'fedex-session-new');
  assert.equal(warm.reason, 'fedex-session-reused');
  assert.equal(warm.tier, 2);
  assert.deepEqual(f.requests, [NUMBER, OTHER]);
  assert.equal(f.contexts.length, 1);
  assert.equal(f.policies(), 1);
  assert.equal(f.navigations(), 2);
  assert.equal(JSON.parse(warm.capturedResponses[0].body).output.packages[0].trackingNbr, OTHER);
  assert.deepEqual(warm.cookies, []);
  await f.close();
  assert.equal(f.contexts[0].closed, true);
});

test('tells whether a browser holds a verified session, for the retry worker\'s warm-up', async () => {
  const sessions = new FedExSessions({ settleMs: 0, incompleteSettleMs: 0, onRefusal: () => {}, onSessionEnd: () => {}, onSession: () => {} });
  const refused = fixture([{ status: 403 }], { sessions });
  assert.equal(sessions.verified(refused.browser), false);
  await refused.run();
  assert.equal(sessions.verified(refused.browser), false);
  const accepted = fixture([{}], { sessions });
  await accepted.run();
  assert.equal(sessions.verified(accepted.browser), true);
  await accepted.close();
  assert.equal(sessions.verified(accepted.browser), false);
  await refused.close();
});

test('a new session gives its page less time than a kept one, and never more than the lookup has left', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const pageTimeouts = [];
  const f = fixture([{}, {}, { status: 403 }, {}, {}], { pageTimeouts });
  await f.run(NUMBER, { maxTimeout: 40_000 });
  await f.run(OTHER, { maxTimeout: 40_000 });
  assert.deepEqual(pageTimeouts, [FEDEX_NEW_PAGE_MS, FEDEX_PAGE_MS]);
  // The refusal ends the kept session, so the lookup after it opens a new one.
  await f.run(NUMBER, { maxTimeout: 8_000 });
  await f.run(NUMBER, { maxTimeout: 40_000 });
  assert.deepEqual(pageTimeouts.slice(2), [8_000, FEDEX_NEW_PAGE_MS]);
  await f.close();
});

test('waits for the cookie banner in a new session, and in a kept one clicks only a banner that shows', async () => {
  const consentClicks = [];
  let shown = false;
  const f = fixture([{}, {}, {}, { status: 403 }, {}], { consentClicks, consentShown: () => shown });
  await f.run();
  assert.equal(consentClicks.length, 1);
  assert.equal((await f.run(OTHER)).reason, 'fedex-session-reused');
  assert.equal(consentClicks.length, 1);
  shown = true;
  assert.equal((await f.run()).reason, 'fedex-session-reused');
  assert.equal(consentClicks.length, 2);
  shown = false;
  // The refusal ends the kept session, so the lookup after it opens a new one.
  await f.run();
  assert.equal(consentClicks.length, 2);
  await f.run();
  assert.equal(consentClicks.length, 3);
  assert.deepEqual(f.requests, [NUMBER, OTHER, NUMBER, NUMBER, NUMBER]);
  await f.close();
});

test('ignores a response for another submitted number', async () => {
  const f = fixture([{ unrelated: true }]);
  const result = await f.run();
  assert.equal(JSON.parse(result.capturedResponses[0].body).output.packages[0].trackingNbr, NUMBER);
  await f.close();
});

test('ignores a late response for the same number from an earlier request', async () => {
  const f = fixture([{}, { stale: true }]);
  await f.run();
  const result = await f.run();
  assert.equal(result.capturedResponses[0].body, payload(NUMBER));
  assert.equal(result.reason, 'fedex-session-reused');
  await f.close();
});

test('classifies an edge denial while retaining only safe response headers', async () => {
  const f = fixture([{ status: 403, headers: {
    'content-type': 'text/html; charset=utf-8',
    server: 'AkamaiGHost',
    'retry-after': '30',
    'set-cookie': 'private-value',
    'x-reference-error': 'private-reference',
  } }]);
  const result = await f.run();
  assert.deepEqual(result.capturedResponses[0], {
    url: API,
    status: 403,
    body: null,
    truncated: false,
    base64Encoded: false,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      server: 'AkamaiGHost',
      'retry-after': '30',
    },
    error: 'fedex-edge-denial',
  });
  await f.close();
});

test('retains a refusal and the page\'s later automatic successful reply without submitting twice', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const reports = [];
  const full = JSON.stringify({ output: { packages: [{ trackingNbr: NUMBER, keyStatus: 'Delivered', scanEventList: [{}] }] } });
  const f = fixture([{ status: 403, following: [{ after: 10, body: full }] }],
    { settleMs: 20, incompleteSettleMs: 1000, onRefusal: fields => reports.push(fields) });
  const pending = f.run();
  await tick();
  t.mock.timers.tick(10);
  await tick();
  t.mock.timers.tick(20);
  const result = await pending;
  assert.deepEqual(result.capturedResponses.map(x => x.status), [403, 200]);
  assert.deepEqual(f.requests, [NUMBER]);
  assert.equal(f.contexts[0].closed, false);
  assert.equal(reports[0].responses, 2);
  assert.equal(reports[0].recovered, true);
  await f.close();
});

test('a refusal settles after the short quiet period instead of the wait for a missing history', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = fixture([{ status: 403 }], { settleMs: 20, incompleteSettleMs: 1000 });
  let done = false;
  const pending = f.run().then(result => { done = true; return result; });
  await tick();
  t.mock.timers.tick(19);
  await tick();
  assert.equal(done, false);
  t.mock.timers.tick(1);
  const result = await pending;
  assert.deepEqual(result.capturedResponses.map(x => x.status), [403]);
  assert.equal(result.durationMs, 20);
  assert.equal(f.contexts[0].closed, true);
  await f.close();
});

test('a scan-less summary still gets the longer wait for its history', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const summary = JSON.stringify({ output: { packages: [{ trackingNbr: NUMBER, keyStatus: 'In transit' }] } });
  const f = fixture([{ body: summary }], { settleMs: 20, incompleteSettleMs: 1000 });
  let done = false;
  const pending = f.run().then(result => { done = true; return result; });
  await tick();
  t.mock.timers.tick(20);
  await tick();
  assert.equal(done, false);
  t.mock.timers.tick(980);
  const result = await pending;
  assert.equal(result.durationMs, 1000);
  await f.close();
});

test('waits for the history after an initial scan-less summary and retains the sequence', async () => {
  const full = JSON.stringify({ output: { packages: [{ trackingNbr: NUMBER, keyStatus: 'Delivered', scanEventList: [{}] }] } });
  const f = fixture([{ following: [{ after: 10, body: full }] }], { settleMs: 5, incompleteSettleMs: 25 });
  const result = await f.run();
  assert.equal(result.capturedResponses.length, 2);
  assert.equal(result.capturedResponses.at(-1).body, full);
  await f.close();
});

test('keeps a final refusal after an earlier success and discards that context', async () => {
  const f = fixture([{ following: [{ after: 10, status: 403 }] }], { incompleteSettleMs: 25 });
  const result = await f.run();
  assert.deepEqual(result.capturedResponses.map(x => x.status), [200, 403]);
  assert.equal(f.contexts[0].closed, true);
  await f.close();
});

test('an unfinished later request cannot leave an earlier success as the answer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = fixture([{ following: [{ after: 10, pending: true }] }], { incompleteSettleMs: 25 });
  const pending = f.run(NUMBER, { maxTimeout: 1000 });
  await tick();
  t.mock.timers.tick(10);
  await tick();
  t.mock.timers.tick(970);
  const result = await pending;
  assert.deepEqual(result.capturedResponses.map(x => x.status), [200, 0]);
  assert.equal(result.capturedResponses.at(-1).error, 'fedex-tracking-request-failed');
  assert.equal(f.contexts[0].closed, true);
  await f.close();
});

test('caps an automatic response sequence and leaves no response listeners behind', async () => {
  const f = fixture([{ following: Array.from({ length: 30 }, () => ({})) }], { incompleteSettleMs: 25 });
  const result = await f.run();
  assert.equal(result.capturedResponses.length, 20);
  await f.close();
});

test('refusal diagnostics distinguish a new browser from a reused verified session without live data', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const reports = [];
  const f = fixture([{ status: 403 }, {}, { status: 401 }, { status: 403 }], { consentShown: () => true, onRefusal: fields => reports.push(fields) });
  await f.run();
  t.mock.timers.tick(10);
  await f.run();
  t.mock.timers.tick(20);
  await f.run(OTHER);
  t.mock.timers.tick(30);
  await f.run();
  const phases = { consent: 'clicked', menu: 'clicked', pageMs: 0, formMs: 0, submitMs: 0, replyMs: 0, durationMs: 0 };
  assert.deepEqual(reports, [
    { host: 'api.fedex.com', tier: 3, browser: undefined, statusCode: 403, cause: 'api', session: 'new',
      sessionAgeMs: 0, idleMs: null, browserLookups: 1, sinceSuccessMs: null, ...phases },
    { host: 'api.fedex.com', tier: 3, browser: undefined, statusCode: 401, cause: 'api', session: 'reused',
      sessionAgeMs: 20, idleMs: 20, browserLookups: 3, sinceSuccessMs: 20, ...phases },
    { host: 'api.fedex.com', tier: 3, browser: undefined, statusCode: 403, cause: 'api', session: 'new',
      sessionAgeMs: 0, idleMs: 30, browserLookups: 4, sinceSuccessMs: 50, ...phases },
  ]);
  assert.ok(!JSON.stringify(reports).includes(NUMBER));
  assert.ok(!JSON.stringify(reports).includes(OTHER));
  await f.close();
});

test('refusal diagnostics name an absent consent banner and a menu opened by its handler', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const reports = [];
  const f = fixture([{ status: 403 }], { consentAbsent: true, mouseStallsBeforeMenu: true, onRefusal: fields => reports.push(fields) });
  await f.run();
  assert.equal(reports[0].consent, 'absent');
  assert.equal(reports[0].menu, 'handler');
  await f.close();
});

test('names the gateway of a session\'s context by its position on its acceptance, refusal and end', async () => {
  const accepted = [], refused = [], ended = [];
  let position = 7;
  const f = fixture([{ status: 403 }, {}, { status: 403 }], { onSession: fields => accepted.push(fields),
    onRefusal: fields => refused.push(fields), onSessionEnd: fields => ended.push(fields) });
  const run = () => f.run(NUMBER, { gateway: () => position });
  await run();
  position = 8;
  await run();
  // The kept context keeps the gateway it took, whatever a later context on the browser takes.
  position = 9;
  await run();
  assert.deepEqual(refused.map(fields => [fields.session, fields.gateway]), [['new', 7], ['reused', 8]]);
  assert.deepEqual(accepted.filter(fields => fields.state === 'accepted').map(fields => fields.gateway), [8]);
  assert.deepEqual(ended.map(fields => fields.gateway), [7, 8]);
  // A value that is no position is left out.
  position = 'http://user:secret@gateway.example:1';
  await run();
  assert.ok(!('gateway' in accepted.at(-1)));
  assert.ok(!JSON.stringify([accepted, refused, ended]).includes('secret'));
  await f.close();
});

test('paces new sessions once a run of them ends unaccepted, until one is accepted', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const reports = [];
  const f = fixture([{ status: 403 }, { status: 403 }, { status: 403 }, { status: 403 }, {}, {}], { paceAfter: 2, paceMs: 1_000, paceMaxMs: 3_000,
    onSession: fields => reports.push(fields) });
  const created = () => reports.filter(fields => fields.state === 'created').length;
  // Two refusals in a row are no pace yet; the third new session starts the wait.
  await f.run(); await f.run(); await f.run();
  assert.equal(created(), 3);
  const away = await f.run();
  assert.deepEqual([away.status, away.paced, away.reason], ['error', true, 'FedEx new sessions are paced']);
  assert.equal(f.contexts.length, 3);
  t.mock.timers.tick(999);
  assert.equal((await f.run()).paced, true);
  t.mock.timers.tick(1);
  // One new session per wait, which doubles with each further refusal up to the longest.
  assert.equal((await f.run()).paced, undefined);
  assert.equal(reports.at(-1).turnedAway, 2);
  t.mock.timers.tick(1_999);
  assert.equal((await f.run()).paced, true);
  t.mock.timers.tick(1);
  // An acceptance ends the pace: the kept session serves, and a later new one starts at once.
  assert.equal((await f.run()).reason, 'fedex-session-new');
  assert.equal((await f.run(OTHER)).reason, 'fedex-session-reused');
  assert.equal(f.contexts.length, 5);
  await f.close();
});

test('the retry worker paces new sessions after six refused in a row, and each later one waits twice as long', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = fixture(Array.from({ length: 20 }, () => ({ status: 403 })));
  f.sessions.pace(FEDEX_PACE_AFTER);
  // A lookup every five seconds for an hour, each refused: seven new sessions, then one per wait.
  const tried = [];
  for (let second = 0; second < 3_600; second += 5) {
    if (!(await f.run()).paced) tried.push(second);
    t.mock.timers.tick(5_000);
  }
  assert.deepEqual(tried, [0, 5, 10, 15, 20, 25, 30, 60, 120, 240, 480, 960, 1_920]);
  assert.equal(f.contexts.length, tried.length);
  await f.close();
});

test('a worker carries on the run of refusals of the one it replaces', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = fixture([{ status: 403 }, {}], { paceAfter: 2, paceMs: 1_000, paceMaxMs: 60_000 });
  f.sessions.resume(NaN); f.sessions.resume(-1); f.sessions.resume(4);
  assert.equal(f.sessions.unaccepted, 4);
  // A lower count, read late, does not shorten the run.
  f.sessions.resume(1);
  assert.equal(f.sessions.unaccepted, 4);
  // One new session at once, and the next after the wait four refusals gave.
  assert.equal((await f.run()).paced, undefined);
  assert.equal(f.sessions.unaccepted, 5);
  t.mock.timers.tick(3_999);
  assert.equal((await f.run()).paced, true);
  t.mock.timers.tick(1);
  assert.equal((await f.run()).reason, 'fedex-session-new');
  assert.equal(f.sessions.unaccepted, 0);
  await f.close();
});

test('session diagnostics report each new context and its first accepted lookup, with refused contexts counted between', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const reports = [];
  const f = fixture([{ status: 403 }, {}, {}, { status: 401 }, {}], { onSession: fields => reports.push(fields) });
  await f.run();
  t.mock.timers.tick(10);
  await f.run();
  t.mock.timers.tick(20);
  await f.run(OTHER);
  t.mock.timers.tick(30);
  await f.run();
  t.mock.timers.tick(40);
  await f.run();
  const phases = { pageMs: 0, formMs: 0, submitMs: 0, replyMs: 0, durationMs: 0 };
  assert.deepEqual(reports, [
    { host: 'api.fedex.com', state: 'created', browser: undefined, browserLookups: 1, idleMs: null, sinceSuccessMs: null, unaccepted: 0 },
    { host: 'api.fedex.com', state: 'created', browser: undefined, browserLookups: 2, idleMs: 10, sinceSuccessMs: null, unaccepted: 1 },
    { host: 'api.fedex.com', state: 'accepted', browser: undefined, unaccepted: 1, sinceAcceptedMs: null, ...phases },
    // The kept context's refusal ends it, but it was accepted, so it is not counted.
    { host: 'api.fedex.com', state: 'created', browser: undefined, browserLookups: 5, idleMs: 40, sinceSuccessMs: 70, unaccepted: 0 },
    { host: 'api.fedex.com', state: 'accepted', browser: undefined, unaccepted: 0, sinceAcceptedMs: 90, ...phases },
  ]);
  assert.ok(!JSON.stringify(reports).includes(NUMBER));
  assert.ok(!JSON.stringify(reports).includes(OTHER));
  await f.close();
});

test('session reporting cannot change an accepted lookup or its kept context', async () => {
  const f = fixture([{}], { onSession: () => { throw new Error('logging unavailable'); } });
  assert.equal((await f.run()).reason, 'fedex-session-new');
  assert.equal((await f.run()).reason, 'fedex-session-reused');
  assert.equal(f.contexts.length, 1);
  await f.close();
});

test('refusal reporting cannot turn a captured refusal into a different failure', async () => {
  const f = fixture([{ status: 403 }], { onRefusal: () => { throw new Error('logging unavailable'); } });
  const result = await f.run();
  assert.equal(result.status, 'success');
  assert.equal(result.capturedResponses[0].status, 403);
  assert.equal(f.contexts[0].closed, true);
  await f.close();
});

test('refreshes the same number through the blank form without replacing its context', async () => {
  const f = fixture();
  await f.run();
  assert.equal((await f.run()).reason, 'fedex-session-reused');
  assert.equal(f.contexts.length, 1);
  assert.equal(f.navigations(), 2);
  assert.deepEqual(f.requests, [NUMBER, NUMBER]);
  await f.close();
});

for (const spec of [
  { status: 403 },
  { status: 429, headers: { 'retry-after': '120' } },
  { body: payload(OTHER) },
  { body: '{invalid' },
  { headers: { 'content-length': '2000001' } },
]) test(`discards an unverified session and preserves its reply: ${JSON.stringify(spec)}`, async () => {
  const f = fixture([{}, spec, {}]);
  await f.run();
  const rejected = await f.run();
  assert.equal(f.contexts[0].closed, true);
  assert.equal(rejected.capturedResponses[0].status, spec.status ?? 200);
  if (spec.headers?.['retry-after']) assert.equal(rejected.capturedResponses[0].headers['retry-after'], '120');
  assert.equal((await f.run()).reason, 'fedex-session-new');
  assert.equal(f.contexts.length, 2);
  await f.close();
});

test('expires idle contexts and removes their browser listener', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = fixture([], { idleMs: 50 });
  await f.run();
  assert.equal(f.browser.listenerCount('disconnected'), 1);
  t.mock.timers.tick(51);
  await tick();
  assert.equal(f.contexts[0].closed, true);
  assert.equal(f.browser.listenerCount('disconnected'), 0);
  assert.equal((await f.run()).reason, 'fedex-session-new');
  await f.close();
});

test('successful activity does not extend the maximum session age', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = fixture([], { idleMs: 100, maxAgeMs: 150 });
  await f.run();
  t.mock.timers.tick(80);
  assert.equal((await f.run()).reason, 'fedex-session-reused');
  t.mock.timers.tick(71);
  await tick();
  assert.equal(f.contexts[0].closed, true);
  assert.equal((await f.run()).reason, 'fedex-session-new');
  await f.close();
});

test('rejects overlapping calls without disturbing the active session', async () => {
  let release;
  const f = fixture([{ bodyGate: new Promise(resolve => { release = resolve; }) }]);
  const active = f.run();
  await tick();
  assert.equal((await f.run()).reason, 'FedEx browser session is busy');
  release();
  assert.equal((await active).capturedResponses[0].status, 200);
  assert.equal((await f.run()).reason, 'fedex-session-reused');
  await f.close();
});

test('a budget timeout closes the context and cannot leave a reusable session', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let release;
  const f = fixture([], { navigationGate: new Promise(resolve => { release = resolve; }) });
  const pending = f.run(NUMBER, { maxTimeout: 20 });
  await tick();
  t.mock.timers.tick(20);
  assert.equal((await pending).status, 'error');
  assert.equal(f.contexts[0].closed, true);
  release();
  await tick();
  assert.equal((await f.run()).reason, 'fedex-session-new');
  await f.close();
});

test('returns a captured unreadable body before the deadline without keeping its context', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const f = fixture([{ bodyGate: new Promise(() => {}) }]);
  const pending = f.run(NUMBER, { maxTimeout: 1000 });
  await tick();
  t.mock.timers.tick(980);
  const result = await pending;
  assert.equal(result.status, 'success');
  assert.equal(result.capturedResponses.length, 1);
  assert.equal(result.capturedResponses[0].status, 200);
  assert.equal(result.capturedResponses[0].body, null);
  assert.equal(result.capturedResponses[0].truncated, true);
  assert.equal(result.capturedResponses[0].error, 'tracking response could not be read');
  assert.equal(f.contexts[0].closed, true);
  assert.equal((await f.run()).reason, 'fedex-session-new');
  await f.close();
});

test('failed cleanup requests browser replacement instead of waiting indefinitely', async () => {
  const f = fixture([{}, { status: 403 }], { closeMs: 10 });
  await f.run();
  f.contexts[0].close = () => new Promise(() => {});
  const result = await f.run();
  assert.equal(result.capturedResponses[0].status, 403);
  assert.deepEqual(f.replacements, ['FedEx session cleanup failed']);
  await f.close();
});

test('a browser in which six lookups in a row could not load the page is replaced, once', async () => {
  let stuck = true;
  const f = fixture([], { navigationGate: { then: (loaded, failed) => stuck ? failed(new Error('Timeout 15000ms exceeded')) : loaded() } });
  const times = async count => { for (let index = 0; index < count; index++) await f.run(); };
  await times(FEDEX_STUCK_AFTER);
  assert.deepEqual(f.replacements, [], 'a pool shared with other carriers keeps its browser');
  f.sessions.replaceStuck(FEDEX_STUCK_AFTER);
  stuck = false;
  await times(1);
  stuck = true;
  await times(FEDEX_STUCK_AFTER - 1);
  assert.deepEqual(f.replacements, [], 'a page that loaded starts the count again');
  await times(1);
  assert.deepEqual(f.replacements, ['FedEx page no longer loads']);
  await times(FEDEX_STUCK_AFTER - 1);
  assert.equal(f.replacements.length, 1);
});

test('a context created after the deadline is closed instead of retained', async () => {
  const f = fixture();
  let finish;
  const context = { closed: false, async close() { this.closed = true; } };
  f.browser.newContext = () => new Promise(resolve => { finish = resolve; });
  assert.equal((await f.run(NUMBER, { maxTimeout: 20 })).status, 'error');
  assert.deepEqual(f.replacements, ['FedEx session setup did not finish']);
  finish(context);
  await tick();
  assert.equal(context.closed, true);
  assert.equal(f.browser.listenerCount('disconnected'), 0);
});

for (const setting of ['mouseStallsBeforeMenu', 'mouseStallsBeforeSubmit', 'mouseStallsAfterSubmit']) {
  test(`recovers a stalled mouse action without duplicate tracking: ${setting}`, async () => {
    const f = fixture([], { [setting]: true });
    assert.equal((await f.run()).capturedResponses[0].status, 200);
    assert.deepEqual(f.requests, [NUMBER]);
    await f.close();
  });
}

test('pool affinity returns to a verified browser and releases rejected affinity', async () => {
  const sessions = new FedExSessions();
  const a = fixture([{ status: 403 }], { sessions });
  const b = fixture([{}, { status: 403 }], { sessions });
  const entries = [{ browser: a.browser }, { browser: b.browser }];
  assert.equal(sessions.preferred(entries, 'www.fedex.com'), entries[0]);
  await a.run();
  assert.equal(sessions.preferred(entries, 'www.fedex.com'), entries[1]);
  await b.run();
  assert.equal(sessions.preferred(entries, 'www.fedex.com'), entries[1]);
  await b.run();
  assert.equal(sessions.preferred(entries, 'www.fedex.com'), entries[0]);
  assert.equal(sessions.preferred(entries, 'other.test'), undefined);
  await a.close(); await b.close();
});

test('says which browsers hold a verified session another helper should not replace', async () => {
  const sessions = new FedExSessions();
  const a = fixture([{}], { sessions }), b = fixture([{ status: 403 }], { sessions });
  assert.equal(sessions.verifiedOn(a.browser), false);
  await a.run(); await b.run();
  assert.equal(sessions.verifiedOn(a.browser), true);
  assert.equal(sessions.verifiedOn(b.browser), false);
  assert.equal(sessions.verifiedOn(undefined), false);
  await a.close(); await b.close();
  assert.equal(sessions.verifiedOn(a.browser), false);
});

test('verified browsers take turns, and a refusal on one leaves the other for the next read', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const sessions = new FedExSessions({ settleMs: 0, incompleteSettleMs: 0, onRefusal: () => {}, onSessionEnd: () => {}, onSession: () => {} });
  const a = fixture([{}, {}, { status: 403 }], { sessions });
  const b = fixture([{}, {}], { sessions });
  const entries = [{ browser: a.browser }, { browser: b.browser }, { browser: new EventEmitter() }];
  const next = async f => { await f.run(); t.mock.timers.tick(10); };
  await next(a); await next(b);
  // The unused third browser holds no session, so the verified browser used least recently goes first.
  assert.equal(sessions.preferred(entries, 'www.fedex.com'), entries[0]);
  await next(a);
  assert.equal(sessions.preferred(entries, 'www.fedex.com'), entries[1]);
  await next(b);
  assert.equal(sessions.preferred(entries, 'www.fedex.com'), entries[0]);
  await next(a);
  assert.equal(sessions.preferred(entries, 'www.fedex.com'), entries[1]);
  // Without a verified browser, the one used least recently.
  assert.equal(sessions.preferred([entries[0], entries[2]], 'www.fedex.com'), entries[2]);
  await a.close(); await b.close();
});


test('session-end warnings identify an inconclusive read that discards verified clearance without exposing reply data', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const reports = [];
  const empty = JSON.stringify({ output: { packages: [{ trackingNbr: NUMBER,
    recipient: 'PRIVATE recipient', errorList: [{ code: 'PRIVATE.CODE' }] }] } });
  const f = fixture([{}, { body: empty }], { onSessionEnd: fields => reports.push(fields) });
  await f.run();
  t.mock.timers.tick(7);
  const result = await f.run();
  assert.equal(result.capturedResponses[0].body, empty);
  assert.equal(f.contexts[0].closed, true);
  assert.deepEqual(reports, [{ host: 'api.fedex.com', browser: undefined, reason: 'missing_status',
    sessionAgeMs: 7, lookups: 2, digits: 12, hadVerifiedLookup: true, idleMs: 0, sinceVerifiedMs: 7 }]);
  assert.equal(JSON.stringify(reports).includes(NUMBER), false);
  assert.equal(JSON.stringify(reports).includes('PRIVATE'), false);
  assert.equal((await f.run()).reason, 'fedex-session-new');
  await f.close();
});

for (const [reason, spec] of [
  ['identity', { body: JSON.stringify({ output: { packages: [{ trackingNbr: OTHER, keyStatus: 'PRIVATE' }] } }) }],
  ['verification_required', { body: JSON.stringify({ output: { packages: [{ trackingNbr: NUMBER, errorList: [{ code: 'AUTHORIZATION.REQUIRED' }] }] } }) }],
  ['missing_status', { body: JSON.stringify({ output: { packages: [{ trackingNbr: NUMBER }] } }) }],
  ['unreadable', { body: '{PRIVATE' }],
  ['api_denied', { status: 403 }],
  ['api_error', { status: 503 }],
]) test(`session-end diagnostics distinguish ${reason} without promoting a cold context`, async () => {
  const reports = [], f = fixture([spec], { onSessionEnd: fields => reports.push(fields) });
  await f.run();
  assert.equal(reports.length, 1);
  assert.equal(reports[0].reason, reason);
  assert.equal(reports[0].hadVerifiedLookup, false);
  assert.equal(reports[0].sinceVerifiedMs, null);
  assert.equal(f.contexts[0].closed, true);
  assert.equal((await f.run()).reason, 'fedex-session-new');
  await f.close();
});

for (const [reason, body] of [
  ['no_tracking', JSON.stringify({ output: { packages: [{ trackingNbr: NUMBER, errorList: [{ code: 'TRACKINGNUMBER.INVALID' }] }] } })],
  ['no_tracking', JSON.stringify({ output: { packages: [], errorList: [{ code: 'TRACKING.TRACKINGNUMBER.NOTFOUND' }] } })],
  ['empty_result', JSON.stringify({ output: { packages: [] } })],
]) test(`keeps a session after an accepted reply without tracking: ${reason}`, async () => {
  const reports = [];
  const sessions = new FedExSessions({ settleMs: 0, incompleteSettleMs: 0, onRefusal: () => {}, onSessionEnd: fields => reports.push(fields), onSession: () => {} });
  const f = fixture([{ body }, { body }, {}], { sessions });
  const entries = [{ browser: f.browser }, { browser: new EventEmitter() }];
  const cold = await f.run();
  assert.equal(cold.capturedResponses[0].body, body);
  assert.equal(f.contexts[0].closed, false);
  assert.equal(sessions.preferred(entries, 'www.fedex.com'), entries[0]);
  const again = await f.run();
  assert.equal(again.reason, 'fedex-session-reused');
  assert.equal(again.capturedResponses[0].body, body);
  assert.equal((await f.run(OTHER)).reason, 'fedex-session-reused');
  // Every lookup still submits and captures its own request.
  assert.deepEqual(f.requests, [NUMBER, NUMBER, OTHER]);
  assert.equal(f.contexts.length, 1);
  assert.equal(reports.length, 0);
  await f.close();
});

const EDGE = { status: 403, headers: { 'content-type': 'text/html', server: 'AkamaiGHost' } };

test('a refused lookup is submitted once and ends its context, new or kept', async () => {
  const reports = [], ends = [];
  const f = fixture([EDGE, {}, EDGE, { status: 403 }],
    { onRefusal: fields => reports.push(fields), onSessionEnd: fields => ends.push(fields) });
  const run = () => f.run(NUMBER, { maxTimeout: 40_000 });
  assert.deepEqual((await run()).capturedResponses.map(x => x.status), [403]);
  assert.equal(f.contexts[0].closed, true);
  assert.equal((await run()).reason, 'fedex-session-new');
  const reused = await run();
  assert.equal(reused.reason, 'fedex-session-reused');
  assert.deepEqual(reused.capturedResponses.map(x => x.status), [403]);
  assert.equal(f.contexts[1].closed, true);
  await run();
  assert.equal(f.contexts[2].closed, true);
  assert.deepEqual(f.requests, [NUMBER, NUMBER, NUMBER, NUMBER]);
  assert.deepEqual(reports.map(x => [x.session, x.cause, x.responses]),
    [['new', 'edge', undefined], ['reused', 'edge', undefined], ['new', 'api', undefined]]);
  assert.deepEqual(ends.map(x => [x.reason, x.lookups]), [['api_denied', 1], ['api_denied', 2], ['api_denied', 1]]);
  assert.ok(!JSON.stringify([reports, ends]).includes(NUMBER));
  await f.close();
});

test('scores the gateway of each new context the edge accepted or refused, but no API refusal or kept session', async () => {
  const scores = [];
  let position = 5;
  const f = fixture([EDGE, {}, EDGE, { status: 403 }, EDGE], { onGatewayScore: fields => scores.push([fields.gateway, fields.accepted]) });
  const run = () => f.run(NUMBER, { maxTimeout: 40_000, gateway: () => position });
  await run();
  position = 6;
  await run();
  // The kept session refused: its gateway let it in once, and the next context takes another.
  await run();
  position = 7;
  await run();
  assert.deepEqual(scores, [[5, false], [6, true]]);
  // Scoring that fails never changes the lookup.
  const failing = fixture([EDGE], { onGatewayScore: () => { throw new Error('score'); } });
  assert.equal((await failing.run(NUMBER, { gateway: () => 8 })).status, 'success');
  await f.close(); await failing.close();
});

test('keeps an idle working session for two hours by default', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const reports = [], f = fixture([], { onSessionEnd: fields => reports.push(fields) });
  await f.run();
  t.mock.timers.tick(FEDEX_SESSION_IDLE_MS - 1);
  await tick();
  assert.equal(f.contexts[0].closed, false);
  t.mock.timers.tick(1);
  await tick();
  assert.equal(f.contexts[0].closed, true);
  assert.deepEqual(reports.map(x => x.reason), ['idle']);
  await f.close();
});

test('keeps a session in use for eight hours by default', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const hour = 60 * 60_000, reports = [], f = fixture([], { onSessionEnd: fields => reports.push(fields) });
  for (let at = 0; at < FEDEX_SESSION_MAX_AGE_MS; at += hour) {
    await f.run();
    t.mock.timers.tick(hour - 1);
    await tick();
    assert.equal(f.contexts[0].closed, false);
    t.mock.timers.tick(1);
  }
  await tick();
  assert.equal(f.contexts.length, 1);
  assert.equal(f.contexts[0].closed, true);
  assert.deepEqual(reports.map(x => x.reason), ['max_age']);
  await f.close();
});

for (const [reason, settings] of [['idle', { idleMs: 20, maxAgeMs: 100 }], ['max_age', { idleMs: 100, maxAgeMs: 20 }]]) {
  test(`records ${reason} expiry exactly once with the last verified lookup age`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
    const reports = [], f = fixture([], { ...settings, onSessionEnd: fields => reports.push(fields) });
    await f.run();
    t.mock.timers.tick(21);
    await tick();
    assert.equal(f.contexts[0].closed, true);
    assert.equal(reports.length, 1);
    assert.equal(reports[0].reason, reason);
    assert.equal(reports[0].hadVerifiedLookup, true);
    assert.equal(reports[0].idleMs, 21);
    assert.equal(reports[0].sinceVerifiedMs, 21);
    await f.close();
    assert.equal(reports.length, 1);
  });
}

test('names a disconnected browser and an unexpectedly closed page separately', async () => {
  const reports = [], f = fixture([], { onSessionEnd: fields => reports.push(fields) });
  await f.run();
  f.contexts[0].closed = true;
  await f.run();
  assert.equal(reports[0].reason, 'page_closed');
  await f.close();
  assert.equal(reports[1].reason, 'browser_disconnected');
});

test('a failed session-end reporter cannot prevent disposal or change the captured reply', async () => {
  const f = fixture([{ status: 403 }], { onSessionEnd: () => { throw new Error('PRIVATE diagnostics'); } });
  assert.equal((await f.run()).capturedResponses[0].status, 403);
  assert.equal(f.contexts[0].closed, true);
  assert.equal((await f.run()).reason, 'fedex-session-new');
  await f.close();
});

const GIB = 1024 ** 3;
const memory = (workingSetBytes, limitBytes = 4 * GIB) => () => ({ currentBytes: 4 * GIB, workingSetBytes, limitBytes });
const holding = (settings = {}) => {
  const holds = [];
  const sessions = new FedExSessions({ settleMs: 0, incompleteSettleMs: 0, onRefusal: () => {}, onSessionEnd: () => {}, onSession: () => {},
    onHold: fields => holds.push(fields), ...settings });
  return { holds, sessions };
};

test('the hold limits are named constants that sessions use by default', () => {
  const sessions = new FedExSessions();
  assert.equal(sessions.holdMaxLookups, FEDEX_HOLD_MAX_LOOKUPS);
  assert.equal(sessions.holdMaxAgeMs, FEDEX_HOLD_MAX_AGE_MS);
  assert.equal(sessions.holdMaxMemoryShare, FEDEX_HOLD_MAX_MEMORY_SHARE);
  assert.ok(FEDEX_HOLD_MAX_LOOKUPS > 8 && FEDEX_HOLD_MAX_AGE_MS > 0 && FEDEX_HOLD_MAX_MEMORY_SHARE < 0.85);
});

test('holds a browser with a verified session past its recycle count until the lookup cap', async () => {
  const { holds, sessions } = holding({ holdMaxLookups: 3 });
  const f = fixture([], { sessions });
  await f.run();
  const entry = { id: 1, browser: f.browser, temporaryContextUses: 8 };
  // The cgroup's working set leaves out reclaimable file cache, as TRAWL's pool does.
  assert.equal(sessions.holds(entry, memory(2 * GIB)), true);
  assert.equal(sessions.holds(entry, memory(2 * GIB)), true);
  assert.deepEqual(holds, [{ host: 'api.fedex.com', state: 'held', browser: 1, contexts: 8, sessionLookups: 1,
    sessionAgeMs: holds[0].sessionAgeMs, memoryPercent: 50 }]);
  // Other carriers' new contexts and FedEx's own lookups both count.
  entry.temporaryContextUses = 10;
  assert.equal(sessions.holds(entry, memory(2 * GIB)), true);
  assert.equal((await f.run(OTHER)).reason, 'fedex-session-reused');
  assert.equal(sessions.holds(entry, memory(2 * GIB)), false);
  assert.equal(holds.length, 2);
  assert.equal(holds[1].state, 'ended');
  assert.equal(holds[1].reason, 'lookups');
  assert.equal(holds[1].lookups, 3);
  assert.equal(holds[1].contexts, 10);
  assert.equal(holds[1].sessionLookups, 2);
  // The pool now recycles as usual; the session lasts until it does.
  assert.equal(f.contexts[0].closed, false);
  assert.equal(sessions.holds(entry, memory(GIB)), false);
  assert.equal(holds.length, 2);
  assert.equal(JSON.stringify(holds).includes(NUMBER), false);
  assert.equal(JSON.stringify(holds).includes(OTHER), false);
  await f.close();
  assert.equal(holds.length, 2);
});

test('ends a hold at its maximum age', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const { holds, sessions } = holding({ holdMaxAgeMs: 100 });
  const f = fixture([], { sessions });
  await f.run();
  const entry = { id: 0, browser: f.browser, temporaryContextUses: 8 };
  t.mock.timers.tick(5);
  assert.equal(sessions.holds(entry, memory(GIB)), true);
  t.mock.timers.tick(99);
  assert.equal(sessions.holds(entry, memory(GIB)), true);
  t.mock.timers.tick(1);
  assert.equal(sessions.holds(entry, memory(GIB)), false);
  assert.deepEqual(holds.map(row => [row.state, row.reason]), [['held', undefined], ['ended', 'age']]);
  assert.equal(holds[1].heldMs, 100);
  assert.equal(holds[1].sessionAgeMs, 105);
  await f.close();
});

test('memory above the threshold declines or ends a hold, and an unreadable limit declines it', async () => {
  for (const [usage, reason, percent] of [[memory(3 * GIB), 'memory', 75], [memory(GIB, null), 'memory_unknown', null],
    [undefined, 'memory_unknown', null], [() => { throw new Error('PRIVATE'); }, 'memory_unknown', null]]) {
    const { holds, sessions } = holding();
    const f = fixture([], { sessions });
    await f.run();
    const entry = { id: 0, browser: f.browser, temporaryContextUses: 8 };
    assert.equal(sessions.holds(entry, usage), false);
    assert.deepEqual(holds.map(row => [row.state, row.reason, row.memoryPercent]), [['declined', reason, percent]]);
    // A declined browser is recycled as usual and never held later.
    assert.equal(sessions.holds(entry, memory(GIB)), false);
    assert.equal(holds.length, 1);
    await f.close();
  }
  const { holds, sessions } = holding();
  const f = fixture([], { sessions });
  await f.run();
  const entry = { id: 0, browser: f.browser, temporaryContextUses: 8 };
  assert.equal(sessions.holds(entry, memory(2.8 * GIB)), true);
  assert.equal(sessions.holds(entry, memory(2.9 * GIB)), false);
  assert.deepEqual(holds.map(row => [row.state, row.reason, row.memoryPercent]), [['held', undefined, 70], ['ended', 'memory', 73]]);
  await f.close();
});

test('only a working verified session holds its browser, and a lookup in progress keeps the hold', async () => {
  const { holds, sessions } = holding();
  const entryOf = f => ({ id: 0, browser: f.browser, temporaryContextUses: 8 });
  assert.equal(sessions.holds({ id: 0, browser: new EventEmitter(), temporaryContextUses: 8 }, memory(GIB)), false);
  assert.equal(sessions.holds({ id: 0 }, memory(GIB)), false);
  const refused = fixture([{ status: 403 }], { sessions });
  await refused.run();
  assert.equal(sessions.holds(entryOf(refused), memory(GIB)), false);
  // A new session is not verified before its first reply.
  let first;
  const cold = fixture([{ bodyGate: new Promise(resolve => { first = resolve; }) }], { sessions });
  const opening = cold.run();
  await tick();
  assert.equal(sessions.holds(entryOf(cold), memory(GIB)), false);
  first();
  await opening;
  // A verified session's next lookup clears its verification until the reply.
  let next;
  const f = fixture([{}, { bodyGate: new Promise(resolve => { next = resolve; }) }], { sessions });
  await f.run();
  assert.equal(sessions.holds(entryOf(f), memory(GIB)), true);
  const active = f.run(OTHER);
  await tick();
  assert.equal(sessions.holds(entryOf(f), memory(GIB)), true);
  next();
  assert.equal((await active).reason, 'fedex-session-reused');
  assert.equal(sessions.holds(entryOf(f), memory(GIB)), true);
  assert.deepEqual(holds.map(row => row.state), ['held']);
  await refused.close(); await cold.close(); await f.close();
});

test('a session that ends ends its hold, and a later session cannot hold the same browser', async () => {
  const { holds, sessions } = holding();
  const f = fixture([{}, { status: 403 }, {}], { sessions });
  await f.run();
  const entry = { id: 0, browser: f.browser, temporaryContextUses: 8 };
  assert.equal(sessions.holds(entry, memory(GIB)), true);
  await f.run();
  assert.equal(f.contexts[0].closed, true);
  assert.deepEqual(holds.map(row => [row.state, row.reason]), [['held', undefined], ['ended', 'session_end']]);
  assert.equal(holds[1].sessionLookups, 2);
  assert.equal((await f.run()).reason, 'fedex-session-new');
  assert.equal(sessions.holds(entry, memory(GIB)), false);
  assert.equal(holds.length, 2);
  await f.close();
});

test('a failed hold reporter cannot change the decision', async () => {
  const { sessions } = holding({ onHold: () => { throw new Error('PRIVATE'); } });
  const f = fixture([], { sessions });
  await f.run();
  assert.equal(sessions.holds({ id: 0, browser: f.browser, temporaryContextUses: 8 }, memory(GIB)), true);
  await f.close();
});

// TRAWL's pool, reduced to the lease choice and rolling replacement. The lines
// the patch changes are kept as upstream writes them.
const upstreamPool = `import type { PoolBrowser } from "@trawl/types"

export class BrowserPool {
  private entries: PoolBrowser[] = []
  private replacementRunning = false
  private memoryUsage?: () => { currentBytes: number | null; limitBytes: number | null; workingSetBytes?: number } | undefined
  warming?: (entry: PoolBrowser) => Promise<void>

  constructor({ entries, memoryUsage }: { entries: PoolBrowser[]; memoryUsage?: () => undefined }) {
    this.entries = entries
    this.memoryUsage = memoryUsage
  }

  pickEntry(domain?: string): PoolBrowser | undefined {
    const available = this.entries.filter((e) => !e.busy)
    if (available.length === 0) return
    if (domain) {
      const sticky = available.find((e) => e.lastDomain === domain)
      if (sticky) return sticky
    }
    return available[0]
  }

  async runNextRollingReplacement(): Promise<void> {
    if (this.replacementRunning) return
    const entry = this.entries.find(
      (candidate) =>
        candidate.replacementRequested &&
        !candidate.restarting &&
        !candidate.busy &&
        !candidate.cleaning &&
        (!candidate.retainedContexts || candidate.replacementRecovery),
    )
    if (!entry) return
    this.replacementRunning = true
    const reason = entry.replacementRequested as string
    const recovery = Boolean(entry.replacementRecovery)
    entry.replacementRequested = undefined
    entry.replacementRecovery = false
    try {
      await this.warming?.(entry)
      if (entry.retainedContexts && !recovery) {
        entry.replacementRequested ??= reason
        return
      }
      while (entry.busy) await new Promise((resolve) => setTimeout(resolve, 1))
      if (entry.retainedContexts && !recovery) {
        entry.replacementRequested ??= reason
        return
      }
      entry.replaced = reason
    } finally {
      this.replacementRunning = false
    }
  }

  finishRelease(entry: PoolBrowser): void {
    const memory = this.memoryUsage?.()
    if (
      memory?.limitBytes != null &&
      memory.currentBytes != null &&
      (memory.workingSetBytes ?? memory.currentBytes) > memory.limitBytes * 0.85
    ) {
      entry.replacementRequested = "container memory pressure"
      entry.replacementRecovery = true
    }
    if (entry.replacementRequested) void this.runNextRollingReplacement()
  }
}
`;

// The patched pool asks the image's singleton, which the fixtures share here without its reply waits.
async function patchedPool(t) {
  const { settleMs, incompleteSettleMs } = fedexSessions;
  Object.assign(fedexSessions, { settleMs: 0, incompleteSettleMs: 0 });
  t.after(() => Object.assign(fedexSessions, { settleMs, incompleteSettleMs }));
  const source = fedexBrowserPool(upstreamPool).replace('"../../tiers/src/utils/fedex-session.mjs"',
    JSON.stringify(new URL('./fedex-session.mjs', import.meta.url).href));
  const js = stripTypeScriptTypes(source, { mode: 'strip' });
  return (await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)).BrowserPool;
}

test('the patched pool keeps a held browser through recycles but not through recovery replacements', async t => {
  const reports = []; t.mock.method(console, 'warn', text => { reports.push(JSON.parse(text)); });
  const BrowserPool = await patchedPool(t);
  const held = fixture([], { sessions: fedexSessions }), other = fixture([], { sessions: fedexSessions });
  await held.run();
  const a = { id: 0, browser: held.browser, temporaryContextUses: 8, replacementRequested: '8 temporary contexts created' };
  const b = { id: 1, browser: other.browser, temporaryContextUses: 8, replacementRequested: '8 temporary contexts created' };
  const pool = new BrowserPool({ entries: [a, b], memoryUsage: memory(GIB) });
  assert.equal(pool.pickEntry('www.fedex.com'), a);
  await pool.runNextRollingReplacement();
  assert.equal(a.replaced, undefined);
  assert.equal(a.replacementRequested, '8 temporary contexts created');
  // Browser B holds no FedEx session, so it recycles as usual.
  assert.equal(b.replaced, '8 temporary contexts created');
  await pool.runNextRollingReplacement();
  assert.equal(a.replaced, undefined);
  assert.deepEqual(reports.filter(row => row.event === 'fedex.browser-hold').map(row => [row.state, row.browser]), [['held', 0]]);
  a.replacementRecovery = true;
  await pool.runNextRollingReplacement();
  assert.equal(a.replaced, '8 temporary contexts created');
  await held.close(); await other.close();
});

test('the patched pool rechecks the hold once the replacement is warm', async t => {
  t.mock.method(console, 'warn', () => {});
  const BrowserPool = await patchedPool(t);
  const f = fixture([{ status: 403 }, {}], { sessions: fedexSessions });
  await f.run();
  const entry = { id: 0, browser: f.browser, temporaryContextUses: 8, replacementRequested: '8 temporary contexts created' };
  const pool = new BrowserPool({ entries: [entry], memoryUsage: memory(GIB) });
  // A new session is verified on the incumbent while its replacement warms.
  pool.warming = async () => { await f.run(); };
  await pool.runNextRollingReplacement();
  assert.equal(entry.replaced, undefined);
  assert.equal(entry.replacementRequested, '8 temporary contexts created');
  // Once that session ends, even a session verified during the next warm-up cannot hold the browser.
  await f.close();
  await pool.runNextRollingReplacement();
  assert.equal(entry.replaced, '8 temporary contexts created');
});

test('memory pressure never takes the last browser with a verified session, until the memory is nearly spent', async t => {
  const reports = []; t.mock.method(console, 'warn', text => { reports.push(JSON.parse(text)); });
  const BrowserPool = await patchedPool(t);
  const first = fixture([], { sessions: fedexSessions }), second = fixture([], { sessions: fedexSessions });
  const cold = fixture([], { sessions: fedexSessions });
  await first.run(); await second.run();
  const a = { id: 0, browser: first.browser }, b = { id: 1, browser: second.browser };
  let used = 3.5 * GIB, warm;
  const pool = new BrowserPool({ entries: [a, b], memoryUsage: () => memory(used)() });
  pool.warming = () => new Promise(resolve => { warm = resolve; });
  const settled = () => new Promise(resolve => setTimeout(resolve, 5));
  // Both hold a session: the first lease to end above 85% has its browser replaced, and the other's ends meanwhile.
  pool.finishRelease(b);
  pool.finishRelease(a);
  assert.equal(a.replacementRequested, undefined);
  warm(); await settled();
  assert.equal(b.replaced, 'container memory pressure');
  // The new browser has no session yet, so the other stays, on every lease; it is reported once.
  b.browser = cold.browser;
  pool.finishRelease(a); pool.finishRelease(a);
  assert.equal(a.replaced, undefined);
  assert.deepEqual(reports.filter(row => row.state === 'spared').map(row => [row.reason, row.browser, row.memoryPercent]), [['memory', 0, 88]]);
  // Once the new browser holds a session, or once the memory is nearly spent, the other goes.
  used = 3.9 * GIB;
  pool.finishRelease(a);
  warm(); await settled();
  assert.equal(a.replaced, 'container memory pressure');
  a.replaced = undefined; used = 3.5 * GIB;
  await cold.run();
  pool.finishRelease(a);
  warm(); await settled();
  assert.equal(a.replaced, 'container memory pressure');
  await first.close(); await second.close(); await cold.close();
});

test('memory pressure takes a browser without a verified session as before', async t => {
  t.mock.method(console, 'warn', () => {});
  const BrowserPool = await patchedPool(t);
  const refused = fixture([{ status: 403 }], { sessions: fedexSessions });
  await refused.run();
  const entry = { id: 0, browser: refused.browser };
  const pool = new BrowserPool({ entries: [entry], memoryUsage: memory(3.5 * GIB) });
  pool.finishRelease(entry);
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(entry.replaced, 'container memory pressure');
  await refused.close();
});

test('the pool patch refuses an upstream pool whose patched lines changed', () => {
  assert.throws(() => fedexBrowserPool(upstreamPool.replace('memory.limitBytes * 0.85', 'memory.limitBytes * 0.8')), /TRAWL browser pool changed/);
  assert.throws(() => fedexBrowserPool(upstreamPool.replace('(!candidate.retainedContexts || candidate.replacementRecovery)',
    '!candidate.retainedContexts')), /TRAWL browser pool changed/);
  assert.throws(() => fedexBrowserPool(upstreamPool.replace('      if (entry.retainedContexts && !recovery) {', '      if (!recovery) {')),
    /TRAWL browser pool changed/);
  assert.throws(() => fedexBrowserPool(upstreamPool.replace('if (domain) {', 'if (domain !== undefined) {')), /TRAWL browser pool changed/);
});

test('the image installs the pool patch from the helper it imports', () => {
  assert.match(readFileSync(new URL('./install.mjs', import.meta.url), 'utf8'),
    /import \{ fedexBrowserPool \} from '\/app\/packages\/tiers\/src\/utils\/fedex-session\.mjs';/);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JT_MY_CAPTURE_BYTES, JT_MY_LOOKUP, isJtMyLookup, jAndTMyBrowserNumber, jtMyPageUrl, runJAndTMyBrowser } from './j-and-t-my-browser.mjs';

const number = '680000000000017';
const url = jtMyPageUrl(number);
const capture = { captureResponses: [JT_MY_LOOKUP] };
const form = (over = {}) => new URLSearchParams({ _token: 'PRIVATE', wb: number, randstr: 'PRIVATE', ticket: 'PRIVATE', ...over }).toString();
const REPLY = `<div class="accordion"><b>${number}</b></div>`;
const FRAME = 'https://sg.captcha.gtimg.com/template/drag_ele_global.html';
const VERDICT = 'https://sg.captcha.qcloud.com/cap_union_new_verify';

/** The page, its puzzle's frame and Tencent's verdicts, one per drag. */
function fixture({ verdicts = ['0'], reply = [200, REPLY], post = form(), frame = true, plan = { ok: true }, speed = 1, selfPress = true, length } = {}) {
  const handlers = {}, routes = [], state = { closed: 0, policy: 0, aborted: 0, presses: 0, drags: 0, refreshed: 0, moves: [] };
  const mainFrame = { url: () => url };
  let held = false, knob = 0, generation = 0, open = false;
  const respond = (address, status, text, request = {}) => handlers.response?.({ url: () => address, status: () => status,
    headers: () => ({ 'content-type': 'text/html', 'set-cookie': 'PRIVATE', ...(length ? { 'content-length': String(length) } : {}) }),
    request: () => ({ url: () => address, method: () => 'POST', frame: () => mainFrame, postData: () => null, ...request }), body: async () => Buffer.from(text) });
  const lookup = async () => {
    const request = { url: () => JT_MY_LOOKUP, method: () => 'POST', frame: () => mainFrame, postData: () => post };
    let allowed = true;
    await routes.find(([pattern]) => pattern === JT_MY_LOOKUP)[1]({ request: () => request, abort: async () => { allowed = false; state.aborted++; }, fallback: async () => {} });
    if (allowed) respond(JT_MY_LOOKUP, reply[0], reply[1], request);
  };
  const at = () => ({ piece: { x: 10 + knob * speed } });
  const puzzle = { url: () => FRAME, frameElement: async () => ({ boundingBox: async () => ({ x: 100, y: 50, width: 360, height: 360 }) }),
    evaluate: async task => typeof task === 'string'
      ? { generation: `g${generation}`, at: at(), plan: { start: { x: 40, y: 300 }, distance: 120, remaining: 250, ...plan } }
      : { generation: `g${generation}`, at: at() },
    locator: () => ({ first: () => ({ click: async () => { state.refreshed++; generation++; } }) }) };
  const page = { on: (name, fn) => { handlers[name] = fn; }, off: name => { delete handlers[name]; },
    route: async (pattern, fn) => { routes.push([pattern, fn]); }, unroute: async () => {},
    goto: async () => { open = frame && selfPress; return { status: () => 200 }; },
    url: () => url, bringToFront: async () => {}, mainFrame: () => mainFrame, frames: () => open ? [mainFrame, puzzle] : [mainFrame],
    locator: () => ({ click: async () => { state.presses++; open = frame; } }),
    waitForTimeout: async ms => { await new Promise(resolve => setTimeout(resolve, Math.min(ms, 2))); },
    mouse: { down: async () => { held = true; }, move: async x => { if (held) { state.moves.push(x); knob = x - state.moves[0] + 12; } },
      up: async () => {
        held = false; state.drags++;
        const code = verdicts[state.drags - 1] ?? '50';
        state.dragged = knob; knob = 0; generation++;
        respond(VERDICT, 200, JSON.stringify({ errorCode: code, ticket: 'PRIVATE' }));
        if (code === '0') { open = false; setTimeout(lookup, 5); }
      } },
  };
  const options = { url, capture, tier: 3, maxTimeout: 5000, paceMs: 0,
    handle: { browser: { newContext: async () => ({ newPage: async () => page, close: async () => { state.closed++; } }) } },
    installPolicy: async () => { state.policy++; } };
  return { options, handlers, state };
}

test('accepts only the whole waybill in the official page\'s address and its exact lookup', () => {
  assert.equal(jAndTMyBrowserNumber(url, capture), number);
  for (const candidate of [`${url}?x=1`, `${url}#x`, `${url}/`, url.replace('www.', ''), url.replace('https:', 'http:'), jtMyPageUrl('680-1'), jtMyPageUrl('ABCDEFGHIJ'),
    url.replace('/tracking/', '/track/'), 'not an address']) assert.equal(jAndTMyBrowserNumber(candidate, capture), null, candidate);
  assert.equal(jAndTMyBrowserNumber(url, { captureResponses: [`${JT_MY_LOOKUP}?x=1`] }), null);
  assert.equal(jAndTMyBrowserNumber(url, { captureResponses: [JT_MY_LOOKUP, JT_MY_LOOKUP] }), null);
  assert.equal(jAndTMyBrowserNumber(url), null);
});

test('binds only the page\'s verified lookup of the whole waybill', () => {
  const mainFrame = {}, page = { mainFrame: () => mainFrame };
  const request = (post, address = JT_MY_LOOKUP, method = 'POST', frame = mainFrame) => ({ url: () => address, method: () => method, frame: () => frame, postData: () => post });
  assert.equal(isJtMyLookup(request(form()), number, page), true);
  for (const candidate of [request(form({ wb: `${number}1` })), request(form({ wb: `${number},680000000000024` })), request(form({ ticket: '' })), request(form({ phone: '1' })),
    request(`${form()}&wb=${number}`), request(null), request('x'.repeat(9000)), request(form(), `${JT_MY_LOOKUP}?x=1`), request(form(), JT_MY_LOOKUP, 'GET'),
    request(form(), JT_MY_LOOKUP, 'POST', {})]) assert.equal(isJtMyLookup(candidate, number, page), false);
});

test('drags the puzzle the page opens and captures the lookup it then makes', async () => {
  const active = fixture();
  const result = await runJAndTMyBrowser(active.options);
  assert.equal(result.reason, 'jt-my-reply');
  assert.equal(result.capturedResponses.length, 1);
  const [row] = result.capturedResponses;
  assert.equal(row.trackingNumberSubmitted, number); assert.equal(row.body, REPLY); assert.equal(row.error, null);
  assert.deepEqual(row.headers, { 'content-type': 'text/html' });
  assert.equal(JSON.stringify(result).includes('PRIVATE'), false);
  assert.equal(Math.round(active.state.dragged), 120);
  assert.equal(active.state.presses, 0); assert.equal(active.state.closed, 1); assert.equal(active.state.policy, 1);
  assert.deepEqual(Object.keys(active.handlers), []);
});

test('moves the knob less when the piece runs faster', async () => {
  const active = fixture({ speed: 1.25 });
  assert.equal((await runJAndTMyBrowser(active.options)).reason, 'jt-my-reply');
  assert.equal(Math.round(active.state.dragged), 96);
});

test('drags the next puzzle when Tencent refuses one, three at most', async () => {
  const second = fixture({ verdicts: ['50', '0'] });
  assert.equal((await runJAndTMyBrowser(second.options)).reason, 'jt-my-reply');
  assert.equal(second.state.drags, 2);
  const refused = fixture({ verdicts: [] });
  const result = await runJAndTMyBrowser(refused.options);
  assert.equal(result.reason, 'jt-my-verification_unfinished');
  assert.equal(refused.state.drags, 3); assert.equal(result.capturedResponses.length, 0); assert.equal(refused.state.closed, 1);
});

test('asks for another picture when the gap is not certain, and says so when none was', async () => {
  const active = fixture({ plan: { ok: false } });
  const result = await runJAndTMyBrowser(active.options);
  assert.equal(result.reason, 'jt-my-ambiguous_image');
  assert.equal(active.state.drags, 0); assert.equal(active.state.refreshed, 5);
});

test('lets no lookup of another waybill through', async () => {
  const active = fixture({ post: form({ wb: '680000000000024' }) });
  active.options.maxTimeout = 1200;
  const result = await runJAndTMyBrowser(active.options);
  assert.equal(active.state.aborted, 1); assert.equal(result.capturedResponses.length, 0);
  assert.equal(result.reason, 'jt-my-capture_missing');
});

test('keeps a refusal\'s status without its page, and no reply beyond its size', async () => {
  const refused = await runJAndTMyBrowser(fixture({ reply: [422, 'PRIVATE'] }).options);
  assert.deepEqual([refused.capturedResponses[0].status, refused.capturedResponses[0].body], [422, '']);
  const challenged = await runJAndTMyBrowser(fixture({ reply: [200, '<title>Just a moment...</title>PRIVATE'] }).options);
  assert.deepEqual([challenged.capturedResponses[0].error, challenged.capturedResponses[0].body], ['challenge-html', null]);
  const huge = await runJAndTMyBrowser(fixture({ length: JT_MY_CAPTURE_BYTES + 1 }).options);
  assert.deepEqual([huge.capturedResponses[0].truncated, huge.capturedResponses[0].body], [true, null]);
});

test('ends unfinished when no puzzle opens before the deadline', async () => {
  const active = fixture({ frame: false });
  active.options.maxTimeout = 600;
  const result = await runJAndTMyBrowser(active.options);
  assert.equal(result.reason, 'jt-my-verification_unfinished');
  assert.equal(active.state.drags, 0); assert.equal(active.state.closed, 1);
});

test('already cancelled work never opens a browser context', async () => {
  const active = fixture(), controller = new AbortController();
  controller.abort();
  await assert.rejects(runJAndTMyBrowser({ ...active.options, signal: controller.signal }), { name: 'AbortError' });
  assert.equal(active.state.closed, 0);
});

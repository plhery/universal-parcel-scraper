import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { ChallengeError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, CORREOS_CHILE_READS, CORREOS_CHILE_WINDOW_MS } from './adapter.js';
import fixture from './fixtures/customs.json' with { type: 'json' };
import { fetchCorreosChileInBrowser } from './browser.js';

vi.mock('./browser.js', () => ({ fetchCorreosChileInBrowser: vi.fn() }));
const number = 'SX000000005CL';
function tracker(configured = true, status = 403) {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('blocked', { status }));
  const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
  return { recorder, fetcher, carrier: adapter({ fetcher, recorder,
    env: configured ? { CORREOS_CHILE_BROWSER_WS_ENDPOINT: 'ws://browser.test/synthetic' } : {},
    trawl: null, browserExecutablePath: null }) };
}
afterEach(() => { vi.clearAllMocks(); });

it('asks the browser after the plain read is challenged, inside the supplied budget, and records both steps', async () => {
  const h = tracker();
  vi.mocked(fetchCorreosChileInBrowser).mockResolvedValue({ status: 'delivered', last_status_text: 'Delivered', last_update: null, expected_delivery: null, events: [] });
  await expect(h.carrier.track({ number }, { budgetMs: 20_000 })).resolves.toMatchObject({ status: 'delivered' });
  expect(fetchCorreosChileInBrowser).toHaveBeenCalledWith(number, 'ws://browser.test/synthetic', expect.any(AbortSignal), expect.any(Number), undefined);
  expect(vi.mocked(fetchCorreosChileInBrowser).mock.calls[0]![3]).toBeLessThanOrEqual(20_000);
  expect(h.recorder.step.mock.calls.map(([r]) => [r.step, r.outcome])).toEqual([['direct', 'challenge'], ['browser', 'ok']]);
  expect(h.fetcher).toHaveBeenCalledOnce();
  expect(h.carrier.recognize).toBeUndefined();
});

it('keeps the plain read\'s answer, a missing parcel included, without a browser session', async () => {
  const bootstrap = readFileSync(fileURLToPath(new URL('./fixtures/bootstrap.html', import.meta.url)), 'utf8');
  const answering = (reply: unknown) => {
    const h = tracker();
    h.fetcher.mockReset().mockResolvedValueOnce(new Response(bootstrap, { headers: [
      ['set-cookie', 'JSESSIONID=syntheticSession123; Path=/'], ['set-cookie', 'SERVER_ID=syntheticServer123; Path=/']] }))
      .mockResolvedValueOnce(Response.json(reply));
    return h;
  };
  await expect(answering(fixture).carrier.track({ number })).resolves.toMatchObject({ current_stage: 'customs' });
  await expect(answering({ error: true, descripcion: 'Seguimiento no encontrado' }).carrier.track({ number }))
    .rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
  expect(fetchCorreosChileInBrowser).not.toHaveBeenCalled();
});

it('hands a plain read that is too slow to the browser while the lookup has time for one', async () => {
  let elapsed = 0;
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
  try {
    const h = tracker();
    h.fetcher.mockReset().mockImplementation(async () => { elapsed = 23_000; return new Response('', { status: 200 }); });
    vi.mocked(fetchCorreosChileInBrowser).mockResolvedValue({ status: 'delivered', last_status_text: 'Delivered', last_update: null, expected_delivery: null, events: [] });
    await expect(h.carrier.track({ number })).resolves.toMatchObject({ status: 'delivered' });
    expect(h.recorder.step.mock.calls.map(([r]) => [r.step, r.outcome])).toEqual([['direct', 'transport'], ['browser', 'ok']]);
    expect(vi.mocked(fetchCorreosChileInBrowser).mock.calls[0]![3]).toBe(22_000);
  } finally { clock.mockRestore(); }
});

it('keeps the plain read\'s challenge without a browser, a budget too short for one and the browser\'s refusal', async () => {
  const plain = tracker(false);
  await expect(plain.carrier.track({ number })).rejects.toMatchObject({ kind: 'challenge' });
  expect(plain.recorder.step.mock.calls.map(([r]) => [r.step, r.outcome])).toEqual([['direct', 'challenge']]);
  await expect(tracker().carrier.track({ number }, { budgetMs: 1000 })).rejects.toMatchObject({ kind: 'budget' });
  expect(fetchCorreosChileInBrowser).not.toHaveBeenCalled();
  vi.mocked(fetchCorreosChileInBrowser).mockRejectedValue(new ChallengeError('Correos de Chile'));
  await expect(tracker().carrier.track({ number })).rejects.toMatchObject({ kind: 'challenge' });
});

it('waits for its turn past the pace the portal takes, and without the time for it fails as our own pacing, browser and all', async () => {
  vi.useFakeTimers();
  try {
    const h = tracker(true, 404);
    vi.mocked(fetchCorreosChileInBrowser).mockRejectedValue(new ChallengeError('Correos de Chile'));
    const track = (budgetMs?: number) => h.carrier.track({ number }, { budgetMs }).then(() => null, (error: unknown) => error);
    for (let read = 0; read < CORREOS_CHILE_READS; read += 1) await track();
    expect(h.fetcher).toHaveBeenCalledTimes(CORREOS_CHILE_READS);
    vi.mocked(fetchCorreosChileInBrowser).mockClear();
    await expect(track()).resolves.toMatchObject({ kind: 'rate_limited', reason: 'self_paced', retryAfterMs: CORREOS_CHILE_WINDOW_MS });
    expect(h.fetcher).toHaveBeenCalledTimes(CORREOS_CHILE_READS);
    expect(fetchCorreosChileInBrowser).not.toHaveBeenCalled();
    // Another transport reaches the portal from another address.
    const other = tracker(true, 404);
    await other.carrier.track({ number }).catch(() => undefined);
    expect(other.fetcher).toHaveBeenCalledOnce();
    // The turn that frees up in five seconds is waited for.
    await vi.advanceTimersByTimeAsync(CORREOS_CHILE_WINDOW_MS - 5_000);
    const waiting = track();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(h.fetcher).toHaveBeenCalledTimes(CORREOS_CHILE_READS);
    await vi.advanceTimersByTimeAsync(1_500);
    await waiting;
    expect(h.fetcher).toHaveBeenCalledTimes(CORREOS_CHILE_READS + 1);
  } finally { vi.useRealTimers(); }
});

it('does not retry rate limits, missing resources, malformed replies or cancellation', async () => {
  for (const status of [429, 404, 200]) await expect(tracker(false, status).carrier.track({ number })).rejects.toBeDefined();
  for (const configured of [false, true]) {
    const h = tracker(configured), controller = new AbortController(); controller.abort();
    await expect(h.carrier.track({ number }, { signal: controller.signal })).rejects.toBeDefined();
    expect(h.fetcher).not.toHaveBeenCalled();
  }
  expect(fetchCorreosChileInBrowser).not.toHaveBeenCalled();
});

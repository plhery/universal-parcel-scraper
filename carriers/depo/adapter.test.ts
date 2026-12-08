import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { IndeterminateError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { adapter, DepoTracker, depoAjaxUrl, depoPageUrl, normalizeDepoNumber, parseDepo } from './adapter.js';
import { depoMappedStage } from './status.js';
import numbers from './numbers.json' with { type: 'json' };
import statuses from './statuses.json' with { type: 'json' };
import sample from './fixtures/2000000047294.json' with { type: 'json' };
import unknown from './fixtures/not-found.json' with { type: 'json' };

const NUMBER = numbers.records[0]!.number;
const AJAX = depoAjaxUrl();
const copy = () => structuredClone(sample) as { type: string; states: { name: string; time: string; place: string | null }[] };
const capture = (data: unknown = sample, extra: Record<string, unknown> = {}) => ({ url: AJAX, status: 200, trackingNumberSubmitted: NUMBER,
  headers: {}, body: JSON.stringify(data), ...extra });
function harness(rows: unknown[] = [capture()], reason = 'depo-reply', url = depoPageUrl(NUMBER)) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(JSON.stringify({ url, html: '', statusCode: 200,
    tier: 3, cookies: [], capturedResponses: rows, timings: [{ tier: 3, reason }] }), { headers: { 'content-type': 'application/json' } }));
  const environment = { fetcher, recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null, trawl: new TrawlClient('https://trawl.invalid') };
  return { fetcher, environment, tracker: new DepoTracker(environment) };
}

describe('Depo tracker', () => {
  it('reads the module’s label number: registered by a shop, on a Slovak clock', () => {
    expect(parseDepo(sample, NUMBER)).toEqual({ status: 'pending', current_stage: 'registered', current_stage_source: 'carrier_map',
      last_status_text: 'registrovaná', last_update: '2017-07-20T14:51:00+02:00', expected_delivery: null,
      events: [{ time: '2017-07-20T14:51:00+02:00', description: 'registrovaná', stage: 'registered', stage_source: 'carrier_map' }] });
  });

  it('places a state, reads winter time and keeps a state it cannot stage, once and newest first', () => {
    // Invented: a later state at a pickup point in words the map does not know, listed twice.
    const reply = copy();
    const later = { name: 'Pripravená na výdajnom mieste', time: '03.01.2018 09:05', place: 'Bratislava' };
    reply.states.push(later, later);
    const result = parseDepo(reply, NUMBER);
    expect(result.events).toHaveLength(2);
    expect(result.events![0]).toMatchObject({ time: '2018-01-03T09:05:00+01:00', description: 'Pripravená na výdajnom mieste', location: 'Bratislava' });
    expect(result).toMatchObject({ last_status_text: 'Pripravená na výdajnom mieste', last_update: '2018-01-03T09:05:00+01:00' });
  });

  it('answers only for the number asked', () => {
    expect(() => parseDepo(unknown, '9999999999999')).toThrow(NotFoundError);
    expect(() => parseDepo(unknown, NUMBER)).toThrow(IndeterminateError);
    expect(() => parseDepo({ type: 'error', number: NUMBER, message: 'Synthetic refusal' }, NUMBER)).toThrow(IndeterminateError);
    expect(() => parseDepo({ type: 'error', number: null, message: null }, NUMBER)).toThrow(IndeterminateError);
  });

  it('refuses a reply it cannot read', () => {
    expect(() => parseDepo(null, NUMBER)).toThrow(SchemaError);
    expect(() => parseDepo({ states: [] }, NUMBER)).toThrow(SchemaError);
    expect(() => parseDepo({ type: 'recaptcha-failed' }, NUMBER)).toThrow(SchemaError);
    expect(() => parseDepo({ type: 'success', states: null }, NUMBER)).toThrow(SchemaError);
    for (const edit of [{ time: '2017-07-20 14:51' }, { time: '31.02.2017 14:51' }, { time: '20.07.1999 14:51' }, { time: '20.07.2017 24:00' },
      { name: ' ' }, { name: null }, { place: 3 }]) {
      const reply = copy(); reply.states = [{ ...reply.states[0]!, ...edit } as never];
      expect(() => parseDepo(reply, NUMBER), JSON.stringify(edit)).toThrow(SchemaError);
    }
    expect(() => parseDepo({ type: 'success', states: [] }, NUMBER)).toThrow(NoHistoryError);
  });

  it('takes the digits its tracker takes and refuses anything else before asking', async () => {
    expect(normalizeDepoNumber(' 2000 0000 47294 ')).toBe(NUMBER);
    const h = harness();
    for (const number of ['2000-000047294', 'DEPO2000000047294', '1'.repeat(31), '']) {
      await expect(h.tracker.fetch(number), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(h.fetcher).not.toHaveBeenCalled();
    for (const { number } of numbers.records) expect(detectCarrierMatch(number).carrier, number).not.toBe('depo');
  });

  it('asks the browser service for the tracker page and its bound lookup', async () => {
    const h = harness();
    await expect(h.tracker.fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'registered' });
    expect(h.fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(h.fetcher.mock.calls[0]?.[1]?.body))).toMatchObject({
      url: 'https://depo.sk/sledovanie-zasielky/?number=2000000047294', skipHttp: true, maxTier: 3, captureResponses: [AJAX] });
    expect(adapter(h.environment)).toMatchObject({ id: 'depo', steps: ['trawl'] });
    expect(adapter(h.environment).recognize).toBeUndefined();
    const stopped = new AbortController(); stopped.abort();
    await expect(h.tracker.fetch(NUMBER, { signal: stopped.signal })).rejects.toThrow();
    await expect(h.tracker.fetch(NUMBER, { budgetMs: 1000 })).rejects.toMatchObject({ kind: 'budget' });
  });

  it('reads an unknown number as not found, a refused token or the firewall as a challenge, and other answers as what they are', async () => {
    const missing = { ...unknown, number: NUMBER, message: unknown.message.replace('9999999999999', NUMBER) };
    await expect(harness([capture(missing)]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(harness([capture(null, { body: '', error: 'recaptcha-refused' })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(harness([capture(null, { body: '', error: 'recaptcha-refused' }), capture()]).tracker.fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'registered' });
    await expect(harness([capture(null, { body: '', error: 'challenge-html' })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(harness([capture(null, { status: 466, body: '' })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(harness([capture(null, { status: 403, body: '' })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(harness([capture(null, { status: 429, body: '', headers: { 'retry-after': '60' } })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 60000 });
    await expect(harness([capture(null, { status: 502, body: '' })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate', status: 502 });
    await expect(harness([capture(sample, { trackingNumberSubmitted: '2000000047295' })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    await expect(harness([capture(), capture(), capture()]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    await expect(harness([capture(sample, { truncated: true })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(harness([capture(null, { body: '', error: 'body-read' })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(harness([capture(null, { body: '<html>', error: 'invalid-json' })]).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    await expect(harness([capture()], 'depo-reply', 'https://depo.sk/').tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    await expect(harness([], 'depo-capture_missing').tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(harness([], 'depo-runtime').tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });

  it('needs the browser service', async () => {
    await expect(new DepoTracker({ env: {}, browserExecutablePath: null, recorder: NOOP_RECORDER, trawl: null }).fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'challenge' });
  });

  it('maps every state it has seen', () => {
    for (const entry of statuses.entries) {
      expect(depoMappedStage(entry.wording), entry.wording).toBe(entry.stage);
      expect(statusMapAnswer({ carrier: 'depo', providerCode: null, description: entry.wording }), entry.wording)
        .toMatchObject({ kind: 'mapped', stage: entry.stage });
    }
  });
});

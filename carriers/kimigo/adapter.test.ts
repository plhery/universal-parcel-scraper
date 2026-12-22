import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { kimigoLookup, kimigoPage, KimigoTracker, normalizeKimigoNumber, parseKimigoReply } from './adapter.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const ready = fixture('ready.json');
const anyCode = fixture('any-gr-code.json');
const missing = fixture('not-found.json');
const NUMBER = 'JY41260302S990017';
const CREATED = { stage: 'CREATED', at: '2026-03-02T09:10:00+05:00' };
const POINT = { name: 'Example point', address: 'Exampletown, Example Street 1' };
const reply = (stage: unknown, steps: unknown = [CREATED], rest: Record<string, unknown> = {}) => JSON.stringify({ stage, steps, point: POINT, ...rest });

describe('MyPoint replies', () => {
  it('reads a waiting parcel\'s dated steps, its point and the last day it is kept', () => {
    expect(parseKimigoReply(ready)).toEqual({
      status: 'out_for_delivery', current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map', last_status_text: 'Ready for pickup',
      last_update: '2026-03-17T12:36:04.217+05:00', expected_delivery: null,
      pickup_point: 'Example point\nExampletown, Example Street 1', pickup_deadline: '2026-04-16',
      events: [
        { time: '2026-03-17T12:36:04.217+05:00', description: 'Ready for pickup', stage: 'ready_for_pickup', stage_source: 'carrier_map', provider_code: 'READY' },
        { time: '2026-03-02T09:10:00+05:00', description: 'Order placed', stage: 'registered', stage_source: 'carrier_map', provider_code: 'CREATED' },
      ],
    });
  });

  it('names the stage of a step MyPoint does not date, and no point before the parcel waits there', () => {
    const moving = parseKimigoReply(reply('IN_TRANSIT', [CREATED, { stage: 'IN_TRANSIT' }], { keepUntil: '2026-04-16' }));
    expect(moving).toMatchObject({ current_stage: 'in_transit', last_status_text: 'On the way', provider_code: 'IN_TRANSIT', last_update: CREATED.at });
    expect(moving.events).toHaveLength(1);
    expect(moving).not.toHaveProperty('pickup_point');
    expect(moving).not.toHaveProperty('pickup_deadline');
  });

  it('reads a collected, a cancelled and a returning order', () => {
    const at = '2026-03-18T18:00:00+05:00';
    expect(parseKimigoReply(reply('ISSUED', [CREATED, { stage: 'READY', at: '2026-03-17T12:00:00+05:00' }, { stage: 'ISSUED', at }], { keepUntil: '2026-04-16' })))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered', delivered_at: at, pickup_point: 'Example point\nExampletown, Example Street 1' });
    expect(parseKimigoReply(reply('CANCELLED', [CREATED, { stage: 'CANCELLED', at }]))).toMatchObject({ current_stage: 'exception', last_status_text: 'Order cancelled' });
    expect(parseKimigoReply(reply('RETURNING', [CREATED, { stage: 'RETURNING', at }]))).toMatchObject({ current_stage: 'returned' });
  });

  it('takes "on the way" without one date as no history, since any GR code gets it', () => {
    expect(() => parseKimigoReply(anyCode)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('reads the not-found answer and refuses a changed reply', () => {
    expect(() => parseKimigoReply(missing)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of ['<html></html>', '[]', '{}', reply('LOST'), reply('READY', null), reply('READY', [{ stage: 'LOST' }]), reply('READY', ['READY']),
      reply('READY', [{ stage: 'READY', at: '2026-03-17' }])]) {
      expect(() => parseKimigoReply(body), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('stages a step by its code, or by the page\'s words', () => {
    expect(statusMap.stage('READY', 'anything')).toBe('ready_for_pickup');
    expect(statusMap.stage(null, 'picked up')).toBe('delivered');
    expect(statusMap.stage('LOST', 'lost')).toBeUndefined();
  });

  it('takes letters, digits and dashes with a digit, upper-cased and without spaces', () => {
    expect(normalizeKimigoNumber(` ${NUMBER.toLowerCase().replace('s', ' s')} `)).toBe(NUMBER);
    for (const other of ['JY123', 'KIMIGO', `${NUMBER}/..`, '1'.repeat(41)]) {
      expect(() => normalizeKimigoNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('Kimigo tracker', () => {
  const tracker = (fetcher: typeof fetch) => new KimigoTracker({ fetcher, recorder: NOOP_RECORDER });
  const site = (response: Response) => vi.fn<typeof fetch>(async (url, init) => {
    expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([kimigoLookup(NUMBER), kimigoPage(NUMBER)]);
    return response;
  });

  it('asks as the page does', async () => {
    await expect(tracker(site(new Response(ready))).fetch(NUMBER)).resolves.toMatchObject({ current_stage: 'ready_for_pickup' });
    for (const [response, kind] of [[new Response(missing, { status: 404 }), 'not_found'], [new Response('<html></html>', { status: 404 }), 'transport'],
      [new Response('', { status: 429 }), 'rate_limited'], [new Response('', { status: 403 }), 'challenge']] as const) {
      await expect(tracker(site(response)).fetch(NUMBER), kind).rejects.toMatchObject({ kind });
    }
  });
});

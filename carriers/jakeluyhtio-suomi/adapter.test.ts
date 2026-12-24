import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP, ORIGIN } from './adapter.js';
import { parseJakeluyhtioReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.txt');
const reply = JSON.parse(found) as Record<string, unknown>[];
const newer = reply[0]!;
const withShipment = (fields: Record<string, unknown>) => JSON.stringify([{ ...newer, ...fields }]);
const step = (ackTime: unknown, en = 'Shipment in transit') => ({ jysId: 'x', ackTime, location: null, trackingPageDescriptions: { fi: 'Kuljetuksessa', en, sv: 'Under transport' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Jakeluyhtiö Suomi', () => {
  it('reads the shipment with the newest step, its steps newest first and once each, without the other code', () => {
    const result = parseJakeluyhtioReply(found, ' test 0000000001 ');
    expect(result.events!.map(({ time, location, description, stage }) => [time, location, description, stage])).toEqual([
      ['2026-10-13T05:05:00.000Z', 'Vantaa', 'Shipment in transit', 'in_transit'],
      ['2026-10-12T14:20:00.000Z', 'Vantaa', 'Shipment received', undefined],
      ['2026-10-11T09:00:00.000Z', undefined, 'Shipment information received', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Shipment in transit',
      last_update: '2026-10-13T05:05:00.000Z', expected_delivery: '2026-10-14', weight_kg: 1.25 });
    expect(result.receiver_address).toBe('00100 Example');
    expect(viewerText(result)).not.toMatch(/00100|Example|EXAMPLE/);
    expect(JSON.stringify(result)).not.toContain('EXAMPLE');
    for (const [fields, address] of [[{ city: null }, '00100'], [{ postalCode: '' }, 'Example'], [{ postalCode: null, city: '-' }, undefined]] as const) {
      expect(parseJakeluyhtioReply(withShipment(fields), 'TEST0000000001').receiver_address).toBe(address);
    }
  });

  it('keeps a step time without an offset as a wall clock, reads the wording in Finnish without English, and drops the estimate once delivered', () => {
    const local = parseJakeluyhtioReply(withShipment({ ackHistory: [step('2026-10-13 08:05:00')] }), 'TEST0000000001');
    expect(local).toMatchObject({ last_update: null, last_update_local: '2026-10-13T08:05:00' });
    expect(local.events![0]).not.toHaveProperty('time');
    const finnish = parseJakeluyhtioReply(withShipment({ ackHistory: [{ ...step('2026-10-13T05:05:00Z'), trackingPageDescriptions: { fi: 'Kuljetuksessa' } }] }), 'TEST0000000001');
    expect(finnish.events![0]).toMatchObject({ description: 'Kuljetuksessa' });
    expect(finnish).toMatchObject({ status: 'unknown' });
    const delivered = parseJakeluyhtioReply(withShipment({ ackHistory: [step('2026-10-14T10:00:00+03:00', 'Shipment delivered')] }), 'TEST0000000001');
    expect(delivered).toMatchObject({ status: 'delivered', last_update: '2026-10-14T07:00:00.000Z', expected_delivery: null });
    expect(parseJakeluyhtioReply(withShipment({ deliveryDate: '2026-10-13T21:00:00.000Z' }), 'TEST0000000001')).toMatchObject({ expected_delivery: '2026-10-14' });
    expect(parseJakeluyhtioReply(withShipment({ deliveryDate: 'soon', weight: null }), 'TEST0000000001')).toMatchObject({ expected_delivery: null });
  });

  it('reads the service\'s 404 or an empty list as not found, a shipment without steps as no history, and another number as inconclusive', () => {
    expect(() => parseJakeluyhtioReply(missing, 'JYSZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseJakeluyhtioReply('[]', 'JYSZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseJakeluyhtioReply(found, 'TEST0000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseJakeluyhtioReply(withShipment({ ackHistory: [] }), 'TEST0000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '{}', '[1]', withShipment({ ackHistory: {} }), withShipment({ ackHistory: ['x'] }),
      withShipment({ ackHistory: [{ ...step('2026-10-13T05:05:00Z'), trackingPageDescriptions: 'Shipment in transit' }] }),
      withShipment({ ackHistory: [step('13.10.2026 08:05')] }), withShipment({ ackHistory: [step('2026-02-30T08:05:00Z')] })]) {
      expect(() => parseJakeluyhtioReply(body, 'TEST0000000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the number alone as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'jyszz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('JYSZZ00000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}?document_id=JYSZZ00000001`);
    expect(init).toMatchObject({ headers: expect.objectContaining({ Origin: ORIGIN }) });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TEST0000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['TEST;0001', 'ABCDEFGH', 'T1', `${'A'.repeat(40)}1`]) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('{"message":"Not Found"}', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: 'TEST0000000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

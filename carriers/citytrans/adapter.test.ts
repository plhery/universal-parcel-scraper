import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseCitytransReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const shipment = JSON.parse(reply.body);
const withShipment = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, body: JSON.stringify({ ...shipment, ...fields }) });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Citytrans', () => {
  it('reads the statuses newest first at their wall clocks, once each, staged by the shared wording rules, with the delivery address and not the loading one', () => {
    const result = parseCitytransReply(found, ' ct2026000001 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-13T10:17:31', 'Zugestellt', 'delivered'],
      ['2026-03-13T06:30:00', 'Unterwegs', 'in_transit'],
      ['2026-03-12T07:42:10', 'Abgeholt', undefined],
      ['2026-03-11T16:05:00', 'Auftrag erstellt', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Zugestellt', last_update: null,
      last_update_local: '2026-03-13T10:17:31', expected_delivery: null, receiver_address: 'Musterweg 2\n3011 Bern' });
    expect(result.events!.every((event) => !event.time && !event.location)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/Beispielstrasse|8952|Schlieren/);
    expect(viewerText(result)).not.toMatch(/Musterweg|3011/);
    expect(parseCitytransReply(withShipment({ DeliveryAddress: { Strasse: '', Plz: 3011, Ort: 'Bern' } }), 'CT2026000001').receiver_address).toBe('3011 Bern');
    expect(parseCitytransReply(withShipment({ DeliveryAddress: null }), 'CT2026000001')).not.toHaveProperty('receiver_address');
  });

  it('finds the shipment by any of its three numbers, and reads its delivery window until it is delivered', () => {
    for (const number of ['LS2026000001', '2026000001']) expect(parseCitytransReply(found, number).events).toHaveLength(4);
    expect(parseCitytransReply(withShipment({ ERPAUFTNR: 2026000001 }), '2026000001').events).toHaveLength(4);
    const moving = parseCitytransReply(withShipment({ Status: shipment.Status.slice(0, 2) }), 'CT2026000001');
    // A newest status the shared rules leave unstaged keeps the stage of the one before.
    expect(moving).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Abgeholt',
      expected_delivery: '2026-03-13 08:00–12:00' });
    const instant = parseCitytransReply(withShipment({ Status: [{ TimeStamp: '2026-03-13T06:30:00.000Z', Description: { FR: 'En route' } }] }), 'CT2026000001');
    expect(instant).toMatchObject({ last_update: '2026-03-13T06:30:00.000Z', last_status_text: 'En route' });
    expect(instant).not.toHaveProperty('last_update_local');
  });

  it('reads an empty shipment as not found, one without statuses as no history, and a refusal or another shipment as inconclusive', () => {
    expect(() => parseCitytransReply(missing, 'CT0000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseCitytransReply(withShipment({ Status: [] }), 'CT2026000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    expect(() => parseCitytransReply(found, 'CT2026000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCitytransReply('0', 'CT2026000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCitytransReply(JSON.stringify({ statusCode: 403, body: '{"message":"Forbidden"}' }), 'CT2026000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCitytransReply(JSON.stringify({ statusCode: 429, body: '{}' }), 'CT2026000001')).toThrow(expect.objectContaining({ kind: 'rate_limited' }));
    expect(() => parseCitytransReply(JSON.stringify({ statusCode: 502, body: '{}' }), 'CT2026000001')).toThrow(expect.objectContaining({ kind: 'transport' }));
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseCitytransReply('<html><title>Just a moment...</title></html>', 'CT2026000001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ statusCode: 200, body: {} }), JSON.stringify({ statusCode: 200, body: 'x' }),
      JSON.stringify({ statusCode: 200, body: '[]' }), withShipment({ RefNr: null, LiefNr: null, ERPAUFTNR: null }), withShipment({ Status: {} }),
      withShipment({ Status: ['x'] }), withShipment({ Status: [{ TimeStamp: '13.03.2026 10:17', Description: { DE: 'Zugestellt' } }] }),
      withShipment({ Status: [{ TimeStamp: '2026-02-30T10:17:00', Description: { DE: 'Zugestellt' } }] }),
      withShipment({ Status: [{ TimeStamp: '2026-03-13T10:17:00', Description: 'Zugestellt' }] })]) {
      expect(() => parseCitytransReply(body, 'CT2026000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the number as the home page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'ct 0000 0000 01' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('CT0000000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ action: 'get_data', data: 'CT0000000001' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('CT2026000001')).resolves.toMatchObject({ known: true });
    for (const number of ['CT2026;0001', 'ABCDEFGH', 'C1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'CT2026000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('0', { status: 400 }));
    await expect(adapter(environment(moved)).track({ number: 'CT2026000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

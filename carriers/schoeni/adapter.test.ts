import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseSchoeniMissing, parseSchoeniReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const shipment = reply.shipment;
const [first, second] = shipment.movements;
const withShipment = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, shipment: { ...shipment, ...fields } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Schöni Transport', () => {
  it('reads the history and the legs newest first, once each, staged by the status codes, and leaves contacts and staff out', () => {
    const result = parseSchoeniReply(found, ' ta 2026 0001 ');
    expect(result.events!.map(({ time, local_time, description, location, stage, provider_code }) =>
      [time ?? local_time, description, location, stage, provider_code])).toEqual([
      ['2026-03-13T10:40:00.000Z', 'Abgeschlossen', undefined, 'delivered', 'Completed'],
      ['2026-03-13T10:15:00', 'Entladen', 'Bern, CH', 'delivered', undefined],
      ['2026-03-13T07:45:00', 'Laden', 'Rothrist, CH', 'in_transit', undefined],
      ['2026-03-12T13:30:00', 'Laden', 'Rothrist, CH', 'in_transit', undefined],
      ['2026-03-12T08:05:00', 'Entladen', 'Rothrist, CH', 'in_transit', undefined],
      ['2026-03-12T07:10:00', 'Laden', 'Zofingen, CH', 'in_transit', undefined],
      ['2026-03-12T06:05:12.000Z', 'In Ausführung', undefined, 'in_transit', 'InExecution'],
      ['2026-03-11T14:02:00.000Z', 'Freigegeben', undefined, 'registered', 'Approved'],
      ['2026-03-11T13:20:31.517Z', 'Erstellt', undefined, 'registered', 'Created'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', provider_code: 'Completed',
      last_status_text: 'Abgeschlossen', last_update: '2026-03-13T10:40:00.000Z', expected_delivery: null });
    expect(result).not.toHaveProperty('last_update_local');
    expect(result).toMatchObject({ sender_name: 'Beispiel AG', receiver_name: 'Muster GmbH', receiver_address: 'Musterweg 2\n3011 Bern',
      destination_country: 'CH', weight_kg: 850 });
    expect(result).not.toHaveProperty('dimensions_text');
    expect(JSON.stringify(result)).not.toMatch(/strasse|Beispielweg|4800|4852|Example|example\.com|\+41|Rampe|TA-0000001|EXAMPLE/);
    expect(viewerText(result)).not.toMatch(/Muster/);
  });

  it('reads the recipient\'s own address without an unloading place, the goods\' summed weight, and the size of a single piece', () => {
    const good = { ...shipment.goods[0], length: 120, width: 80, height: 95 };
    expect(parseSchoeniReply(withShipment({ unloading: null, goods: [{ ...good, amount: 1 }] }), 'TA20260001'))
      .toMatchObject({ receiver_address: 'Musterweg 2\n3011 Bern', dimensions_text: '120 × 80 × 95 cm' });
    const two = parseSchoeniReply(withShipment({ goods: [good, { ...good, weight: 12.5 }] }), 'TA20260001');
    expect(two).toMatchObject({ weight_kg: 862.5 });
    expect(two).not.toHaveProperty('dimensions_text');
    expect(parseSchoeniReply(withShipment({ goods: [good, { ...good, weight: null }] }), 'TA20260001')).not.toHaveProperty('weight_kg');
  });

  it('reads an order on its way by its newest scan, with its expected unloading', () => {
    // The page lists the newest attempt first.
    const failed = second.deliveryAttempts[1], open = { ...failed, status: 'Planned', reasonNotExecuted: null };
    const moving = parseSchoeniReply(withShipment({ status: 'InExecution', history: shipment.history.slice(0, 3),
      movements: [first, { ...second, deliveryAttempts: [open] }] }), 'TA20260001');
    expect(moving).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', provider_code: 'InExecution', last_status_text: 'Laden',
      last_update: null, last_update_local: '2026-03-12T13:30:00', expected_delivery: '2026-03-12' });
    const again = { ...second.deliveryAttempts[0], status: 'Planned', loading: null, unloading: { ...second.deliveryAttempts[0].unloading, effectiveDate: null } };
    const expected = (...deliveryAttempts: unknown[]) => parseSchoeniReply(withShipment({ status: 'InExecution', history: shipment.history.slice(0, 3),
      unloading: null, movements: [first, { ...second, deliveryAttempts }] }), 'TA20260001').expected_delivery;
    expect(expected(again, failed)).toBe('2026-03-13');
    // A failed attempt expects nothing.
    expect(expected(failed)).toBeNull();
    // Without legs, the order's unloading date and its time window are the estimate.
    const approved = parseSchoeniReply(withShipment({ status: 'Approved', history: shipment.history.slice(0, 2), movements: [] }), 'TA20260001');
    expect(approved).toMatchObject({ status: 'pending', current_stage: 'registered', expected_delivery: '2026-03-13 08:00–12:00' });
    // A warehouse status moves nothing: the stage before it stands.
    const dispatching = parseSchoeniReply(withShipment({ status: 'Dispatching', movements: [], history: [...shipment.history.slice(0, 2),
      { created: '2026-03-12T06:00:00', type: 'ShipmentStatus', shipmentStatus: 'Dispatching', description: null }] }), 'TA20260001');
    expect(dispatching).toMatchObject({ current_stage: 'registered', last_status_text: 'In Warenausgang', last_update: null,
      last_update_local: '2026-03-12T06:00:00' });
    expect(dispatching.events![0]).not.toHaveProperty('stage');
    // A cancelled order is an exception whatever its scans say, and expects no unloading.
    expect(parseSchoeniReply(withShipment({ status: 'Cancelled', movements: [] }), 'TA20260001')).toMatchObject({ status: 'exception', current_stage: 'exception', expected_delivery: null });
  });

  it('reads a note by its own wording, and a status without a label or a note without text not at all', () => {
    const noted = parseSchoeniReply(withShipment({ status: 'Unknown', movements: [], history: [
      { created: '2026-03-12T09:00:00', type: 'Comment', description: 'Sendung zugestellt' },
      { created: '2026-03-12T10:00:00', type: 'Comment', description: '' },
      { created: '2026-03-12T11:00:00', type: 'ShipmentStatus', shipmentStatus: 'Paid', description: null },
    ] }), 'TA20260001');
    expect(noted.events).toEqual([{ local_time: '2026-03-12T09:00:00', description: 'Sendung zugestellt', stage: 'delivered', stage_source: 'wording:language' }]);
    expect(noted).toMatchObject({ status: 'delivered', provider_code: 'Unknown' });
  });

  it('reads the API\'s 404 for the ID asked as not found, an order without scans as no history, and a reply without the order as inconclusive', () => {
    expect(() => parseSchoeniMissing(missing, '99999999')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseSchoeniMissing(missing, '99999998')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // An ID written back with hyphens is the same ID: the facade takes them out before the adapter asks.
    const guid = JSON.stringify({ message: 'TransportFile with Track & Trace ID 00000000-0000-4000-8000-000000000001 not found' });
    expect(() => parseSchoeniMissing(guid, '00000000000040008000000000000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of ['<html><body>Not Found</body></html>', '', '{"message":"Not Found"}']) {
      expect(() => parseSchoeniMissing(body, '99999999'), body).toThrow(expect.objectContaining({ kind: 'transport' }));
    }
    expect(() => parseSchoeniReply(withShipment({ history: [], movements: [] }), 'TA20260001'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    for (const body of ['{}', JSON.stringify({ shipment: null, route: null })]) {
      expect(() => parseSchoeniReply(body, 'TA20260001'), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseSchoeniReply('<html><title>Just a moment...</title></html>', 'TA20260001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    const attempt = second.deliveryAttempts[1];
    for (const body of ['<html></html>', '[]', JSON.stringify({ shipment: 'x' }), withShipment({ history: {} }), withShipment({ history: ['x'] }),
      withShipment({ history: [{ created: '12.03.2026 10:00', type: 'ShipmentStatus', shipmentStatus: 'Created' }] }),
      withShipment({ history: [{ created: '2026-02-30T10:00:00', type: 'ShipmentStatus', shipmentStatus: 'Created' }] }),
      withShipment({ movements: {} }), withShipment({ movements: [{ ...first, deliveryAttempts: {} }] }),
      withShipment({ movements: [{ ...first, deliveryAttempts: [{ ...attempt, loading: 'x' }] }] }),
      withShipment({ movements: [{ ...first, deliveryAttempts: [{ ...attempt, loading: { ...attempt.loading, effectiveFrom: '25:00:00' } }] }] }),
      withShipment({ movements: [{ ...first, deliveryAttempts: [{ ...attempt, loading: { ...attempt.loading, effectiveDate: '2026-02-30T00:00:00' } }] }] })]) {
      expect(() => parseSchoeniReply(body, 'TA20260001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks the ID in the API\'s path as the application does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 404 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '9999 9999' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('99999999')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}/99999999`);
    expect(init?.method ?? 'GET').toBe('GET');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('TA20260001')).resolves.toMatchObject({ known: true });
    for (const number of ['TA2026;0001', 'ABCDEFGH', 'T1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    for (const [status, kind] of [[429, 'rate_limited'], [400, 'indeterminate'], [302, 'transport'], [403, 'transport'], [503, 'maintenance']] as const) {
      const answer = vi.fn<typeof fetch>().mockImplementation(async () => new Response('', { status }));
      await expect(adapter(environment(answer)).track({ number: 'TA20260001' }), String(status)).rejects.toMatchObject({ kind });
    }
    const moved = vi.fn<typeof fetch>().mockImplementation(async () => new Response('<html>Not Found</html>', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: 'TA20260001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

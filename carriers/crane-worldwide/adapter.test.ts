import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, API } from './adapter.js';
import { parseCraneSearch, parseCraneShipment } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const searchFound = fixture('search-found.json');
const missing = fixture('not-found.json');
const shipmentMissing = fixture('shipment-not-found.json');
const reply = JSON.parse(found);
const search = JSON.parse(searchFound);
const NUMBER: string = search.trackingNumber;
const listing = { id: reply.id as string, shipmentNumber: NUMBER };
const withShipment = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const withSearch = (fields: Record<string, unknown>) => JSON.stringify({ ...search, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Crane Worldwide', () => {
  it("reads the milestones that happened newest first at the offsets Crane states, staged by its codes, and the delivery by the shipment's status", () => {
    const result = parseCraneShipment(found, NUMBER.toLowerCase(), listing);
    expect(result.events!.map(({ time, provider_code, description, stage }) => [time, provider_code, description, stage])).toEqual([
      ['2026-11-06T19:25:00.000Z', 'DELIVERED', 'Delivered to Consignee', 'delivered'],
      ['2026-11-04T17:58:00.000Z', 'CUSTCLR', 'Customs Released', 'in_transit'],
      ['2026-10-29T21:22:00.000Z', 'ETA/ATA', 'Cargo Arrived Final Destination Airport/Port', 'in_transit'],
      ['2026-10-29T21:08:00.000Z', 'DOCTOCHB', 'Document Turnover to Customs Broker', 'customs'],
      ['2026-10-11T22:00:00.000Z', 'ETD/ATD', 'Cargo Departed Origin Airport/Port', 'in_transit'],
      ['2026-10-10T00:00:00.000Z', 'OHOS', 'On-hand at Origin Station', 'accepted'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered to Consignee', last_update: '2026-11-06T19:25:00.000Z', expected_delivery: null,
      service_name: 'FCL, Bulk & FCL+ Ocean Freight', weight_kg: 1250, destination_country: 'US' });
    expect(result).not.toHaveProperty('shipment_number');
    expect(result.events!.every((event) => event.stage_source === 'carrier_map' && !('location' in event) && !('local_time' in event))).toBe(true);
  });

  it('leaves milestones still to come out, keeps clocks without an offset as wall clocks, and stages an unknown code by its wording', () => {
    const milestones = [
      { description: 'On-hand at Origin Station', code: 'OHOS', estimatedDate: null, actualDate: '2026-10-09T20:00:00',
        remarks: 'Example remark', location: { name: null, city: 'PARAMARIBO', state: null, country: 'SURINAME', latitude: 5.85, longitude: -55.2, timezone: 'America/Paramaribo' } },
      { description: 'Booking confirmed', code: 'BKGCONF', estimatedDate: null, actualDate: '2026-09-30', remarks: null, location: null },
      { description: 'Out for delivery', code: 'OFDZZ', estimatedDate: null, actualDate: '2026-10-12T08:15:00Z', remarks: null,
        location: { name: 'EXAMPLE WAREHOUSE', city: 'HOUSTON', state: 'TX', country: 'UNITED STATES', latitude: null, longitude: null, timezone: null } },
      { description: 'Delivered to Consignee', code: 'DELIVERED', estimatedDate: '2026-11-06T00:00:00-06:00', actualDate: null, remarks: null, location: null },
    ];
    const result = parseCraneShipment(withShipment({ status: 'In Transit', milestones }), NUMBER, listing);
    expect(result.events).toEqual([
      { time: '2026-10-12T08:15:00.000Z', description: 'Out for delivery', location: 'EXAMPLE WAREHOUSE, UNITED STATES', provider_code: 'OFDZZ',
        stage: 'out_for_delivery', stage_source: expect.stringMatching(/^wording:/) },
      { local_time: '2026-10-09T20:00:00', description: 'On-hand at Origin Station', location: 'PARAMARIBO, SURINAME', provider_code: 'OHOS',
        stage: 'accepted', stage_source: 'carrier_map' },
      // A code Crane's map does not know, in words the shared rules do not stage either: no stage.
      { local_time: '2026-09-30', description: 'Booking confirmed', provider_code: 'BKGCONF' },
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Out for delivery',
      expected_delivery: '2026-11-06' });
    expect(parseCraneShipment(withShipment({ cargo: { weight: 100, weightUnit: 'LBS' } }), NUMBER, listing).weight_kg).toBe(45.359);
    expect(JSON.stringify(result)).not.toContain('Example remark');
  });

  it('picks the shipment the search names, or the only one it lists under another reference, and refuses the rest', () => {
    expect(parseCraneSearch(searchFound, ` ${NUMBER.toLowerCase()} `)).toEqual(listing);
    const other = { ...search.shipments[0], id: '00000000-0000-4000-8000-000000000001', shipmentNumber: 'MLCW0000000001' };
    const byReference = parseCraneSearch(withSearch({ trackingNumber: 'PO-0001', shipments: [other] }), 'PO-0001');
    expect(byReference).toEqual({ id: other.id, shipmentNumber: 'MLCW0000000001' });
    expect(parseCraneShipment(withShipment({ id: other.id, shipmentNumber: 'MLCW0000000001' }), 'PO-0001', byReference))
      .toMatchObject({ shipment_number: 'MLCW0000000001', status: 'delivered' });
    expect(parseCraneSearch(withSearch({ totalCount: 2, shipments: [search.shipments[0], other] }), NUMBER)).toEqual(listing);
    expect(() => parseCraneSearch(withSearch({ trackingNumber: 'PO-0001', totalCount: 2, shipments: [search.shipments[0], other] }), 'PO-0001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseCraneSearch(withSearch({ totalCount: 1, shipments: [] }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads an empty search as not found, a listed shipment without a milestone that happened as no history, and another number as inconclusive', () => {
    expect(() => parseCraneSearch(missing, 'CWLX12345678')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseCraneSearch(missing, 'CWLX12345679')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const upcoming = reply.milestones.map((milestone: Record<string, unknown>) => ({ ...milestone, actualDate: null }));
    expect(() => parseCraneShipment(withShipment({ status: 'Booked', milestones: upcoming }), NUMBER, listing))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseCraneShipment(withShipment({ milestones: [] }), NUMBER, listing)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseCraneShipment(withShipment({ id: '00000000-0000-4000-8000-000000000001' }), NUMBER, listing))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ trackingNumber: NUMBER, totalCount: 0 }), withSearch({ shipments: [{ id: 1 }] })]) {
      expect(() => parseCraneSearch(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const at = (actualDate: unknown) => withShipment({ milestones: [{ ...reply.milestones[0], actualDate }] });
    for (const body of ['<html></html>', '[]', withShipment({ milestones: {} }), withShipment({ milestones: ['x'] }), at('10/09/2026 20:00'), at('2026-02-30T10:00:00-04:00'), at(20261009)]) {
      expect(() => parseCraneShipment(body, NUMBER, listing), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseCraneSearch('<html><title>Just a moment...</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('searches the number and opens the shipment it matched as the tracking page does, and treats other HTTP answers as no answer', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async (url) => new Response(String(url).includes('?') ? searchFound : found, { status: 200 }));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER.toLowerCase() })).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([`${API}?trackingNumber=${NUMBER}&page=1`, `${API}/${listing.id}`]);
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });

    const unknown = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(unknown));
    await expect(tracker.track({ number: 'cwlx 1234 5678' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('CWLX12345678')).resolves.toEqual({ known: false });
    expect(unknown).toHaveBeenCalledTimes(2);
    for (const number of ['AB', 'NODIGITS', 'MLCW;0001', 'X'.repeat(41) + '1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }

    const lost = vi.fn<typeof fetch>().mockImplementation(async (url) => (String(url).includes('?')
      ? new Response(searchFound, { status: 200 }) : new Response(shipmentMissing, { status: 404 })));
    await expect(adapter(environment(lost)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 400 }));
    await expect(adapter(environment(refused)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'indeterminate' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: 'https://cview.craneww.com/login' } }));
    await expect(adapter(environment(moved)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});

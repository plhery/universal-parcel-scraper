import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, atlasLookupUrl, PAGE } from './adapter.js';
import { normalizeAtlasWaybill, parseAtlasReply } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

type Row = Record<string, unknown>;
type Reply = Record<string, unknown> & { LstFrieghtDtlEnhanced: Row[] };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const WAYBILL = '369-12345675';
// A waybill the service answers with an empty record.
const UNKNOWN = '403-98765435';
/** The synthetic reply, changed by `change`. */
const changed = (change: (reply: Reply) => void): string => {
  const reply = JSON.parse(found) as Reply;
  change(reply);
  return JSON.stringify(reply);
};
const rows = (reply: Reply, status: string) => reply.LstFrieghtDtlEnhanced.filter((row) => row.Status === status);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const at = (code: string, stage: string) => ({ provider_code: code, stage, stage_source: 'carrier_map' });

describe('Atlas Air waybills', () => {
  it('takes an Atlas Air or Polar Air Cargo waybill whose serial ends in its check digit', () => {
    expect(normalizeAtlasWaybill(' 369-1234 5675 ')).toEqual({ prefix: '369', serial: '12345675' });
    expect(normalizeAtlasWaybill('40312345675')).toEqual({ prefix: '403', serial: '12345675' });
    for (const other of ['', '12345675', '172-12345675', '369-12345674', '369-1234567', 'PO-12345675', '369/12345675']) {
      expect(() => normalizeAtlasWaybill(other), other).toThrow('Enter an Atlas Air or Polar Air Cargo air waybill');
    }
  });
});

describe('Atlas Air replies', () => {
  it('reads the statuses newest first on their stations’ clocks, though the reply groups them by code', () => {
    const result = parseAtlasReply(found, WAYBILL);
    expect(result).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered Cargo to Consignee (4 of 10 pieces)', last_update: null, last_update_local: '2026-03-04T14:40:00', expected_delivery: null, weight_kg: 1520,
      events: [
        { local_time: '2026-03-04T14:40:00', description: 'Delivered Cargo to Consignee (4 of 10 pieces)', location: 'MSP', ...at('DLV', 'delivered') },
        { local_time: '2026-03-04T10:15:00', description: 'Delivered Cargo to Consignee (6 of 10 pieces)', location: 'MSP', ...at('DLV', 'delivered') },
        { local_time: '2026-03-04T08:30:00', description: 'Notification of Freight & Documents Ready', location: 'MSP', ...at('NFD', 'ready_for_pickup') },
        { local_time: '2026-03-03T23:10:00', description: 'Received Cargo from Truck 5Y9601 ORD-MSP', location: 'MSP', ...at('RCF', 'in_transit') },
        { local_time: '2026-03-03T18:00:00', description: 'Departed Truck 5Y9601 ORD-MSP', location: 'ORD', ...at('DEP', 'in_transit') },
        { local_time: '2026-03-03T02:15:00', description: 'Received Cargo from Flight 5Y8123 LEJ-ORD', location: 'ORD', ...at('RCF', 'in_transit') },
        { local_time: '2026-03-03T00:50:00', description: 'Arrived 5Y8123 LEJ-ORD', location: 'ORD', ...at('ARR', 'in_transit') },
        { local_time: '2026-03-02T22:25:00', description: 'Departed Flight 5Y8123 LEJ-ORD', location: 'LEJ', ...at('ULD', 'in_transit') },
        { local_time: '2026-03-02T15:20:00', description: 'Received Cargo from Shipper', location: 'LEJ', ...at('RCS', 'accepted') },
        { local_time: '2026-03-02T09:40:00', description: 'Freight On Hand', location: 'LEJ', ...at('FOH', 'accepted') },
      ],
    });
    // The trucking company, its address and remarks, the unit load devices, each part's weight and the hand-over at origin stay behind.
    expect(JSON.stringify(result)).not.toMatch(/EXAMPLE|Example|CALL BEFORE|PMC12345R7|910|LH/);
    // An airport whose clock is one country's alone gives the country of destination.
    expect(parseAtlasReply(changed((reply) => { reply.Destination = 'LEJ'; }), WAYBILL)).toMatchObject({ destination_country: 'DE' });
  });

  it('delivers a waybill handed over in parts once all its pieces are delivered, and leads with the furthest stage', () => {
    const part = changed((reply) => { reply.LstFrieghtDtlEnhanced.pop(); });
    expect(parseAtlasReply(part, WAYBILL)).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup',
      last_status_text: 'Delivered Cargo to Consignee (6 of 10 pieces)' });
    const whole = changed((reply) => { reply.Pieces = 0; });
    expect(parseAtlasReply(whole, WAYBILL)).toMatchObject({ current_stage: 'delivered', last_status_text: 'Delivered Cargo to Consignee' });
    // A station can stamp an arrival after the pickup notice it led to.
    const late = changed((reply) => {
      reply.LstFrieghtDtlEnhanced = reply.LstFrieghtDtlEnhanced.filter((row) => row.Status !== 'DLV');
      rows(reply, 'ARR')[0]!.DtTime = '2026-03-04T09:00:00';
    });
    expect(parseAtlasReply(late, WAYBILL)).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Arrived 5Y8123 LEJ-ORD',
      last_update_local: '2026-03-04T09:00:00' });
  });

  it('files a pickup notice or a delivery away from the waybill’s destination as a step on the way', () => {
    const elsewhere = parseAtlasReply(changed((reply) => { reply.Destination = 'ORD'; }), WAYBILL);
    expect(elsewhere).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(elsewhere.events!.filter((event) => event.location === 'MSP').map((event) => event.stage)).toEqual(Array(4).fill('in_transit'));
  });

  it('shows a transfer by its airline, an unlisted code by itself, and a hand-over at origin after the acceptance once', () => {
    const transfer = parseAtlasReply(changed((reply) => {
      const list = reply.LstFrieghtDtlEnhanced;
      const [handOver] = list.splice(4, 1);
      list.splice(5, 0, handOver!, { ...handOver!, Status: 'TFD', Carrier: 'AA', Origin: 'ORD', Destination: 'MSP', DtTime: '2026-03-03T03:00:00' },
        { ...handOver!, Status: 'MAN', Carrier: '5Y', FlightNo: '8123', Destination: 'ORD', DtTime: '2026-03-02T21:00:00' });
    }), WAYBILL);
    expect(transfer.events!.filter((event) => ['RCT', 'TFD', 'MAN'].includes(event.provider_code!))).toEqual([
      { local_time: '2026-03-03T03:00:00', description: 'Transferred Cargo to Another Airline AA ORD-MSP', location: 'ORD', ...at('TFD', 'in_transit') },
      { local_time: '2026-03-02T21:00:00', description: 'MAN 5Y8123 LEJ-ORD', location: 'LEJ', provider_code: 'MAN' },
      { local_time: '2026-03-02T15:20:00', description: 'Received From Another Carrier LH LEJ-LEJ', location: 'LEJ', ...at('RCT', 'in_transit') },
    ]);
  });

  it('reads the shown time when the service gives none, and keeps an offset it states', () => {
    const accepted = (body: string) => parseAtlasReply(body, WAYBILL).events!.find((event) => event.provider_code === 'RCS');
    expect(accepted(changed((reply) => { rows(reply, 'RCS')[0]!.DtTime = null; }))).toMatchObject({ local_time: '2026-03-02T15:20:00' });
    expect(accepted(changed((reply) => { rows(reply, 'RCS')[0]!.DtTime = '0001-01-01T00:00:00'; }))).toMatchObject({ local_time: '2026-03-02T15:20:00' });
    const stated = accepted(changed((reply) => { rows(reply, 'RCS')[0]!.DtTime = '2026-03-02T15:20:00+01:00'; }));
    expect(stated).toMatchObject({ time: '2026-03-02T15:20:00+01:00' });
    expect(stated).not.toHaveProperty('local_time');
  });

  it('reads an empty record as not found, a waybill without statuses as no history, and another waybill as inconclusive', () => {
    expect(() => parseAtlasReply(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const booked = changed((reply) => { reply.LstFrieghtDtlEnhanced = rows(reply, 'BKD'); });
    expect(() => parseAtlasReply(booked, WAYBILL)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    expect(() => parseAtlasReply(found, '403-12345675')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseAtlasReply(changed((reply) => { reply.AirwyBill = null; }), WAYBILL)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseAtlasReply(changed((reply) => { reply.AirwyBill = '12345675'; }), WAYBILL)).toMatchObject({ current_stage: 'delivered' });
  });

  it('reads the public waybill, which the service holds with its booking alone, as no history', () => {
    expect(() => parseAtlasReply(fixture('public-booked.json'), '369-90364621'))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    expect(() => parseAtlasReply(fixture('public-booked.json'), '403-90364621')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses a changed reply', () => {
    expect(() => parseAtlasReply('<html><title>Just a moment...</title></html>', WAYBILL)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    const row = (change: Row) => changed((reply) => { Object.assign(rows(reply, 'RCS')[0]!, change); });
    for (const body of ['<html></html>', '[]', changed((reply) => { reply.LstFrieghtDtlEnhanced = {} as never; }),
      changed((reply) => { reply.LstFrieghtDtlEnhanced.push('RCS' as never); }), changed((reply) => { reply.Pieces = '10'; }),
      row({ Status: 'Received' }), row({ DtTime: '02/03/2026 15:20', DtTimeStr: '' }), row({ DtTime: '2026-02-30T15:20:00', DtTimeStr: '' }),
      row({ Pieces: -1 }), row({ Origin: 7 })]) {
      expect(() => parseAtlasReply(body, WAYBILL), body.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

describe('Atlas Air tracking adapter', () => {
  it('asks the service for the prefix and serial apart, as the page’s script does', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { headers: { 'Content-Type': 'application/json' } }));
    const tracker = adapter(environment(fetcher));
    expect(tracker).toMatchObject({ id: 'atlas-air-cargo', recordsSteps: true, steps: ['direct', 'retry'] });
    await expect(tracker.track({ number: '36912345675' })).resolves.toMatchObject({ current_stage: 'delivered' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://jumpseat.atlasair.com/tracktraceapi/api/FreightContProvdr/GetFrieghtDtlByAwbNo?prfx=369&serial=12345675');
    expect(atlasLookupUrl('369', '12345675')).toBe(String(url));
    expect(init).toMatchObject({ redirect: 'manual', headers: expect.objectContaining({ Referer: `${PAGE}?pe=369&se=12345675` }) });
    await expect(tracker.recognize!(WAYBILL)).resolves.toMatchObject({ known: true });
  });

  it('reads an empty record as not found, and keeps refusals and errors apart from a missing shipment', async () => {
    const empty = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { headers: { 'Content-Type': 'application/json' } }));
    await expect(adapter(environment(empty)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(adapter(environment(empty)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    for (const number of ['12345675', '369-12345674', '125-12345675']) {
      await expect(adapter(environment(empty)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const answer = (response: Response) => adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(response))).track({ number: WAYBILL }, { budgetMs: 2000 });
    await expect(answer(new Response('', { status: 429 }))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(answer(new Response('{"Message":"An error has occurred."}', { status: 500 }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(answer(new Response(null, { status: 302, headers: { Location: 'https://www.atlasair.com/' } }))).rejects.toMatchObject({ kind: 'transport' });
  });
});

describe('Atlas Air statuses', () => {
  it('maps each code of the page’s script, and leaves the booking as a gap', () => {
    for (const entry of statuses.entries) {
      expect(statusMap.stage(entry.code, entry.wording) ?? null, entry.code).toBe(entry.stage ?? null);
    }
    expect(statusMap.gaps.map((gap) => gap.code)).toEqual(['BKD']);
    expect(statusMap.stage('XYZ', 'anything')).toBeUndefined();
    expect(statusMapAnswer).toBeTypeOf('function');
  });
});

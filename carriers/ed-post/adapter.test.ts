import { readFileSync } from 'node:fs';
import { DateTime } from 'luxon';
import { describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, EdPostTracker } from './adapter.js';
import { ED_POST_ORIGIN, edPostClock, parseEdPostPage, parseEdPostTrack, splitEdPostRow } from './parser.js';
import { ENTRIES, statusMap } from './status.js';

// Public samples from a tracking directory's Yide International page, and an invented number.
const GOFO_LINE = 'YDPOZ0000265145YQ';
const DHL_LINE = 'YDPOZ0000265735YQ';
const UNKNOWN = 'YDPOZ0000000000YQ';
const GOFO = 'GFNL26317108953804';
const DHL = '00340435065309575122';
// The lookup's moment, after the fixtures' newest rows.
const READ_AT = Date.parse('2026-11-25T00:00:00Z');
type Reply = ReturnType<typeof JSON.parse>;
const fixture = (name: string): Reply => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html;charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('ED POST numbers', () => {
  it('claims YDP, two letters, ten digits and YQ, and reads the number out of a link to its tracker', () => {
    expect(detectCarrierMatch(GOFO_LINE)).toMatchObject({ carrier: 'ed-post', confidence: 'high' });
    for (const other of [`YDH${GOFO_LINE.slice(3)}`, `${GOFO_LINE.slice(0, 4)}${GOFO_LINE.slice(5)}`, GOFO_LINE.replace(/YQ$/, 'ZT'), GOFO_LINE.replace(/\d(?=YQ$)/, '')]) {
      expect(detectCarrierMatch(other).carrier, other).not.toBe('ed-post');
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('ed-post');
    }
    for (const link of [`http://www.666post.com:8082/trackIndex.htm?documentCode=${GOFO_LINE}`,
      `http://www.666post.com/sz56t/trackIndex.htm?documentCode=${GOFO_LINE}`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: GOFO_LINE, carrier: 'ed-post' });
    }
  });
});

describe('ED POST tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('landed')));
    await expect(new EdPostTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(GOFO_LINE.toLowerCase()))
      .resolves.toMatchObject({ current_stage: 'in_transit', delivery_carrier: 'gofo-nl' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${ED_POST_ORIGIN}/selectTrack.htm?documentCode=${GOFO_LINE}`);
    expect(ED_POST_ORIGIN).toBe('http://www.666post.com:8082');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(init?.headers).not.toHaveProperty('auth');
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'ed-post', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('hands the parcel to GOFO in the Netherlands and keeps GOFO’s copied row on its wall clock', () => {
    const result = parseEdPostTrack(fixture('landed'), GOFO_LINE, READ_AT)!;
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'The flight has landed and will be handed over to the warehouse after customs clearance',
      last_update: '2026-11-23T14:58:41+08:00', destination_country: 'NL', delivery_carrier: 'gofo-nl', delivery_tracking_number: GOFO,
    });
    expect(result.canonical_tracking_number).toBeUndefined();
    expect(result.events!.map(({ time, local_time, location, description, stage }) => [time ?? local_time, location, description, stage])).toEqual([
      ['2026-11-23T14:58:41+08:00', undefined, 'The flight has landed and will be handed over to the warehouse after customs clearance', 'in_transit'],
      ['2026-11-23T10:30:39+08:00', undefined, 'Departed from airport of Origin', 'in_transit'],
      ['2026-11-22T21:11:48+08:00', undefined, 'Estimated flight departure time (ETD: 11：23)', 'in_transit'],
      ['2026-11-20T05:06:05+08:00', '深圳', 'Departed the operations centre', 'in_transit'],
      ['2026-11-13T11:53:00+08:00', undefined, 'Package details received', 'registered'],
      // GOFO's label row, seven hours before the registration on Amsterdam's clock: no instant is invented for it.
      ['2026-11-13T04:53:02', undefined, 'Shipment not yet received or processed', 'registered'],
    ]);
    // The booked flight decides nothing.
    expect(result.events![2]).toMatchObject({ stage_source: 'none' });
    expect(result.events![5]).not.toHaveProperty('time');
    expect(result.planned_events).toBeUndefined();
    const text = JSON.stringify(result);
    for (const value of ['14375181746516', '61756847']) expect(text, value).not.toContain(value);
  });

  it('hands the parcel to DHL in Germany, drops the status glued to DHL’s rows and dates them on DHL’s clock', () => {
    const result = parseEdPostTrack(fixture('dhl'), DHL_LINE, READ_AT)!;
    expect(result).toMatchObject({
      status: 'in_transit', last_status_text: 'Sent to warehouse, waiting for scanning', last_update: '2026-11-23T18:33:32+08:00',
      destination_country: 'DE', delivery_carrier: 'dhl', delivery_tracking_number: DHL,
    });
    const rows = result.events!.filter(({ time_zone }) => time_zone === 'Europe/Berlin');
    expect(rows.map(({ time, description, stage }) => [time, description, stage])).toEqual([
      ['2026-11-14T01:19:27+01:00', 'The shipment is in transit to DHL', 'in_transit'],
      ['2026-11-13T12:21:45+01:00', 'A preferred neighbour was designated as a reception option for this shipment.', 'registered'],
      ['2026-11-13T12:13:28+01:00', 'The instruction data for this shipment have been provided by the sender to DHL electronically', 'registered'],
    ]);
    expect(rows[1]).toMatchObject({ stage_source: 'none' });
    expect(result.events!.filter(({ description }) => /\Stransit$/.test(description ?? ''))).toEqual([]);
    // The platform's custom track row is a planned step, as on every tenant.
    expect(result.planned_events).toEqual([expect.objectContaining({ description: 'Out of warehouse, waiting for matching flight', location: 'CN' })]);
  });

  it('hands the parcel to GOFO in France and dates its rows, copied without their towns, on Paris’s clock', () => {
    const record = (rows: [string, string][]) => {
      const reply = fixture('landed');
      const [holder] = reply[0].data;
      Object.assign(holder, { consigneeCountry: 'FR', trackingNumber: 'GFFR26162070068751', trackContent: rows[0]![1], trackDate: rows[0]![0],
        trackDetails: rows.map(([clock, content], index) => ({ ...holder.trackDetails[0], track_content: content, track_date: clock,
          track_createdate: '', track_id: String(900 + index), track_location: '', track_status: '' })) });
      return parseEdPostTrack(reply, GOFO_LINE, READ_AT)!;
    };
    const DATA = 'Your package is being prepared by the sender and will be handed over to us soon';
    const FAILED = 'Delivery failed, type: Recipient absent or delivery location inaccessible. We will attempt redelivery as soon as possible.';
    expect(record([['2026-11-24 14:27:50', FAILED], ['2026-11-24 05:44:10', 'The driver is out for delivery'], ['2026-11-23 14:10:40', 'Arrived at GOFO Regional Destination Facility'],
      ['2026-11-13 06:47:20', DATA]]).events!.map(({ time, stage, stage_source }) => [time, stage, stage_source])).toEqual([
      ['2026-11-24T14:27:50+01:00', 'failed_attempt', 'carrier_map'], ['2026-11-24T05:44:10+01:00', 'out_for_delivery', 'carrier_map'],
      ['2026-11-23T14:10:40+01:00', 'in_transit', 'carrier_map'], ['2026-11-13T06:47:20+01:00', 'registered', 'carrier_map']]);
    const result = record([['2026-11-24 04:06:40', 'Arrived at sorting center'], ['2026-11-23 20:08:20', 'The package left sorting center'],
      ['2026-11-23 04:18:50', 'Arrived at sorting center'], ['2026-11-22 21:17:50', 'Sent to warehouse, waiting for scanning'],
      ['2026-11-13 13:47:20', 'Package?details?received'], ['2026-11-13 06:47:20', DATA]]);
    expect(result).toMatchObject({ destination_country: 'FR', delivery_carrier: 'gofo-fr', delivery_tracking_number: 'GFFR26162070068751', current_stage: 'in_transit' });
    expect(result.events!.map(({ time, time_zone, stage, stage_source }) => [time, time_zone, stage, stage_source])).toEqual([
      ['2026-11-24T04:06:40+01:00', 'Europe/Paris', 'in_transit', 'carrier_map'],
      ['2026-11-23T20:08:20+01:00', 'Europe/Paris', 'in_transit', 'carrier_map'],
      ['2026-11-23T04:18:50+01:00', 'Europe/Paris', 'in_transit', 'carrier_map'],
      ['2026-11-22T21:17:50+08:00', undefined, 'in_transit', 'carrier_map'],
      // The order's data reaches GOFO as the forwarder registers it, seven hours apart on the two clocks.
      ['2026-11-13T13:47:20+08:00', undefined, 'registered', 'carrier_map'],
      ['2026-11-13T06:47:20+01:00', 'Europe/Paris', 'registered', 'carrier_map'],
    ]);
    // Without GOFO's data row, a sorting centre's scan is the forwarder's own.
    expect(record([['2026-11-23 04:18:50', 'Arrived at sorting center']]).events![0]).toMatchObject({ time: '2026-11-23T04:18:50+08:00' });
  });

  it('reads J&T Express Brazil’s rows it copies on the line into Brazil, without the glued status and with the letters GBK lost', () => {
    const reply = fixture('landed');
    const record = reply[0].data[0];
    // Invented rows in the shapes the tracker copies, newest first, each written a few minutes after its clock.
    const rows: [string, string][] = [
      ['2026-11-24 20:49:00', '【Exampletown】Recceived！Recceived by【outros】，In case of doubt, please contact：0000000000，If there is any excption or complaint, please contact the network：0000000000'],
      ['2026-11-24 09:39:00', '【Exampletown】【F EXA-RJ】J&T courierE****eDelivering，If there is any excption or complaint, please contact the network: 0000000000'],
      ['2026-11-23 22:00:00', '【Exampletown】Arrival【F EXA-RJ】transit'],
      ['2026-11-23 10:00:00', '【Guarulhos】Departed【PA EXAMPLE-SP】Shipped for【SP EXA】transit'],
      ['2026-11-22 18:00:00', '【Guarulhos】【PA EXAMPLE-SP】Your J&T CourierE****ePicked up。If there is any excption or complaint, please contact the network: 0000000000'],
      ['2026-11-22 08:00:00', 'A remessa foi desembara?ada pela aduanatransit'],
      ['2026-11-21 08:00:00', 'Package present in Braziltransit'],
      ['2026-11-20 12:00:00', 'Revis?o de tributo concluída - Remessa liberadotransit'],
      ['2026-11-20 10:00:00', 'Iniciado o processo de desembara?o aduaneirotransit'],
      ['2026-11-19 10:00:00', 'Pacote pre alertado para o destinotransit'],
      ['2026-11-18 10:00:00', 'Package?details?received'],
    ];
    // The platform wrote each half a day after the row's clock, on its own.
    const written = (clock: string) => DateTime.fromSQL(clock).plus({ hours: 13 }).toFormat('yyyy-LL-dd HH:mm:ss');
    Object.assign(record, {
      consigneeCountry: 'BR', trackContent: rows[0]![1], trackDate: rows[0]![0],
      trackDetails: rows.map(([clock, content], index) => ({ ...record.trackDetails[0], track_content: content, track_date: clock,
        track_createdate: written(clock), track_id: String(900 + index), track_location: '', track_status: '' })),
    });
    const result = parseEdPostTrack(reply, GOFO_LINE, READ_AT)!;
    expect(result.events!.map(({ description, stage, stage_source }) => [description, stage, stage_source])).toEqual([
      [rows[0]![1], 'delivered', 'carrier_map'],
      [rows[1]![1], 'out_for_delivery', 'carrier_map'],
      ['【Exampletown】Arrival【F EXA-RJ】', 'in_transit', 'carrier_map'],
      ['【Guarulhos】Departed【PA EXAMPLE-SP】Shipped for【SP EXA】', 'in_transit', 'carrier_map'],
      [rows[4]![1], 'in_transit', 'carrier_map'],
      ['A remessa foi desembaraçada pela aduana', 'in_transit', 'carrier_map'],
      ['Package present in Brazil', 'in_transit', 'carrier_map'],
      ['Revisão de tributo concluída - Remessa liberado', 'customs', 'carrier_map'],
      ['Iniciado o processo de desembaraço aduaneiro', 'customs', 'carrier_map'],
      ['Pacote pre alertado para o destino', 'in_transit', 'carrier_map'],
      ['Package details received', 'registered', 'carrier_map'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    // The record gives them no place: it is the city they start with.
    expect(result.events!.map(({ location }) => location)).toEqual(['Exampletown', 'Exampletown', 'Exampletown', 'Guarulhos', 'Guarulhos',
      ...Array.from({ length: 6 }, () => undefined)]);
    // J&T's rows are on Brasília's clock, the forwarder's own on Beijing's.
    const brazil = { time_zone: 'America/Sao_Paulo', time_zone_basis: 'carrier' };
    expect(result.events![0]).toMatchObject({ time: '2026-11-24T20:49:00-03:00', local_time: '2026-11-24T20:49:00', ...brazil });
    expect(result.events![9]).toMatchObject({ time: '2026-11-19T10:00:00-03:00', ...brazil });
    expect(result.events![10]).toMatchObject({ time: '2026-11-18T10:00:00+08:00' });
    // A courier's pickup or round in J&T UK's spacing, or without a name, reads the same.
    for (const [wording, stage] of [
      ['【Exampletown】【EXA001】Your J&T Courier Picked up。If there is any exception or complaint, please contact the network：0000', 'in_transit'],
      ['【Exampletown】【EXA001】J&T courier Sam Example Delivering, If there is any exception or complaint, please contact the network: 0000', 'out_for_delivery'],
      ['【Exampletown】Received!Received by【Example Person】', 'delivered'],
    ] as const) expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(stage);
    // A row that only starts like them is left to the shared rules.
    for (const wording of ['【Exampletown】Arrival【EXA001】Shipped for', 'Your J&T Courier Picked up', '【Exampletown】J&T courier on the way']) {
      expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBeUndefined();
    }
  });

  it('reads a delivery carrier’s copied row as a wall clock and the forwarder’s own on Beijing’s', () => {
    const clock = (content: string) => edPostClock({ clock: '2026-11-13 04:53:02', content, location: '', code: '' });
    expect(['Shipment not yet received or processed', 'The shipment is in transit to DHLtransit'].map(clock)).toEqual(['wall', 'wall']);
    expect(['Package?details?received', 'Departed from airport of Origin', '货物离开操作中心'].map(clock)).toEqual(Array(3).fill('platform'));
    expect(splitEdPostRow('The shipment is in transit to DHLtransit', '')).toEqual({ content: 'The shipment is in transit to DHL', location: '' });
    expect(splitEdPostRow('In transit', '')).toEqual({ content: 'In transit', location: '' });
    expect(splitEdPostRow('【Exampletown】Arrival【EXA001】transit', '')).toEqual({ content: '【Exampletown】Arrival【EXA001】', location: 'Exampletown' });
  });

  it('places a J&T Express Brazil row at the city it starts with, unless the record gives a place or the name lacks a letter', () => {
    const place = (content: string, location = '') => splitEdPostRow(content, location).location;
    expect(place('【S?o Jo?o de Example】Arrival【EXA001】')).toBe('São João de Example');
    expect(place('【Exampl?ndia】Arrival【EXA001】')).toBe('');
    expect(place('【Exampletown】Arrival【EXA001】', 'Sampletown')).toBe('Sampletown');
    expect(place('【Exampletown】A row of another carrier')).toBe('');
  });

  it('lets a row with its city take over the one stored without it', () => {
    const policy = sameInstantIdentityPolicy('ed-post', { supportsScanMatching: true })!;
    const incoming = { stage: 'in_transit', description: '【Exampletown】Arrival【EXA001】', location: 'Exampletown', providerCode: '' };
    expect(policy.matches!(incoming, { ...incoming, location: '' })).toBe(true);
    // Stored with the glued status too.
    expect(policy.matches!(incoming, { ...incoming, description: `${incoming.description}transit`, location: '' })).toBe(true);
    for (const other of [{}, { location: 'Sampletown' }, { description: '【Exampletown】Arrival【EXA002】', location: '' }, { description: `${incoming.description}transit`, location: 'Sampletown' }]) {
      expect(policy.matches!(incoming, { ...incoming, ...other }), JSON.stringify(other)).toBe(false);
    }
    // The cleaned words show a space for the letter the city lost.
    const cleaned = { ...incoming, description: '【S o Jo o de Example】Arrival【EXA001】', location: 'São João de Example' };
    expect(policy.matches!(cleaned, { ...cleaned, location: '' })).toBe(true);
    // Only the city the words start with.
    expect(policy.matches!({ ...incoming, location: 'Sampletown' }, { ...incoming, location: '' })).toBe(false);
  });

  it('reads the page’s unknown-number answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls[1]![0]).toEqual(new URL(`${ED_POST_ORIGIN}/trackIndex.htm`));
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ method: 'POST' });
    expect(parseEdPostTrack(fixture('no-track'), UNKNOWN, READ_AT)).toBeNull();
    expect(() => parseEdPostPage(page('page-unknown'), UNKNOWN, READ_AT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
  });

  it('recognizes by the same lookup', async () => {
    const unknown = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(unknown)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const known = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('landed')));
    await expect(adapter(environment(known)).recognize!(GOFO_LINE)).resolves.toMatchObject({ known: true });
  });

  it('refuses a number the tracker cannot be asked for without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['YD00', `${GOFO_LINE},${UNKNOWN}`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads a block page as a challenge, a changed reply as a schema error and a 429 as a rate limit, never as not found', async () => {
    const block = '<html><head><title>验证码</title></head><body>aliyun_waf</body></html>';
    await expect(adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(html(block)))).track({ number: GOFO_LINE }))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(json([{ ack: 'true', data: {} }])))).track({ number: GOFO_LINE }))
      .rejects.toMatchObject({ kind: 'schema' });
    await expect(adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(html('<html><body>维护中</body></html>')))).track({ number: GOFO_LINE }))
      .rejects.toMatchObject({ kind: 'schema' });
    await expect(adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(html('', 429)))).track({ number: GOFO_LINE }))
      .rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(json([{ ack: 'false', message: '系统繁忙' }])))).track({ number: GOFO_LINE }))
      .rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('maps every wording it lists, the booked flight whatever its day, and leaves the notices without a stage', () => {
    for (const entry of ENTRIES) {
      expect(statusMap.stage(entry.code ?? null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage ?? undefined);
    }
    expect(statusMapAnswer({ carrier: 'ed-post', description: 'Estimated flight departure time (ETD: 12：01)' })).toMatchObject({ kind: 'intentional_gap' });
    expect(statusMapAnswer({ carrier: 'ed-post', description: '货物离开操作中心' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'ed-post', description: 'Departed the operations centre' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });
});

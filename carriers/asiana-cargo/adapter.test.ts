import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter as airzeta, AIRZETA } from '../airzeta/adapter.js';
import { adapter, ASIANA_CARGO } from './adapter.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import { normalizeTraceWaybill, parseTracePortal, tracePage, traceUrl } from './tracePortal.js';

const SAMPLE = '98800000011';
const EXAMPLE = '98812345675';

type Row = Record<string, unknown>;
type Item = { awbNumber: string; shipmentSummaryVo: Record<string, unknown>; trackingHistoryVoList: Row[] };
type Reply = { success: boolean; data: Item[] | null };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
/** The synthetic reply, with its one item changed by `change`. */
const sample = (change: (item: Item) => void = () => {}): Reply => {
  const reply = fixture('found');
  change(reply.data![0]!);
  return reply;
};
const row = (item: Item, code: string) => item.trackingHistoryVoList.find((value) => value.eventCode === code)!;
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const parse = (reply: unknown, waybill = SAMPLE) => parseTracePortal(ASIANA_CARGO, reply, waybill);

describe('Asiana Cargo and AirZeta numbers', () => {
  it('takes the airline’s prefix and an eight-digit serial with its check digit, or the serial alone', () => {
    expect(normalizeTraceWaybill(ASIANA_CARGO, ' 988-0000 0011 ')).toBe(SAMPLE);
    expect(normalizeTraceWaybill(ASIANA_CARGO, '00000011')).toBe(SAMPLE);
    expect(normalizeTraceWaybill(AIRZETA, '994-12345675')).toBe('99412345675');
    expect(normalizeTraceWaybill(AIRZETA, '12345675')).toBe('99412345675');
    for (const other of ['', '994-12345675', '988-12345670', '9881234567', '98812345675 1', 'OZ-12345675', '988/12345675']) {
      expect(() => normalizeTraceWaybill(ASIANA_CARGO, other), other).toThrow('Enter a Asiana Cargo air waybill');
    }
    expect(() => normalizeTraceWaybill(AIRZETA, EXAMPLE)).toThrow('Enter a AirZeta air waybill: 994');
  });
});

describe('Asiana Cargo and AirZeta tracking adapters', () => {
  it('posts the prefix and serial to the trace the page’s script asks, on each airline’s host', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('found')));
    await expect(adapter(environment(fetcher)).track({ number: '00000011' })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://www.asianacargo.com/tracking/searchTraceAirWaybillResult.do');
    expect(traceUrl(ASIANA_CARGO)).toBe(String(url));
    expect(init).toMatchObject({ method: 'POST', body: 'prefix=988&awbNumber=00000011', redirect: 'manual', signal: expect.any(AbortSignal),
      headers: expect.objectContaining({ 'X-Requested-With': 'XMLHttpRequest', Referer: tracePage(ASIANA_CARGO) }) });
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'asiana-cargo', recordsSteps: true, steps: ['direct', 'retry'] });

    const other = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('not-found')));
    await expect(airzeta(environment(other)).track({ number: '994-12345675' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(other.mock.calls[0]![0])).toBe('https://portal.airzetacargo.com/tracking/searchTraceAirWaybillResult.do');
    expect(other.mock.calls[0]![1]).toMatchObject({ body: 'prefix=994&awbNumber=12345675' });
    expect(airzeta(environment(other))).toMatchObject({ id: 'airzeta', steps: ['direct', 'retry'] });
  });

  it('keeps refusals, verification pages and redirects apart from a missing shipment', async () => {
    const answer = async (response: () => Response) => adapter(environment(vi.fn<typeof fetch>().mockImplementation(async () => response())))
      .track({ number: SAMPLE }, { budgetMs: 2000 }).catch((error: unknown) => error);
    const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html' } });
    expect(await answer(() => json({}, { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => html('<title>Access Denied</title>', 403))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => html('<title>Service Unavailable</title>', 503))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => html('<title>Just a moment...</title>'))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => html('<html><body>Asiana Cargo</body></html>'))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: '/login/loginForm.do' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => new Response('{', { headers: { 'Content-Type': 'application/json' } }))).toMatchObject({ kind: 'schema' });
    expect(await answer(() => json({ success: false, message: 'error', data: null }))).toMatchObject({ kind: 'indeterminate' });
  });
});

describe('Asiana Cargo trace replies', () => {
  it('reads the history newest first on UTC clocks, with flights and stations, and names the consignee', () => {
    const result = parse(fixture('found'));
    const icn = 'INCHEON (ICN)', lax = 'LOS ANGELES (LAX)';
    const at = (code: string, stage: string) => ({ provider_code: code, stage, stage_source: 'carrier_map' });
    expect(result).toEqual({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: '2026-03-10T20:30:00Z', expected_delivery: null,
      receiver_name: 'EXAMPLE CONSIGNEE CO',
      events: [
        { time: '2026-03-10T20:30:00Z', description: 'Delivered', location: lax, ...at('DLV', 'delivered') },
        { time: '2026-03-10T05:00:00Z', description: 'Consignee Notified', location: lax, ...at('NFD', 'ready_for_pickup') },
        { time: '2026-03-10T03:10:00Z', description: 'Received from Flight on OZ201', location: lax, ...at('RCF', 'in_transit') },
        { time: '2026-03-09T23:45:00Z', description: 'Arrived on OZ201', location: lax, ...at('ARR', 'in_transit') },
        { time: '2026-03-09T13:20:00Z', description: 'Departed on OZ201', location: icn, ...at('DEP', 'in_transit') },
        { time: '2026-03-09T11:00:00Z', description: 'Manifested on OZ201', location: icn, provider_code: 'MAN' },
        { time: '2026-03-09T05:30:00Z', description: 'Received from Shipper', location: icn, ...at('RCS', 'accepted') },
        { time: '2026-03-08T02:00:00Z', description: 'Booked on OZ201', location: icn, ...at('BKD', 'registered') },
      ],
    });
    expect(viewerText(result)).not.toContain('EXAMPLE CONSIGNEE');
    // The goods, the weight and the stations' own clocks stay behind.
    expect(JSON.stringify(result)).not.toMatch(/CONSOLIDATION|120\.5|16:45/);
    // A name that isn't text is left out, not a changed reply.
    expect(parse(sample((item) => { row(item, 'DLV').consigneeName = []; }))).not.toHaveProperty('receiver_name');
  });

  it('words a row without a message by its code, and leaves an unknown code without a stage', () => {
    const reply = sample((item) => {
      row(item, 'NFD').eventMessage = null;
      item.trackingHistoryVoList.push({ ...row(item, 'DLV'), eventCode: 'XYZ', eventMessage: 'Customs hold', eventDateUTC: '11-Mar-2026 01:00' });
    });
    const result = parse(reply);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Customs hold' });
    expect(result.events![0]).toEqual({ time: '2026-03-11T01:00:00Z', description: 'Customs hold', location: 'LOS ANGELES (LAX)', provider_code: 'XYZ' });
    expect(result.events!.find((event) => event.provider_code === 'NFD')).toMatchObject({ description: 'Consignee notified' });
  });

  it('delivers a waybill handed over in parts once all its pieces are delivered', () => {
    const part = sample((item) => { row(item, 'DLV').pieces = 2; });
    expect(parse(part)).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', last_status_text: 'Delivered (2 of 3 pieces)' });
    const both = sample((item) => {
      const first = row(item, 'DLV');
      first.pieces = 2;
      item.trackingHistoryVoList.push({ ...first, pieces: 1, eventDateUTC: '11-Mar-2026 18:00' });
    });
    expect(parse(both)).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered (1 of 3 pieces)' });
  });

  it('files a notice or a delivery away from the waybill’s destination as a step on the way', () => {
    const result = parse(sample((item) => { item.shipmentSummaryVo.destination = 'JFK'; }));
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(result.events!.filter((event) => event.location === 'LAX').every((event) => !event.stage || event.stage === 'in_transit')).toBe(true);
  });

  it('reads a waybill the airline lists without events as known without history', () => {
    expect(() => parse(fixture('listed'), EXAMPLE)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('reads a reply without an item as not found, and refuses an answer about another waybill', () => {
    expect(() => parse(fixture('not-found'))).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse({ success: true, data: null })).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parse(fixture('listed'))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parse(sample((item) => { item.awbNumber = EXAMPLE; item.shipmentSummaryVo.masterDocumentNumber = '12345675'; })))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses a changed reply', () => {
    const changed = (change: Row) => sample((item) => { item.trackingHistoryVoList[0] = { ...item.trackingHistoryVoList[0]!, ...change }; });
    for (const reply of [null, {}, { success: 'true', data: [] }, { success: true, data: {} },
      sample((item) => { (item as { shipmentSummaryVo: unknown }).shipmentSummaryVo = null; item.awbNumber = SAMPLE; }),
      sample((item) => { item.shipmentSummaryVo.destination = 'Los Angeles'; }), sample((item) => { item.shipmentSummaryVo.statedPieces = '3'; }),
      sample((item) => { (item as { trackingHistoryVoList: unknown }).trackingHistoryVoList = {}; }),
      changed({ eventDateUTC: '2026-03-08 02:00' }), changed({ eventDateUTC: '31-Feb-2026 02:00' }), changed({ eventDateUTC: null }),
      changed({ eventCode: 'Booked' }), changed({ airportCode: 'Incheon' }), changed({ pieces: -1 }), changed({ eventMessage: 5 })]) {
      expect(() => parse(reply), JSON.stringify(reply)?.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

describe('Asiana Cargo statuses', () => {
  it('maps each code the milestone diagram draws, and leaves the manifest as a gap', () => {
    for (const carrier of ['asiana-cargo', 'airzeta']) {
      for (const entry of statuses.entries) {
        expect(statusMap.stage(entry.code, entry.wording) ?? null, entry.code).toBe(entry.stage);
        const answer = statusMapAnswer({ carrier, providerCode: entry.code, description: entry.wording });
        expect(answer, `${carrier} ${entry.code}`).toMatchObject(entry.stage ? { kind: 'mapped', stage: entry.stage } : { kind: 'intentional_gap' });
      }
    }
    expect(statusMap.stage('XYZ', 'anything')).toBeUndefined();
  });
});

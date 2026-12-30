import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ThhyTracker } from './adapter.js';
import { parseThhyPage, parseThhyTrack, THHY_ORIGIN } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import carrier from './carrier.json' with { type: 'json' };

const NUMBER = 'THTEST00000002';
// Noon in Beijing on 6 March, before the fixture's last row.
const READ_AT = Date.parse('2026-03-06T04:00:00Z');
const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Tianhui Hengyuan tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('track')));
    await expect(new ThhyTracker({ fetcher, recorder: NOOP_RECORDER }).fetch('th-test-002')).resolves.toMatchObject({ canonical_tracking_number: NUMBER });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${THHY_ORIGIN}/selectTrack.htm?documentCode=TH-TEST-002`);
    expect(THHY_ORIGIN).toBe('http://134.175.221.174:8082');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'thhy', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('sets aside the timeline its custom track product writes, and names it when nothing else is left', () => {
    const result = parseThhyTrack(fixture('track'), NUMBER, READ_AT)!;
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', last_status_text: 'Goods leave the operation center',
      last_update: '2026-03-02T16:30:57+08:00', service_name: 'Synthetic Track A', destination_country: 'CH',
    });
    expect(result.canonical_tracking_number).toBeUndefined();
    expect(result.events).toEqual([
      // Its departure, worded only in Chinese, shows the English of the platform's other tenants.
      { time: '2026-03-02T16:30:57+08:00', description: 'Goods leave the operation center', location: 'GZ', provider_code: 'SHIPMENT', stage: 'in_transit', stage_source: 'carrier_map', written_at: '2026-03-02T16:30:57+08:00' },
      { time: '2026-03-02T16:15:01+08:00', description: 'Arrived at the receiving point', location: 'GZ', provider_code: 'ARRIVAL', stage: 'accepted', stage_source: 'carrier_map', written_at: '2026-03-02T16:15:01+08:00' },
    ]);
    const custom = fixture('track') as [{ data: [{ trackDetails: { track_kind: string }[] }] }];
    custom[0].data[0].trackDetails = custom[0].data[0].trackDetails.filter((row) => row.track_kind === 'CO_C_CR');
    let error: unknown;
    try {
      parseThhyTrack(custom, NUMBER, READ_AT);
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ name: 'NoHistoryError', reason: 'written_ahead' });
    expect((error as { writtenAhead: string[] }).writtenAhead.slice(0, 2)).toEqual(['2026-03-07T20:48:57+08:00', '2026-03-05T16:30:57+08:00']);
  });

  it('names SpeedX for its number in the transfer field, without a channel, and no carrier for another number there', () => {
    const track = fixture('track') as [{ data: [Record<string, unknown>] }];
    track[0].data[0].business_channeltransfercode = 'SPXPMD999999999999999980';
    expect(parseThhyTrack(track, NUMBER, READ_AT)).toMatchObject({ delivery_carrier: 'speedx', delivery_tracking_number: 'SPXPMD999999999999999980' });
    track[0].data[0].business_channeltransfercode = 'ZZTEST0000000009';
    expect(parseThhyTrack(track, NUMBER, READ_AT)).not.toHaveProperty('delivery_carrier');
  });

  it('reads the sign-for the forwarder writes weeks after its clock as the delivery', () => {
    const track = fixture('track') as [{ data: [{ trackDetails: Record<string, string>[] }] }];
    const rows = track[0].data[0].trackDetails.filter((row) => row.track_kind !== 'CO_C_CR');
    track[0].data[0].trackDetails = [{ ...rows[0]!, track_content: '签收', track_kind: '', track_location: '',
      track_date: '2026-04-04 11:52:29', track_createdate: '2026-04-30 18:53:16' }, ...rows];
    const result = parseThhyTrack(track, NUMBER, Date.parse('2026-05-01T00:00:00Z'))!;
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Signed for' });
    expect(result.events?.[0]).toMatchObject({ time: '2026-04-04T11:52:29+08:00', description: 'Signed for', stage: 'delivered', written_at: '2026-04-30T18:53:16+08:00' });
    expect(statusMapAnswer({ carrier: 'thhy', providerCode: null, description: '签收' })).toEqual({ kind: 'mapped', stage: 'delivered' });
  });

  it("gives DHL's record of a parcel still on its way to it no place, since Germany is where DHL is", () => {
    const track = fixture('track') as [{ data: [{ trackDetails: Record<string, string>[] }] }];
    const rows = track[0].data[0].trackDetails.filter((row) => row.track_kind !== 'CO_C_CR');
    const dhl = (content: string, clock: string) => ({ ...rows[0]!, track_content: content, track_kind: '', track_location: 'Germany',
      track_date: clock, track_createdate: '2026-03-05 23:00:00' });
    track[0].data[0].trackDetails = [dhl('The shipment has been processed in the parcel center of origin', '2026-03-05 20:00:00'),
      dhl('The shipment is in transit to DHL', '2026-03-03 10:00:00'), ...rows];
    const result = parseThhyTrack(track, NUMBER, Date.parse('2026-03-06T00:00:00Z'))!;
    expect(result.events?.slice(0, 2).map(({ description, location }) => [description, location])).toEqual([
      ['The shipment has been processed in the parcel center of origin', 'Germany'], ['The shipment is in transit to DHL', undefined]]);
    for (const description of ['The shipment has been processed in the parcel center of origin', 'The shipment is in transit to DHL']) {
      expect(statusMapAnswer({ carrier: 'thhy', providerCode: null, description })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
  });

  it("keeps a partner line's landing at the destination's wall clock, after its take-off on Beijing's", () => {
    const track = fixture('track') as [{ data: [{ trackDetails: Record<string, string>[] }] }];
    const rows = track[0].data[0].trackDetails.filter((row) => row.track_kind !== 'CO_C_CR');
    const flight = (content: string, clock: string) => ({ ...rows[0]!, track_content: content, track_kind: '', track_location: '',
      track_date: clock, track_createdate: '2026-03-05 09:00:00' });
    track[0].data[0].trackDetails = [flight('International flight has arrived', '2026-03-04 06:20:00'),
      flight('International flight has departed', '2026-03-04 01:15:00'), ...rows];
    const result = parseThhyTrack(track, NUMBER, Date.parse('2026-03-06T00:00:00Z'))!;
    expect(result.events?.slice(0, 2).map((event) => [event.description, event.time, event.local_time, event.stage])).toEqual([
      ['International flight has arrived', undefined, '2026-03-04T06:20:00', 'in_transit'],
      ['International flight has departed', '2026-03-04T01:15:00+08:00', undefined, 'in_transit'],
    ]);
  });

  it('lists a landing in America right after its take-off, whose Beijing clock reads later', () => {
    const track = fixture('track') as [{ data: [{ trackDetails: Record<string, string>[] }] }];
    const rows = track[0].data[0].trackDetails.filter((row) => row.track_kind !== 'CO_C_CR');
    const flight = (content: string, clock: string) => ({ ...rows[0]!, track_content: content, track_kind: '', track_location: '',
      track_date: clock, track_createdate: '2026-03-05 23:00:00' });
    track[0].data[0].trackDetails = [flight('International flight has departed', '2026-03-05 02:38:00'),
      flight('International flight has arrived', '2026-03-04 21:40:00'), ...rows];
    const result = parseThhyTrack(track, NUMBER, Date.parse('2026-03-06T00:00:00Z'))!;
    expect(result.last_status_text).toBe('International flight has arrived');
    expect(result.events?.slice(0, 2).map((event) => [event.description, event.time ?? event.local_time])).toEqual([
      ['International flight has arrived', '2026-03-04T21:40:00'], ['International flight has departed', '2026-03-05T02:38:00+08:00']]);
  });

  it('reads the page’s unknown-number answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).track({ number: 'NOTFOUND000002' })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${THHY_ORIGIN}/trackIndex.htm`);
    expect(() => parseThhyPage(page('page-unknown'), 'NOTFOUND000002', READ_AT)).toThrow('could not locate');
    const unknown = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(unknown)).recognize!('NOTFOUND000002')).resolves.toEqual({ known: false });
  });

  it('maps every wording it lists by wording alone, and the English shown for it, and the app reads the map', () => {
    for (const entry of statuses.entries) {
      for (const wording of 'english' in entry && entry.english ? [entry.wording, entry.english] : [entry.wording]) {
        expect(statusMap.stage(null, normalizeStatusWording(wording)), wording).toBe(entry.stage);
      }
    }
    for (const description of ['货物离开操作中心', 'Goods leave the operation center']) {
      expect(statusMapAnswer({ carrier: 'thhy', providerCode: 'SHIPMENT', description })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'thhy', providerCode: null, description: 'The electronic cargo information has been received' }))
      .toEqual({ kind: 'mapped', stage: 'registered' });
    expect(statusMapAnswer({ carrier: 'thhy', providerCode: 'CO_C_CR', description: '送交出口' })).toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'thhy', providerCode: 'CO_C_CR', description: '送交境外进口海关' })).toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'thhy', providerCode: 'CO_C_CR', description: 'Presented to import customs abroad' })).toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'thhy', providerCode: 'CO_C_CR', description: 'Packages ready for delivery on the next working day' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'thhy', providerCode: 'CO_C_CR', description: '合成的记录' })).toEqual({ kind: 'unknown' });
    expect(carrier.portal.url).toBe('http://134.175.221.174:8082/trackIndex.htm?documentCode={trackingNumber}');
    expect(carrier.portal).not.toHaveProperty('canaryUrl');
  });
});

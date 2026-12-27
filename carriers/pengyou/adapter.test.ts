import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, PengyouTracker } from './adapter.js';
import { PENGYOU_ORIGIN, parsePengyouPage, parsePengyouTrack, splitPengyouRow } from './parser.js';
import { ENTRIES, statusMap } from './status.js';

const NUMBER = 'ZXA990000006PY';
const UNKNOWN = 'ZXA990000009PY';
// Noon in Beijing on 6 March: after the two rows written at their clocks, among the rows written ahead.
const READ_AT = Date.parse('2026-03-06T04:00:00Z');
const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const page = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url), 'utf8');
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const html = (body: string) => new Response(body, { headers: { 'Content-Type': 'text/html;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Pengyou numbers', () => {
  it('names Pengyou for its ZXA series, and suggests other letters, nine digits and PY, which recognition asks the tracker about', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'pengyou', confidence: 'high', candidates: ['pengyou'] });
    const other = `ZXB${NUMBER.slice(3)}`;
    expect(detectCarrierMatch(other)).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['pengyou'] });
    expect(recognitionCandidates(other, {}).map((candidate) => candidate.carrier)).toEqual(['pengyou']);
    for (const other of ['ZXA99000001PY', 'ZXA9900000001PY', 'ZX990000001PY', 'ZXA990000001PX', 'ZXA990000006PYX']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('pengyou');
    }
  });

  it('suggests AMS, an S10 serial and YQ, the series its tracker answered, and asks the tracker about it', () => {
    expect(detectCarrierMatch('ams 999 999 987 yq')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['pengyou'] });
    expect(recognitionCandidates('AMS999999987YQ', {}).map((candidate) => candidate.carrier)).toEqual(['pengyou']);
    for (const other of ['AMS999999980YQ', 'AMS99999987YQ', 'AMS9999999987YQ', 'AMT999999987YQ', 'AM999999987YQ', 'AMS999999987YX']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('pengyou');
    }
  });
});

describe('Pengyou tracking adapter', () => {
  it('asks its own Hualei tracker for the whole number over plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(json(fixture('track')));
    await expect(new PengyouTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(NUMBER.toLowerCase())).resolves.toMatchObject({ destination_country: 'FR' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${PENGYOU_ORIGIN}/selectTrack.htm?documentCode=${NUMBER}`);
    expect(PENGYOU_ORIGIN).toBe('http://120.77.149.241:8082');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'pengyou', recordsSteps: true, steps: ['direct', 'retry'], recognize: expect.any(Function) });
  });

  it('holds back the timeline written ahead and reads the rows written at their clocks, with the recipient but not the shipper', () => {
    const result = parsePengyouTrack(fixture('track'), NUMBER, READ_AT)!;
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Shipment arrived at facility',
      last_update: '2026-03-02T18:40:00+08:00', service_name: 'Synthetic Air Line', destination_country: 'FR',
    });
    expect(result.events!.map(({ time, description }) => ({ time, description }))).toEqual([
      { time: '2026-03-02T18:40:00+08:00', description: 'Shipment arrived at facility' },
      { time: '2026-03-01T10:15:01+08:00', description: 'Shipment information received' },
    ]);
    // Rows written two days or more before their clocks never show, even once their clocks pass,
    // and the record's summary, already "Delivered", is not read.
    const later = parsePengyouTrack(fixture('track'), NUMBER, Date.parse('2026-03-12T04:00:00Z'))!;
    expect(later.events).toHaveLength(2);
    expect(later.current_stage).toBe('in_transit');
    expect(later).toMatchObject({ receiver_name: 'Synthetic Recipient', receiver_address: '1 Example Street, 00000' });
    const { planned_events: planned, ...scanned } = later;
    const text = JSON.stringify(scanned);
    for (const value of ['Delivered', 'Out for delivery', 'Departed from facility', 'Synthetic Shop', 'PY-TEST-001', 'PYTEST0000000000001']) {
      expect(text, value).not.toContain(value);
    }
    // They are listed apart, as steps at the clocks held back, the earliest first, and still name no party.
    expect(planned).toEqual([
      { time: '2026-03-03T09:36:02+08:00', description: 'Departed from facility', location: 'SHENZHEN', stage: 'in_transit' },
      { time: '2026-03-05T08:57:03+08:00', description: 'Arrived at destination country', stage: 'in_transit' },
      { time: '2026-03-07T08:18:04+08:00', description: 'Out for delivery', stage: 'out_for_delivery' },
      { time: '2026-03-09T07:39:05+08:00', description: 'Delivered', stage: 'delivered' },
    ]);
    expect(planned!.map(({ time }) => time)).toEqual([...later.written_ahead!].sort());
    for (const value of ['Synthetic Recipient', 'Synthetic Shop', 'PY-TEST-001', 'PYTEST0000000000001']) {
      expect(JSON.stringify(planned), value).not.toContain(value);
    }
  });

  it('has no history for an order none of whose rows is due yet', () => {
    expect(() => parsePengyouTrack(fixture('track'), NUMBER, Date.parse('2026-03-01T02:00:00Z'))).toThrow('no scans');
  });

  it('reads the page’s unknown-number answer as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(json(fixture('no-track'))).mockResolvedValueOnce(html(page('page-unknown')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    expect(String(fetcher.mock.calls[1]![0])).toBe(`${PENGYOU_ORIGIN}/trackIndex.htm`);
    expect(() => parsePengyouPage(page('page-unknown'), UNKNOWN, READ_AT)).toThrow('could not locate');
  });

  it('stages a row by its wording without the place in brackets after it, which becomes the place it lacks', () => {
    const payload = structuredClone(fixture('track')) as [{ data: [{ trackDetails: { track_content: string; track_location: string }[] }] }];
    const scan = 'Shenzhen Processing Center has received it [Shenzhen City]';
    const row = payload[0].data[0].trackDetails.find((detail) => detail.track_content === 'Shipment arrived at facility')!;
    Object.assign(row, { track_content: scan, track_location: '' });
    const placed = parsePengyouTrack(payload, NUMBER, READ_AT)!;
    expect(placed).toMatchObject({
      status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map', last_status_text: 'Shenzhen Processing Center has received it',
    });
    expect(placed.events!.find((event) => event.stage === 'accepted')).toMatchObject({ description: 'Shenzhen Processing Center has received it', location: 'Shenzhen City' });
    // A row with a place keeps its wording as written.
    row.track_location = 'SAMPLE HUB';
    expect(parsePengyouTrack(payload, NUMBER, READ_AT)).toMatchObject({ current_stage: 'accepted', last_status_text: scan });
    // The row stored with the city in its wording is that scan.
    const policy = sameInstantIdentityPolicy('pengyou', { supportsScanMatching: true })!;
    const stored = { stage: 'accepted', description: scan, location: '', providerCode: '' };
    expect(policy.matches!({ ...stored, description: 'Shenzhen Processing Center has received it', location: 'Shenzhen City' }, stored)).toBe(true);
    expect(policy.matches!({ ...stored, description: 'Shenzhen Processing Center has received it', location: 'Other City' }, stored)).toBe(false);
    expect(statusMapAnswer({ carrier: 'pengyou', providerCode: null, description: scan })).toEqual({ kind: 'mapped', stage: 'accepted' });
    expect(statusMapAnswer({ carrier: 'pengyou', providerCode: null, description: 'parcel has been sorted and is ready to be sent [Sample City]' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it('holds back the delivery row a timeline written ahead ends in, though the platform writes it on its own day', () => {
    const payload = structuredClone(fixture('track')) as [{ data: [{ trackDetails: { track_content: string; track_location: string; track_date: string; track_createdate: string }[] }] }];
    // The evening batch writes the delivery hours after its clock, the rest of the script days before theirs.
    Object.assign(payload[0].data[0].trackDetails[0]!, { track_content: 'Delivered Sample Town 00000', track_createdate: '2026-03-09 21:10:27' });
    const result = parsePengyouTrack(payload, NUMBER, Date.parse('2026-03-12T04:00:00Z'))!;
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Shipment arrived at facility' });
    expect(result.events).toHaveLength(2);
    expect(result.written_ahead).toContain('2026-03-09T07:39:05+08:00');
    // The script's delivery is a step, never a scan.
    expect(JSON.stringify(result.events)).not.toContain('Sample Town');
    expect(result.planned_events!.at(-1)).toMatchObject({ time: '2026-03-09T07:39:05+08:00', stage: 'delivered' });
  });
  it('lists the steps of an order none of whose rows is due yet on its error', () => {
    let error: unknown;
    try { parsePengyouTrack(fixture('track'), NUMBER, Date.parse('2026-03-01T02:00:00Z')); } catch (caught) { error = caught; }
    expect(error).toMatchObject({ name: 'NoHistoryError', reason: 'written_ahead' });
    const { writtenAhead, plannedEvents } = error as { writtenAhead: string[]; plannedEvents: { time: string }[] };
    expect(plannedEvents.map(({ time }) => time)).toEqual([...writtenAhead].sort());
  });

  it('reads a delivery’s town and postal code as its place, on Beijing’s clock', () => {
    const payload = structuredClone(fixture('track')) as [{ data: [{ trackDetails: { track_content: string; track_location: string; track_date: string; track_createdate: string }[] }] }];
    // A record written as it happened, and a delivery that leaves the row's place empty.
    const details = payload[0].data[0].trackDetails;
    payload[0].data[0].trackDetails = details.filter((row) => row.track_date === row.track_createdate || row.track_content === 'Shipment arrived at facility');
    Object.assign(payload[0].data[0].trackDetails.find((row) => row.track_content === 'Shipment arrived at facility')!,
      { track_content: 'Delivered Sample TownZ9Z 9Z9', track_location: '' });
    const result = parsePengyouTrack(payload, NUMBER, READ_AT)!;
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Delivered' });
    expect(result.events![0]).toMatchObject({ time: '2026-03-02T18:40:00+08:00', description: 'Delivered', location: 'Sample Town, Z9Z 9Z9' });
    for (const [content, location] of [['Delivered Sample Town ST 00000', 'Sample Town ST, 00000'], ['Delivered Sample Town ZZ9 9ZZ', 'Sample Town, ZZ9 9ZZ'],
      ['Delivered Sample TownZ9Z 9Z9', 'Sample Town, Z9Z 9Z9'],
      ['Delivered  Sample Town', 'Sample Town']]) expect(splitPengyouRow(content!, ''), content).toEqual({ content: 'Delivered', location });
    for (const content of ['Delivered', 'Delivered to airline DC', 'Delivered 1 Sample Street', 'Delivered Sample 1 Street', 'Shipment arrived at facility']) {
      expect(splitPengyouRow(content, ''), content).toEqual({ content, location: '' });
    }
    expect(splitPengyouRow('Delivered Sample Town', 'Sample City')).toEqual({ content: 'Delivered Sample Town', location: 'Sample City' });
    // The two rows before the delivery name the town too.
    for (const wording of ['Arrival Mail Processing Center', 'Out for Delivery']) {
      expect(splitPengyouRow(`${wording} Sample Town 00000`, ''), wording).toEqual({ content: wording, location: 'Sample Town, 00000' });
      expect(splitPengyouRow(wording, ''), wording).toEqual({ content: wording, location: '' });
    }
    // What goes on the wording is no town, in brackets or not.
    for (const content of ['Out for Delivery today', 'Out for Delivery failed', 'Delivered Left with neighbour', 'Out for Delivery [Refused by the recipient]']) {
      expect(splitPengyouRow(content, ''), content).toEqual({ content, location: '' });
    }
    // The Hong Kong script's rows, the last with the city in full-width brackets.
    for (const [content, wording, stage] of [
      ['Express delivery arrives at the processing center [Sample City]', 'Express delivery arrives at the processing center', 'accepted'],
      ['The shipment leaves the processing center [Sample City]', 'The shipment leaves the processing center', 'in_transit'],
      ['Handed over to the carrier for transportation【Sample City】', 'Handed over to the carrier for transportation', 'in_transit'],
    ] as const) {
      expect(splitPengyouRow(content, ''), content).toEqual({ content: wording, location: 'Sample City' });
      expect(statusMap.stage(null, normalizeStatusWording(content)), content).toBe(stage);
    }
  });

  it('maps every wording it lists by wording alone, and the app reads the map', () => {
    for (const entry of ENTRIES) expect(statusMap.stage(null, normalizeStatusWording(entry.wording)), entry.wording).toBe(entry.stage);
    for (const description of ['Delivered Sample Town ST', 'Delivered Sample Town']) {
      expect(statusMapAnswer({ carrier: 'pengyou', providerCode: null, description })).toEqual({ kind: 'mapped', stage: 'delivered' });
    }
    for (const description of ['Delivered to airline DC', 'Delivered at the door', 'Undelivered Sample Town ST', 'Delivered Left with neighbour', 'Departure [Refused by the recipient]']) {
      expect(statusMap.stage(null, normalizeStatusWording(description)), description).toBeUndefined();
    }
    expect(statusMapAnswer({ carrier: 'pengyou', providerCode: null, description: '合成的记录' })).toEqual({ kind: 'unknown' });
  });
});

it('keeps sender delivery wording intact', () => {
  expect(statusMap.stage(null, 'delivered back to sender')).toBe('returned');
  expect(splitPengyouRow('Delivered back to sender', '')).toEqual({ content: 'Delivered back to sender', location: '' });
});

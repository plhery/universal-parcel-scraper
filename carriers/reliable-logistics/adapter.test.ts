import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, PAGE } from './adapter.js';
import { parseReliablePage } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
const NUMBER = 'RL2026031000001';
const TIMELINE = /<ul class="tv2-timeline" id="tv2timeline">[\s\S]*<\/ul>/;
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Reliable Logistics', () => {
  it('reads the events newest first at their wall clocks, once each, staged by their codes, and the estimate', () => {
    const result = parseReliablePage(found, ' rl2026 0310 00001 ');
    expect(result.events!.map(({ local_time, location, description, provider_code, stage }) => [local_time, location, description, provider_code, stage])).toEqual([
      ['2026-03-14T08:02:11', 'Burnaby, BC', 'Out for delivery', '410', 'out_for_delivery'],
      ['2026-03-13T21:40:00', 'Richmond, BC', 'Arrived at terminal', '345', 'in_transit'],
      ['2026-03-11T18:05:00', 'Mississauga, ON', 'Departed terminal', '325', 'in_transit'],
      ['2026-03-11T10:20:00', 'Mississauga, ON', 'In customs clearance', '215', 'customs'],
      ['2026-03-10T16:45:30', 'Mississauga, ON', 'Parcel scanned at the ShipEzee terminal', '205', 'in_transit'],
      ['2026-03-10T12:00:00', undefined, 'Shipment details corrected', '110', undefined],
      ['2026-03-10T09:15:00', undefined, 'Order received', '100', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
      last_status_text: 'Out for delivery', last_update: null, last_update_local: '2026-03-14T08:02:11', expected_delivery: '2026-03-16' });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    // An event already names the consignee's city.
    expect(result).not.toHaveProperty('receiver_address');
  });

  it('reads the consignee’s city from the block when no event names it', () => {
    const bound = parseReliablePage(found.replace('data-dest-city="Burnaby"', 'data-dest-city="Sampletown"'), NUMBER);
    expect(bound.receiver_address).toBe('Sampletown, BC');
    expect(viewerText(bound)).not.toContain('Sampletown');
    const bare = found.replace('data-dest-city="Burnaby" data-dest-province="BC"', 'data-dest-city="" data-dest-province=""');
    expect(parseReliablePage(bare, NUMBER)).not.toHaveProperty('receiver_address');
  });

  it('reads a delivery from the block, an unknown code by its words, and an offset as an instant', () => {
    const delivered = parseReliablePage(found.replace('data-delivered=""', 'data-delivered="2026-03-14 13:10:00"'), NUMBER);
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', expected_delivery: null });
    const latest = (code: string, words: string, time = '2026-03-15 09:00:00') => parseReliablePage(found.replace('<li class="tv2-event" data-code="410"',
      `<li class="tv2-event" data-code="${code}" data-dt="${time}" data-city="Burnaby" data-province="BC"><div class="tv2-event-desc">${words}</div></li>`
      + '<li class="tv2-event" data-code="410"'), NUMBER);
    expect(latest('400', 'Delivered')).toMatchObject({ current_stage: 'delivered', current_stage_source: 'carrier_map' });
    expect(latest('ReturnedToShipper', 'Delivered to the front door')).toMatchObject({ current_stage: 'delivered', current_stage_source: 'wording:language' });
    expect(latest('110', 'Address corrected')).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'Address corrected' });
    expect(latest('310', 'Delivery attempted', '2026-03-15T09:00:00-07:00')).toMatchObject({ current_stage: 'failed_attempt',
      last_update: '2026-03-15T16:00:00.000Z' });
  });

  it('reads the warning that names the number as not found, a page for another number or none as inconclusive, and no events as no history', () => {
    expect(() => parseReliablePage(missing, 'RLZZ00000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseReliablePage(missing, 'RLZZ00000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseReliablePage(found, 'RL2026031000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const landing = missing.replace('value="RLZZ00000001"', 'value=""').replace(/<div class="tv2-warning"[^]*?<\/div>/,
      '<div class="tv2-notfound tv2-landing"><h3>Where\'s my package?</h3></div>');
    expect(() => parseReliablePage(landing, 'RLZZ00000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseReliablePage(found.replace(TIMELINE, '<ul class="tv2-timeline" id="tv2timeline"></ul>'), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseReliablePage(found.replace(TIMELINE, '<p class="tv2-noevents">No tracking events yet.</p>'), NUMBER))
      .toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses pages it cannot read, and reads a block page as an unavailable tracker', () => {
    for (const body of ['<html></html>', found.replace(TIMELINE, ''), found.replace('data-dt="2026-03-14 08:02:11"', 'data-dt="14/03/2026 08:02"'),
      found.replace('data-dt="2026-03-14 08:02:11"', 'data-dt="2026-02-30 08:02:11"'), found.replace('data-dt="2026-03-14 08:02:11"', '')]) {
      expect(() => parseReliablePage(body, NUMBER), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseReliablePage('<html><title>Request Rejected</title></html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'transport' }));
  });

  it('opens the page for the number as the tracker’s links do, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'rlzz 0000 0001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('RLZZ00000001')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${PAGE}?tracknbr=RLZZ00000001`);
    expect(fetcher.mock.calls[0]![1]).toMatchObject({ redirect: 'manual' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    for (const number of ['RL2026;0001', 'ABCDEFGH', 'RL1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});

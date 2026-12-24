import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, lookupUrl } from './adapter.js';
import { parseTranspressPage } from './parser.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
const TRACK = /const TRACK = (\{[^\n]*\})/u;
const track = JSON.parse(TRACK.exec(found)![1]!);
const withTrack = (fields: Record<string, unknown>) => found.replace(TRACK, () => `const TRACK = ${JSON.stringify({ ...track, ...fields })}`);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Transpress', () => {
  it('reads the steps newest first at their instants, staged by their codes, and names the courier of the round to the owner alone', () => {
    const parsed = parsePageFor(found);
    expect(parsed.events!.map(({ time, location, description, provider_code, stage }) => [time, location, description, provider_code, stage])).toEqual([
      ['2026-06-02T06:23:00.000Z', 'd. Varna', 'Delivered - without objections', 'FFFFA', 'delivered'],
      ['2026-06-02T05:50:26.000Z', 'd. Varna', 'Being delivered to client', 'DDDDF', 'out_for_delivery'],
      ['2026-06-01T10:34:58.687Z', 'd. Varna', 'In warehouse - to be called', 'DDDDC', 'in_transit'],
      ['2026-06-01T09:58:24.000Z', 'd. Varna', 'Picked up by courier', 'CCCCS', 'accepted'],
      ['2026-06-01T06:58:33.247Z', 'Sofiya sklad Bozhurishte', 'Col.Order - Accepted', 'CCCCL', 'registered'],
    ]);
    expect(parsed).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered - without objections', last_update: '2026-06-02T06:23:00.000Z', expected_delivery: null });
    expect(parsed.events!.every((event) => !event.local_time && event.stage_source === 'carrier_map')).toBe(true);
    expect(JSON.stringify(parsed)).not.toMatch(/courier:|0000|"lat"|"lng"/u);
    expect(parsed.courier_name).toBe('Примерен Куриер');
    expect(viewerText(parsed)).not.toMatch(/Примерен|Куриер/u);
  });

  it('reads the delivery from the page\'s last step, an unknown code by its wording, and a step without an instant at its wall clock', () => {
    const steps = [
      { ...track.steps[0], state: 'XXXXA', status: 'Arrived at the depot' },
      { state: 'XXXXB', date: '03/06/2026', time: '11:15', status: 'Note added', place: 'd. Ruse', description: 'Delivery courier: 0000 Примерен Куриер' },
    ];
    const delivered = parseTranspressPage(withTrack({ steps }), '14173543');
    expect(delivered.events!.map(({ time, local_time, description, stage }) => [time, local_time, description, stage])).toEqual([
      [undefined, '2026-06-03T11:15:00', 'Note added', 'delivered'],
      ['2026-06-01T06:58:33.247Z', undefined, 'Arrived at the depot', 'in_transit'],
    ]);
    expect(delivered).toMatchObject({ current_stage: 'delivered', last_update: null, last_update_local: '2026-06-03T11:15:00' });
    const moving = parseTranspressPage(withTrack({ delivered: false, steps: track.steps.slice(0, 4) }), '14173543');
    expect(moving).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', last_status_text: 'Being delivered to client', courier_name: 'Примерен Куриер' });
    // Off the round, or with a note that names nobody, there is no courier.
    const back = [...track.steps.slice(0, 4), { ...track.steps[2], ts: 1780389426000 }];
    expect(parseTranspressPage(withTrack({ delivered: false, steps: back }), '14173543').courier_name).toBeUndefined();
    const unnamed = track.steps.map((step: Record<string, unknown>) => ({ ...step, description: step.description ? 'Delivery courier: 0000' : '' }));
    expect(parseTranspressPage(withTrack({ steps: unnamed }), '14173543').courier_name).toBeUndefined();
    // The first round's courier is not the second's.
    const again = [...track.steps.slice(0, 4), { ...track.steps[3], ts: 1780465826000, description: '' }];
    expect(parseTranspressPage(withTrack({ delivered: false, steps: again }), '14173543')).toMatchObject({ current_stage: 'out_for_delivery', events: { length: 5 } });
    expect(parseTranspressPage(withTrack({ delivered: false, steps: again }), '14173543').courier_name).toBeUndefined();
    const pending = parseTranspressPage(withTrack({ delivered: false, steps: [steps[1]] }), '14173543');
    expect(pending.events![0]!.stage).toBeUndefined();
    expect(pending.status).toBe('unknown');
    expect(statusMap.stage('FFFFA', '')).toBe('delivered');
    expect(statusMap.stage('ZZZZZ', '')).toBeUndefined();
  });

  it('reads a page without steps as not found, and a page for another number as inconclusive', () => {
    expect(() => parseTranspressPage(missing, '90000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTranspressPage(missing, '90000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTranspressPage(found, '1417354')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTranspressPage(withTrack({ number: '' }), '14173543')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses pages it cannot read', () => {
    for (const body of ['<html></html>', found.replace(TRACK, 'const TRACK = {"number":'), withTrack({ steps: {} }), withTrack({ steps: ['x'] }),
      withTrack({ steps: [{ status: 'Handed over', date: '31/02/2026', time: '11:15' }] }), withTrack({ steps: [{ status: 'Handed over', ts: 'x' }] }),
      withTrack({ steps: [{ status: '', ts: 1780297113247 }] })]) {
      expect(() => parseTranspressPage(body, '14173543'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('opens the English tracking page for the number, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: ' 9000 0001 ' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('90000001')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(lookupUrl('90000001'));
    expect(lookupUrl('90000001')).toBe('https://transpress.bg/en/prosledjavane?track-number=90000001');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('14173543')).resolves.toMatchObject({ known: true });
    for (const number of ['1234', 'TRIERAA-25077', 'ABCDEFG']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '14173543' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/bg' } }));
    await expect(adapter(environment(moved)).track({ number: '14173543' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

function parsePageFor(page: string) {
  return parseTranspressPage(page, '1417 3543');
}

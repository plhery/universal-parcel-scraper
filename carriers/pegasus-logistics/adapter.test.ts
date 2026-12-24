import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parsePegasusRefusal, parsePegasusReply } from './parser.js';
import { viewerText } from '../../testing/viewerText.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withReply = (fields: Record<string, unknown>) => JSON.stringify({ ...reply, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Pegasus Logistics Group', () => {
  it('reads the notes newest first at their wall clocks, once each, as text, staged by the shared wording rules and the status', () => {
    const result = parsePegasusReply(found, ' 0010234567 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-12-02T13:22:00', 'Delivered', 'delivered'],
      ['2026-12-02T08:30:00', 'Out for delivery', 'out_for_delivery'],
      ['2026-12-01T06:05:12', 'In transit to DALLAS, TX terminal', 'in_transit'],
      ['2026-11-30T15:40:00', 'Picked up from shipper', 'accepted'],
      ['2026-11-30T09:14:00', 'Shipment created', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-12-02T13:22:00', expected_delivery: null });
    expect(result.events!.every((event) => !event.time && !event.location)).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/Final Mile|42\.5/);
    expect(result).toMatchObject({ weight_kg: 19.278 });
    expect(result).not.toHaveProperty('signed_by');
    const signed = parsePegasusReply(withReply({ podName: 'EXAMPLE SIGNER', weight: 5, weightUnit: 'STONE' }), '10234567');
    expect(signed).toMatchObject({ signed_by: 'EXAMPLE SIGNER' });
    expect(signed).not.toHaveProperty('weight_kg');
    expect(viewerText(signed)).not.toMatch(/SIGNER/);
  });

  it('gives the delivery time as a scan when no note says so, the scheduled date before delivery, and the notes the stage an unread status leaves', () => {
    const notes = reply.trackingNotes.slice(0, 4);
    const delivered = parsePegasusReply(withReply({ trackingNotes: notes, status: 'POD' }), '10234567');
    expect(delivered.events![0]).toMatchObject({ local_time: '2026-12-02T13:22:00', description: 'Delivered', stage: 'delivered' });
    expect(delivered).toMatchObject({ current_stage: 'delivered', last_status_text: 'POD', expected_delivery: null });
    const moving = parsePegasusReply(withReply({ trackingNotes: notes.slice(0, 3), status: 'In Transit', podDateTime: null }), '10234567');
    expect(moving).toMatchObject({ current_stage: 'in_transit', last_status_text: 'In Transit', expected_delivery: '2026-12-02' });
    const unread = parsePegasusReply(withReply({ trackingNotes: notes.slice(0, 2), status: '', podDateTime: null, scheduledDateTime: '12/05/2026' }), '10234567');
    expect(unread).toMatchObject({ current_stage: 'accepted', last_status_text: 'Picked up from shipper', expected_delivery: '2026-12-05' });
    const offset = parsePegasusReply(withReply({ housebill: 10234567, podDateTime: null, status: null,
      trackingNotes: [{ note: 'In transit', eventDate: '2026-12-01T06:05:12Z' }, { note: 'Departed', eventDate: '12/01/2026 4:15 PM' }] }), '10234567');
    expect(offset.events!.map(({ time, local_time }) => time ?? local_time)).toEqual(['2026-12-01T16:15:00', '2026-12-01T06:05:12.000Z']);
  });

  it('reads the tracker\'s error for an unknown number as not found, another error or shipment as inconclusive, and no notes as no history', () => {
    expect(() => parsePegasusRefusal(missing)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parsePegasusRefusal(JSON.stringify({ errorMessage: "The value '1' is not valid for orderNo.", errorCode: 400 })))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePegasusReply(withReply({ housebill: '10234568' }), '10234567')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parsePegasusReply(withReply({ trackingNotes: [], podDateTime: null }), '10234567')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parsePegasusReply(withReply({ trackingNotes: null, podDateTime: '' }), '10234567')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', withReply({ housebill: null }), withReply({ trackingNotes: {} }), withReply({ trackingNotes: ['x'] }),
      withReply({ trackingNotes: [{ note: 'Delivered', eventDate: '2026-02-30T10:00:00' }] }),
      withReply({ trackingNotes: [{ note: 'Delivered', eventDate: '2026-12-02' }] }),
      withReply({ trackingNotes: [{ note: 'Delivered', eventDate: 'yesterday' }] }), withReply({ podDateTime: 'soon' })]) {
      expect(() => parsePegasusReply(body, '10234567'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parsePegasusRefusal('<html></html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('asks the number in the route as the guest page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 400 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: ' 7392 0465 ' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('73920465')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}/73920465`);
    expect(init?.method ?? 'GET').toBe('GET');
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('10234567')).resolves.toMatchObject({ known: true });
    for (const number of ['0', 'PLG1234567', '2147483648', '12345678901', '1234-5678']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ errorMessage: 'Error', errorCode: 400 }), { status: 400 }));
    await expect(adapter(environment(refused)).track({ number: '10234567' })).rejects.toMatchObject({ kind: 'indeterminate' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '10234567' })).rejects.toMatchObject({ kind: 'rate_limited' });
    for (const status of [302, 401, 403, 404]) {
      const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status }));
      await expect(adapter(environment(moved)).track({ number: '10234567' }), String(status)).rejects.toMatchObject({ kind: 'transport' });
    }
  });
});

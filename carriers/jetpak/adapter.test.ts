import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseJetpakReply } from './parser.js';
import { viewerText } from '../../testing/viewerText.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const booking = JSON.parse(found);
const withBooking = (fields: Record<string, unknown>) => JSON.stringify({ ...booking, ...fields });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Jetpak', () => {
  it('takes the firm’s names', () => {
    for (const name of ['Jetpak', 'Jetpak Group']) expect(carrierIdFromName(name), name).toBe('jetpak');
  });

  it('reads the reported events newest first on their wall clocks, and the latest planned delivery', () => {
    const result = parseJetpakReply(found, ' jet000000017 ');
    expect(result.events!.map(({ local_time, location, description, stage }) => [local_time, location, description, stage])).toEqual([
      ['2025-11-20T13:02:00', 'Example Town Airport', 'Arrived at terminal', 'in_transit'],
      ['2025-11-20T11:40:00', 'Example City Airport', 'Departed terminal', 'in_transit'],
      ['2025-11-20T09:05:00', 'Example City', 'Picked up', 'accepted'],
      ['2025-11-20T08:12:00', 'Example City', 'Booking registered', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', last_status_text: 'Arrived at terminal', last_update: null,
      last_update_local: '2025-11-20T13:02:00', expected_delivery: '2025-11-20 16:00' });
    expect(result).toMatchObject({ receiver_name: 'Example Recipient', receiver_address: 'Exempelvägen 2\n00000 Example Town', destination_country: 'SE',
      sender_name: 'Example Sender AB', weight_kg: 2.5 });
    expect(viewerText(result)).not.toMatch(/Example Recipient|Exempelvägen/);
    // The sender's address, the door codes, the reference and the photos are never read.
    expect(JSON.stringify(result)).not.toMatch(/Exempelgatan|"0000"|1111|photo|Example order/);
    expect(parseJetpakReply(withBooking({ deliveryAddress: null }), 'JET000000017')).not.toHaveProperty('receiver_address');
  });

  it('reads the proof of delivery and the delivered status, an English name before the original, and an offset as an instant', () => {
    const events = booking.transportEvents.slice(0, 4).concat({ name: 'Levererad', eventNameTranslation: 'Delivered', transferPointName: 'Example Town',
      localReportedDateTime: '2025-11-20T15:31:00+01:00', isReported: true, isPod: true, isAllExceptedReported: true });
    const delivered = parseJetpakReply(withBooking({ status: 4, transportEvents: events }), 'JET000000017');
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', expected_delivery: null,
      last_status_text: 'Delivered', last_update: '2025-11-20T14:31:00.000Z' });
    expect(delivered.events![0]).toMatchObject({ time: '2025-11-20T14:31:00.000Z', stage: 'delivered', stage_source: 'carrier_map' });
  });

  it('reads an empty body as not found, another booking as inconclusive and a plan without reported events as no history', () => {
    expect(() => parseJetpakReply(missing, 'JET000000025')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseJetpakReply('null', 'JET000000025')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseJetpakReply(found, 'JET000000025')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const unreported = booking.transportEvents.map((event: Record<string, unknown>) => ({ ...event, isReported: false }));
    expect(() => parseJetpakReply(withBooking({ transportEvents: unreported }), 'JET000000017')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses a browser check and replies it cannot read', () => {
    expect(() => parseJetpakReply('<html><title>Just a moment...</title></html>', 'JET000000017')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '{}', '[]', withBooking({ transportEvents: {} }), withBooking({ transportEvents: ['x'] }),
      withBooking({ transportEvents: [{ name: 'Picked up', localReportedDateTime: '20/11/2025', isReported: true }] })]) {
      expect(() => parseJetpakReply(body, 'JET000000017'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the reference alone in English as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'jet000000025' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('JET000000025')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${LOOKUP}?awbNumber=JET000000025&languageCode=en`);
    await expect(tracker.track({ number: 'JET000000017, JET000000025' })).rejects.toMatchObject({ kind: 'invalid_input' });
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'JET000000017' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: 'JET000000017' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

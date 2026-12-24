import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseDmExpressReply } from './parser.js';
import { viewerText } from '../../testing/viewerText.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found);
const withReply = (fields: Record<string, unknown>, shipment: Record<string, unknown> = {}) =>
  JSON.stringify({ ...reply, package: { ...reply.package, ...shipment }, ...fields });
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('DM Express', () => {
  it('reads the timeline newest first at its wall clocks, once each, and the stage from the shipment status', () => {
    const result = parseDmExpressReply(found, ' edxx 10xx01 ');
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage])).toEqual([
      ['2026-03-03T11:52:47', 'Dostavljen', 'delivered'],
      ['2026-03-03T08:30:00', 'U transportu', 'in_transit'],
      ['2026-03-02T18:05:00', 'U magacinu', 'in_transit'],
      ['2026-03-02T14:40:12', 'Preuzeto', 'accepted'],
      ['2026-03-02T09:15:00', 'Kod pošiljaoca', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Dostavljen', last_update: null, last_update_local: '2026-03-03T11:52:47', expected_delivery: null });
    expect(result.events!.every((event) => !event.time && !event.location)).toBe(true);
    expect(result).toMatchObject({ receiver_address: 'Bar' });
    for (const field of ['canonical_tracking_number', 'sender_name', 'receiver_name', 'unread_estimates']) expect(result).not.toHaveProperty(field);
  });

  it('reads the parties without a phone, and names the delivery date of a parcel on its way', () => {
    const parties = { sender_name: 'Example Shop', sender_phone: '067000001', receiver_name: 'Example Recipient', receiver_phone: '067000002', receiver_address: 'Example Street 1' };
    const result = parseDmExpressReply(withReply({}, { ...parties, status: 'U transportu' }), 'EDXX10XX01');
    expect(result).toMatchObject({ sender_name: 'Example Shop', receiver_name: 'Example Recipient', receiver_address: 'Example Street 1\nBar',
      expected_delivery: null, unread_estimates: ['package.delivery_date'] });
    expect(JSON.stringify(result)).not.toMatch(/06700000|Podgorica/);
    expect(viewerText(result)).not.toMatch(/Example (?:Recipient|Street)/);
  });

  it('reads the status names of the tracking page, an instant with an offset, and a shipment found by its external number', () => {
    const latest = (status: string) => parseDmExpressReply(withReply({}, { status }), 'EDXX10XX01');
    expect(latest('Odbijeno primanje')).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(latest('Odloženo dostavljanje')).toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    expect(latest('U magacinu - vratiti pošiljaocu')).toMatchObject({ current_stage: 'exception' });
    // A status the page does not name leaves the stage to the timeline.
    expect(latest('Nepoznat status')).toMatchObject({ current_stage: 'delivered', current_stage_source: 'carrier_map', last_status_text: 'Nepoznat status' });
    const instant = parseDmExpressReply(withReply({ timeline: [{ status: 'Preuzeto', date: '2026-03-02T13:40:12.000000Z' }] }, { status: 'Preuzeto' }), 'EDXX10XX01');
    expect(instant).toMatchObject({ status: 'in_transit', current_stage: 'accepted', last_update: '2026-03-02T13:40:12.000Z' });
    expect(parseDmExpressReply(found, 'AB-1234567')).toMatchObject({ canonical_tracking_number: 'EDXX10XX01' });
  });

  it('reads the 404 message as not found, a shipment without dated steps as its status alone, and a refusal as inconclusive', () => {
    expect(() => parseDmExpressReply(missing, 'EDZZ00ZZ00', 404)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseDmExpressReply(JSON.stringify({ message: 'Not Found' }), 'EDZZ00ZZ00', 404)).toThrow(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseDmExpressReply(JSON.stringify({ message: 'Molimo unesite broj za praćenje' }), 'EDZZ00ZZ00', 400))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseDmExpressReply(withReply({ timeline: [] }, { status: 'U magacinu' }), 'EDXX10XX01')).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', last_status_text: 'U magacinu', last_update: null, summary_only: true, events: [] });
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '[]', JSON.stringify({ package: null }), withReply({}, { tracking_id: null }), withReply({ timeline: {} }),
      withReply({ timeline: ['x'] }), withReply({ timeline: [{ status: 'Preuzeto', date: '02.03.2026. 14:40' }] }),
      withReply({ timeline: [{ status: 'Preuzeto', date: '2026-02-30 14:40:00' }] })]) {
      expect(() => parseDmExpressReply(body, 'EDXX10XX01'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('asks for the number alone as the tracking page does, and reads a throttle and another HTTP answer apart', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(missing, 404));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'edzz 00zz00' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('EDZZ00ZZ00')).resolves.toEqual({ known: false });
    expect(String(fetcher.mock.calls[0]![0])).toBe(`${LOOKUP}?code=EDZZ00ZZ00`);
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => json(found));
    await expect(adapter(environment(answered)).recognize!('EDXX10XX01')).resolves.toMatchObject({ known: true });
    for (const number of ['EDXX10XX01,EDXX10XX02', 'ABCDEFGH', 'E1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: 'EDXX10XX01' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const gone = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Not Found</html>', { status: 404, headers: { 'Content-Type': 'text/html' } }));
    await expect(adapter(environment(gone)).track({ number: 'EDXX10XX01' })).rejects.toMatchObject({ kind: 'transport' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/login' } }));
    await expect(adapter(environment(moved)).track({ number: 'EDXX10XX01' })).rejects.toMatchObject({ kind: 'transport' });
    const checked = vi.fn<typeof fetch>().mockResolvedValue(new Response('<title>Just a moment...</title>', { status: 403 }));
    await expect(adapter(environment(checked)).track({ number: 'EDXX10XX01' })).rejects.toMatchObject({ kind: 'challenge' });
  });
});

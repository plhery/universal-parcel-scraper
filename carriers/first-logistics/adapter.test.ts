import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { FIRST_LOGISTICS_PAGE, firstLogisticsLookup, FirstLogisticsTracker, normalizeFirstLogisticsNumber, parseFirstLogisticsReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'FL2603010001';
const rows = (...history: unknown[]) => JSON.stringify({ consignee: { last_status: { track_history: history } } });

describe('First Logistics replies', () => {
  it('reads the rows newest first, once each, staged by the page\'s wordings, with the people the page names', () => {
    const result = parseFirstLogisticsReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description, location, provider_code, stage }) => [local_time, description, location, provider_code, stage])).toEqual([
      ['2026-03-04T15:20:00', 'BERHASIL TERKIRIM', 'BANDUNG', 'BERHASIL TERKIRIM', 'delivered'],
      ['2026-03-04T08:10:00', 'DIBAWA KURIR', 'BANDUNG', 'DIBAWA KURIR', 'out_for_delivery'],
      // A failed delivery is not the delivered wording it contains, and the shared rules leave it unstaged.
      ['2026-03-03T16:00:00', 'GAGAL TERKIRIM - PENERIMA TIDAK DI TEMPAT', 'BANDUNG', undefined, undefined],
      ['2026-03-03T06:45:00', 'TIBA DI BANDUNG', 'BANDUNG', 'TIBA', 'in_transit'],
      ['2026-03-02T21:30:00', 'BERANGKAT DARI JAKARTA', 'JAKARTA', 'BERANGKAT', 'in_transit'],
      ['2026-03-01T14:00:00', 'PICKUP', 'JAKARTA', 'PICKUP', 'accepted'],
      ['2026-03-01T09:05:00', 'DATA KIRIMAN TELAH DITERIMA', 'JAKARTA', 'DATA KIRIMAN TELAH DITERIMA', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'BERHASIL TERKIRIM', last_update: null,
      last_update_local: '2026-03-04T15:20:00', expected_delivery: null, service_name: 'REGULAR',
      sender_name: 'EXAMPLE STORE', receiver_name: 'EXAMPLE RECIPIENT', receiver_address: 'EXAMPLE STREET 1\nEXAMPLE DISTRICT, BANDUNG', signed_by: 'EXAMPLE RECIPIENT' });
    expect(JSON.stringify(result)).not.toMatch(/EXAMPLE SENDER|pod\.jpg|ORDER-0001/);
    expect(viewerText(result)).not.toMatch(/EXAMPLE (?:RECIPIENT|STREET|DISTRICT)/);
    // On its way it has the estimate, and nobody has received it.
    const reply = JSON.parse(found) as { consignee: { last_status: { track_history: unknown[] } } };
    reply.consignee.last_status.track_history.splice(0, 1);
    const moving = parseFirstLogisticsReply(JSON.stringify(reply), NUMBER);
    expect(moving).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-03-05' });
    expect(moving).not.toHaveProperty('signed_by');
    // A date can come day first.
    expect(parseFirstLogisticsReply(rows({ status: 'TIBA', date_time: '03/02/2026 06:45', city: '' }), NUMBER).events)
      .toEqual([{ local_time: '2026-02-03T06:45:00', description: 'TIBA', provider_code: 'TIBA', stage: 'in_transit', stage_source: 'carrier_map' }]);
  });

  it('reads the not-found answer, a shipment without rows and other replies', () => {
    expect(() => parseFirstLogisticsReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseFirstLogisticsReply(JSON.stringify({ Error: 'Server sibuk' }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseFirstLogisticsReply(rows(), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '[]', '{}', rows({ status: 'TIBA', date_time: '2026-02-30 06:45:00' }), rows({ status: 'TIBA', date_time: '3 Mar 2026' })]) {
      expect(() => parseFirstLogisticsReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 30 letters, digits and dashes with a digit', () => {
    expect(normalizeFirstLogisticsNumber(' fl 2603010001 ')).toBe(NUMBER);
    for (const other of ['FL12', 'FIRSTLOG', `${NUMBER}/..`, '1'.repeat(31)]) {
      expect(() => normalizeFirstLogisticsNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });
});

describe('First Logistics tracker', () => {
  const tracker = (fetcher: typeof fetch) => new FirstLogisticsTracker({ fetcher, recorder: NOOP_RECORDER });
  const site = (response: () => Response) => vi.fn<typeof fetch>(async (url, init) => {
    expect([String(url), new Headers(init?.headers).get('referer')]).toEqual([firstLogisticsLookup(NUMBER), FIRST_LOGISTICS_PAGE]);
    return response();
  });

  it('asks the trace endpoint the page asks', async () => {
    await expect(tracker(site(() => new Response(found))).fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(site(() => new Response(missing))).fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    for (const [response, kind] of [[new Response('', { status: 404 }), 'transport'], [new Response('', { status: 429 }), 'rate_limited'],
      [new Response('', { status: 403 }), 'challenge']] as const) {
      await expect(tracker(site(() => response)).fetch(NUMBER)).rejects.toMatchObject({ kind });
    }
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, KWICK_BOX_LOOKUP, KWICK_BOX_SITE, kwickBoxPage, kwickBoxRefusal, KwickBoxTracker, normalizeKwickBoxNumber,
  parseKwickBoxReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = '100000000002';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (trackingEntries: unknown, fields: Record<string, unknown> = { number: NUMBER }) => JSON.stringify({ ...fields, trackingEntries });

describe('KwickBox replies', () => {
  it('reads the shipment’s rows newest first, titled and staged as the page names their codes', () => {
    const result = parseKwickBoxReply(found, ` ${NUMBER} `);
    expect(result.events!.map(({ local_time, description, provider_code, stage }) => [local_time, description, provider_code, stage])).toEqual([
      ['2026-03-03T13:15:00', 'Delivered', 'ItemDeliveredToCustomer', 'delivered'],
      ['2026-03-03T08:40:00', 'Out for delivery', 'ItemAssignedToCourier', 'out_for_delivery'],
      ['2026-03-02T16:05:00', 'Kwickbox warehouse', 'ItemStoredInWarehouse', 'in_transit'],
      ['2026-03-02T09:30:00', 'Pending Delivery', 'AcceptOffer', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-03-03T13:15:00', expected_delivery: null });
    expect(result).toMatchObject({ sender_name: 'Example Store', receiver_address: 'Example Street, Riyadh' });
    expect(result).not.toHaveProperty('weight_kg');
    expect(JSON.stringify(result)).not.toMatch(/Clothes|ORDER-1001|20x15x10/);
    expect(viewerText(result)).not.toContain('Example Street');
  });

  it('reads a clock with an offset as an instant, and shows a code the page does not name as it is', () => {
    const result = parseKwickBoxReply(answer([{ date: '2026-03-04T10:20:30.1234567+03:00', status: 'ReturnedToCompanyStore' },
      { date: '2026-03-04 07:00', status: 'PickedUp' }, { date: '', status: 'Delivered' }, { date: '2026-03-04 08:00', status: '' }]), NUMBER);
    expect(result.events!.map(({ time, local_time, description, stage }) => [time ?? local_time, description, stage ?? null])).toEqual([
      ['2026-03-04T10:20:30+03:00', 'Failed Delivery', 'returned'],
      ['2026-03-04T07:00:00', 'PickedUp', null],
    ]);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'returned', last_update: '2026-03-04T10:20:30+03:00' });
    expect(result).not.toHaveProperty('last_update_local');
  });

  it('reads the service’s not-found key as not found, other refusals and other numbers as inconclusive', () => {
    expect(kwickBoxRefusal(missing)).toMatchObject({ kind: 'not_found' });
    for (const body of ['{"number":["\'Number\' must not be empty."]}', '<html></html>', '']) expect(kwickBoxRefusal(body), body).toMatchObject({ kind: 'indeterminate' });
    for (const fields of [{ number: '100000000003' }, { number: '100000000003', uniqueReference: 'ORDER-1' }]) {
      expect(() => parseKwickBoxReply(answer([], fields), NUMBER), JSON.stringify(fields)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    // A shipment found by its reference names the number asked there.
    expect(parseKwickBoxReply(answer([{ date: '2026-03-04 07:00', status: 'AcceptOffer' }], { number: '100000000003', uniqueReference: NUMBER }), NUMBER))
      .toMatchObject({ current_stage: 'registered' });
  });

  it('reads a shipment without rows as without history, and other replies as schema errors', () => {
    expect(() => parseKwickBoxReply(answer([]), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', '[]', answer({}), answer(['x']), answer([{ date: '04/03/2026 10:20', status: 'AcceptOffer' }]),
      answer([{ date: '2026-02-30T10:20:00', status: 'AcceptOffer' }])]) {
      expect(() => parseKwickBoxReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 6 to 30 digits', () => {
    expect(normalizeKwickBoxNumber(' 1000 0000 0002 ')).toBe(NUMBER);
    for (const other of ['12345', 'KB100000000002', `${NUMBER},${NUMBER}`, '1'.repeat(31)]) {
      expect(() => normalizeKwickBoxNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['KwickBox', 'Kwick Box']) expect(carrierIdFromName(name), name).toBe('kwick-box');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('kwick-box');
  });
});

describe('KwickBox tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, init?.body, headers.get('origin'), headers.get('referer')])
        .toEqual([KWICK_BOX_LOOKUP, 'POST', JSON.stringify({ number: NUMBER }), KWICK_BOX_SITE, kwickBoxPage(NUMBER)]);
      return reply();
    });
    return { fetcher, tracker: new KwickBoxTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the page does and reads its answers', async () => {
    expect(kwickBoxPage(NUMBER)).toBe(`https://www.kwick-box.com/${NUMBER}/`);
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing, 400)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing, 400));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and failed answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(json('{"errors":["x"]}', 400)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
  });
});

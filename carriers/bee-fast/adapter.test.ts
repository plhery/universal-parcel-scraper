import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, BEE_FAST_LOOKUP, BEE_FAST_SITE, BeeFastTracker, beeFastStage, normalizeBeeFastNumber, parseBeeFastReply } from './adapter.js';
import statuses from './statuses.json' with { type: 'json' };
import { viewerText } from '../../testing/viewerText.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'BF100001';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (data: unknown, code: unknown = '1', msg = 'success') => JSON.stringify({ code, msg, data, time: 1773000000, user: '' });
const consignment = (fields: Record<string, unknown>) => ({ order_no: NUMBER, from_area: 'Sydney', to_area: 'Melbourne', ...fields });

describe('BeeFast replies', () => {
  it('reads the rows newest first on their wall clocks, by the names and areas the page gives their codes', () => {
    const result = parseBeeFastReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description, location, provider_code, stage }) =>
      [local_time, description, location ?? null, provider_code, stage])).toEqual([
      ['2026-03-04T14:20:00', 'Delivered', 'Melbourne', '3', 'delivered'],
      ['2026-03-04T07:55:00', 'Goods arrived', 'Melbourne', '23', 'in_transit'],
      ['2026-03-03T19:10:00', 'In transit', null, '22', 'in_transit'],
      ['2026-03-03T18:40:00', 'Loading goods', 'Sydney', '21', 'in_transit'],
      ['2026-03-02T15:05:00', 'Warehouse check-in', 'Sydney', '1', 'accepted'],
      ['2026-03-02T09:30:00', 'Shipment created', null, '0', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered', last_update: null, last_update_local: '2026-03-04T14:20:00',
      receiver_address: 'Melbourne', signed_by: 'A. Example' });
    expect(viewerText(result)).not.toMatch(/Melbourne|A\. Example/);
    expect(JSON.stringify(result)).not.toMatch(/Example Street|Sample|example\.com|2000|3000/);
  });

  it('calls a code 23 row with a problem type a delivery exception, and keeps stated offsets', () => {
    const trajectory = [{ status: 22, time: '2026-03-03T19:10:00+11:00' }, { status: '23', time: '2026-03-04T07:55:00+11:00', problem_type: 'Damaged carton' }];
    expect(parseBeeFastReply(answer(consignment({ status: 23, trajectory })), NUMBER)).toMatchObject({
      status: 'exception', current_stage: 'exception', last_status_text: 'Delivery exception: Damaged carton', last_update: '2026-03-04T07:55:00+11:00',
      events: [{ time: '2026-03-04T07:55:00+11:00', provider_code: '23', stage: 'exception' }, { time: '2026-03-03T19:10:00+11:00', stage: 'in_transit' }],
    });
    expect(parseBeeFastReply(answer(consignment({ status: 9, trajectory: [{ status: 9, time: '2026-03-04 07:55' }] })), NUMBER))
      .toMatchObject({ status: 'unknown', last_status_text: 'Shipment update', events: [{ provider_code: '9' }] });
    // A name on a row counts only once the consignment is delivered.
    const signed = [{ status: 3, time: '2026-03-04 07:55', sign_user_name: 'A. Example' }];
    expect(parseBeeFastReply(answer(consignment({ status: 22, trajectory: signed })), NUMBER)).not.toHaveProperty('signed_by');
    // Nor does a mark in a name's place.
    const unsigned = [{ ...signed[0], sign_user_name: '-' }];
    expect(parseBeeFastReply(answer(consignment({ status: 3, trajectory: unsigned })), NUMBER)).not.toHaveProperty('signed_by');
  });

  it('reads the service’s miss as not found, and failures, empty answers and other references as inconclusive', () => {
    expect(() => parseBeeFastReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseBeeFastReply(answer([], '0', '无效订单号~'), NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [answer([], '-900', 'order_no不能为空'), answer([], '0', 'Too many requests'), answer([]),
      answer([consignment({ order_no: 'BF100002', status: '1', trajectory: [] })])]) {
      expect(() => parseBeeFastReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads a consignment without rows by its code, one without either as without history, and other replies as schema errors', () => {
    expect(parseBeeFastReply(answer(consignment({ status: '0', trajectory: [] })), NUMBER)).toMatchObject({ status: 'pending',
      current_stage: 'registered', last_status_text: 'Shipment created', provider_code: '0', summary_only: true, events: [] });
    expect(() => parseBeeFastReply(answer({ status: '', trajectory: [] }), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', answer(['x']), answer(consignment({ trajectory: {} })), answer(consignment({ trajectory: ['x'] })),
      answer(consignment({ trajectory: [{ status: 3, time: 'today' }] })), answer(consignment({ trajectory: [{ status: 3, time: '2026-02-30 10:00' }] }))]) {
      expect(() => parseBeeFastReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeBeeFastNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['BF12', 'BEEFAST', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeBeeFastNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('stages every code the page names', () => {
    for (const entry of statuses.entries) expect(beeFastStage(entry.code, entry.wording), `${entry.code} ${entry.wording}`).toBe(entry.stage);
    expect(beeFastStage('9', 'Shipment update')).toBeUndefined();
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['BeeFast', 'BEE FAST']) expect(carrierIdFromName(name), name).toBe('bee-fast');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('bee-fast');
  });
});

describe('BeeFast tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, init?.body, headers.get('lang'), headers.get('content-type'), headers.get('referer')])
        .toEqual([BEE_FAST_LOOKUP, 'POST', JSON.stringify({ order_no: NUMBER }), 'en', 'application/json', `${BEE_FAST_SITE}/`]);
      return reply();
    });
    return { fetcher, tracker: new BeeFastTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the service the page asks and reads its answers', async () => {
    expect(BEE_FAST_LOOKUP).toBe('https://app.teexpress.com.au/api/v1/612d907c1c2a5');
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});

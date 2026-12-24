import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeSwftboxNumber, parseSwftboxReply, SWFTBOX_LOOKUP, SWFTBOX_QUERY, SWFTBOX_SITE, swftboxPage, swftboxRequest,
  SwftboxTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'SB10000001';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (statusHistory: unknown, fields: Record<string, unknown> = {}) =>
  JSON.stringify({ data: { OrderBySwftboxTracking: { swftboxTracking: NUMBER, status: 'delivering', ...fields, statusHistory } } });

describe('swftbox replies', () => {
  it('reads the rows the page draws newest first, titled and staged as the page names their statuses', () => {
    const result = parseSwftboxReply(found, ` ${NUMBER.toLowerCase()} `);
    expect(result.events!.map(({ time, description, provider_code, stage }) => [time, description, provider_code, stage])).toEqual([
      ['2026-03-03T08:20:00Z', 'Delivered', 'DELIVERED', 'delivered'],
      ['2026-03-03T05:15:00Z', 'Out for Delivery', 'DELIVERING', 'out_for_delivery'],
      ['2026-03-02T09:10:00Z', 'Picked Up', 'PICKED_UP', 'accepted'],
      ['2026-03-02T05:30:00Z', 'Order Created', 'CREATE', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Order Delivered', last_update: '2026-03-03T08:20:00Z', expected_delivery: null });
    expect(result).not.toHaveProperty('last_update_local');
    expect(JSON.stringify(result)).not.toMatch(/ORDER-1001|00000000-/);
  });

  it('reads the window of an order on its way, and keeps a clock without an offset as written', () => {
    const timing = { expectedDropDateEnd: '2026-03-05T18:00:00.000Z', displayedEtaStart: '2026-03-05T05:00:00.000Z', displayedEtaEnd: '2026-03-05T18:00:00.000Z' };
    const result = parseSwftboxReply(answer([{ date: '2026-03-04T08:00:00.000Z', status: 'ATTEMPTED', action: 'FAILED' },
      { date: '2026-03-04 13:05', status: 'PROCESSING', action: 'UPDATE' }], { status: 'attempted', timing }), NUMBER);
    expect(result.events!.map(({ time, local_time, description, stage }) => [time ?? local_time, description, stage ?? null])).toEqual([
      ['2026-03-04T13:05:00', 'Processing', null],
      ['2026-03-04T08:00:00Z', 'Attempted', 'failed_attempt'],
    ]);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: 'Processing', last_update: null,
      last_update_local: '2026-03-04T13:05:00', expected_delivery_from: '2026-03-05T05:00:00Z', expected_delivery: '2026-03-05T18:00:00Z' });
    // A window without its start keeps the end.
    expect(parseSwftboxReply(answer([{ date: '2026-03-04T08:00:00Z', status: 'DELIVERING' }], { timing: { ...timing, displayedEtaStart: null } }), NUMBER))
      .not.toHaveProperty('expected_delivery_from');
    // A return pickup, an order sent abroad or one without a drop window shows no estimate.
    for (const fields of [{ isReverse: true, timing }, { isInternational: true, timing }, { timing: { displayedEtaEnd: timing.displayedEtaEnd } }]) {
      expect(parseSwftboxReply(answer([{ date: '2026-03-04T08:00:00Z', status: 'DELIVERING' }], fields), NUMBER).expected_delivery,
        JSON.stringify(fields)).toBeNull();
    }
  });

  it('closes an order returned to the shop or cancelled as the page does, and stages return pickups as a trip to the shop', () => {
    const rows = [{ date: '2026-03-04T08:00:00Z', status: 'ATTEMPTED', action: 'FAILED' }];
    const timing = { expectedDropDateEnd: '2026-03-05T18:00:00Z', displayedEtaEnd: '2026-03-05T18:00:00Z' };
    for (const [status, stage] of [['rtoComplete', 'returned'], ['RTO_INITIATED', 'exception'], ['rto', 'exception']] as const) {
      expect(parseSwftboxReply(answer(rows, { status, timing }), NUMBER), status).toMatchObject({ status: 'exception', current_stage: stage,
        last_status_text: stage === 'returned' ? 'Order returned to merchant' : 'Returning to Merchant', expected_delivery: null,
        ...(stage === 'returned' ? {} : { return_state: 'under_way' }) });
    }
    expect(parseSwftboxReply(answer(rows, { status: 'cancelled' }), NUMBER)).toMatchObject({ current_stage: 'exception', last_status_text: 'Order Cancelled' });
    const result = parseSwftboxReply(answer([{ date: '2026-03-04T08:00:00Z', status: 'RTN_REQUESTED' },
      { date: '2026-03-05T08:00:00Z', status: 'RTN_PICKED_UP' }, { date: '2026-03-06T08:00:00Z', status: 'RTN_COMPLETED' }], { status: 'rtnCompleted' }), NUMBER);
    expect(result.events!.map(({ description, stage }) => [description, stage])).toEqual([
      ['Returned to merchant', 'returned'], ['Picked Up', 'accepted'], ['Return Requested', 'registered']]);
    expect(result).toMatchObject({ current_stage: 'returned', last_status_text: 'Returned to merchant' });
  });

  it('reads the service’s not-found error as not found, other errors and other ids as inconclusive', () => {
    expect(() => parseSwftboxReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [JSON.stringify({ errors: [{ message: 'Internal server error', extensions: { code: 'INTERNAL_SERVER_ERROR' } }], data: null }),
      JSON.stringify({ errors: [{ message: 'Too many requests', extensions: { code: 'TOO_MANY_REQUESTS' } }, JSON.parse(missing).errors[0]], data: null }),
      answer([], { swftboxTracking: 'SB10000002' })]) {
      expect(() => parseSwftboxReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads an order without rows the page draws as without history, and other replies as schema errors', () => {
    for (const rows of [[], [{ date: '2026-03-04T08:00:00Z', status: 'ASSIGNED' }]]) {
      expect(() => parseSwftboxReply(answer(rows), NUMBER), JSON.stringify(rows)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    for (const body of ['<html></html>', '{}', '[]', JSON.stringify({ data: { OrderBySwftboxTracking: null } }), answer({}), answer(['x']),
      answer([{ date: '04/03/2026 10:20', status: 'DELIVERED' }]), answer([{ date: '2026-02-30T10:20:00Z', status: 'DELIVERED' }])]) {
      expect(() => parseSwftboxReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes ids of 8 or 10 letters and digits', () => {
    expect(normalizeSwftboxNumber(' sb10 000001 ')).toBe(NUMBER);
    expect(normalizeSwftboxNumber('sb100001')).toBe('SB100001');
    for (const other of ['SB1000001', 'SB100000012', 'AbCdEfGh1234', 'SB10-00001', `${NUMBER},${NUMBER}`]) {
      expect(() => normalizeSwftboxNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['swftbox', 'swftbox Delivery Services LLC']) expect(carrierIdFromName(name), name).toBe('swftbox');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('swftbox');
  });
});

describe('swftbox tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, headers.get('x-portal'), headers.get('origin'), headers.get('referer')])
        .toEqual([SWFTBOX_LOOKUP, 'POST', 'TR', SWFTBOX_SITE, swftboxPage(NUMBER)]);
      expect(JSON.parse(String(init?.body))).toEqual({ operationName: 'OrderBySwftboxTracking', variables: { swftboxTracking: NUMBER }, query: SWFTBOX_QUERY });
      return reply();
    });
    return { fetcher, tracker: new SwftboxTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the page’s query with the id and reads its answers', async () => {
    expect(swftboxPage(NUMBER)).toBe(`https://t2.swftbox.com/${NUMBER}`);
    expect(JSON.parse(swftboxRequest(NUMBER)).query).toMatch(/OrderBySwftboxTracking\(swftboxTracking: \$swftboxTracking\)[\s\S]*date: occurredAt/);
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited, refused and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('{"errors":[{"message":"x","extensions":{"code":"GRAPHQL_VALIDATION_FAILED"}}]}', 400)).tracker.fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});

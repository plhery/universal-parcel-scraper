import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, MAKESEND_LOOKUP, MAKESEND_PAGE, MAKESEND_SIGNER, MakesendTracker, normalizeMakesendNumber, parseMakesendReply,
  parseMakesendSignature } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'MS1000000001';
// Invented values in the signing route's layout.
const SIGNED = JSON.stringify({ resCode: 200, clientToken: '$2y$10$synthetictokensynthetictokensynthetictokensynth', timeStamp: '20260311100000000',
  signature: 'a'.repeat(64) });
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (...step: unknown[]) => JSON.stringify({ resCode: 200, trackingID: NUMBER, step });

describe('MAKESEND replies', () => {
  it('reads the steps newest first on their wall clocks, delivered by the page’s status', () => {
    const result = parseMakesendReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage ?? null])).toEqual([
      ['2026-03-11T16:42:10', 'Delivered - ส่งสำเร็จ', 'delivered'],
      ['2026-03-11T13:05:00', 'Delivering', 'out_for_delivery'],
      ['2026-03-11T11:30:00', 'Arrived at Hub', 'in_transit'],
      ['2026-03-11T10:15:00', 'Picked Up - Rider picked up the parcel', 'accepted'],
    ]);
    expect(result.events![0]).toMatchObject({ provider_code: 'Delivered', stage_source: 'carrier_map' });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Delivered - ส่งสำเร็จ', last_update: null, last_update_local: '2026-03-11T16:42:10', expected_delivery: null });
    expect(result).toMatchObject({ receiver_name: 'Test Receiver', receiver_address: 'Test address, Bangkok 10000' });
    for (const value of ['Test Receiver', 'Test address']) expect(viewerText(result)).not.toContain(value);
    // The recipient's phone stays behind.
    expect(JSON.stringify(result)).not.toContain('0000000000');
  });

  it('gives a parcel out for delivery the deadline the page works out for it', () => {
    const due = (from: unknown, to: unknown, round: unknown, datetime = '2026-03-11 13:05:00') => parseMakesendReply(JSON.stringify({ resCode: 200,
      trackingID: NUMBER, pickupProvinceID: from, dropProvinceID: to, pickupRound: round, step: [{ status: 'Delivering', datetime, description: '' }] }), NUMBER);
    expect(due(1, 6, 4)).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-03-11T18:00:00+07:00' });
    for (const [from, to, round] of [[1, 1, 2], [2, 9, 3], [1, 40, 1], [7, 7, 1], [7, 3, 5], [40, 1, 1]]) {
      expect(due(from, to, round).expected_delivery, `${from} ${to} ${round}`).toBe('2026-03-11T20:00:00+07:00');
    }
    // Where the page has no hour for the route or the round, or the hour has passed.
    for (const [from, to, round] of [[1, 1, 10], [7, 40, 1], [undefined, 1, 1], ['1', '1', '1']]) {
      expect(due(from, to, round).expected_delivery, `${from} ${to} ${round}`).toBeNull();
    }
    expect(due(1, 1, 1, '2026-03-11 18:30:00').expected_delivery).toBeNull();
    expect(due(1, 1, 1, '2026-03-11T18:30:00Z').expected_delivery).toBe('2026-03-12T18:00:00+07:00');
    for (const field of ['receiver_name', 'receiver_address']) expect(due(1, 1, 1)).not.toHaveProperty(field);
  });

  it('reads the page’s other delivery statuses, day-first clocks and instants', () => {
    for (const status of ['Delivered (Delay)', 'Re-Delivered']) {
      expect(parseMakesendReply(answer({ status, datetime: '11/03/2026 16:42', description: '' }), NUMBER), status)
        .toMatchObject({ current_stage: 'delivered', last_update_local: '2026-03-11T16:42:00' });
    }
    expect(parseMakesendReply(answer({ status: 'Delivering', datetime: '2026-03-11T13:05:00+07:00', description: 'x' }), NUMBER))
      .toMatchObject({ status: 'out_for_delivery', last_update: '2026-03-11T06:05:00.000Z', events: [{ time: '2026-03-11T06:05:00.000Z' }] });
  });

  it('reads the explicit not-found answer as not found, failures and other numbers as inconclusive', () => {
    expect(() => parseMakesendReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [JSON.stringify({ resCode: 500, message: 'error' }), JSON.stringify({ resCode: 404, message: 'Route not found' }),
      JSON.stringify({ resCode: 200, trackingID: 'MS1000000002', step: [] })]) {
      expect(() => parseMakesendReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads a parcel without steps as without history, and other replies as schema errors', () => {
    expect(() => parseMakesendReply(answer(), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ resCode: 200, step: {} }), answer('x'),
      answer({ status: 'Delivered', datetime: 'soon' }), answer({ status: 'Delivered', datetime: '11/03/2569 16:42' })]) {
      expect(() => parseMakesendReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads the signing route’s values and its refusals', () => {
    expect(parseMakesendSignature(SIGNED)).toEqual({ clientToken: '$2y$10$synthetictokensynthetictokensynthetictokensynth',
      timeStamp: '20260311100000000', signature: 'a'.repeat(64) });
    expect(() => parseMakesendSignature(JSON.stringify({ resCode: 500, message: 'Unknown Error' }))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const body of ['<html></html>', JSON.stringify({ resCode: 200, clientToken: 'a b', timeStamp: '1', signature: 'x' })]) {
      expect(() => parseMakesendSignature(body), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 32 letters, digits and hyphens with a digit', () => {
    expect(normalizeMakesendNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['MS12', 'MAKESEND', `${NUMBER},${NUMBER}`, '1'.repeat(33)]) {
      expect(() => normalizeMakesendNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['MAKESEND', 'Makesend Express', 'Makesend Express Co., Ltd.']) expect(carrierIdFromName(name), name).toBe('makesend');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('makesend');
  });
});

describe('MAKESEND tracker', () => {
  const tracker = (lookup: () => Response, signer: () => Response = json(SIGNED)) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      if (String(url) === MAKESEND_SIGNER) {
        expect([init?.method, init?.body, headers.get('referer')]).toEqual(['POST', '', MAKESEND_PAGE]);
        return signer();
      }
      expect(String(url)).toBe(MAKESEND_LOOKUP);
      expect([init?.method, init?.body, headers.get('client-token'), headers.get('time-stamp'), headers.get('time-signature')]).toEqual([
        'POST', JSON.stringify({ trackingID: NUMBER }), '$2y$10$synthetictokensynthetictokensynthetictokensynth', '20260311100000000', 'a'.repeat(64)]);
      return lookup();
    });
    return { fetcher, tracker: new MakesendTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('signs the lookup as the page does and reads its answers', async () => {
    const { fetcher, tracker: found_ } = tracker(json(found));
    await expect(found_.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(2);
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(adapter(environment(tracker(json(missing)).fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads refused signatures, blocked, limited and moved answers', async () => {
    await expect(tracker(json(JSON.stringify({ message: 'Token verify failed', resCode: 403 }), 402)).tracker.fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(tracker(json(missing), json('<html><title>403 Forbidden</title></html>', 403)).tracker.fetch(NUMBER))
      .rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(json(missing), json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});

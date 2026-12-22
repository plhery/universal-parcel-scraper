import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ECOHAI_SITE, ecohaiLookup, ecohaiRefusal, ecohaiStage, EcohaiTracker, normalizeEcohaiNumber, parseEcohaiReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = '123456789011';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (histories: unknown, fields: Record<string, unknown> = { trackingNumber: NUMBER }) => JSON.stringify({ ...fields, status: '配達中', histories });

describe('Ecohai replies', () => {
  it('reads the rows newest first on their wall clocks, without the delivery the page hides', () => {
    const result = parseEcohaiReply(found, '1234-5678-9011');
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location ?? null, stage ?? null])).toEqual([
      ['2026-03-12T14:20:00', 'お客様にお荷物をお届け致しました', '江東センター', 'delivered'],
      ['2026-03-12T08:05:00', '保管中', '江東センター', 'failed_attempt'],
      ['2026-03-11T19:05:00', '持ち戻り', '江東センター', 'failed_attempt'],
      ['2026-03-11T09:10:00', '配達中', '江東センター', 'out_for_delivery'],
      ['2026-03-10', '荷物を受け付けました', null, null],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'お客様にお荷物をお届け致しました', last_update: null, last_update_local: '2026-03-12T14:20:00', expected_delivery: null });
  });

  it('stages the rows the page names, and the others where the shared wording reads them', () => {
    expect(ecohaiStage('お客様にお荷物をお届け致しました')).toBe('delivered');
    expect(ecohaiStage('持ち戻り')).toBe('failed_attempt');
    expect(ecohaiStage('ご不在のため持ち戻りました', true)).toBe('failed_attempt');
    expect(ecohaiStage('配達中')).toBeUndefined();
    const result = parseEcohaiReply(answer([{ status: '配達中', storeName: '-', processedDate: '2026-03-11', processedTime: '9:10' }]), NUMBER);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'wording:language', last_status_text: '配達中', last_update_local: '2026-03-11T09:10:00' });
    expect(result.events![0]).not.toHaveProperty('location');
    const unread = parseEcohaiReply(answer([{ status: '荷物を受け付けました', storeName: '-', processedDate: '2026-03-10', processedTime: '9:10' }]), NUMBER);
    expect(unread).toMatchObject({ status: 'unknown', last_status_text: '荷物を受け付けました' });
    expect(unread).not.toHaveProperty('current_stage');
  });

  it('reads the service’s not-found answer as not found, other refusals and other numbers as inconclusive', () => {
    expect(ecohaiRefusal(missing)).toMatchObject({ kind: 'not_found' });
    expect(ecohaiRefusal('{"title":"bad_request","message":"x"}')).toMatchObject({ kind: 'indeterminate' });
    for (const body of ['<html></html>', '{}', '']) expect(ecohaiRefusal(body), body).toBeNull();
    expect(() => parseEcohaiReply(answer([], { trackingNumber: '123456789012' }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads a parcel without rows as without history, and other replies as schema errors', () => {
    expect(() => parseEcohaiReply(answer([]), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html></html>', '{}', '[]', answer({}), answer(['x']), answer([{ status: '配達中', processedDate: '11/03/2026', processedTime: '09:10' }]),
      answer([{ status: '配達中', processedDate: '2026-02-30', processedTime: '09:10' }])]) {
      expect(() => parseEcohaiReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes twelve digits', () => {
    expect(normalizeEcohaiNumber(' 1234 5678 9011 ')).toBe(NUMBER);
    expect(normalizeEcohaiNumber('１２３４５６７８９０１１')).toBe(NUMBER);
    for (const other of ['12345678901', '1234567890112', 'EC1234567890', `${NUMBER},${NUMBER}`]) {
      expect(() => normalizeEcohaiNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Ecohai', 'エコ配', '株式会社エコ配']) expect(carrierIdFromName(name), name).toBe('ecohai');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('ecohai');
  });
});

describe('Ecohai tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), init?.method, headers.get('origin'), headers.get('referer')]).toEqual([ecohaiLookup(NUMBER), 'GET', ECOHAI_SITE, `${ECOHAI_SITE}/`]);
      return reply();
    });
    return { fetcher, tracker: new EcohaiTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the service the page asks and reads its answers', async () => {
    expect(ecohaiLookup(NUMBER)).toBe(`https://delivery.api.pickgo.cb-cloud.com/api/consumer/v1/ecohai/tracking_numbers/${NUMBER}`);
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing, 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing, 404));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked, limited and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('{}', 429)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(tracker(json('<html><title>403 Forbidden</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(json('{"title":"unprocessable_entity"}', 422)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
  });
});

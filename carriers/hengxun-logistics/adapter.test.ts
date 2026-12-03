import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, HENGXUN_LOOKUP, HENGXUN_PAGE, HengxunTracker, normalizeHengxunNumber, parseHengxunReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'HX1234567890';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Hengxun Logistics replies', () => {
  it('reads the rows newest first on their wall clocks, staged by the shared wording where it reads them', () => {
    const result = parseHengxunReply(found, NUMBER);
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage ?? null])).toEqual([
      ['2026-03-06T15:42:00', 'Delivered', 'delivered'],
      ['2026-03-06T08:10:00', 'On FedEx vehicle for delivery', 'out_for_delivery'],
      ['2026-03-03T21:05:00', '快件已离开【深圳分拨中心】', null],
      ['2026-03-02T18:30:00', '深圳分拨中心已收件', null],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered',
      last_update: null, last_update_local: '2026-03-06T15:42:00', expected_delivery: null });
  });

  it('turns an oldest-first list around', () => {
    const rows = [{ TrackTime: '2026-03-02 10:00:00', Conntent: 'Shipment picked up' }, { TrackTime: '2026-03-04 10:00:00', Conntent: 'Delivered' }];
    expect(parseHengxunReply(JSON.stringify({ total: 2, rows }), NUMBER).events![0]).toMatchObject({ description: 'Delivered' });
  });

  it('reads empty rows as not found, and other replies as schema errors', () => {
    expect(() => parseHengxunReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of ['<html></html>', '{}', JSON.stringify({ rows: {} }), JSON.stringify({ rows: ['x'] }),
      JSON.stringify({ rows: [{ TrackTime: 'soon', Conntent: 'Delivered' }] }), JSON.stringify({ rows: [{ TrackTime: '2026-02-30 10:00', Conntent: 'Delivered' }] }),
      JSON.stringify({ rows: [{ TrackTime: '2026-03-02 10:00', Conntent: '' }] })]) {
      expect(() => parseHengxunReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeHengxunNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['HX12', 'HENGXUN', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeHengxunNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Hengxun Logistics', '恒巽物流', '深圳市恒巽物流有限公司']) expect(carrierIdFromName(name), name).toBe('hengxun-logistics');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('hengxun-logistics');
  });
});

describe('Hengxun Logistics tracker', () => {
  const tracker = (answer: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method, String(init?.body), new Headers(init?.headers).get('referer')])
        .toEqual([HENGXUN_LOOKUP, 'POST', `num=${NUMBER}&queryType=1`, HENGXUN_PAGE]);
      return answer();
    });
    return { fetcher, tracker: new HengxunTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the page does and reads its answers', async () => {
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(json(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(json(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked and moved answers', async () => {
    await expect(tracker(json('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(json('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
    await expect(tracker(json('<html></html>')).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });
});

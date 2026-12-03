import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, normalizeYihangNumber, parseYihangReply, YIHANG_LOOKUP, YIHANG_SITE, YihangTracker } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const NUMBER = 'YH1234567890';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (...events: unknown[]) => JSON.stringify({ events });

describe('Yihang International Logistics replies', () => {
  it('reads the rows newest first on their wall clocks', () => {
    const result = parseYihangReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description }) => [local_time, description])).toEqual([
      ['2026-03-12T15:20:00', '已签收'],
      ['2026-03-12T09:05:00', '派送中'],
      ['2026-03-09T18:40:00', '货物已从深圳发出'],
      ['2026-03-07T11:00:00', '已入库'],
    ]);
    expect(result).toMatchObject({ last_status_text: '已签收', last_update: null, last_update_local: '2026-03-12T15:20:00', expected_delivery: null });
  });

  it('stages rows by the shared wording', () => {
    expect(parseYihangReply(answer({ time: '2026-03-12 09:05', content: 'Out for delivery' }), NUMBER))
      .toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
  });

  it('reads the lookup’s refusal as not found and other errors as inconclusive', () => {
    expect(() => parseYihangReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseYihangReply(JSON.stringify({ error_info: '系统繁忙' }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads rows without wording as without history, and other replies as schema errors', () => {
    for (const body of [answer(), answer({ time: '2026-03-12 09:05:00', content: '' })]) {
      expect(() => parseYihangReply(body, NUMBER), body).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    }
    for (const body of ['<html></html>', '[]', '{}', JSON.stringify({ events: {} }), answer('x'), answer({ content: '已签收', time: 'soon' }),
      answer({ content: '已签收', time: '2026-02-30 10:00' })]) {
      expect(() => parseYihangReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeYihangNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['YH12', 'YIHANGWULIU', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeYihangNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Yihang International Logistics', '逸航国际物流', '深圳市逸航国际物流有限公司']) {
      expect(carrierIdFromName(name), name).toBe('yihang-international');
    }
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('yihang-international');
  });
});

describe('Yihang International Logistics tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const form = init?.body as URLSearchParams;
      expect([String(url), init?.method, form.get('q'), new Headers(init?.headers).get('origin')]).toEqual([YIHANG_LOOKUP, 'POST', NUMBER, YIHANG_SITE]);
      return reply();
    });
    return { fetcher, tracker: new YihangTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the result page does and reads its answers', async () => {
    await expect(tracker(json(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ last_status_text: '已签收' });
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

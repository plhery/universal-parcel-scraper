import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ATMAD_LOOKUP, ATMAD_PAGE, AtmadTracker, normalizeAtmadNumber, parseAtmadReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.txt');
const NUMBER = 'AT1234567890';
const reply = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('ATMAD Global Cargo replies', () => {
  it('reads the rows newest first on their wall clocks', () => {
    const result = parseAtmadReply(found, NUMBER.toLowerCase());
    expect(result.events!.map(({ local_time, description, stage }) => [local_time, description, stage ?? null])).toEqual([
      ['2026-03-08T13:40:00', 'Delivered', 'delivered'],
      ['2026-03-06T09:15:00', 'Shipment arrived at Dubai hub', 'in_transit'],
      ['2026-03-03T21:00:00', 'Shipment departed from Shenzhen', 'in_transit'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-03-08T13:40:00', expected_delivery: null });
  });

  it('reads rows given as an object as the page does', () => {
    const rows = { 0: { desc: 'Shipment departed from Shenzhen', add_time: '2026-03-03 21:00:00' } };
    expect(parseAtmadReply(JSON.stringify(rows), NUMBER).events).toHaveLength(1);
  });

  it('reads the tracker’s 0 as not found, and other replies as schema errors or no history', () => {
    expect(() => parseAtmadReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseAtmadReply('[]', NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['', '<html></html>', '1', '["x"]', JSON.stringify([{ desc: 'Delivered', add_time: 1773000000 }]),
      JSON.stringify([{ desc: 'Delivered', add_time: '2026-02-30 10:00' }])]) {
      expect(() => parseAtmadReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeAtmadNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['AT12', 'ATMADCARGO', `${NUMBER},${NUMBER}`, '1'.repeat(41)]) {
      expect(() => normalizeAtmadNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['ATMAD Global Cargo', '隆诚国际', '深圳市隆诚国际货运代理有限公司']) expect(carrierIdFromName(name), name).toBe('atmad-global-cargo');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('atmad-global-cargo');
  });
});

describe('ATMAD Global Cargo tracker', () => {
  const tracker = (answer: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      expect([String(url), init?.method, String(init?.body), new Headers(init?.headers).get('referer')])
        .toEqual([ATMAD_LOOKUP, 'POST', `soNum=${NUMBER}`, ATMAD_PAGE]);
      return answer();
    });
    return { fetcher, tracker: new AtmadTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('posts the number as the page does and reads its answers', async () => {
    await expect(tracker(reply(found)).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    await expect(tracker(reply(missing)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    const { fetcher } = tracker(reply(missing));
    await expect(adapter(environment(fetcher)).recognize!(NUMBER)).resolves.toEqual({ known: false });
  });

  it('reads blocked and moved answers', async () => {
    await expect(tracker(reply('<html><title>Just a moment...</title></html>', 403)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(tracker(reply('<html></html>', 404)).tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });
});

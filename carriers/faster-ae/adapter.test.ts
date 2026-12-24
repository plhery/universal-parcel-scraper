import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, fasterLookup, fasterPage, FasterTracker, normalizeFasterNumber, parseFasterReply } from './adapter.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
// The sample the tracking page offers, which the service answers with demo rows.
const SAMPLE = 'FST20268888001';
const NUMBER = 'FST20261234567';
const json = (body: string, status = 200) => () => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const answer = (...data: unknown[]) => JSON.stringify({ code: 200, msg: 'success', data });
const entry = (nodes: unknown, extra: Record<string, unknown> = {}) => ({ trackingNumber: NUMBER, nodes, ...extra });

describe('Faster Express replies', () => {
  it('reads the entry’s rows newest first on their wall clocks, with their places, staged by the shared rules', () => {
    const result = parseFasterReply(found, SAMPLE.toLowerCase());
    expect(result.events!.map(({ local_time, description, location, stage }) => [local_time, description, location, stage])).toEqual([
      ['2026-10-06T09:30:00', 'Customs cleared. Out for final mile delivery to consignee.', 'Dubai Delivery Hub, UAE', 'in_transit'],
      ['2026-10-05T18:00:00', 'Flight arrived. Customs clearance process initiated by Faster UAE.', 'Dubai Int Airport (DXB)', 'customs'],
      ['2026-10-04T11:15:00', 'Cargo dispatched on direct flight to Middle East hub.', 'Hong Kong Airport (HKG)', 'in_transit'],
      ['2026-10-03T14:30:00', 'Shipment received at Shenzhen Hub, undergoing export clearance.', 'Shenzhen Hub, China', 'customs'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit',
      last_status_text: 'Out for final mile delivery to consignee in Dubai.', last_update: null, last_update_local: '2026-10-06T09:30:00',
      service_name: 'China-GCC Air Express (中东空运特快专线)' });
  });

  it('reads the Chinese text when a row has no English, sorts rows and drops repeated ones', () => {
    const rows = [
      { nodeTime: '2026-03-02 09:30', descriptionZh: '货物已到达迪拜', locationZh: '阿联酋 迪拜' },
      { nodeTime: '2026-03-04T08:00:00', descriptionEn: 'Delivered', locationEn: '' },
      { nodeTime: '2026-03-04T08:00:00', descriptionEn: 'Delivered', locationEn: '' },
      { nodeTime: '2026-03-03T08:00:00', descriptionEn: '', descriptionZh: '' },
    ];
    const result = parseFasterReply(answer(entry(rows, { currentStatus: 'DELIVERED' })), NUMBER);
    expect(result.events!.map(({ local_time, description, location }) => [local_time, description, location ?? null])).toEqual([
      ['2026-03-04T08:00:00', 'Delivered', null],
      ['2026-03-02T09:30:00', '货物已到达迪拜', '阿联酋 迪拜'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'DELIVERED' });
    expect(result).not.toHaveProperty('service_name');
  });

  it('reads code 404 as not found, other codes and other numbers as inconclusive', () => {
    expect(() => parseFasterReply(missing, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [JSON.stringify({ code: 500, msg: '系统繁忙' }), JSON.stringify({ code: 404, msg: 'Missing route' }),
      answer(), answer({ ...entry([]), trackingNumber: 'FST20261234568' })]) {
      expect(() => parseFasterReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('reads an entry without rows as without history, and other replies as schema errors', () => {
    expect(() => parseFasterReply(answer(entry([])), NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(parseFasterReply(JSON.stringify({ code: 200, data: entry([{ nodeTime: '2026-03-02T09:30:00', descriptionEn: 'Picked up' }]) }), NUMBER).events)
      .toHaveLength(1);
    for (const body of ['<html></html>', '{}', JSON.stringify({ code: 200, data: 'x' }), answer('x'), answer(entry({})),
      answer(entry([{ nodeTime: 'soon', descriptionEn: 'Delivered' }])), answer(entry([{ nodeTime: '2026-02-30T09:30:00', descriptionEn: 'Delivered' }]))]) {
      expect(() => parseFasterReply(body, NUMBER), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes 5 to 40 letters, digits and hyphens with a digit', () => {
    expect(normalizeFasterNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['FST1', 'FASTERAE', `${NUMBER},${SAMPLE}`, '1'.repeat(41)]) {
      expect(() => normalizeFasterNumber(other), other).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Faster Express & Cargo', 'Faster Express', 'Faster.ae', '迅捷中东物流']) expect(carrierIdFromName(name), name).toBe('faster-ae');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('faster-ae');
  });
});

describe('Faster Express tracker', () => {
  const tracker = (reply: () => Response) => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const headers = new Headers(init?.headers);
      expect([String(url), headers.get('referer'), headers.get('x-lang')]).toEqual([fasterLookup(NUMBER), fasterPage(NUMBER), 'en-US']);
      return reply();
    });
    return { fetcher, tracker: new FasterTracker({ fetcher, recorder: NOOP_RECORDER }) };
  };

  it('asks the service the page asks and reads its answers', async () => {
    expect(fasterLookup(NUMBER)).toBe(`https://faster.ae/api/portal/track?trackingNumber=${NUMBER}`);
    expect(fasterPage(NUMBER)).toBe(`https://faster.ae/track?no=${NUMBER}`);
    await expect(tracker(json(found.replaceAll(SAMPLE, NUMBER))).tracker.fetch(NUMBER)).resolves.toMatchObject({ status: 'in_transit' });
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

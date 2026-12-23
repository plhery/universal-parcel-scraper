import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, ShengyueTracker, shengyueTrackUrl } from './adapter.js';
import { parseShengyue } from './parser.js';

// The tracking page's own examples, whose replies the fixtures keep, and a made-up number it answers as unknown.
const ROYAL_MAIL = 'IW688698435GB';
const USPS = '9200190362718811794136';
const UNKNOWN = 'SY0000000001';
// After the fixtures' newest rows, on any clock.
const READ_AT = Date.parse('2026-04-01T00:00:00Z');
const own = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const reply = (body: string, status = 200, type = 'application/json; charset=utf-8') => new Response(body, { status, headers: { 'Content-Type': type } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const json = (name: string) => JSON.parse(own(name)) as Record<string, unknown> & { tracks: Record<string, string>[] };

describe('Shengyue numbers', () => {
  it('takes the forwarder’s names', () => {
    for (const name of ['Shengyue International', 'SYGJWL', '盛越国际', '盛越物流', '深圳市盛越国际物流有限公司']) {
      expect(carrierIdFromName(name), name).toBe('shengyue');
    }
  });

  it('claims no shape, and reads the number out of a link to its tracking page', () => {
    expect(detectCarrierMatch(ROYAL_MAIL).candidates ?? []).not.toContain('shengyue');
    expect(parseTrackingInput(`https://shengyue56.com/pages/tracking.html?no=${ROYAL_MAIL}`))
      .toMatchObject({ trackingNumber: ROYAL_MAIL, carrier: 'shengyue' });
  });
});

describe('Shengyue tracking adapter', () => {
  it('asks the tracking page’s API for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(own('delivered-royal-mail.json')));
    await expect(new ShengyueTracker({ fetcher, recorder: NOOP_RECORDER }).fetch(` ${ROYAL_MAIL.toLowerCase()} `))
      .resolves.toMatchObject({ current_stage: 'delivered', destination_country: 'GB' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://shengyue56.com/api/tracking?no=${ROYAL_MAIL}`);
    expect(shengyueTrackUrl('A B')).toBe('https://shengyue56.com/api/tracking?no=A%20B');
    expect(init).toMatchObject({ method: 'GET', signal: expect.any(AbortSignal) });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(adapter(environment(fetcher))).toMatchObject({ id: 'shengyue', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads the platform’s rows and Royal Mail’s copies on their wall clocks', () => {
    const result = parseShengyue(json('delivered-royal-mail.json'), ROYAL_MAIL, READ_AT);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', last_status_text: 'Delivered', last_update: null,
      last_update_local: '2026-03-18T13:08:09', service_name: 'Europe Standard Line — Apparel General Goods', destination_country: 'GB',
    });
    for (const field of ['canonical_tracking_number', 'delivery_carrier', 'delivery_tracking_number']) expect(result).not.toHaveProperty(field);
    const events = result.events!;
    expect(events).toHaveLength(14);
    expect(events.every((event) => !event.time && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(event.local_time)))).toBe(true);
    expect(events.map((event) => [event.description, event.stage ?? null]).slice(4)).toEqual([
      ['清关完成，待服务商提取', 'in_transit'], ['清关中', 'customs'], ['航班已抵达', 'in_transit'], ['航班已离港', 'in_transit'],
      ['出口报关已放行', 'in_transit'], ['出口报关中', 'in_transit'], ['货物离开操作中心', 'in_transit'], ['到达收货点', 'accepted'],
      ['到达收货点', 'accepted'], ['货物电子信息已经收到', 'registered'],
    ]);
    expect(events.at(-1)).toMatchObject({ stage_source: 'carrier_map', local_time: '2026-03-10T10:51:44' });
  });

  it('keeps USPS’s midnight rows to their day', () => {
    const result = parseShengyue(json('delivered-usps.json'), USPS, READ_AT);
    expect(result).toMatchObject({ current_stage: 'delivered', service_name: '美国虚拟仓-普货', destination_country: 'US', last_update_local: '2026-03-19T09:53:00' });
    const days = result.events!.filter((event) => /^In Transit to Next Facility/.test(String(event.description)));
    expect(days.map((event) => event.local_time)).toEqual(['2026-03-16', '2026-03-15']);
    expect(result.events!.at(-1)).toMatchObject({ description: '货物电子信息已经收到', stage: 'registered' });
  });

  it('reads the no-row answer as not found, and an order without rows as held', async () => {
    expect(() => parseShengyue(json('not-found.json'), UNKNOWN, READ_AT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(own('not-found.json')));
    await expect(adapter(environment(fetcher)).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
    const held = { ...json('delivered-royal-mail.json'), tracks: [] };
    expect(() => parseShengyue(held, ROYAL_MAIL, READ_AT)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    const listed = vi.fn<typeof fetch>().mockResolvedValue(reply(JSON.stringify(held)));
    await expect(adapter(environment(listed)).recognize!(ROYAL_MAIL)).resolves.toEqual({ known: true, lastActivityAt: null });
    // Without its no-row message, an empty answer settles nothing.
    expect(() => parseShengyue({ trackingNumber: UNKNOWN, success: true, tracks: [] }, UNKNOWN, READ_AT))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('recognizes by the same lookup', async () => {
    const unknown = vi.fn<typeof fetch>().mockResolvedValue(reply(own('not-found.json')));
    await expect(adapter(environment(unknown)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const known = vi.fn<typeof fetch>().mockResolvedValue(reply(own('delivered-usps.json')));
    await expect(adapter(environment(known)).recognize!(USPS)).resolves.toMatchObject({ known: true, finished: true });
  });

  it('binds the reply to the number it echoes, and reads a refused lookup as inconclusive', () => {
    const other = { ...json('delivered-royal-mail.json'), trackingNumber: 'IW000000000GB' };
    expect(() => parseShengyue(other, ROYAL_MAIL, READ_AT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseShengyue({ trackingNumber: ROYAL_MAIL, success: false, tracks: [], errorMessage: '查询失败' }, ROYAL_MAIL, READ_AT))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['SY1', `${ROYAL_MAIL},${USPS}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('reads a block page as a challenge, a changed reply as malformed, a redirect as a transport failure and a 429 as a rate limit, never as not found', async () => {
    const blocked = vi.fn<typeof fetch>().mockResolvedValue(reply('<html><head><title>Just a moment...</title></head><body>cf-turnstile</body></html>', 200, 'text/html'));
    await expect(adapter(environment(blocked)).track({ number: ROYAL_MAIL })).rejects.toMatchObject({ kind: 'challenge' });
    const changed = vi.fn<typeof fetch>().mockResolvedValue(reply(JSON.stringify({ trackingNumber: ROYAL_MAIL, success: true, tracks: {} })));
    await expect(adapter(environment(changed)).track({ number: ROYAL_MAIL })).rejects.toMatchObject({ kind: 'schema' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/' } }));
    await expect(adapter(environment(moved)).track({ number: ROYAL_MAIL })).rejects.toMatchObject({ kind: 'transport' });
    const limited = vi.fn<typeof fetch>().mockResolvedValue(reply('', 429));
    await expect(adapter(environment(limited)).track({ number: ROYAL_MAIL })).rejects.toMatchObject({ kind: 'rate_limited' });
  });
});

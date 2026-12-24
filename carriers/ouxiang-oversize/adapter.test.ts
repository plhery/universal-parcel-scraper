import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, OUXIANG_LOOKUP, ouxiangLookupBody } from './adapter.js';
import { normalizeOuxiangNumber, parseOuxiang } from './parser.js';

// The synthetic waybill follows the tracking view's layout; no Ouxiang number is public.
const NUMBER = 'OX00000001';

type Reply = { tracks: Record<string, unknown>[] };
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const waybill = (changes: Record<string, unknown> = {}) => ({ ...fixture('waybill'), tracks: [{ ...fixture('waybill').tracks[0], ...changes }] });
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { ...init, headers: { 'Content-Type': 'application/json' } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Ouxiang numbers', () => {
  it('takes letters, digits and hyphens, and the firm’s names', () => {
    expect(normalizeOuxiangNumber(` ${NUMBER.toLowerCase()} `)).toBe(NUMBER);
    for (const other of ['', 'OX01', 'ABCDEFGH', 'OX0!0001', 'X'.repeat(41) + '1']) {
      expect(() => normalizeOuxiangNumber(other), other).toThrow('5 to 40 letters, digits and hyphens');
    }
    for (const name of ['欧象超大件', '深圳市欧罗巴大件物流有限公司']) expect(carrierIdFromName(name), name).toBe('ouxiang-oversize');
    expect(detectCarrierMatch(NUMBER).candidates ?? []).not.toContain('ouxiang-oversize');
  });
});

describe('Ouxiang tracking adapter', () => {
  it('posts the number to the view’s lookup as its form does', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('waybill')));
    await expect(carrier(fetcher).track({ number: NUMBER.toLowerCase() })).resolves.toMatchObject({ last_status_text: '运输中' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(OUXIANG_LOOKUP);
    expect(init).toMatchObject({ method: 'POST', body: ouxiangLookupBody(NUMBER), redirect: 'manual', signal: expect.any(AbortSignal) });
    expect(ouxiangLookupBody(NUMBER)).toBe(`key_word=${NUMBER}%2C&_os=web`);
    expect(carrier(fetcher)).toMatchObject({ id: 'ouxiang-oversize', recordsSteps: true, steps: ['direct', 'retry'] });
  });

  it('reads an empty list as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => json(fixture('not-found')));
    await expect(carrier(fetcher).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('keeps refusals, checks, error pages and redirects apart from a missing waybill', async () => {
    const answer = async (response: () => Response) => carrier(vi.fn<typeof fetch>().mockImplementation(async () => response()))
      .track({ number: NUMBER }, { budgetMs: 2000 }).catch((error: unknown) => error);
    expect(await answer(() => json({}, { status: 429 }))).toMatchObject({ kind: 'rate_limited' });
    expect(await answer(() => new Response('<html><title>Just a moment...</title></html>', { status: 403, headers: { 'Content-Type': 'text/html' } })))
      .toMatchObject({ kind: 'challenge' });
    expect(await answer(() => json({ code: 500, remark: '系统繁忙' }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => json({ message: 'Server Error' }, { status: 500 }))).not.toMatchObject({ kind: 'not_found' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: '/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => new Response('<html></html>', { headers: { 'Content-Type': 'text/html' } }))).toMatchObject({ kind: 'schema' });
  });
});

describe('Ouxiang replies', () => {
  it('reads the view’s layout: the status, the destination and the rows, newest first', () => {
    const result = parseOuxiang(fixture('waybill'), NUMBER);
    expect(result).toMatchObject({ last_status_text: '运输中', destination_country: 'DE', service_name: '铁路卡航超大件', last_update: null, expected_delivery: null });
    for (const channel_entity of [null, '', {}]) expect(parseOuxiang(waybill({ channel_entity }), NUMBER)).not.toHaveProperty('service_name');
    expect(result.events).toMatchObject([
      { local_time: '2026-11-20T08:15:00', description: 'Departed from origin terminal' },
      { local_time: '2026-11-18T10:20:00', description: '深圳仓已收货', location: 'SZ' },
    ]);
    expect(JSON.stringify(result)).not.toMatch(/PO-TEST|test\.pdf/);
  });

  it('answers for the warehouse or customer order number too, and only for the waybill asked', () => {
    expect(parseOuxiang(fixture('waybill'), 'RK00000001')).toMatchObject({ shipment_number: NUMBER, last_status_text: '运输中' });
    expect(() => parseOuxiang(waybill({ key_name: 'OX00000002' }), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const two = { tracks: [waybill({ key_name: 'OX00000002', ref_no: 'RK00000009' }).tracks[0], waybill({ key_name: 'OX00000003', ref_no: 'RK00000009' }).tracks[0]] };
    expect(() => parseOuxiang({ code: 200, ...two }, 'RK00000009')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseOuxiang(waybill({ track: [], review_state: { key_name: '已签收' } }), NUMBER)).toMatchObject({ summary_only: true, events: [] });
  });

  it('refuses a changed reply', () => {
    for (const reply of [null, {}, { code: 200 }, { code: 200, tracks: 'x' }, { code: 200, tracks: [1] }, waybill({ track: 'x' }),
      waybill({ track: [{ track_time: '2026-13-01 00:00:00', remark: 'x' }] }), waybill({ track: [{ track_time: '2026-11-01 08:00:00' }] }),
      waybill({ review_state: null, track: [] })]) {
      expect(() => parseOuxiang(reply, NUMBER), JSON.stringify(reply)?.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });
});

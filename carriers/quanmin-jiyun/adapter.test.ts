import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, QUANMIN_JIYUN_LOOKUP, QuanminJiyunTracker } from './adapter.js';
import { normalizeQuanminJiyunNumber, parseQuanminJiyun } from './parser.js';
import { quanminJiyunStage, statusMap } from './status.js';

// The site's own answer for an invented number, in traditional characters, and the layout of Haixin Express's
// found page on the same software, with invented numbers: no Quanmin Jiyun number is public.
const NUMBER = 'HXYT9900000017';
const UNKNOWN = 'HKZZ00000001';
const READ_AT = Date.parse('2026-11-28T12:00:00Z');
const found = readFileSync(new URL('../haixin-express/fixtures/delivered.html', import.meta.url), 'utf8');
const missing = readFileSync(new URL('./fixtures/not-found.html', import.meta.url), 'utf8');
const response = (body: string, init: ResponseInit = {}) => new Response(body,
  { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });

describe('Quanmin Jiyun tracking lookup', () => {
  it('posts the tracking page\'s form for the whole number through the supplied transport', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(found));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new QuanminJiyunTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' hxyt-9900 000017 ', { budgetMs: 5000 });
    expect(result.events).toHaveLength(5);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(QUANMIN_JIYUN_LOOKUP);
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ keyword: NUMBER, prid: '2', act: 'searchs' });
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'User-Agent': 'SyntheticHost/1.0', 'Content-Type': 'application/x-www-form-urlencoded' } });
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'quanmin-jiyun', step: 'direct', outcome: 'ok' }));
  });

  it('reads the rows newest first on China\'s clock, with the destination the list item names', () => {
    const result = parseQuanminJiyun(found, NUMBER, READ_AT);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '已签收',
      last_update: '2026-04-18T11:05:00+08:00', last_update_local: '2026-04-18T11:05:00', delivered_at: '2026-04-18T11:05:00+08:00',
      expected_delivery: null, destination_country: 'ZA' });
    expect(result.events!.map((event) => event.local_time)).toEqual([
      '2026-04-18T11:05:00', '2026-04-14T09:30:00', '2026-04-03T18:12:09', '2026-04-03T10:47:55', '2026-04-02T15:20:41',
    ]);
  });

  it('reads the traditional not-found row for the number in the title as not found and anything else as a failure', async () => {
    expect(() => parseQuanminJiyun(missing, UNKNOWN, READ_AT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    // The not-found row under another number's title, or the parcel of another number, is not this number's answer.
    expect(() => parseQuanminJiyun(missing, 'HKZZ00000002', READ_AT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseQuanminJiyun(found, 'HXYT9900000033', READ_AT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseQuanminJiyun('<html><body>維護中</body></html>', NUMBER, READ_AT)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const lookup = (body: string, init?: ResponseInit) => new QuanminJiyunTracker({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(response(body, init)) })
      .fetch(UNKNOWN, { budgetMs: 5000 });
    await expect(lookup(missing)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup(missing, { status: 404 })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('', { status: 302, headers: { Location: 'https://www.hkallup.com/' } })).rejects.toMatchObject({ kind: 'transport' });
    await expect(lookup('<html><title>Just a moment...</title></html>', { status: 403 })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup('', { status: 429, headers: { 'retry-after': '7' } })).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('accepts letters and digits only, without a request, and is never offered by detection', async () => {
    for (const number of ['12345', 'HKZZABCDEF', `F${'1'.repeat(30)}`, 'HKZZ00/0001', '']) {
      expect(() => normalizeQuanminJiyunNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new QuanminJiyunTracker({ fetcher }).fetch('HKZZ1&act=x')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'quanmin-jiyun', steps: ['direct', 'retry'], recordsSteps: true });
    expect(detectCarrierMatch(NUMBER).candidates).not.toContain('quanmin-jiyun');
  });

  it('stages rows by the shared wording rules only', () => {
    expect(statusMap.stage(null, '已簽收')).toBeUndefined();
    expect(quanminJiyunStage('已签收')).toMatchObject({ stage: 'delivered' });
    expect(quanminJiyunStage('新的狀態')).toBeNull();
  });
});

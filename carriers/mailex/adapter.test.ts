import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { noHistoryHandoff } from '../../core/catalog/handoff.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseMailexReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const onward = (tracking_no: unknown) => JSON.stringify({ error_code: 0, result: { tracking_no } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const failure = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('expected a failure');
};

describe('Mailex', () => {
  it('hands a known waybill to Korea Post under the number the reply gives', () => {
    const error = failure(() => parseMailexReply(found, ' 2011-00-00001 '));
    expect(error).toMatchObject({ name: 'NoHistoryError', reason: 'listed', deliveryCarrier: 'korea-post', deliveryTrackingNumber: '6000000000017' });
    expect(noHistoryHandoff('mailex', '20110000001', error)).toEqual({ carrier: 'korea-post', number: '6000000000017', basis: 'partner' });
    expect(failure(() => parseMailexReply(onward('ee 123456785 kr'), '20110000001')))
      .toMatchObject({ deliveryCarrier: 'korea-post', deliveryTrackingNumber: 'EE123456785KR' });
    expect(failure(() => parseMailexReply(JSON.stringify({ error_code: '0', result: { tracking_no: '6000000000017' } }), '20110000001')))
      .toMatchObject({ deliveryCarrier: 'korea-post' });
  });

  it('names no carrier for a number that is not Korea Post\'s, or for the waybill itself', () => {
    const other = failure(() => parseMailexReply(onward('ABC123456'), '20110000001'));
    expect(other).toMatchObject({ name: 'NoHistoryError', reason: 'listed', deliveryTrackingNumber: 'ABC123456' });
    expect((other as { deliveryCarrier?: string }).deliveryCarrier).toBeUndefined();
    const same = failure(() => parseMailexReply(onward('20110000001'), '20110000001'));
    expect(same).toMatchObject({ name: 'NoHistoryError', reason: 'listed' });
    expect((same as { deliveryTrackingNumber?: string }).deliveryTrackingNumber).toBeUndefined();
  });

  it('reads code 3 as not found and another code as inconclusive', () => {
    expect(() => parseMailexReply(missing, '20110000001')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const refused = JSON.stringify({ error_code: 1, error_message: '입력 값이 유효하지 않습니다.' });
    expect(() => parseMailexReply(refused, '20110000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('refuses replies it cannot read', () => {
    expect(() => parseMailexReply('<html><title>Just a moment...</title></html>', '20110000001')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    for (const body of ['<html></html>', '[]', '{}', JSON.stringify({ error_code: 0 }), JSON.stringify({ error_code: 0, result: [] }),
      onward(''), onward(6000000000017), onward('6000-0000/00017')]) {
      expect(() => parseMailexReply(body, '20110000001'), body).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the waybill alone as the tracking form does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200, headers: { 'Content-Type': 'text/html; charset=UTF-8' } }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '2011 00 00001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('20110000001')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect(Object.fromEntries(new URLSearchParams(String(init!.body)))).toEqual({ q: 's', order_no: '20110000001' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).track({ number: '20110000001' }))
      .rejects.toMatchObject({ name: 'NoHistoryError', deliveryCarrier: 'korea-post', deliveryTrackingNumber: '6000000000017' });
    await expect(adapter(environment(answered)).recognize!('20110000001')).resolves.toMatchObject({ known: true });
    for (const number of ['2011000000', '201100000012', 'A2011000000', '2011;0000001']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '20110000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: '20110000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP, parseSenseUnitedReply, SenseUnitedTracker } from './adapter.js';

// A made-up number, which the lookup answers as unknown.
const UNKNOWN = 'TEST0000000001';
// The shared synthetic record's number.
const NUMBER = 'GZTEST00000001';
const shared = (name: string) => readFileSync(new URL(`../gzyl/fixtures/${name}`, import.meta.url), 'utf8');
// The lookup's answer for an unknown number as it gave it: the platform's no-row reply, in GBK.
const NO_TRACK_GBK = new Uint8Array([...Buffer.from('[{"ack":"false","message":"'),
  0xce, 0xb4, 0xb2, 0xe9, 0xd1, 0xaf, 0xb5, 0xbd, 0xb9, 0xec, 0xbc, 0xa3, ...Buffer.from('"}]')]);
const reply = (body: BodyInit, init: ResponseInit = {}) => new Response(body, { status: 200,
  headers: { 'Content-Type': 'application/json; charset=GBK' }, ...init });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Sense United', () => {
  it('takes the firm’s names and claims no shape', () => {
    for (const name of ['Sense United', 'Sense Untied', '三色联华', '广州三色联华货运有限公司']) expect(carrierIdFromName(name), name).toBe('sense-united');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('sense-united');
  });

  it('posts the form’s lookup and reads the platform’s no-row answer, in GBK, as not found', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(NO_TRACK_GBK));
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', body: `documentCode=${UNKNOWN}&action=order_position_find`,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', Referer: 'https://www.sense-untied.com/' } });
    await expect(adapter(environment(fetcher)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads a record the lookup passes on, also one array deeper', async () => {
    const record = shared('track.json');
    for (const body of [record, `[${record}]`]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(body, { headers: { 'Content-Type': 'application/json; charset=utf-8' } }));
      const result = await adapter(environment(fetcher)).track({ number: NUMBER });
      expect(result).toMatchObject({ destination_country: 'CH', current_stage: 'customs' });
      expect(result.events!.length).toBeGreaterThan(0);
    }
  });

  it('never reads another refusal, a block page or a malformed reply as not found', () => {
    const read = (body: string) => () => parseSenseUnitedReply(body, UNKNOWN);
    expect(read('[{"ack":"false","message":"系统繁忙"}]')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(read('0')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('{"ack":"false"}')).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(read('<html><title>Just a moment...</title></html>')).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(read('<html>error</html>')).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads a rate limit as such, and any other status but 200 as the lookup being unavailable', async () => {
    const limited = vi.fn<typeof fetch>().mockImplementation(async () => reply('', { status: 429, headers: { 'Retry-After': '30' } }));
    await expect(new SenseUnitedTracker({ fetcher: limited }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'rate_limited' });
    const gone = vi.fn<typeof fetch>().mockImplementation(async () => reply('0', { status: 400 }));
    await expect(new SenseUnitedTracker({ fetcher: gone }).fetch(UNKNOWN, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('sends nothing for a number the lookup cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', 'TEST', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41), `${UNKNOWN}&action=x`]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});

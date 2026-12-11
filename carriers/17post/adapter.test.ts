import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter } from './adapter.js';

// A made-up number, which the tracker answers as unknown.
const UNKNOWN = 'TEST0000000001';
const shared = (name: string) => readFileSync(new URL(`../yinghui/fixtures/${name}`, import.meta.url), 'utf8');
const SESSION = 'JSESSIONID=SYNTHETIC0123456789ABCDEF; Path=/; HttpOnly';
const page = () => new Response(shared('list.html').replaceAll('YHGJWL9999S998', UNKNOWN),
  { headers: { 'content-type': 'text/html;charset=utf-8', 'set-cookie': SESSION } });
const xml = (body: string) => new Response(body, { headers: { 'content-type': 'text/xml;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const unknownReplies = () => vi.fn<typeof fetch>().mockResolvedValueOnce(page())
  .mockResolvedValueOnce(xml(shared('not-found.xml').replaceAll('YHGJWL9999S997', UNKNOWN)));

describe('17Post', () => {
  it('takes the forwarder’s names, claims its EQT numbers and reads the number out of a link to its tracker', () => {
    for (const name of ['17Post', 'EQT', '17post56', '一起投', '一起投国际物流', '深圳市一起投国际物流有限公司']) expect(carrierIdFromName(name), name).toBe('17post');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('17post');
    // EQT, the destination's country code and ten digits; the sample in numbers.json is made up.
    for (const number of ['EQTNG9999999901', ' eqtng 9999999901 ']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: '17post', confidence: 'high' });
    }
    for (const number of ['EQTNG999999990', 'EQTNG99999999011', 'EQTN99999999901', 'EQT1G9999999901', 'XEQTNG9999999901', 'EQTNG9999999901CN']) {
      expect(detectCarrierMatch(number).carrier, number).not.toBe('17post');
      expect(detectCarrierMatch(number).candidates ?? [], number).not.toContain('17post');
    }
    expect(parseTrackingInput(`https://17post.kingtrans.cn/WebTrack?action=list&language=en&istrack=false&bills=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: '17post' });
  });

  it('asks its own Kingtrans tracker in the session the list page opens, and reads a bare track as not found', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['https://17post.kingtrans.cn/WebTrack?action=list', 'POST'], ['https://17post.kingtrans.cn/WebTrack?action=repeat', 'POST'],
    ]);
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ headers: { Cookie: 'JSESSIONID=SYNTHETIC0123456789ABCDEF' } });
    await expect(adapter(environment(unknownReplies())).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});

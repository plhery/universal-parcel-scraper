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

describe('Beitai International', () => {
  it('takes the forwarder’s names, claims no shape and reads the number out of a link to its tracker', () => {
    for (const name of ['Beitai International', '北泰国际', '北泰国际货运', '深圳市北泰国际货运代理有限公司', 'BTGJ56']) expect(carrierIdFromName(name), name).toBe('beitai-international');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('beitai-international');
    expect(parseTrackingInput(`https://btwl.kingtrans.net/WebTrack?action=list&language=en&istrack=false&bills=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'beitai-international' });
  });

  it('asks its own Kingtrans tracker in the session the list page opens, and reads a bare track as not found', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['https://btwl.kingtrans.net/WebTrack?action=list', 'POST'], ['https://btwl.kingtrans.net/WebTrack?action=repeat', 'POST'],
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
  it('never reads a refusal, a browser check or a broken record as not found', async () => {
    const tooFast = new Response('<html><head><title>HTTP状态 403 - 被禁止</title></head><body><p>此请求访问太过频繁，请稍后再试！</p></body></html>',
      { status: 403, headers: { 'content-type': 'text/html;charset=utf-8' } });
    await expect(adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(tooFast))).track({ number: UNKNOWN }))
      .rejects.not.toMatchObject({ kind: 'not_found' });
    const check = new Response('<html><head><title>Just a moment...</title></head><body></body></html>', { headers: { 'content-type': 'text/html' } });
    await expect(adapter(environment(vi.fn<typeof fetch>().mockResolvedValue(check))).track({ number: UNKNOWN }))
      .rejects.toMatchObject({ kind: 'challenge' });
    const broken = vi.fn<typeof fetch>().mockResolvedValueOnce(page()).mockResolvedValueOnce(xml('<xdoc><xout>'));
    await expect(adapter(environment(broken)).track({ number: UNKNOWN })).rejects.not.toMatchObject({ kind: 'not_found' });
  });
});

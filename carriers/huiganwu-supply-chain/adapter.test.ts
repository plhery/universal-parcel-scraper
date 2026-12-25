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

describe('Huiganwu Supply Chain', () => {
  it('takes the forwarder’s names, its own ending of the line’s numbers and reads the number out of a link to its tracker', () => {
    for (const name of ['Huiganwu Supply Chain', 'HUIGANWU', '汇赣武', '南昌汇赣武供应链有限公司']) expect(carrierIdFromName(name), name).toBe('huiganwu-supply-chain');
    expect(detectCarrierMatch('EYT9999999999HGW')).toMatchObject({ carrier: 'huiganwu-supply-chain', confidence: 'high' });
    for (const other of [UNKNOWN, 'EYT9999999999SZ', 'EYT9999999999HWU', 'EYT999999999HGW']) expect(detectCarrierMatch(other).carrier, other).not.toBe('huiganwu-supply-chain');
    expect(parseTrackingInput(`http://fjq.kingtrans.net/WebTrack?action=list&language=en&istrack=false&bills=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'huiganwu-supply-chain' });
  });

  it('asks its own Kingtrans tracker in the session the list page opens, and reads a bare track as not found', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['http://fjq.kingtrans.net/WebTrack?action=list', 'POST'], ['http://fjq.kingtrans.net/WebTrack?action=repeat', 'POST'],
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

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
// Kuaidi100's public test number for the carrier.
const SAMPLE = 'KYWL4032292034';
const own = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const page = (number = UNKNOWN) => new Response(shared('list.html').replaceAll('YHGJWL9999S998', number),
  { headers: { 'content-type': 'text/html;charset=utf-8', 'set-cookie': SESSION } });
const xml = (body: string) => new Response(body, { headers: { 'content-type': 'text/xml;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const unknownReplies = () => vi.fn<typeof fetch>().mockResolvedValueOnce(page())
  .mockResolvedValueOnce(xml(shared('not-found.xml').replaceAll('YHGJWL9999S997', UNKNOWN)));

describe('Kuaiyan International Logistics', () => {
  it('takes the forwarder’s names, claims no shape and reads the number out of a link to its tracker', () => {
    for (const name of ['Kuaiyan International Logistics', '快雁', '快雁国际物流', '快雁国际物流有限公司']) expect(carrierIdFromName(name), name).toBe('kuaiyan');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('kuaiyan');
    expect(parseTrackingInput(`https://yygyl.kingtrans.net/WebTrack?action=list&language=en&istrack=false&bills=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'kuaiyan' });
  });

  it('asks its own Kingtrans tracker in the session the list page opens, and reads a bare track as not found', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['https://yygyl.kingtrans.net/WebTrack?action=list', 'POST'], ['https://yygyl.kingtrans.net/WebTrack?action=repeat', 'POST'],
    ]);
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ headers: { Cookie: 'JSESSIONID=SYNTHETIC0123456789ABCDEF' } });
    await expect(adapter(environment(unknownReplies())).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the public test number\'s record: rows on their wall clocks, newest first, delivered in the United States', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page(SAMPLE)).mockResolvedValueOnce(xml(own('record.xml')));
    const result = await adapter(environment(fetcher)).track({ number: SAMPLE });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', destination_country: 'US',
      last_status_text: 'Red Bluff,96080-9746,Parcel cumently belng delivered', last_update_local: '2024-04-20T05:41:53' });
    expect(result.events!).toHaveLength(11);
    expect(result.events!.at(-1)).toMatchObject({ local_time: '2024-03-23T12:23:13',
      description: 'The goods leave Shenzhen Kuaiyan Freight Center, and the goods have arrived at the site' });
    expect(result.events!.every((event) => event.time === undefined)).toBe(true);
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});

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
const SAMPLE = '588124960';
const own = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const page = (number = UNKNOWN) => new Response(shared('list.html').replaceAll('YHGJWL9999S998', number),
  { headers: { 'content-type': 'text/html;charset=utf-8', 'set-cookie': SESSION } });
const xml = (body: string) => new Response(body, { headers: { 'content-type': 'text/xml;charset=UTF-8' } });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const unknownReplies = () => vi.fn<typeof fetch>().mockResolvedValueOnce(page())
  .mockResolvedValueOnce(xml(shared('not-found.xml').replaceAll('YHGJWL9999S997', UNKNOWN)));

describe('SJX International Logistics', () => {
  it('takes the forwarder’s names, claims no shape and reads the number out of a link to its tracker', () => {
    for (const name of ['SJX International Logistics', 'SJX', '顺捷兴', '顺捷兴国际物流', '深圳市顺捷兴国际物流有限公司']) expect(carrierIdFromName(name), name).toBe('sjx-express');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('sjx-express');
    expect(parseTrackingInput(`https://sjx.kingtrans.cn/WebTrack?action=list&language=en&istrack=false&bills=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'sjx-express' });
  });

  it('asks its own Kingtrans tracker in the session the list page opens, and reads a bare track as not found', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['https://sjx.kingtrans.cn/WebTrack?action=list', 'POST'], ['https://sjx.kingtrans.cn/WebTrack?action=repeat', 'POST'],
    ]);
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ headers: { Cookie: 'JSESSIONID=SYNTHETIC0123456789ABCDEF' } });
    await expect(adapter(environment(unknownReplies())).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads the public test number\'s record, staging a row past the day it opens with', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(page(SAMPLE)).mockResolvedValueOnce(xml(own('record.xml')));
    const result = await adapter(environment(fetcher)).track({ number: SAMPLE });
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: '9月20日：货物已签收',
      last_update_local: '2026-09-20T18:33:02' });
    expect(result.events!.map((event) => [event.local_time, event.location, event.stage])).toEqual([
      ['2026-09-20T18:33:02', '苏州', 'delivered'], ['2026-09-18T23:44:22', '成都', undefined],
    ]);
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});

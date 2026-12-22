import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { parseKingtransRecord } from '../yinghui/kingtrans.js';
import { adapter, TENANT } from './adapter.js';
import { statusMap, yuanhaoSigner, yuanhaoStage } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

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

describe('Manzhouli Yuanhao', () => {
  it('suggests itself, low, for YH, ten digits and CN, the shape 17TRACK gives YuanHao, and asks its tracker in recognition', () => {
    for (const typed of ['YH9999999999CN', 'yh 0000000001 cn']) {
      expect(detectCarrierMatch(typed), typed).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['cse-russia', 'manzhouli-yuanhao'] });
      expect(recognitionAskedCarriers(typed, { countryHint: 'BY' }), typed).toEqual(expect.arrayContaining(['manzhouli-yuanhao', 'cse-russia']));
    }
    // Nine digits are an S10 serial, twelve TipTop's, and anything else stays off the rule.
    for (const typed of ['YH999999999CN', 'YH99999999999CN', 'YH999999999999CN', 'YH9999999999US', 'YHC9999999999CN']) {
      expect(detectCarrierMatch(typed).candidates ?? [], typed).not.toContain('manzhouli-yuanhao');
    }
    expect(detectCarrierMatch('YH999999999999CN')).toMatchObject({ candidates: ['tiptop'] });
  });

  it('takes the forwarder’s names and reads the number out of a link to its tracker', () => {
    for (const name of ['Manzhouli Yuanhao', '元昊经贸', '满洲里元昊', '满洲里元昊经贸有限责任公司', 'YuanHao Logistics']) expect(carrierIdFromName(name), name).toBe('manzhouli-yuanhao');
    expect(detectCarrierMatch(UNKNOWN).candidates ?? []).not.toContain('manzhouli-yuanhao');
    expect(parseTrackingInput(`https://yuanhao.kingtrans.cn/WebTrack?action=list&language=en&istrack=false&bills=${UNKNOWN}`))
      .toMatchObject({ trackingNumber: UNKNOWN, carrier: 'manzhouli-yuanhao' });
  });

  it('asks its own Kingtrans tracker in the session the list page opens, and reads a bare track as not found', async () => {
    const fetcher = unknownReplies();
    await expect(adapter(environment(fetcher)).track({ number: ` ${UNKNOWN.toLowerCase()} ` })).rejects.toMatchObject({ kind: 'not_found' });
    expect(fetcher.mock.calls.map(([url, init]) => [String(url), init?.method])).toEqual([
      ['https://yuanhao.kingtrans.cn/WebTrack?action=list', 'POST'], ['https://yuanhao.kingtrans.cn/WebTrack?action=repeat', 'POST'],
    ]);
    expect(fetcher.mock.calls[1]![1]).toMatchObject({ headers: { Cookie: 'JSESSIONID=SYNTHETIC0123456789ABCDEF' } });
    await expect(adapter(environment(unknownReplies())).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('reads its own rows and CSE’s, who took the parcel, and CSE as the delivery carrier', () => {
    const number = 'YH5050641611CN';
    const result = parseKingtransRecord(readFileSync(new URL('./fixtures/record.xml', import.meta.url), 'utf8'), number, TENANT);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map', signed_by: 'Иванов',
      delivery_carrier: 'cse-russia', destination_country: 'RU', last_update: '2025-05-23T14:22:30+03:00', last_update_local: '2025-05-23T14:22:30' });
    // CSE's scan and Yuanhao's of the same minute in Guangzhou, on two clocks.
    expect(result.events!.slice(15, 17).map((event) => [event.local_time, event.time, event.time_zone])).toEqual([
      ['2025-05-09T14:12:41', undefined, undefined], ['2025-05-09T09:12:40', '2025-05-09T09:12:40+03:00', 'Europe/Moscow']]);
    expect(result.events!.map((event) => event.stage)).toEqual(['delivered', 'out_for_delivery', 'out_for_delivery', 'in_transit',
      'in_transit', 'in_transit', 'customs', ...Array<string>(11).fill('in_transit'), 'registered']);
    expect(result.events!.every((event) => event.stage_source === 'carrier_map')).toBe(true);
    expect(deliveryHandoff('manzhouli-yuanhao', number, result)).toMatchObject({ carrier: 'cse-russia', number });
  });

  it('maps every listed wording, and a row CSE closes without a name', () => {
    for (const { wording, stage } of statuses.entries) {
      expect(yuanhaoStage(wording), wording).toEqual({ stage, source: 'carrier_map' });
      expect(statusMap.stage(null, wording), wording).toBe(stage);
    }
    expect(yuanhaoStage('距离口岸450KM до границы 450 км')?.stage).toBe('in_transit');
    expect(yuanhaoSigner('Доставка успешно выполнена')).toBeUndefined();
    expect(yuanhaoSigner('Доставка успешно выполнена (11.07.2025 15:17:09)')).toBeUndefined();
    expect(yuanhaoSigner('Груз передан на доставку')).toBeUndefined();
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});

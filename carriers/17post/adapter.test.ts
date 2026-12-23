import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseKingtransRecord } from '../yinghui/kingtrans.js';
import { adapter, TENANT } from './adapter.js';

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

  it('reads the export papers written at the destination as no movement, and lends their clock to no scan', () => {
    const number = 'EQTGH9999999901';
    const finished = (rows: [string, string, string][]) => finishAdapterAnswer('17post', parseKingtransRecord(
      `<xdoc><xout><track billid="${number}" transbillid="${number}" countryEn="GHANA">${rows.map(([date, place, text]) =>
        `<trackitem sdate="${date}" place="${place}" intro="${text}" />`).join('')}</track></xout></xdoc>`, number, TENANT));
    const rows: [string, string, string][] = [
      ['2026-10-12 13:40:00', '', 'Flight departed'],
      ['2026-10-07 16:15:00', '', 'Waiting for flight arrangements'],
      ['2026-10-03 11:25:00', 'Accra - GHANA', 'Shipment Finalised'],
      ['2026-10-03 11:25:00', 'Accra - GHANA', 'Documentation Prepared'],
      ['2026-10-03 09:00:00', 'ShenZhen Hub', 'Left Shenzhen Warehouse'],
      ['2026-10-02 20:00:00', 'ShenZhen Hub', 'Received in Shenzhen Warehouse'],
    ];
    expect(finished(rows).events!.map(({ time, time_zone_basis, description, stage }) => [time, time_zone_basis, description, stage])).toEqual([
      ['2026-10-12T13:40:00+08:00', 'neighbour', 'Flight departed', 'in_transit'],
      ['2026-10-07T16:15:00+08:00', 'neighbour', 'Waiting for flight arrangements', 'in_transit'],
      ['2026-10-03T11:25:00+00:00', 'place', 'Shipment Finalised', 'in_transit'],
      ['2026-10-03T11:25:00+00:00', 'place', 'Documentation Prepared', 'in_transit'],
      ['2026-10-03T09:00:00+08:00', 'place', 'Left Shenzhen Warehouse', 'in_transit'],
      ['2026-10-02T20:00:00+08:00', 'place', 'Received in Shenzhen Warehouse', 'accepted'],
    ]);
    // As the newest scans, they leave the parcel in transit.
    expect(finished(rows.slice(2))).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
  });

  it('sends nothing for a number the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['', `${UNKNOWN},${UNKNOWN}`, 'x'.repeat(41)]) {
      await expect(adapter(environment(fetcher)).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});

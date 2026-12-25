import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { parseAvantageReply } from '../aloha-air-cargo/avantage.js';
import { adapter, TENANT } from './adapter.js';
import { statusMap } from './status.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
const NUMBER = '34520260306';
const UNKNOWN = '34512345675';
const parse = (body: string, number = NUMBER, now = Date.parse('2026-03-12T00:00:00Z')) => parseAvantageReply(TENANT, body, number, now);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Northern Air Cargo', () => {
  it('reads the statuses newest first, and a delivery of part of the pieces as waiting for collection', () => {
    const result = parse(found);
    expect(result.events!.map(({ local_time, provider_code, location, stage }) => [local_time, provider_code, location, stage])).toEqual([
      ['2026-03-10T10:45:00', 'DLV', 'BET', 'delivered'],
      ['2026-03-10T08:00:00', 'NFD', undefined, 'ready_for_pickup'],
      ['2026-03-09T19:20:00', 'RCF', 'BET', 'in_transit'],
      ['2026-03-09T18:38:00', 'FAR', 'BET', 'in_transit'],
      ['2026-03-09T17:15:00', 'DEP', 'ANC', 'in_transit'],
      ['2026-03-09T15:40:00', 'MAN', 'ANC', undefined],
      ['2026-03-09T11:25:00', 'RCS', 'ANC', 'accepted'],
      ['2026-03-09T09:10:00', 'BKD', 'ANC', 'registered'],
    ]);
    expect(result.weight_kg).toBe(290.299);
    expect(result.events![0]!.description).toBe('2 piece(s) [260 lb] delivered to BET');
    // Two of the waybill's five pieces delivered: the notice leads until the rest are.
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', provider_code: 'NFD',
      last_status_text: '5 piece(s) [640 lb] customer notified', last_update: null, last_update_local: '2026-03-10T08:00:00' });
    const all = found.replace('2 piece(s) [260 lb] delivered', '5 piece(s) [640 lb] delivered');
    expect(parse(all)).toMatchObject({ status: 'delivered', current_stage: 'delivered', provider_code: 'DLV' });
    expect(statusMap.stage('NFD', 'synthetic')).toBe('ready_for_pickup');
    expect(statusMap.gaps.map(({ code }) => code)).toEqual(['MAN', 'TRM']);
  });

  it('reads the empty table its page gives as not found, and a named waybill without statuses as no history', () => {
    expect(() => parse(missing, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const named = missing.replace('<td id="awbresponse"/>', `<td id="awbresponse">${NUMBER}</td>`);
    expect(() => parse(named)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
    expect(() => parse(found.replace(`>${NUMBER}</td>`, '>34520260310</td>'))).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // A date without a year is the latest such day up to the day after the read in Anchorage.
    const yearless = parse(found.replaceAll('09MAR26', '09MAR').replaceAll('10MAR26', '10MAR'), NUMBER, Date.parse('2026-03-10T06:00:00Z'));
    expect(yearless.events!.map(({ local_time }) => local_time?.slice(0, 4))).toEqual(['2026', '2026', '2026', '2026', '2026', '2026', '2026', '2026']);
  });

  it('posts the waybill to its own theme\'s script and takes only its own prefix', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '345-1234 5675' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(UNKNOWN)).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://www.nac.aero/wp-content/themes/avantage-nac/awb.php');
    expect(init).toMatchObject({ method: 'POST', headers: expect.objectContaining({ Referer: 'https://www.nac.aero/shipment-tracking/' }) });
    expect(String(init!.body)).toBe(`s=&airwaybillnumber=${UNKNOWN}`);
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(NUMBER)).resolves.toMatchObject({ known: true });
    for (const number of ['68712345675', '34512345670', '3451234567']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const failed = vi.fn<typeof fetch>().mockResolvedValue(new Response('Something went wrong', { status: 200 }));
    await expect(adapter(environment(failed)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});

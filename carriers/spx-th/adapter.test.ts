import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, SPX_TH_API } from './adapter.js';
import { normalizeSpxThNumber, parseSpxTh } from './parser.js';
import { spxThStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

// A standalone order: its reply names its SPX number and its Shopee number.
const DELIVERED = 'SPXTH26000000002C';
const DELIVERED_SLS = 'TH260000000002B';
// A parcel from abroad, which Thailand's lookup finds only by its SPX number.
const IN_TRANSIT = 'SPXTH26000000001A';
const IN_TRANSIT_SLS = 'TH260000000001A';
const UNKNOWN = 'SPXTH26000000003D';

type Row = Record<string, unknown>;
type Tracking = Row & { records: Row[] };
type Reply = Row & { data: Row & { sls_tracking_info: Tracking } };

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8')) as Reply;
const reply = (body: unknown, init: ResponseInit = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body),
  { ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const carrier = (fetcher: typeof fetch) => adapter({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('SPX Express Thailand HTTP adapter', () => {
  it('asks the Thai tracker’s lookup for the whole number in Thai', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(fixture('in-transit')));
    await expect(carrier(fetcher).track({ number: 'spxth 2600-0000-001a' })).resolves.toMatchObject({ current_stage: 'customs' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`https://spx.co.th/shipment/order/open/order/get_order_info?spx_tn=${IN_TRANSIT}&language_code=th`);
    expect(String(url).startsWith(SPX_TH_API)).toBe(true);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal) });
  });

  it('files a parcel at Thai customs under customs, and keeps the places of SPX’s facilities abroad', () => {
    const result = parseSpxTh(fixture('in-transit'), IN_TRANSIT);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'customs', current_stage_source: 'carrier_map',
      last_status_text: 'พัสดุถึงที่ทำการศุลกากร ประเทศไทยแล้ว อยู่ระหว่างการตรวจสอบของหน่วยงาน', last_update: '2026-05-19T18:40:00Z' });
    expect(result.events!.map((event) => [event.provider_code, event.stage, event.location ?? null])).toEqual([
      ['F360', 'customs', 'SAMPLE BORDER'],
      ['F341', 'in_transit', 'SampleCity'],
      ['F339', 'in_transit', 'SampleCity'],
      ['F300', 'in_transit', 'SampleCity'],
      ['F200', 'in_transit', 'SampleCity'],
      ['F000', 'registered', null],
    ]);
  });

  it('binds a standalone order by either of its numbers, without the driver who collects it, its reference or estimate', () => {
    const result = parseSpxTh(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'พัสดุถูกจัดส่งสำเร็จแล้ว',
      delivered_at: '2026-05-18T22:40:00Z' });
    expect(result.events!.map((event) => [event.provider_code, event.location ?? null])).toEqual([
      ['F980', 'ตัวอย่าง'], ['F600', 'ตัวอย่าง'], ['F599', 'ตัวอย่าง'], ['F510', 'SOCX'],
      ['F098', 'ร้านตัวอย่าง'], ['F000', null],
    ]);
    expect(result.events![0]).toEqual({ time: '2026-05-18T22:40:00Z', location: 'ตัวอย่าง', description: 'พัสดุถูกจัดส่งสำเร็จแล้ว', provider_code: 'F980',
      stage: 'delivered', stage_source: 'carrier_map' });
    expect(JSON.stringify(result)).not.toMatch(/คนขับ|0800000000|REF-0000|ถนน|"eta|edd/);
    expect(parseSpxTh(fixture('delivered'), DELIVERED_SLS)).toEqual(result);
    // Another SPX number is another order.
    expect(() => parseSpxTh(fixture('delivered'), 'SPXTH26000000009Z'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: 'SPX Express Thailand answered for another shipment' }));
  });

  it('places a scan in the district its line or its station names, not at SPX’s code', () => {
    const order = fixture('delivered');
    const row = (code: string) => order.data.sls_tracking_info.records.find((record) => record.tracking_code === code)!;
    const place = (code: string) => {
      const event = parseSpxTh(order, DELIVERED).events!.find(({ provider_code }) => provider_code === code)!;
      return [event.location, event.description];
    };
    row('F510').description = 'พัสดุถึงศูนย์คัดแยกสินค้า: SOCXอำเภอตัวอย่าง [SPX Express]';
    expect(place('F510')).toEqual(['อำเภอตัวอย่าง', 'พัสดุถึงศูนย์คัดแยกสินค้า: SOCXอำเภอตัวอย่าง [SPX Express]']);
    row('F510').description = 'พัสดุถึงศูนย์คัดแยกสินค้า: SOCXเขตตัวอย่าง [SPX Express]';
    expect(place('F510')[0]).toBe('เขตตัวอย่าง');
    expect(place('F599')).toEqual(['ตัวอย่าง', 'พัสดุถึงสาขาปลายทาง: HCTO-A - ตัวอย่าง']);
    (row('F599').current_location as Row).location_name = 'HCTO - ตัวอย่าง';
    expect(place('F599')[0]).toBe('ตัวอย่าง');
    // A partner's shop keeps its name.
    expect(place('F098')[0]).toBe('ร้านตัวอย่าง');
  });

  it('names the courier of an order SPX ships on its own, whose rows give them as the operator', () => {
    const order = fixture('delivered');
    const round = order.data.sls_tracking_info.records.find((row) => row.tracking_code === 'F600');
    Object.assign(round!, { operator: 'ผู้ส่ง ตัวอย่าง', operator_phone: '+66800000001' });
    const result = parseSpxTh(order, DELIVERED);
    expect(result).toMatchObject({ courier_name: 'ผู้ส่ง ตัวอย่าง', courier_phone: '+66800000001' });
    expect(viewerText(result)).not.toMatch(/ผู้ส่ง ตัวอย่าง|66800000001/);
    expect(parseSpxTh(fixture('delivered'), DELIVERED)).not.toHaveProperty('courier_name');
  });

  it('reads the day an order SPX ships on its own is expected, and none for a parcel from abroad', () => {
    const order = fixture('delivered');
    order.data.sls_tracking_info.records.shift();
    expect(parseSpxTh(order, DELIVERED)).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-05-19' });
    expect(parseSpxTh(order, DELIVERED)).not.toHaveProperty('expected_delivery_from');
    expect(parseSpxTh(fixture('in-transit'), IN_TRANSIT)).not.toHaveProperty('expected_delivery');
  });

  it('keeps an unknown SPX number, a Shopee number it cannot find, a gateway page and a broken reply apart', async () => {
    const lookup = (number: string, body: unknown, init?: ResponseInit) =>
      carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body, init))).track({ number });
    await expect(lookup(UNKNOWN, fixture('not-found'))).rejects.toMatchObject({ kind: 'not_found' });
    // A Shopee number it does not find may belong to a parcel from abroad, found only by its SPX number.
    await expect(lookup('TH260000000003D', fixture('not-found'))).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    await expect(lookup(UNKNOWN, '<html><title>Verify</title></html>', { headers: { 'Content-Type': 'text/html' } })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(lookup(UNKNOWN, '{"retcode":0,')).rejects.toMatchObject({ kind: 'schema' });
    await expect(lookup('TH260000000009Z', fixture('in-transit'))).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('confirms a Shopee number the tracker finds, and leaves one it misses unanswered', async () => {
    const recognize = (number: string, body: unknown) =>
      carrier(vi.fn<typeof fetch>().mockResolvedValue(reply(body))).recognize!(number, { budgetMs: 3000 });
    await expect(recognize(DELIVERED_SLS, fixture('delivered'))).resolves.toMatchObject({ known: true });
    // A parcel from abroad is found only by its SPX number, so the miss proves nothing.
    await expect(recognize('TH260000000003D', fixture('not-found'))).rejects.toMatchObject({ kind: 'indeterminate', reason: 'portal_not_found' });
    await expect(recognize(UNKNOWN, fixture('not-found'))).resolves.toEqual({ known: false });
    const fetcher = vi.fn<typeof fetch>();
    await expect(carrier(fetcher).recognize!('TH26000000001', {})).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
    expect(recognitionAskedCarriers(IN_TRANSIT_SLS)).toEqual(['spx-th']);
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance']] as const)('preserves HTTP %s as %s', async (status, kind) => {
    await expect(carrier(vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status }))).track({ number: IN_TRANSIT }))
      .rejects.toMatchObject({ kind });
  });

  it('rejects numbers SPX Thailand does not issue without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['SPXTH2600000001A', 'SPXVN26000000001A', 'TH26000000001', 'TH260000000001AB']) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
    expect(normalizeSpxThNumber('TH260000000001')).toBe('TH260000000001');
    expect(normalizeSpxThNumber('th 2600 0000 0001 a')).toBe(IN_TRANSIT_SLS);
  });

  it('routes an SPX Thailand number to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(fixture('delivered')));
    await expect(createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED }, { budgetMs: 3000 }))
      .resolves.toMatchObject({ carrier: 'spx-th', source: 'spx-th', result: { current_stage: 'delivered' } });
    expect(detectCarrierMatch(IN_TRANSIT_SLS)).toMatchObject({ confidence: 'low', candidates: expect.arrayContaining(['spx-th']) });
  });
});

describe('SPX Express Thailand status vocabulary', () => {
  it('records every code and wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries as { code: string; wording: string; stage: string }[]) {
      expect(statusMap.stage(entry.code, entry.wording.toLowerCase()), entry.code).toBe(entry.stage);
      expect(spxThStage(entry.code, entry.wording)?.stage, entry.code).toBe(entry.stage);
    }
    expect(statusMapAnswer({ carrier: 'spx-th', providerCode: 'F360', description: 'พัสดุถึงที่ทำการศุลกากร' }))
      .toEqual({ kind: 'mapped', stage: 'customs' });
    expect(statusMapAnswer({ carrier: 'spx-th', providerCode: 'A103', description: 'พัสดุของคุณอยู่ระหว่างการจัดเตรียมเพื่อมอบหมายให้กับเจ้าหน้าที่ขนส่ง' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
  });
});

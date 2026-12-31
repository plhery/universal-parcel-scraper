import { DateTime } from 'luxon';
import { describe, expect, it, vi } from 'vitest';
import { finishAdapterAnswer } from '../../core/adapter/run.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import type { Stage } from '../../core/status/index.js';
import { TrawlClient, type TrawlCapturedResponse } from '../../core/transport/trawl.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, HUAHAN_TRACKING, HuahanTracker, parseHuahanCapture, solveHuahanQuestion } from './adapter.js';
import { parseHuahan } from './parser.js';
import { huahanStage } from './status.js';

const NUMBER = 'HHWAA0000000001YQ';
const fixture = () => ({ ask: 1, data: [{ Code: NUMBER, Error_code: '0000', Status: 'Delivered',
  Shipper_Hawbcode: 'PRIVATE', Local_Carrier: 'CAINIAO', Local_Number: 'DOFR9999999999980HD', Country_code: 'FR', Detail: [
    { Occur_date: '2026-01-03 12:15:00', Status: 'CC', Comment: 'The parcel has been successfully delivered.', track_area: 'Destination facility', recipient: 'PRIVATE' },
    { Occur_date: '2026-01-01 10:00:00', Status: 'DF', Comment: 'Departed from origin facility', track_area: 'SHENZHEN' },
  ] }] });
const response = (value: unknown) => Response.json(value);
const init = () => {
  const reply = response({ ask: 1, token: 'synthetic-token' });
  Object.defineProperty(reply, 'url', { value: 'https://www.hh-exp.cn/WebTrack/init.php' });
  reply.headers.set('Set-Cookie', 'PHPSESSID=synthetic; Path=/');
  return reply;
};
function fetcher() {
  return vi.fn<typeof fetch>().mockResolvedValueOnce(init())
    .mockResolvedValueOnce(response({ ask: 1, type: 'text', question: '26 - 18 = ?' }))
    .mockResolvedValueOnce(new Response('ok')).mockResolvedValueOnce(response(fixture()));
}

describe('HuaHan guest tracking', () => {
  it('solves the issued question in one session and binds the complete waybill', async () => {
    const fetch = fetcher();
    const result = await new HuahanTracker({ fetcher: fetch }).fetch(NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', last_update: null, last_update_local: '2026-01-03T12:15:00' });
    expect(result.events).toHaveLength(2);
    expect(result.events![1]).toMatchObject({ local_time: '2026-01-01T10:00:00', provider_code: 'DF', stage: 'in_transit' });
    expect(result.events!.every(event => !event.time)).toBe(true);
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    const verify = new URL(String(fetch.mock.calls[2]![0]));
    expect(verify.searchParams.get('token')).toBe('synthetic-token');
    expect(verify.searchParams.get('answer')).toBe('8');
    expect(new URL(String(fetch.mock.calls[1]![0])).pathname).toBe('/WebTrack/tncode.php');
    expect(String(fetch.mock.calls[3]![0])).toBe('https://www.hh-exp.cn/WebTrack/CargoTrackActionPlus.php');
    const request = fetch.mock.calls[3]![1]!;
    expect(request.method).toBe('POST');
    expect(new URLSearchParams(String(request.body)).get('ordernumber')).toBe(NUMBER);
    expect(new Headers(request.headers).get('cookie')).toBe('PHPSESSID=synthetic');
    expect(request.signal).toBeInstanceOf(AbortSignal);
  });

  it('never evaluates code or guesses unsupported challenge types', async () => {
    for (const question of ['1;process.exit() = ?', '1 + 2 + 3 = ?', '1000 + 1 = ?', '1 / 0 = ?', '1 / 2 = ?', null]) {
      expect(() => solveHuahanQuestion(question)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    }
    expect(solveHuahanQuestion('12 × 3 = ?')).toBe('36');
    expect(solveHuahanQuestion('12 / 3 = ?')).toBe('4');
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(init()).mockResolvedValueOnce(response({ ask: 1, type: 'click', question: '1 + 2 = ?' }));
    await expect(new HuahanTracker({ fetcher: fetch }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('names the picture verification, which it does not solve, and reads the hourly cap as a rate limit', async () => {
    const picture = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(init())
      .mockResolvedValueOnce(response({ ask: 1, tip: ['华', '翰'], count: 2, img: 'data:image/webp;base64,AAAA' }));
    await expect(new HuahanTracker({ fetcher: picture }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge', reason: 'click_captcha' });
    expect(picture).toHaveBeenCalledTimes(2);
    const capped = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(response({ ask: 0, msg: '请求次数已达每小时上限，请稍后再试', data: [] }));
    await expect(new HuahanTracker({ fetcher: capped }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(capped).toHaveBeenCalledTimes(1);
  });

  describe('through the browser service', () => {
    let services = 0;
    const captured = (fields: Partial<TrawlCapturedResponse> = {}): TrawlCapturedResponse => ({ url: HUAHAN_TRACKING, status: 200,
      headers: {}, body: JSON.stringify(fixture()), truncated: false, base64Encoded: false, error: null, trackingNumberSubmitted: NUMBER, ...fields });
    const setup = (entries: TrawlCapturedResponse[]) => {
      const trawl = new TrawlClient(`http://browser.test/huahan-${services += 1}`);
      const scrape = vi.spyOn(trawl, 'scrape').mockResolvedValue({ url: '', html: '', cookies: [], userAgent: null,
        tier: 2, statusCode: 200, capturedResponses: entries, raw: {} });
      const picture = () => vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(init())
        .mockResolvedValueOnce(response({ ask: 1, tip: ['华', '翰'], count: 2, img: 'data:image/webp;base64,AAAA' }));
      return { trawl, scrape, picture };
    };

    it('reads the parcel there after the picture, then rests the direct step', async () => {
      const { trawl, scrape, picture } = setup([captured()]);
      const first = picture();
      const result = await new HuahanTracker({ fetcher: first, trawl }).fetch(NUMBER);
      expect(result).toMatchObject({ current_stage: 'delivered' });
      expect(first).toHaveBeenCalledTimes(2);
      expect(scrape.mock.calls[0]![0]).toMatchObject({ url: `https://www.hh-exp.cn/WebTrack/CargoTrack.html?ordernumber=${NUMBER}`,
        skipHttp: true, captureResponses: [HUAHAN_TRACKING] });
      const later = picture();
      await new HuahanTracker({ fetcher: later, trawl }).fetch(NUMBER);
      expect(later).not.toHaveBeenCalled();
      expect(scrape).toHaveBeenCalledTimes(2);
    });

    it('sends the configured proxy with the browser service\'s read, and refuses one that is not an HTTP(S) origin at setup', async () => {
      const proxy = 'http://user:opaque@proxy.invalid:8080';
      const { trawl, scrape, picture } = setup([captured()]);
      const make = (env: Record<string, string>) => adapter({ env, fetcher: picture(), trawl, browserExecutablePath: null, recorder: NOOP_RECORDER });
      await expect(make({ HUAHAN_BROWSER_PROXY_URL: ` ${proxy} ` }).track({ number: NUMBER }, {})).resolves.toMatchObject({ current_stage: 'delivered' });
      expect(scrape.mock.calls[0]![0]).toMatchObject({ proxy });
      for (const bad of ['relay.internal:3128', `${proxy}/path`]) expect(() => make({ HUAHAN_BROWSER_PROXY_URL: bad })).toThrow(TypeError);
      const { trawl: own, scrape: unproxied, picture: shown } = setup([captured()]);
      await adapter({ env: { HUAHAN_BROWSER_PROXY_URL: '  ' }, fetcher: shown(), trawl: own, browserExecutablePath: null, recorder: NOOP_RECORDER })
        .track({ number: NUMBER }, {});
      expect(unproxied.mock.calls[0]![0]).not.toHaveProperty('proxy');
    });

    it('does not ask the browser service after a rate limit', async () => {
      const { trawl, scrape } = setup([captured()]);
      const capped = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(response({ ask: 0, msg: '请求次数已达每小时上限，请稍后再试', data: [] }));
      await expect(new HuahanTracker({ fetcher: capped, trawl }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
      expect(scrape).not.toHaveBeenCalled();
    });

    it('keeps each failure kind of the helper\'s answer', () => {
      expect(() => parseHuahanCapture([], NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge', reason: 'click_captcha' }));
      expect(() => parseHuahanCapture([captured({ trackingNumberSubmitted: 'HHWAA0000000002YQ' })], NUMBER))
        .toThrow(expect.objectContaining({ kind: 'challenge' }));
      expect(() => parseHuahanCapture([captured({ body: JSON.stringify({ ask: 0, msg: '请求次数已达每小时上限' }) })], NUMBER))
        .toThrow(expect.objectContaining({ kind: 'rate_limited' }));
      expect(() => parseHuahanCapture([captured({ body: JSON.stringify({ ask: 0, msg: '没有找到记录', data: [] }) })], NUMBER))
        .toThrow(expect.objectContaining({ kind: 'not_found' }));
      expect(() => parseHuahanCapture([captured({ status: 403, body: null, error: 'HuaHan verification returned a page' })], NUMBER))
        .toThrow(expect.objectContaining({ kind: 'challenge' }));
      expect(() => parseHuahanCapture([captured({ status: 0, body: null, error: 'HuaHan did not answer' })], NUMBER))
        .toThrow(expect.objectContaining({ kind: 'transport' }));
      expect(() => parseHuahanCapture([captured({ body: null, error: 'HuaHan tracking reply is not JSON' })], NUMBER))
        .toThrow(expect.objectContaining({ kind: 'schema' }));
      expect(() => parseHuahanCapture([captured({ body: null, truncated: true })], NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
      expect(() => parseHuahanCapture([captured({ status: 503, body: null })], NUMBER)).toThrow(expect.objectContaining({ status: 503 }));
      expect(parseHuahanCapture([captured()], NUMBER).events).toHaveLength(2);
    });
  });

  it('requires accepted verification before looking up a shipment', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(init())
      .mockResolvedValueOnce(response({ ask: 1, type: 'text', question: '1 + 2 = ?' })).mockResolvedValueOnce(new Response('error'));
    await expect(new HuahanTracker({ fetcher: fetch }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('only treats an explicit absence as not-found', () => {
    expect(() => parseHuahan({ ask: 0, msg: '没有找到记录', data: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseHuahan({ ask: 0, msg: '请先通过滑块验证', data: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseHuahan({ ask: 0, msg: 'too many requests', data: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'rate_limited' }));
    expect(() => parseHuahan({ ask: 0, data: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseHuahan({ ask: 1, data: [] }, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const empty = fixture(); empty.data[0]!.Detail = [];
    expect(() => parseHuahan(empty, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate', name: 'NoHistoryError' }));
  });

  it('rejects unrelated identities, contradictory results and malformed clocks', () => {
    const wrong = fixture(); wrong.data[0]!.Code = 'HHWAA0000000002YQ';
    expect(() => parseHuahan(wrong, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const failed = fixture(); failed.data[0]!.Error_code = '9999';
    expect(() => parseHuahan(failed, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const clock = fixture(); clock.data[0]!.Detail[0]!.Occur_date = '2026-02-30 12:00:00';
    expect(() => parseHuahan(clock, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const duplicate = fixture(); duplicate.data.push(duplicate.data[0]!);
    expect(() => parseHuahan(duplicate, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads HuaHan arranging flights as transit', () => {
    const reply = fixture();
    const wording = 'The shipment is still in the process of arranging flights';
    Object.assign(reply.data[0]!.Detail[0]!, { Status: '', Comment: wording });
    const result = parseHuahan(reply, NUMBER);
    expect(result.events!.find(({ description }) => description === wording)).toMatchObject({
      stage: 'in_transit', stage_source: 'carrier_map',
    });
  });

  it('reads a missed delivery told again the same day without a new round as that attempt', () => {
    const reply = fixture();
    Object.assign(reply.data[0]!, { Status: 'Delivery Attempted' });
    reply.data[0]!.Detail = [
      { Occur_date: '2026-01-03 12:02:00', Status: '', Comment: 'Delivery Attempted, Unfortunately we have not been able to deliver your parcel. Pickup parcelshop delivery after first delivery attempt.', track_area: '' },
      { Occur_date: '2026-01-03 10:15:00', Status: '', Comment: 'Delivery Attempted', track_area: '' },
      { Occur_date: '2026-01-03 09:27:00', Status: 'CB', Comment: 'Out for Delivery, Out for delivery.', track_area: '' },
      ...reply.data[0]!.Detail.slice(1),
    ];
    const result = parseHuahan(reply, NUMBER);
    expect(result.events!.slice(0, 3).map((event) => [event.stage, event.stage_source])).toEqual([
      ['failed_attempt', 'none'], ['failed_attempt', 'carrier_map'], ['out_for_delivery', 'carrier_map']]);
    expect(result).toMatchObject({ current_stage: 'failed_attempt', current_stage_source: 'carrier_map' });
  });

  it('names the carrier of the number a transfer row gives when the partner fields name none', () => {
    const transfer = (local: Record<string, unknown>, comment = '转单:1Z999AA10123456784') => {
      const reply = fixture();
      Object.assign(reply.data[0]!, { Country_code: 'US', ...local });
      reply.data[0]!.Detail.splice(1, 0, { ...reply.data[0]!.Detail[1]!, Status: '', Comment: comment });
      return parseHuahan(reply, NUMBER);
    };
    const handed = transfer({ Local_Carrier: '', Local_Number: 'HZZX000000001' });
    expect(handed).toMatchObject({ delivery_carrier: 'ups', delivery_tracking_number: '1Z999AA10123456784' });
    // The row moves nothing: it keeps the stage of the scan before it.
    const row = handed.events!.findIndex((event) => event.description?.startsWith('转单'));
    expect(handed.events![row]).toMatchObject({ stage: handed.events![row + 1]!.stage, stage_source: 'none' });
    expect(handed.events![row]!.stage).toBeTruthy();
    // A carrier the partner fields name keeps its number; a number no carrier's rules claim at high confidence names none.
    expect(transfer({ Local_Carrier: 'USPS', Local_Number: '9400100000000000000000' }).delivery_carrier).toBe('usps');
    expect(transfer({ Local_Carrier: '', Local_Number: 'HZZX000000001' }, '转单:1Z999AA10123456785')).toMatchObject({
      delivery_tracking_number: 'HZZX000000001' });
    expect(transfer({ Local_Carrier: '', Local_Number: 'HZZX000000001' }, '转单:1Z999AA10123456785').delivery_carrier).toBeUndefined();
  });

  it('names the destination carrier, its number and the destination country', () => {
    expect(parseHuahan(fixture(), NUMBER)).toMatchObject({ destination_country: 'FR', delivery_carrier: 'aliexpress',
      delivery_tracking_number: 'DOFR9999999999980HD' });
    const usps = fixture();
    Object.assign(usps.data[0]!, { Local_Carrier: 'USPS', Local_Number: '9214490000000000000010_D104', Country_code: 'US' });
    expect(parseHuahan(usps, NUMBER)).toMatchObject({ destination_country: 'US', delivery_carrier: 'usps',
      delivery_tracking_number: '9214490000000000000010' });
    // A partner the catalog does not know, or whose rules do not fit the number, keeps only the number.
    const unknown = fixture();
    Object.assign(unknown.data[0]!, { Local_Carrier: 'Sample Couriers', Local_Number: 'SMP12345678' });
    const result = parseHuahan(unknown, NUMBER);
    expect(result.delivery_tracking_number).toBe('SMP12345678');
    expect(result.delivery_carrier).toBeUndefined();
    const none = fixture();
    Object.assign(none.data[0]!, { Local_Carrier: '', Local_Number: NUMBER, Country_code: null });
    expect(parseHuahan(none, NUMBER)).not.toHaveProperty('delivery_tracking_number');
    expect(parseHuahan(none, NUMBER)).not.toHaveProperty('destination_country');
  });

  it("names Geniki Taxydromiki by its steps and leaves out a DHL Express shipment under the same ten digits", () => {
    const parcel = (partner: string, country = 'CY', to = 'CY') => {
      const value = fixture();
      Object.assign(value.data[0]!, { Status: 'Delivered', Local_Carrier: 'DHL', Local_Number: partner, Country_code: to, Detail: [
        { Occur_date: '2026-01-12 11:46:00', Status: '', Comment: 'At Post Office, Arrival at pick up point', track_area: '' },
        { Occur_date: '2026-01-11 15:17:00', Status: 'CC', Comment: 'Delivered', track_area: `SAMPLE TOWN - PL - ${country}` },
        { Occur_date: '2026-01-11 08:27:00', Status: '', Comment: 'Shipment is out with courier for delivery', track_area: `SAMPLE - PUEBLA - ${country}` },
        { Occur_date: '2026-01-10 10:29:00', Status: 'IA', Comment: 'In Transit, Departure from Service Point', track_area: '' },
        { Occur_date: '2026-01-09 13:14:00', Status: '', Comment: 'Shipment picked up', track_area: `EXAMPLE CITY - ${country}` },
        { Occur_date: '2026-01-08 09:27:00', Status: '', Comment: 'Shipment information received', track_area: `EXAMPLE CITY - ${country}` },
        { Occur_date: '2026-01-05 13:44:40', Status: 'JY', Comment: 'Has been given to local carrier', track_area: 'NL' },
        { Occur_date: '2026-01-01 10:58:51', Status: 'DF', Comment: 'Departed from origin facility', track_area: 'SHENZHEN' },
      ] });
      return parseHuahan(value, NUMBER);
    };
    const own = parcel('7000000000', 'MEXICO');
    expect(own).toMatchObject({ current_stage: 'in_transit', last_status_text: 'At Post Office, Arrival at pick up point',
      delivery_carrier: 'geniki-taxydromiki', delivery_tracking_number: '7000000000', destination_country: 'CY' });
    expect(own.events!.map((event) => event.description)).toEqual(['At Post Office, Arrival at pick up point',
      'In Transit, Departure from Service Point', 'Has been given to local carrier', 'Departed from origin facility']);
    expect(deliveryHandoff('huahan', NUMBER, own)).toMatchObject({ carrier: 'geniki-taxydromiki', number: '7000000000' });
    // DHL Express carrying the parcel itself: in the destination country, from the country the parcel landed in, or under a
    // number that is no DHL Express waybill.
    for (const kept of [parcel('7000000000', 'CYPRUS'), parcel('7000000000', 'NETHERLANDS'), parcel('7000000000', 'MEXICO', 'MX'), parcel('70000000000', 'MEXICO')]) {
      expect(kept.events).toHaveLength(8);
    }
    // Ten digits that fail Geniki's check digit name no carrier.
    expect(parcel('7000000001', 'MEXICO')).not.toHaveProperty('delivery_carrier');
  });

  it("leaves out the place USPS's relayed rows repeat after their wording, keeping it as their location", () => {
    const usps = fixture();
    Object.assign(usps.data[0]!, { Local_Carrier: 'USPS', Local_Number: '9214490000000000000010_D104', Country_code: 'US', Detail: [
      { Occur_date: '2026-01-06 06:12:00', Status: 'CB', Comment: 'Departed USPS Facility, CHICAGO IL DISTRIBUTION CENTER', track_area: 'CHICAGO IL DISTRIBUTION CENTER' },
      { Occur_date: '2026-01-05 21:40:00', Status: '', Comment: 'Shipping Label Created, EXAMPLE CITY,IL,60000', track_area: 'EXAMPLE CITY,IL,60000' },
      { Occur_date: '2026-01-04 15:28:22', Status: 'JY', Comment: 'Has been given to local carrier', track_area: 'US' },
      { Occur_date: '2026-01-01 10:00:00', Status: 'DF', Comment: 'Departed from origin facility', track_area: 'SHENZHEN' },
    ] });
    const events = parseHuahan(usps, NUMBER).events!;
    expect(events.slice(0, 2)).toMatchObject([
      { description: 'Departed USPS Facility', location: 'CHICAGO IL DISTRIBUTION CENTER', stage: 'in_transit' },
      { description: 'Shipping Label Created', location: 'EXAMPLE CITY,IL,60000', stage: 'registered' },
    ]);
    expect(events.at(-1)).toMatchObject({ description: 'Departed from origin facility', location: 'SHENZHEN' });
  });

  it('lets a USPS row an earlier release stored with its place repeated take the shorter wording', () => {
    const policy = sameInstantIdentityPolicy('huahan', { supportsScanMatching: true })!;
    const stored = { stage: 'in_transit', description: 'Departed USPS Facility, CHICAGO IL DISTRIBUTION CENTER', location: 'CHICAGO IL DISTRIBUTION CENTER', providerCode: 'CB' };
    const incoming = { ...stored, description: 'Departed USPS Facility' };
    expect(policy.matches!(incoming, stored)).toBe(true);
    expect(policy.matches!(incoming, { ...incoming })).toBe(true);
    for (const other of [{ ...stored, location: 'EXAMPLE IL DISTRIBUTION CENTER' }, { ...stored, providerCode: 'ND' }, { ...stored, description: 'Arrived at USPS Facility, CHICAGO IL DISTRIBUTION CENTER' }]) {
      expect(policy.matches!(incoming, other), JSON.stringify(other)).toBe(false);
    }
  });

  it('places the destination carrier\'s scans after the hand-off in a destination of one zone', () => {
    const relayed = fixture();
    relayed.data[0]!.Detail = [
      { Occur_date: '2026-01-06 11:17:00', Status: 'CC', Comment: 'Delivery Successful, Your shipment has been delivered successfully', track_area: 'SAMPLE TOWN' },
      { Occur_date: '2026-01-05 20:44:00', Status: 'IA', Comment: 'Sorting Center Inbound, Your shipment has arrived at sorting center', track_area: 'Sample Hub' },
      { Occur_date: '2026-01-04 15:28:22', Status: 'JY', Comment: 'Has been given to local carrier', track_area: 'NL' },
      { Occur_date: '2026-01-03 14:59:51', Status: 'LD', Comment: 'Arrived at destination airport', track_area: 'NL' },
      { Occur_date: '2026-01-01 10:00:00', Status: 'DF', Comment: 'Departed from origin facility', track_area: 'SHENZHEN' },
    ];
    const result = parseHuahan(relayed, NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', last_update: '2026-01-06T11:17:00+01:00' });
    expect(result).not.toHaveProperty('last_update_local');
    expect(result.events!.map(event => event.time ?? event.local_time)).toEqual(['2026-01-06T11:17:00+01:00',
      '2026-01-05T20:44:00+01:00', '2026-01-04T15:28:22', '2026-01-03T14:59:51+08:00', '2026-01-01T10:00:00']);
    expect(result.events![2]).toMatchObject({ provider_code: 'JY', stage: 'in_transit', stage_source: 'carrier_map' });
    // A destination of several zones keeps every clock local, but for the arrival at the airport, on Beijing's.
    relayed.data[0]!.Country_code = 'US';
    const several = parseHuahan(relayed, NUMBER);
    expect(several).toMatchObject({ last_update: null, last_update_local: '2026-01-06T11:17:00' });
    expect(several.events!.filter(event => event.time).map(event => event.provider_code)).toEqual(['LD']);
  });

  it("keeps a parcel delivered when the British partner's record of its data comes after the delivery", () => {
    const relayed = fixture();
    Object.assign(relayed.data[0]!, { Status: 'Delivered', Local_Carrier: '', Local_Number: '', Country_code: 'GB' });
    relayed.data[0]!.Detail = [
      { Occur_date: '2026-11-12 22:00:00', Status: '', Comment: 'Shipment Data Processed', track_area: 'GB' },
      { Occur_date: '2026-11-12 19:00:00', Status: 'CC', Comment: 'Delivered', track_area: 'GB' },
      { Occur_date: '2026-11-12 12:00:00', Status: '', Comment: 'Out for Delivery', track_area: 'GB' },
      { Occur_date: '2026-11-11 06:22:06', Status: 'IA', Comment: 'Shipment Received in Depot', track_area: 'Sample Depot' },
    ];
    const result = parseHuahan(relayed, NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(result.events!.map(({ stage, stage_source }) => [stage, stage_source])).toEqual([
      ['delivered', 'none'], ['delivered', 'carrier_map'], ['out_for_delivery', 'carrier_map'], ['in_transit', 'carrier_map']]);
    expect(statusMapAnswer({ carrier: 'huahan', providerCode: null, description: 'Shipment Data Processed' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
  });

  it('reads Landmark Global\'s relay on US Central time, its record of the sender\'s data and everything after the hand-off', () => {
    const relayed = fixture();
    Object.assign(relayed.data[0]!, { Status: 'Out for delivery', Local_Carrier: '', Local_Number: '', Country_code: 'BE' });
    relayed.data[0]!.Detail = [
      { Occur_date: '2026-11-12 05:59:00', Status: 'ND', Comment: 'Out for delivery (On the way)', track_area: 'Sample Town' },
      { Occur_date: '2026-11-09 16:03:00', Status: 'CB', Comment: 'Outgoing scan at facility', track_area: 'Sample Depot' },
      { Occur_date: '2026-11-09 15:57:00', Status: 'CA', Comment: 'Incoming scan at facility', track_area: 'Sample Depot' },
      { Occur_date: '2026-11-09 15:17:40', Status: 'JY', Comment: 'Has been given to local carrier', track_area: 'NL' },
      { Occur_date: '2026-11-07 13:06:49', Status: 'LD', Comment: 'Arrived at destination airport', track_area: 'NL' },
      { Occur_date: '2026-11-01 04:39:00', Status: 'DF', Comment: 'Departed from origin facility', track_area: 'SHENZHEN' },
      { Occur_date: '2026-10-31 08:25:00', Status: '', Comment: 'Processed', track_area: 'Sample Depot' },
      { Occur_date: '2026-10-31 08:25:00', Status: '', Comment: 'Shipment Data Uploaded', track_area: 'Sample Depot' },
      { Occur_date: '2026-10-29 16:27:25', Status: 'IR', Comment: 'Shipment information received', track_area: '' },
    ];
    const result = parseHuahan(relayed, NUMBER);
    // bpost dated the round's start at 12:59 in Brussels and Landmark's record of the data at 14:25.
    expect(result).toMatchObject({ current_stage: 'out_for_delivery', last_update: '2026-11-12T05:59:00-06:00' });
    expect(result.events!.map(event => event.time ?? event.local_time)).toEqual(['2026-11-12T05:59:00-06:00',
      '2026-11-09T16:03:00-06:00', '2026-11-09T15:57:00-06:00', '2026-11-09T15:17:40', '2026-11-07T13:06:49+08:00',
      '2026-11-01T04:39:00', '2026-10-31T08:25:00-05:00', '2026-10-31T08:25:00-05:00', '2026-10-29T16:27:25']);
    expect(result.events![0]).toMatchObject({ local_time: '2026-11-12T05:59:00', time_zone: 'America/Chicago', time_zone_basis: 'carrier' });
    // Landmark's processing of the data, at the minute of its upload and before HuaHan's receipt, moves nothing,
    // and neither row names a place the parcel has been.
    expect(result.events!.slice(6, 8)).toEqual([
      expect.objectContaining({ description: 'Processed', stage: 'registered', stage_source: 'none' }),
      expect.objectContaining({ description: 'Shipment Data Uploaded', stage: 'registered', stage_source: 'carrier_map' }),
    ]);
    for (const event of result.events!.slice(6, 8)) expect(event).not.toHaveProperty('location');
    // Without Landmark's own words, a destination of one zone places the relayed scans, and nothing before the hand-off.
    relayed.data[0]!.Detail = relayed.data[0]!.Detail.filter(scan => !/scan at facility|data uploaded/i.test(scan.Comment));
    expect(parseHuahan(relayed, NUMBER).events!.map(event => event.time ?? event.local_time)).toEqual(['2026-11-12T05:59:00+01:00',
      '2026-11-09T15:17:40', '2026-11-07T13:06:49+08:00', '2026-11-01T04:39:00', '2026-10-31T08:25:00', '2026-10-29T16:27:25']);
  });

  it('reads the destination post\'s posting of the parcel after the hand-off as a hand-over on the way, not the acceptance', () => {
    const posted = fixture();
    Object.assign(posted.data[0]!, { Status: 'In transport', Local_Carrier: '', Local_Number: '', Country_code: 'PL' });
    posted.data[0]!.Detail = [
      { Occur_date: '2026-11-10 03:42:00', Status: 'CA', Comment: 'In transport', track_area: '' },
      { Occur_date: '2026-11-09 20:41:00', Status: 'IA', Comment: 'Posting/collection', track_area: 'Exampletown' },
      { Occur_date: '2026-11-07 07:07:44', Status: 'JY', Comment: 'Has been given to local carrier', track_area: 'NL' },
      { Occur_date: '2026-11-06 14:19:32', Status: 'YG', Comment: 'Import Customs clearance completed', track_area: 'NL' },
      { Occur_date: '2026-11-02 10:16:49', Status: 'DF', Comment: 'Departed from origin facility', track_area: 'SHENZHEN' },
      { Occur_date: '2026-11-02 08:16:49', Status: 'AF', Comment: 'Arrived at origin facility', track_area: 'SHENZHEN' },
    ];
    const events = parseHuahan(posted, NUMBER).events!;
    expect(events[1]).toMatchObject({ description: 'Posting/collection', stage: 'in_transit', stage_source: 'carrier_map' });
    // HuaHan's own receipt before the hand-off stays its acceptance.
    expect(events[5]).toMatchObject({ description: 'Arrived at origin facility', stage: 'accepted' });
  });

  it('reads CTT Express\'s relayed notice of the parcel coming on Madrid\'s clock, before the hand-off', () => {
    const notice = fixture();
    Object.assign(notice.data[0]!, { Status: 'Departed from origin facility', Local_Carrier: 'CTT Express', Country_code: 'ES' });
    notice.data[0]!.Detail = [
      { Occur_date: '2026-01-03 04:20:23', Status: 'DF', Comment: 'Departed from origin facility', track_area: 'SHENZHEN' },
      { Occur_date: '2026-01-02 04:47:04', Status: 'AF', Comment: 'Arrived at origin facility', track_area: 'SHENZHEN' },
      { Occur_date: '2026-01-01 21:51:00', Status: '', Comment: 'Pendiente de recepción en CTT Express', track_area: '' },
      { Occur_date: '2026-01-01 14:51:15', Status: 'IR', Comment: 'Shipment information received', track_area: '' },
    ];
    const events = parseHuahan(notice, NUMBER).events!;
    expect(events[2]).toMatchObject({ local_time: '2026-01-01T21:51:00', time: '2026-01-01T21:51:00+01:00',
      time_zone: 'Europe/Madrid', time_zone_basis: 'carrier', stage: 'registered' });
    expect(events.filter(event => event.time)).toHaveLength(1);
    notice.data[0]!.Detail = notice.data[0]!.Detail.slice(2);
    expect(parseHuahan(notice, NUMBER)).toMatchObject({ last_update: '2026-01-01T21:51:00+01:00', current_stage: 'registered' });
    // CTT Express's Spanish notice keeps Madrid's clock on a parcel bound for Portugal too: read so, it fell minutes after
    // HuaHan's arrival scan, as on parcels bound for Spain, and an hour later on Lisbon's.
    notice.data[0]!.Country_code = 'PT';
    expect(parseHuahan(notice, NUMBER)).toMatchObject({ last_update: '2026-01-01T21:51:00+01:00' });
  });

  it('reads DHL Paket\'s rows relayed before the hand-off on Germany\'s clock', () => {
    const relayed = fixture();
    Object.assign(relayed.data[0]!, { Status: 'Flight departures', Local_Carrier: 'DHL', Country_code: 'DE' });
    relayed.data[0]!.Detail = [
      { Occur_date: '2026-01-04 17:30:00', Status: '', Comment: 'Flight departures', track_area: '' },
      { Occur_date: '2026-01-02 13:40:00', Status: '', Comment: 'The shipment is in transit to DHL', track_area: '' },
      // DHL's own row of this step ("Neue Zustellanschrift: Packstation") came at this wall clock in Germany.
      { Occur_date: '2026-01-02 07:11:00', Status: '', Comment: 'The recipient has selected a Packstation as the new delivery address.', track_area: '' },
      { Occur_date: '2026-01-02 00:51:00', Status: '', Comment: 'The instruction data for this shipment have been provided by the sender to DHL electronically', track_area: '' },
      { Occur_date: '2026-01-01 23:10:00', Status: 'AF', Comment: 'Arrived at origin facility', track_area: 'SHENZHEN' },
    ];
    const events = parseHuahan(relayed, NUMBER).events!;
    expect(events.map((event) => event.time ?? null)).toEqual([
      null, '2026-01-02T13:40:00+01:00', '2026-01-02T07:11:00+01:00', '2026-01-02T00:51:00+01:00', null]);
    expect(events[1]).toMatchObject({ local_time: '2026-01-02T13:40:00', time_zone: 'Europe/Berlin', time_zone_basis: 'carrier' });
  });

  it("reads Evri's rows relayed on the line to Britain on Britain's clock", () => {
    const relayed = fixture();
    Object.assign(relayed.data[0]!, { Status: 'Received by airport of Origin', Local_Carrier: 'Evri', Country_code: 'GB' });
    relayed.data[0]!.Detail = [
      { Occur_date: '2026-01-04 00:26:00', Status: 'IA', Comment: 'Weve collected your parcel', track_area: '' },
      { Occur_date: '2026-01-03 23:07:22', Status: 'AP', Comment: 'Received by airport of Origin', track_area: 'HONG KONG' },
      { Occur_date: '2026-01-03 06:07:00', Status: '', Comment: 'Parcel accepted by Evri gateway', track_area: '' },
      { Occur_date: '2026-01-02 20:25:00', Status: '', Comment: 'Were expecting your parcel to arrive with us soon and well update your tracking once weve received it', track_area: '' },
      { Occur_date: '2026-01-03 04:20:00', Status: 'AF', Comment: 'Arrived at origin facility', track_area: 'SHENZHEN' },
    ];
    const events = parseHuahan(relayed, NUMBER).events!;
    expect(events.map((event) => event.time ?? null)).toEqual(['2026-01-04T00:26:00+00:00', null, '2026-01-03T06:07:00+00:00',
      '2026-01-02T20:25:00+00:00', null]);
    expect(events[0]).toMatchObject({ time_zone: 'Europe/London', time_zone_basis: 'carrier', stage: 'in_transit' });
    expect(events[2]).toMatchObject({ local_time: '2026-01-03T06:07:00', time_zone: 'Europe/London', stage: 'in_transit' });
    expect(events[3]).toMatchObject({ stage: 'registered' });
  });

  it.each([['CA', 'Electronic information submitted by shipper', '-05:00', 'America/Toronto'],
    ['PL', 'Electronic item data received', '+01:00', 'Europe/Warsaw'],
    ['DK', 'Forsendelse er oprettet, afventer registrering', '+01:00', 'Europe/Copenhagen']])(
    "reads the %s last mile's record of the sender's data on its own clock", (country, notice, offset, zone) => {
      const relayed = fixture();
      Object.assign(relayed.data[0]!, { Status: 'Departed from origin facility', Local_Carrier: '', Local_Number: '', Country_code: country });
      relayed.data[0]!.Detail = [
        { Occur_date: '2026-01-04 11:20:00', Status: 'DF', Comment: 'Departed from origin facility', track_area: 'SHENZHEN' },
        { Occur_date: '2026-01-03 08:14:00', Status: '', Comment: notice, track_area: '' },
        { Occur_date: '2026-01-03 14:05:30', Status: 'AF', Comment: 'Arrived at origin facility', track_area: 'SHENZHEN' },
      ];
      const events = parseHuahan(relayed, NUMBER).events!;
      expect(events.map((event) => event.time ?? null)).toEqual([null, `2026-01-03T08:14:00${offset}`, null]);
      expect(events[1]).toMatchObject({ local_time: '2026-01-03T08:14:00', time_zone: zone, time_zone_basis: 'carrier', stage: 'registered' });
    });

  it("reads GOFO's label without a place on GOFO's clock, and USPS's notice at midnight as its day", () => {
    const relayed = fixture();
    Object.assign(relayed.data[0]!, { Status: 'Departed from origin facility', Local_Carrier: '', Local_Number: '', Country_code: 'US' });
    relayed.data[0]!.Detail = [
      { Occur_date: '2026-01-04 11:20:00', Status: 'DF', Comment: 'Departed from origin facility', track_area: 'SHENZHEN' },
      { Occur_date: '2026-01-03 04:31:00', Status: '', Comment: 'Shipping Label Created', track_area: '' },
      { Occur_date: '2026-01-03 04:31:00', Status: '', Comment: 'Shipping Label Created', track_area: 'Chicago, IL' },
      { Occur_date: '2026-01-03 00:00:00', Status: '', Comment: 'Pre-Shipment Info Sent to USPS', track_area: '' },
      { Occur_date: '2026-01-02 09:10:00', Status: '', Comment: 'Pre-Shipment Info Sent to USPS', track_area: '' },
      { Occur_date: '2026-01-02 00:00:00', Status: '', Comment: 'Pre-Shipment, USPS Awaiting Item', track_area: 'US' },
    ];
    const events = parseHuahan(relayed, NUMBER).events!;
    expect(events[1]).toMatchObject({ time: '2026-01-03T04:31:00-08:00', local_time: '2026-01-03T04:31:00', time_zone: 'America/Los_Angeles',
      time_zone_basis: 'carrier', stage: 'registered' });
    expect(events.slice(2).map((event) => [event.time, event.local_time])).toEqual([
      [undefined, '2026-01-03T04:31:00'], [undefined, '2026-01-03'], [undefined, '2026-01-02T09:10:00'], [undefined, '2026-01-02']]);
    expect(events.at(-1)).toMatchObject({ stage: 'registered', stage_source: 'carrier_map' });
  });

  it('holds back the start of the import clearance, which HuaHan lists ahead, until it is due', () => {
    const ahead = fixture();
    Object.assign(ahead.data[0]!, { Status: 'Import Customs clearance started', Local_Carrier: '', Local_Number: '', Country_code: 'NL' });
    const digits = (hours: number, zone: string) => DateTime.now().plus({ hours }).setZone(zone).toFormat('yyyy-MM-dd HH:mm:ss');
    ahead.data[0]!.Detail = [
      { Occur_date: digits(-1, 'Asia/Shanghai'), Status: 'LD', Comment: 'Arrived at destination airport', track_area: 'NL' },
      { Occur_date: digits(3, 'Europe/Amsterdam'), Status: 'QG', Comment: 'Import Customs clearance started', track_area: 'NL' },
      { Occur_date: digits(-14, 'Asia/Hong_Kong'), Status: 'QF', Comment: 'Departed from airport of Origin', track_area: 'HK' },
    ];
    const instance = adapter({ fetcher: vi.fn<typeof fetch>(), trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    const result = finishAdapterAnswer('huahan', parseHuahan(ahead, NUMBER), instance.plannedScans);
    expect(result.events!.map((event) => event.provider_code)).toEqual(['LD', 'QF']);
    expect(result).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Arrived at destination airport' });
  });

  it("reads Posta Romana's arrival from abroad, which Landmark Global takes for UTC, at the post's own digits", () => {
    const relayed = fixture();
    Object.assign(relayed.data[0]!, { Status: 'In transit', Local_Carrier: '', Local_Number: '', Country_code: 'RO' });
    relayed.data[0]!.Detail = [
      { Occur_date: '2026-01-09 05:10:00', Status: '', Comment: 'Your shipment has arrived at the postal operator of the country of destination and will be delivered in the coming days.', track_area: '' },
      { Occur_date: '2026-01-07 14:20:00', Status: '', Comment: 'Arrival from abroad', track_area: 'Romania' },
      { Occur_date: '2026-01-05 09:30:00', Status: 'IA', Comment: 'Departure to country of destination', track_area: 'Belgium' },
      { Occur_date: '2026-01-04 21:15:00', Status: 'CB', Comment: 'Outgoing scan at facility', track_area: 'Sample Depot' },
      { Occur_date: '2026-01-04 18:17:40', Status: 'JY', Comment: 'Has been given to local carrier', track_area: 'NL' },
    ];
    const times = (country: string) => {
      relayed.data[0]!.Country_code = country;
      return parseHuahan(relayed, NUMBER).events!.slice(0, 3).map((event) => event.time);
    };
    // 14:20 in Chicago is 20:20 UTC, Posta Romana's 20:20 in Bucharest. The rows around it are at the post's instants.
    expect(times('RO')).toEqual(['2026-01-09T05:10:00-06:00', '2026-01-07T20:20:00+02:00', '2026-01-05T09:30:00-06:00']);
    expect(times('BE')[1]).toBe('2026-01-07T14:20:00-06:00');
  });

  it('reads the flight, clearance and destination milestones by their codes', () => {
    const journey = fixture();
    journey.data[0]!.Detail = [
      { Occur_date: '2026-01-09 12:15:00', Status: 'CC', Comment: 'Delivered, Parcel was delivered successfully', track_area: '' },
      { Occur_date: '2026-01-09 05:44:00', Status: 'CB', Comment: 'Out for Delivery, Parcel is at courier, delivery expected soon.', track_area: '' },
      { Occur_date: '2026-01-07 20:38:00', Status: 'IA', Comment: 'In Transit', track_area: '' },
      { Occur_date: '2026-01-06 14:03:50', Status: 'YG', Comment: 'Import Customs clearance completed', track_area: 'NL' },
      { Occur_date: '2026-01-06 09:34:00', Status: 'LD', Comment: 'Arrived at destination airport', track_area: 'NL' },
      { Occur_date: '2026-01-06 06:34:00', Status: 'QG', Comment: 'Import Customs clearance started', track_area: 'NL' },
      { Occur_date: '2026-01-05 16:35:58', Status: 'QF', Comment: 'Departed from airport of Origin', track_area: 'HK' },
      { Occur_date: '2026-01-05 12:09:12', Status: 'AP', Comment: 'Received by airport of Origin', track_area: 'HK' },
      { Occur_date: '2026-01-03 12:54:49', Status: 'BG', Comment: 'Export customs clearance completed', track_area: 'HK' },
      { Occur_date: '2026-01-03 06:54:41', Status: 'GG', Comment: 'Transfer to Origin airport', track_area: 'CN' },
    ];
    const result = parseHuahan(journey, NUMBER);
    expect(result.current_stage).toBe('delivered');
    expect(result.events!.map(event => event.stage)).toEqual(['delivered', 'out_for_delivery', 'in_transit',
      'in_transit', 'customs', 'in_transit', 'in_transit', 'in_transit', 'in_transit', 'in_transit']);
    expect(result.events!.filter(event => event.stage_source === 'carrier_map').map(event => event.provider_code))
      .toEqual(['CC', 'CB', 'IA', 'YG', 'QG', 'LD', 'QF', 'AP', 'BG', 'GG']);
  });

  it('reads the arrival at the destination airport on Beijing\'s clock, and the clearance after it on the airport\'s', () => {
    const journey = fixture();
    journey.data[0]!.Detail = [
      { Occur_date: '2026-01-06 14:03:50', Status: 'YG', Comment: 'Import Customs clearance completed', track_area: 'NL' },
      { Occur_date: '2026-01-06 09:34:00', Status: 'LD', Comment: 'Arrived at destination airport', track_area: 'NL' },
      { Occur_date: '2026-01-06 06:34:00', Status: 'QG', Comment: 'Import Customs clearance started', track_area: 'NL' },
      { Occur_date: '2026-01-05 16:35:58', Status: 'QF', Comment: 'Departed from airport of Origin', track_area: 'HK' },
    ];
    const events = parseHuahan(journey, NUMBER).events!;
    // The clearance starts four hours after the arrival, at 06:34 in Amsterdam.
    expect(events[2]).toMatchObject({ local_time: '2026-01-06T09:34:00', time: '2026-01-06T09:34:00+08:00',
      time_zone: 'Asia/Shanghai', time_zone_basis: 'carrier', location: 'NL' });
    expect(events[1]).toMatchObject({ local_time: '2026-01-06T06:34:00', time: '2026-01-06T06:34:00+01:00', time_zone: 'Europe/Amsterdam', time_zone_basis: 'place' });
    for (const index of [0, 3]) expect(events[index]).not.toHaveProperty('time');
    // A partner's copy with a full stop keeps the airport's clock.
    journey.data[0]!.Detail = [{ Occur_date: '2026-01-06 09:34:00', Status: 'LD', Comment: 'Arrived at destination airport.', track_area: 'Los Angeles' }];
    expect(parseHuahan(journey, NUMBER).events![0]).not.toHaveProperty('time');
  });

  it("tells the airport's clock from the digits of the clearance's start, and shows no place in the line's code", () => {
    const started = (Occur_date: string, country: string, track_area = country) => {
      const journey = fixture();
      Object.assign(journey.data[0]!, { Status: 'Import Customs clearance started', Local_Carrier: '', Local_Number: '', Country_code: country });
      journey.data[0]!.Detail = [
        { Occur_date, Status: 'QG', Comment: 'Import Customs clearance started', track_area },
        { Occur_date: '2026-01-07 09:34:08', Status: 'LD', Comment: 'Arrived at destination airport', track_area },
      ];
      return parseHuahan(journey, NUMBER).events![0]!;
    };
    expect(started('2026-01-06 23:34:08', 'US')).toMatchObject({ time: '2026-01-06T23:34:08-06:00', time_zone: 'America/Chicago', time_zone_basis: 'place' });
    expect(started('2026-01-07 00:34:08', 'US')).toMatchObject({ time: '2026-01-07T00:34:08-05:00', time_zone: 'America/New_York' });
    const coded = started('2026-01-06 21:34:08', 'US', 'A3');
    expect(coded).toMatchObject({ time_zone: 'America/Los_Angeles' });
    expect(coded).not.toHaveProperty('location');
    // No zone of the country keeps the offset.
    const summer = started('2026-01-07 07:34:08', 'HU');
    expect(summer).toMatchObject({ time: '2026-01-07T07:34:08+02:00', local_time: '2026-01-07T07:34:08' });
    expect(summer).not.toHaveProperty('time_zone');
    // Any other hour is a scan's.
    expect(started('2026-01-07 07:35:08', 'HU')).not.toHaveProperty('time');
  });

  it('puts the import clearance the reply lists under the arrival over it, and tells it as the latest step', () => {
    const journey = fixture();
    Object.assign(journey.data[0]!, { Status: 'Arrived at destination airport', Local_Carrier: '', Local_Number: '', Country_code: 'NL' });
    const arrival = { Occur_date: '2026-01-07 01:34:00', Status: 'LD', Comment: 'Arrived at destination airport', track_area: 'NL' };
    const started = { Occur_date: '2026-01-06 22:34:00', Status: 'QG', Comment: 'Import Customs clearance started', track_area: 'NL' };
    const departed = { Occur_date: '2026-01-06 08:35:58', Status: 'QF', Comment: 'Departed from airport of Origin', track_area: 'HK' };
    journey.data[0]!.Detail = [arrival, started, departed];
    const result = parseHuahan(journey, NUMBER);
    expect(result).toMatchObject({ current_stage: 'customs', provider_code: 'QG', last_status_text: 'Import Customs clearance started',
      last_update: '2026-01-06T22:34:00+01:00' });
    expect(result.events!.map(event => event.provider_code)).toEqual(['QG', 'LD', 'QF']);
    // Before the clearance, the arrival is the latest step.
    journey.data[0]!.Detail = [arrival, departed];
    expect(parseHuahan(journey, NUMBER)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Arrived at destination airport',
      last_update: '2026-01-07T01:34:00+08:00' });
  });

  it('keeps the destination carrier\'s placed line for a scan also listed in generic words', () => {
    const twice = fixture();
    twice.data[0]!.Detail = [
      { Occur_date: '2026-01-09 12:15:00', Status: 'CC', Comment: 'Delivered, Parcel was delivered successfully', track_area: '' },
      { Occur_date: '2026-01-09 12:15:00', Status: 'CC', Comment: 'The parcel has been successfully delivered.', track_area: 'Sample Town' },
      { Occur_date: '2026-01-09 05:44:00', Status: 'CB', Comment: 'Out for Delivery, Parcel is at courier, delivery expected soon.', track_area: '' },
      { Occur_date: '2026-01-09 05:44:00', Status: '', Comment: 'A courier has the parcel.', track_area: 'Sample Town' },
      { Occur_date: '2026-01-08 20:41:00', Status: 'IA', Comment: 'In Transit', track_area: '' },
      { Occur_date: '2026-01-08 20:38:00', Status: 'IA', Comment: 'In Transit', track_area: '' },
      { Occur_date: '2026-01-08 20:38:00', Status: 'IA', Comment: 'The parcel is in the central warehouse waiting to be processed.', track_area: 'Sample Hub' },
      { Occur_date: '2026-01-08 20:38:00', Status: 'IA', Comment: 'The parcel was sorted.', track_area: 'Sample Hub' },
      { Occur_date: '2026-01-06 14:03:50', Status: 'YG', Comment: 'Import Customs clearance completed', track_area: 'NL' },
    ];
    const result = parseHuahan(twice, NUMBER);
    expect(result).toMatchObject({ current_stage: 'delivered', last_status_text: 'The parcel has been successfully delivered.' });
    expect(result.events!.map(event => [event.local_time, event.description, event.provider_code, event.stage])).toEqual([
      ['2026-01-09T12:15:00', 'The parcel has been successfully delivered.', 'CC', 'delivered'],
      ['2026-01-09T05:44:00', 'A courier has the parcel.', 'CB', 'out_for_delivery'],
      ['2026-01-08T20:41:00', 'In Transit', 'IA', 'in_transit'],
      // Two placed lines at the generic line's minute: none of them is its copy.
      ['2026-01-08T20:38:00', 'In Transit', 'IA', 'in_transit'],
      ['2026-01-08T20:38:00', 'The parcel is in the central warehouse waiting to be processed.', 'IA', 'in_transit'],
      ['2026-01-08T20:38:00', 'The parcel was sorted.', 'IA', 'in_transit'],
      ['2026-01-06T14:03:50', 'Import Customs clearance completed', 'YG', 'in_transit'],
    ]);
  });

  it('keeps pickup-point arrival distinct from delivery to the recipient', () => {
    const pickup = fixture();
    pickup.data[0]!.Status = 'Available for collection';
    pickup.data[0]!.Detail[0]!.Status = 'PB';
    pickup.data[0]!.Detail[0]!.Comment = 'The parcel has arrived at the delivery point.';
    const result = parseHuahan(pickup, NUMBER);
    expect(result.current_stage).toBe('ready_for_pickup');
    expect(result.events![0]).toMatchObject({ stage: 'ready_for_pickup', stage_source: 'carrier_map' });
  });

  it('preserves blocked, missing-route and rate-limit failures without session diagnostics', async () => {
    for (const [status, body, kind] of [[200, '<html>Verification</html>', 'challenge'], [401, '{}', 'challenge'],
      [404, 'missing', 'transport'], [429, 'PRIVATE', 'rate_limited']] as const) {
      const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(new Response(body, { status }));
      const failure = await new HuahanTracker({ fetcher: fetch }).fetch(NUMBER).catch(error => error);
      expect(failure.kind).toBe(kind);
      expect(failure.diagnostics).toBeUndefined();
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it('refuses unsupported numbers and respects cancellation before requests', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    const tracker = new HuahanTracker({ fetcher: fetch });
    await expect(tracker.fetch('HHWAA0000000001YQ,HHWAA0000000002YQ')).rejects.toMatchObject({ kind: 'invalid_input' });
    await expect(tracker.fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('HuaHan status map', () => {
  it('reads its milestones a tracking provider relays under the provider\'s own codes by their words', () => {
    const relayed: [string, string, Stage][] = [
      ['InfoReceived', 'Shipment information received', 'registered'],
      ['InTransit_PickedUp', 'Arrived at origin facility', 'accepted'],
      ['InTransit_Other', 'Departed from origin facility', 'in_transit'],
      ['InTransit_Other', 'Transfer to Origin airport', 'in_transit'],
      ['InTransit_Other', 'Export customs clearance completed', 'in_transit'],
      ['InTransit_Departure', 'Departed from airport of Origin', 'in_transit'],
      ['InTransit_CustomsProcessing', 'Import Customs clearance started', 'customs'],
      ['InTransit_CustomsReleased', 'Import Customs clearance completed', 'in_transit'],
      ['InTransit_Other', 'Has been given to local carrier', 'in_transit'],
      ['IA', 'In Transit, Departure from hub', 'in_transit'],
    ];
    for (const [code, wording, stage] of relayed) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: code, description: wording }), wording).toEqual({ kind: 'mapped', stage });
    }
    // The English of a milestone HuaHan words in Chinese and English, alone.
    for (const [wording, stage] of [
      ['The package is shipped from the transfer warehouse to the airport Export customs clearance in progress', 'in_transit'],
      ['The parcel has arrived at the airport and is currently being loaded onto a flight; it is scheduled to depart on 9', 'in_transit'],
      ['Flight delayed; rebooked onto flight 9', 'in_transit'], ['Flight departure', 'in_transit'], ['Flight arrival', 'in_transit'],
      ['Currently undergoing customs clearance in the destination country', 'customs'],
    ] as const) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: 'InTransit_Other', description: wording }), wording).toEqual({ kind: 'mapped', stage });
    }
    // HuaHan's own codes give the stage; one the map does not list is not read by its words.
    expect(statusMapAnswer({ carrier: 'huahan', providerCode: 'DF', description: 'Departed from origin facility' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'huahan', providerCode: 'ZZ', description: 'Departed from origin facility' })).toEqual({ kind: 'unknown' });
    // The postal line's sorting centre in China, after HuaHan accepted the parcel, and DHL Paket's first parcel center.
    for (const [code, description] of [[null, 'sorting centre, Item received'], ['ND', 'sorting centre, Item in transit'],
      [null, 'sorting centre, Item dispatched.'], ['IA', 'The shipment has been processed in the parcel center of origin'],
      // The line to DHL, with and without DHL's full stop.
      ['ND', 'The shipment is in transit to DHL.'], ['ND', 'The shipment is in transit to DHL']] as const) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // DHL's record that a redirection was cancelled moves nothing.
    expect(statusMapAnswer({ carrier: 'huahan', providerCode: null, description: 'Cancellation of parcel rerouting. Forwarding to home address' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
    expect(huahanStage('', 'Cancellation of parcel rerouting. Forwarding to home address')).toBeNull();
    // The Mexican last mile's round, relayed without a code.
    expect(statusMapAnswer({ carrier: 'huahan', providerCode: null, description: 'Shipment is out with courier for delivery' }))
      .toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    // PostNord's shop keeps the parcel; its terminal, the country and an office worded "the" do not.
    expect(statusMapAnswer({ carrier: 'huahan', providerCode: null, description: 'The parcel has arrived at SAMPLE MARKET EXAMPLE.' }))
      .toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
    expect(statusMapAnswer({ carrier: 'huahan', providerCode: null, description: 'The parcel has arrived at the example hall.' }))
      .not.toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
    // The destination carrier's address change, relayed without a code after the hand-off.
    expect(statusMapAnswer({ carrier: 'huahan', providerCode: null, description: 'Change of delivery address' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    // Its transfer warehouse collecting the parcel after the departure from the origin facility and shipping it out.
    for (const description of ['Parcel has been collected.', 'Parcel has been shipped out of the warehouse.']) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // China Post's scans on the postal line, offices in 【】, and the destination post's as China Post copies them.
    for (const [code, description, stage] of [
      [null, '中国邮政已收取邮件', 'in_transit'],
      [null, '邮件到达【示例市国际互换局】', 'in_transit'],
      [null, '邮件离开【示例市国际互换局】，正在发往下一站', 'in_transit'],
      [null, '送交出口海关', 'customs'],
      ['DR', '到达寄达地处理中心', 'in_transit'],
      [null, '境外进口海关留存待验(等待提交给边境机构/安全部门)', 'customs'],
      [null, '境外进口互换局留存', 'customs'],
      ['IA', '寄达地海关允许进口（无需缴税）', 'in_transit'],
      [null, '离开【加拿大】处理中心', 'in_transit'],
      ['CA', '已到达【加拿大】投递局', 'in_transit'],
      [null, '【加拿大】安排投递', 'out_for_delivery'],
      [null, '【加拿大】已妥投', 'delivered'],
    ] as const) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage });
    }
    // CTT Express's pre-advice, relayed without a code before HuaHan's receipt in China.
    expect(statusMapAnswer({ carrier: 'huahan', providerCode: null, description: 'Pendiente de recepción en CTT Express' })).toEqual({ kind: 'mapped', stage: 'registered' });
    expect(huahanStage('', 'Pendiente de recepción en CTT Express')).toEqual({ stage: 'registered', source: 'carrier_map' });
    // The destination carrier's scan on the way, relayed under ND in Chinese after the hand-off.
    expect(huahanStage('ND', '运输中')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    // DHL's record of the sender's data, with its full stop or without, and the order's data in Chinese, relayed without a code.
    for (const description of ['The instruction data for this shipment have been provided by the sender to DHL electronically.',
      'The instruction data for this shipment have been provided by the sender to DHL electronically', '货物电子信息已经收到']) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'registered' });
      expect(huahanStage('', description), description).toEqual({ stage: 'registered', source: 'carrier_map' });
    }
    // The destination carrier's hub and trunk route under IA, by their words.
    for (const description of ['In Transit, Arrived to HU HUB', 'In Transit, Parcel has entered the Linehaul network.']) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: 'IA', description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    // DPD's depot inbound after the hand-off moves the parcel on; HuaHan accepted it in China.
    for (const description of ['In Transit, Picked Up | Einrollung', 'In Transit, At parcel delivery centre.']) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: 'IA', description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(huahanStage('IA', description)).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
    // Colissimo's logistics platforms and local sorting site under IA, after the hand-off on the French line.
    for (const description of ['Votre colis est en transit sur nos plateformes logistiques.',
      'Votre Colissimo est en cours de traitement sur le site de tri local.']) {
      expect(huahanStage('IA', description), description).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
    // La Poste's scans of a letter-post item, relayed without their apostrophes, read as La Poste reads them: its own delay
    // is no attempt at the door, the notice left by the postman is one.
    for (const [code, description, stage] of [
      ['IA', 'Votre envoi vient darriver en France.', 'in_transit'],
      ['IA', 'Votre envoi est en transit sur nos plateformes logistiques.', 'in_transit'],
      [null, 'Votre envoi est en cours de traitement sur le site de tri local.', 'in_transit'],
      ['CA', 'Votre envoi est sur son site de distribution. Nous le préparons pour le mettre en livraison.', 'out_for_delivery'],
      [null, 'Votre envoi na pas pu être distribué ce jour en raison dune situation indépendante de notre volonté. Il sera remis en distribution au plus tôt.', 'in_transit'],
      [null, 'Votre envoi na pas pu être distribué ce jour. Un avis de passage a été déposé par le facteur dans votre boîte aux lettres.', 'failed_attempt'],
      // Its routing error, which it puts right: an exception, as La Poste's own copy of the row reads.
      [null, 'Une erreur sest produite dans lacheminement de votre envoi. Nous mettons tout en œuvre pour quil reprenne son parcours et vous prions daccepter nos excuses.', 'exception'],
    ] as const) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage });
      expect(huahanStage(code ?? '', description), description).toEqual({ stage, source: 'carrier_map' });
    }
    // DPD's depot scans under CA are read by their words, like IA's.
    expect(statusMapAnswer({ carrier: 'huahan', providerCode: 'CA', description: 'In Transit, Scanned By DPD At parcel delivery centre.' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // GOFO's regional hub on the American line taking the parcel in and loading it for the next hub, with a code or without.
    for (const [code, description] of [['IA', 'Arrived at GOFO Regional Hub'], [null, 'Loaded on Vehicle'], ['200', 'Loaded on Vehicle']] as const) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(huahanStage(code ?? '', description), description).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
    // Its departure from the hub under CB, HuaHan's out-for-delivery code, is still a departure.
    for (const code of ['CB', '411', null] as const) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: code, description: 'Departed GOFO Regional Hub' }), String(code))
        .toEqual({ kind: 'mapped', stage: 'in_transit' });
    }
    expect(statusMapAnswer({ carrier: 'huahan', providerCode: 'CB', description: 'Out for delivery' })).toEqual({ kind: 'mapped', stage: 'out_for_delivery' });
    // GOFO's station before the round, and the round that found the business closed.
    for (const [description, stage] of [['Arrived at GOFO Delivery Station', 'in_transit'], ['Delivery Exception, Business Closed.', 'failed_attempt']] as const) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage });
      expect(huahanStage('', description), description).toEqual({ stage, source: 'carrier_map' });
    }
    // SpeedX's facilities, relayed without a code, are staged as SpeedX's own map stages its codes for them.
    for (const [code, description] of [['52002', 'Processing at Origin Facility'], ['57112', 'In transit to destination facility'], ['57113', 'Processing at Transit Facility'],
      ['57101', 'Arrival at Destination Facility'], ['57102', 'Processing at Designated Facility']] as const) {
      const own = statusMapAnswer({ carrier: 'speedx', providerCode: code, description });
      expect(own, description).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: null, description }), description).toEqual(own);
      expect(huahanStage('', description), description).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
    // iMile's receipt in a city in China after HuaHan's departure, under IA, is a hand-over on the way, not the acceptance;
    // its departure follows without a code.
    for (const [code, description] of [['IA', 'Your order has been received at 【Sample City】.'], [null, 'Your order has been shipped from 【Sample City】.']] as const) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage: 'in_transit' });
      expect(huahanStage(code ?? '', description), description).toEqual({ stage: 'in_transit', source: 'carrier_map' });
    }
  });

  it('reads the Hungarian last mile\'s rows, the town after the country', () => {
    for (const [code, description, stage] of [
      ['IA', 'Adat bekerült a rendszerbe', 'in_transit'],
      [null, 'Központi raktárba érkezett(HU - Mintaváros)', 'in_transit'],
      [null, 'Központi raktárat elhagyta(HU - Mintaváros)', 'in_transit'],
      [null, 'Depóba érkezett(HU - Mintaváros)', 'in_transit'],
      [null, 'Kiadva futárnak', 'out_for_delivery'],
    ] as const) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage });
    }
  });

  it('reads USPS\'s relayed facility scans by their words, even under its last-step codes', () => {
    for (const [code, description, stage] of [
      [null, 'Pre-Shipment Info Sent to USPS, USPS Awaiting Item', 'registered'],
      [null, 'Pre-Shipment, USPS Awaiting Item', 'registered'],
      [null, 'Shipping Label Created', 'registered'],
      [null, 'Shipping Label Created, USPS Awaiting Item', 'registered'],
      ['ND', 'Accepted at USPS Facility, EXAMPLE CITY, CA 90000', 'in_transit'],
      ['ND', 'Arrived at USPS Facility, EXAMPLE CITY, CA 90000', 'in_transit'],
      ['ND', 'In Transit to Next Facility, ', 'in_transit'],
      ['ND', 'In Transit, Arriving On Time, ', 'in_transit'],
      // The facility first, in USPS's capitals, and USPS's category before the event with its sentence after an arrow.
      ['IA', 'EXAMPLE CITY IL DISTRIBUTION CENTER, Accepted at USPS Facility', 'in_transit'],
      ['IA', 'EXAMPLE CITY CA DISTRIBUTION CENTER, On the Way, Arrived at USPS Facility -> Your item arrived at our USPS facility in EXAMPLE CITY CA DISTRIBUTION CENTER.', 'in_transit'],
      ['ND', 'On the Way, In Transit to Next Facility -> Your package is moving within the USPS network.', 'in_transit'],
      // HuaHan puts its out-for-delivery code on USPS's departure from a distribution centre.
      ['CB', 'Departed USPS Facility, EXAMPLE CITY IL DISTRIBUTION CENTER', 'in_transit'],
      ['CB', 'Out for Delivery', 'out_for_delivery'],
      ['PB', 'Available for Pickup', 'ready_for_pickup'],
      ['CC', 'Delivered, In/At Mailbox', 'delivered'],
    ] as const) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage });
      expect(huahanStage(code ?? '', description), description).toEqual({ stage, source: 'carrier_map' });
    }
  });

  it("reads an American courier's and Canada Post's scans after the hand-off by their words, the courier's facility named by its code too", () => {
    for (const [code, description, stage] of [
      ['IA', 'Parcel departed from Facility.', 'in_transit'],
      [null, 'Parcel received by EXA01.', 'in_transit'],
      ['IA', 'Parcel received by Transit Facility.', 'in_transit'],
      ['IA', 'Parcel received by Destination Facility.', 'in_transit'],
      [null, 'Parcel received by local Facility.', 'in_transit'],
      [null, 'Parcel is out for delivery.', 'out_for_delivery'],
      // Canada Post's scans on the Canadian line, after its customs release.
      ['IA', 'Item processed', 'in_transit'],
      ['ND', 'Item in transit', 'in_transit'],
    ] as const) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage });
      expect(huahanStage(code ?? '', description), description).toEqual({ stage, source: 'carrier_map' });
    }
  });

  it("reads YWE's failed deliveries, relayed without a code, as YWE's own map reads them", () => {
    for (const description of ['Parcel delivery abnormal [No Access]. Parcel will be returned to the warehouse.',
      'Parcel delivery abnormal [Sample Reason].Parcel will be returned to the warehouse.']) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: null, description }), description).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
      expect(huahanStage('', description), description).toEqual({ stage: 'failed_attempt', source: 'carrier_map' });
    }
  });

  it('reads a destination post\'s posting after the hand-off as transit and its rounds under FI by their words', () => {
    for (const [code, description, stage] of [
      [null, 'Parcel departed from facility to service provider.', 'in_transit'],
      [null, 'The goods are clearing customs', 'customs'],
      // HuaHan accepted the parcel in China: the post's posting record takes it on.
      ['IA', 'Posting/collection', 'in_transit'],
      ['IA', 'Departure to country of destination', 'in_transit'],
      [null, 'Arrival from abroad', 'in_transit'],
      ['CA', 'In transport', 'in_transit'],
      // The local carrier's sorting centre, the day after the hand-over to it.
      ['CA', 'Processed at the sorting center', 'in_transit'],
      ['FI', 'Unsuccessful (physical) delivery', 'failed_attempt'],
      ['FI', 'Not Delivered - addressee not present- message left', 'failed_attempt'],
    ] as const) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage });
      expect(huahanStage(code ?? '', description), description).toEqual({ stage, source: 'carrier_map' });
    }
  });

  it('reads Landmark Global\'s relayed depot scans by their words, its departure under CB as transit', () => {
    for (const [code, description, stage] of [
      [null, 'Shipment Data Uploaded', 'registered'],
      ['CA', 'Incoming scan at facility', 'in_transit'],
      // HuaHan puts its out-for-delivery code on the depot's departure, days before a round.
      ['CB', 'Outgoing scan at facility', 'in_transit'],
      ['CB', 'Shipment is in transit to next facility', 'in_transit'],
      ['ND', 'Out for delivery (On the way)', 'out_for_delivery'],
      [null, 'Delivery attempt (Delivery not possible)', 'failed_attempt'],
    ] as const) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage });
      expect(huahanStage(code ?? '', description), description).toEqual({ stage, source: 'carrier_map' });
    }
    // Its processing of the sender's data at the minute of the upload is a notice.
    expect(statusMapAnswer({ carrier: 'huahan', providerCode: null, description: 'Processed' }))
      .toMatchObject({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage/) });
    expect(huahanStage('', 'Processed')).toBeNull();
  });

  it("reads the goods' data, the exchange office and the sort facility in China and an American partner's first hub by their words", () => {
    for (const [code, description, stage] of [
      [null, 'The electronic information of the goods has been received', 'registered'],
      [null, 'parcel arrived at exchange office', 'in_transit'],
      ['CA', 'Arrived at Origin Hub', 'in_transit'],
      // A sort facility in China after HuaHan's own departure, its city after the wording.
      [null, 'Arrived at Sort Facility SHENZHEN', 'in_transit'],
      [null, 'Departed Facility in SHENZHEN', 'in_transit'],
    ] as const) {
      expect(statusMapAnswer({ carrier: 'huahan', providerCode: code, description }), description).toEqual({ kind: 'mapped', stage });
      expect(huahanStage(code ?? '', description), description).toEqual({ stage, source: 'carrier_map' });
    }
  });
});

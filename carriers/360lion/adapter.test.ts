import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { languageStageStatus, STAGES } from '../../core/status/index.js';
import { scanTemplate } from '../../core/status/templates.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { adapter, LionTracker } from './adapter.js';
import { lionUrl, normalizeLionNumber, parseLion, parseLionReply } from './parser.js';
import { lionGroup, lionRail, lionScan, statusMap } from './status.js';

describe('360Lion numbers', () => {
  it('reads WSH, two letters, ten digits and YQ as its own waybill', () => {
    for (const number of ['WSHMX0000000001YQ', 'wshbr 0000000001yq']) expect(detectCarrierMatch(number), number).toMatchObject({ carrier: '360lion', confidence: 'high' });
    for (const other of ['WSHMX000000001YQ', 'WSHMX0000000001', 'WSHM00000000001YQ', 'WSXMX0000000001YQ']) expect(detectCarrierMatch(other).carrier, other).not.toBe('360lion');
  });

  it('suggests 360Lion for AR and ten digits and asks its tracker, but not for other countries\' letters', () => {
    for (const number of ['AR0000000001', 'ar 0000000001']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ confidence: 'low' });
      expect(detectCarrierMatch(number).candidates, number).toContain('360lion');
      for (const countryHint of [undefined, 'AR', 'CN']) expect(recognitionAskedCarriers(number, { countryHint }), `${number} ${countryHint}`).toContain('360lion');
    }
    for (const other of ['AR000000001', 'AR00000000001', 'AB0000000001', 'MX0000000001', 'CO0000000001', 'XAR0000000001']) {
      expect(detectCarrierMatch(other).candidates ?? [], other).not.toContain('360lion');
    }
  });

  it('is an origin of J&T Colombia’s waybills, which its parcels to Colombia carry for the last mile', () => {
    for (const number of ['JTC999999999901', 'jtc 999999999901']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'j-and-t-co', confidence: 'high', origins: ['360lion'] });
    }
    expect(deliveryHandoff('360lion', 'JTC999999999901', { destination_country: 'CO' })).toEqual({ carrier: 'j-and-t-co', number: 'JTC999999999901', basis: 'reference' });
    for (const other of ['JTC99999999990', 'JTC9999999999012', 'JTE999999999901', 'JTCO999999999901', 'XJTC999999999901']) {
      const { candidates = [], origins = [] } = detectCarrierMatch(other);
      expect([...candidates, ...origins], other).not.toContain('360lion');
    }
  });

  it('recognizes a number its tracker lists with scans and not one it files as not found', async () => {
    const lookups = [response(changed(parcel => { parcel.hawbCode = 'AR0000000001'; })), response(missing('AR0000000002'))];
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => lookups.shift()!);
    const lion = adapter({ fetcher, env: {}, recorder: NOOP_RECORDER } as never);
    await expect(lion.recognize!('AR0000000001', { budgetMs: 5_000 })).resolves.toMatchObject({ known: true });
    await expect(lion.recognize!('AR0000000002', { budgetMs: 5_000 })).resolves.toEqual({ known: false });
    await expect(lion.recognize!('AR-1', { budgetMs: 5_000 })).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

const NUMBER = 'WSHAR0000000001YQ';
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/tracking.json', import.meta.url), 'utf8'));
const changed = (edit: (parcel: ReturnType<typeof fixture>, data: ReturnType<typeof fixture>) => void) => { const data = fixture(); edit(data.data.trackList[0], data); return data; };
const response = (data: unknown, status = 200, headers: HeadersInit = {}) => new Response(typeof data === 'string' ? data : JSON.stringify(data), { status, headers });
const statuses = JSON.parse(readFileSync(new URL('./statuses.json', import.meta.url), 'utf8')) as { entries: { code: string; wording: string; stage: string }[] };
// The service's answer for a number it does not know, as it came for another carrier's public number.
const missing = (number = NUMBER) => ({ msg: 'operation successful', code: 200, data: {
  groupList: [{ groupCode: 'ALL', quantity: '1' }, { groupCode: 'NOT_FOUNT', quantity: '1' }],
  trackList: [{ hawbCode: number, lastTrackStatus: '-1', lastTrackStatusCn: '未知', lastTrackStatusEn: '未知', departureCountry: '中国', departureCountryEn: 'China',
    groupCode: 'NOT_FOUNT', trackSub: { subRage: ['HUB', 'TRANSPORT', 'AIRPORT', 'CUSTOMS', 'DISPATCH', 'DELIVERED'], transmitType: 'air' } }] } });
const scan = (fields: Record<string, unknown>) => ({ occurDate: '2026-03-13 10:00:00', timeZone: '-3', location: 'AR', oriDescription: 'Synthetic wording', description: 'synthetic wording', trackCode: 'WSD999', ...fields });

describe('360Lion guest adapter', () => {
  it('asks for the whole number once, with the supplied transport and budget', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(fixture()));
    const recorder = { ...NOOP_RECORDER, step: vi.fn() };
    const result = await new LionTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1' }).fetch(` ${NUMBER.toLowerCase()} `, { budgetMs: 4000 });
    expect(result.events).toHaveLength(5);
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe(`https://toms.360lion.com/prod-api/toms/crossSite/oms/hawbcode/v2?codes=${NUMBER}`);
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { Accept: 'application/json', 'User-Agent': 'SyntheticHost/1' } });
    expect(init!.method).toBeUndefined();
    expect(new Headers(init!.headers).has('cookie')).toBe(false);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: '360lion', step: 'direct', outcome: 'ok' }));
    expect(lionUrl('AR0000000001')).toBe('https://toms.360lion.com/prod-api/toms/crossSite/oms/hawbcode/v2?codes=AR0000000001');
  });

  it("reads the scans newest first on each place's stated offset, in the wording the page shows", () => {
    expect(parseLion(fixture().data, NUMBER)).toEqual({ status: languageStageStatus('in_transit'), current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_status_text: 'Transit in Destination Country', provider_code: 'IN_TRANSIT', destination_country: 'AR', last_update: '2026-03-12T14:37:28-03:00', expected_delivery: null,
      events: [
        { time: '2026-03-12T14:37:28-03:00', description: 'Salida(El paquete ya está cargado al vehículo a la próxima estación.)', location: 'Argentina', provider_code: 'WSD050', stage: 'in_transit', stage_source: 'carrier_map' },
        { time: '2026-03-12T11:30:24-03:00', description: 'Arribado DC(El paquete ha llegado a la estación.)', location: 'Argentina', provider_code: 'WSD051', stage: 'in_transit', stage_source: 'carrier_map' },
        { time: '2026-03-12T11:30:23-03:00', description: 'Recibido(Ya recibió el paquete.)', location: 'Argentina', provider_code: 'WSD02', stage: 'in_transit', stage_source: 'carrier_map' },
        { time: '2026-03-04T09:35:00-03:00', description: 'arrived at airport', location: 'EZE', provider_code: 'WSD00', stage: 'in_transit', stage_source: 'carrier_map' },
        { time: '2026-03-01T03:05:00+08:00', description: 'departed from airport', location: 'PVG', provider_code: 'WSO04', stage: 'in_transit', stage_source: 'carrier_map' },
      ] });
    // Without the last mile's wording a scan takes 360Lion's English.
    expect(parseLion(changed(p => { delete p.trackItemList[0].oriDescription; }).data, NUMBER).events![0]!.description).toBe('package on the way to delivery office');
    // Scans of one instant keep the reply's order, newest first.
    const tied = parseLion(changed(p => { p.trackItemList[1].occurDate = p.trackItemList[2].occurDate; }).data, NUMBER);
    expect(tied.events!.slice(1, 3).map(event => event.provider_code)).toEqual(['WSD051', 'WSD02']);
  });

  it('reads offsets of half and quarter hours, and rejects a scan whose clock or offset it cannot read', () => {
    const at = (timeZone: unknown, occurDate: unknown = '2026-03-13 10:00:00') => parseLion(changed(p => { p.trackItemList.unshift(scan({ timeZone, occurDate })); }).data, NUMBER).events![0]!.time;
    expect(at('+5.5')).toBe('2026-03-13T10:00:00+05:30');
    expect(at('5:45')).toBe('2026-03-13T10:00:00+05:45');
    expect(at(-3)).toBe('2026-03-13T10:00:00-03:00');
    expect(at('0')).toBe('2026-03-13T10:00:00Z');
    expect(at('-3', '2026-03-13 10:00')).toBe('2026-03-13T10:00:00-03:00');
    for (const [timeZone, occurDate] of [[undefined, undefined], ['', undefined], ['America/Argentina/Buenos_Aires', undefined], ['+15', undefined], ['+3:60', undefined],
      ['-3', '2026-03-13T10:00:00'], ['-3', '13/03/2026 10:00'], ['-3', '2026-03-13 25:00:00'], ['-3', ''], ['-3', 1773406800000]] as const) {
      expect(() => parseLion(changed(p => { p.trackItemList.unshift(scan({ timeZone, occurDate })); }).data, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it("stages a scan by its code, else by its step on the page's route rail", () => {
    const newest = (fields: Record<string, unknown>) => parseLion(changed(p => { p.trackItemList.unshift(scan(fields)); }).data, NUMBER);
    expect(newest({ icon: 'CUSTOMS' })).toMatchObject({ current_stage: 'customs', events: expect.arrayContaining([expect.objectContaining({ provider_code: 'WSD999', stage: 'customs', stage_source: 'carrier_map' })]) });
    // A rail step before the parcel moves does not take back the group's stage.
    expect(newest({ icon: 'HUB' })).toMatchObject({ current_stage: 'in_transit', events: expect.arrayContaining([expect.objectContaining({ provider_code: 'WSD999', stage: 'accepted' })]) });
    // A code it does not know and no rail step leave the scan without a stage, so the review sees it.
    const plain = newest({});
    expect(plain.events![0]).toEqual({ time: '2026-03-13T10:00:00-03:00', description: 'Synthetic wording', location: 'Argentina', provider_code: 'WSD999' });
    expect(plain.current_stage).toBe('in_transit');
    expect(newest({ icon: 'SYNTHETIC', trackCode: 'bad code' }).events![0]).toEqual({ time: '2026-03-13T10:00:00-03:00', description: 'Synthetic wording', location: 'Argentina' });
    for (const location of ['ZZ', 'XX', 'QO', 'EZEIZA', '', 7]) expect(newest({ location }).events![0]!.location).toBeUndefined();
    // A town the field names is read in the destination country when its clocks show the offset.
    expect(newest({ location: 'Buenos Aires' }).events![0]!.location).toBe('Buenos Aires, Argentina');
    expect(newest({ location: 'Argentina' }).events![0]!.location).toBe('Argentina');
    // A country whose clocks never show the stated offset is not the scan's place: the destination's
    // code on a domestic courier's pickup in China. Mexico keeps several zones, one of which reads.
    expect(newest({ timeZone: '+8', location: 'MX' }).events![0]!.location).toBeUndefined();
    expect(newest({ timeZone: '+8', location: 'AR' }).events![0]!.location).toBeUndefined();
    expect(newest({ timeZone: '-8', location: 'MX' }).events![0]!.location).toBe('Mexico');
    expect(newest({ timeZone: '+8', location: 'CN' }).events![0]!.location).toBe('China');
    expect(newest({ timeZone: '+8', location: 'PVG' }).events![0]!.location).toBe('PVG');
    // J&T Mexico's town in brackets before its wording, on rows the reply gives no place: in the country the reply
    // names, else the destination's when its clocks show the offset; the wording keeps it.
    const town = (fields: Record<string, unknown>) => parseLion(changed(p => {
      p.destinationCountryEn = 'MEXICO';
      p.trackItemList.unshift(scan({ timeZone: '-6', location: '', oriDescription: '【Villa Uno】Tu envío ha llegado a【SITE.pdv】', ...fields }));
    }).data, NUMBER).events![0]!;
    expect(town({})).toMatchObject({ location: 'Villa Uno, Mexico', description: '【Villa Uno】Tu envío ha llegado a【SITE.pdv】' });
    expect(town({ location: 'MX' }).location).toBe('Villa Uno, Mexico');
    expect(town({ timeZone: '+8' }).location).toBe('Villa Uno');
    expect(town({ location: 'NLU' }).location).toBe('NLU');
    expect(town({ oriDescription: '【】Tu envío ha llegado a【SITE.pdv】' }).location).toBeUndefined();
    expect(town({ oriDescription: 'package arrived at delivery office' }).location).toBeUndefined();
    expect(() => newest({ oriDescription: '', description: ' ' })).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it('reads where the parcel stands from the group it is filed under', () => {
    const filed = (groupCode: string, edit: (parcel: ReturnType<typeof fixture>) => void = () => {}) => parseLion(changed(p => { p.groupCode = groupCode; edit(p); }).data, NUMBER);
    const delivered = filed('DELIVERED', p => { p.trackItemList.unshift(scan({ occurDate: '2026-03-14 12:00:00', icon: 'DELIVERED', trackCode: 'WSD999' })); p.lastTrackStatusEn = 'Delivered'; });
    expect(delivered).toMatchObject({ status: languageStageStatus('delivered'), current_stage: 'delivered', last_status_text: 'Delivered', provider_code: 'DELIVERED',
      last_update: '2026-03-14T12:00:00-03:00', delivered_at: '2026-03-14T12:00:00-03:00' });
    // A delivery the group states without a delivery scan has no delivery moment.
    expect(filed('DELIVERED').delivered_at).toBeUndefined();
    expect(filed('DELIVERED').current_stage).toBe('delivered');
    expect(filed('RETURNED_BACK')).toMatchObject({ current_stage: 'returned', provider_code: 'RETURNED_BACK' });
    expect(filed('PRECESSING')).toMatchObject({ current_stage: 'in_transit' });
    expect(filed('PRECESSING', p => { p.trackItemList = []; delete p.lastTrackStatusEn; })).toEqual({ status: languageStageStatus('registered'), current_stage: 'registered',
      current_stage_source: 'carrier_map', last_status_text: 'Processing', provider_code: 'PRECESSING', destination_country: 'AR', last_update: null, expected_delivery: null, summary_only: true, events: [] });
    // "Pre-alert" names no stage: the scans decide, and without one the reply says nothing it can read.
    expect(filed('WARNING')).toMatchObject({ current_stage: 'in_transit', provider_code: 'WARNING' });
    expect(() => filed('WARNING', p => { p.trackItemList = []; })).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => filed('WARNING', p => { p.trackItemList = [scan({})]; })).toThrowError(expect.objectContaining({ kind: 'schema' }));
    // A delivery under a newer scan nothing stages may have been undone, so the parcel takes no stage from it.
    const undone = filed('WARNING', p => { p.trackItemList.unshift(scan({ occurDate: '2026-03-16 09:00:00' }), scan({ occurDate: '2026-03-14 12:00:00', icon: 'DELIVERED' })); });
    expect(undone).toMatchObject({ status: 'unknown', provider_code: 'WARNING', last_update: '2026-03-16T09:00:00-03:00' });
    expect(undone.current_stage).toBeUndefined();
    expect(undone.delivered_at).toBeUndefined();
    // Left at a shop after its last round, which 360Lion files there too.
    const shop = filed('WARNING', p => { p.trackItemList.unshift(
      scan({ occurDate: '2026-03-15 12:00:00', trackCode: 'WSD37', oriDescription: 'Disponible en tienda(Paquete disponible para entrega en tienda a cliente.)' }),
      scan({ occurDate: '2026-03-14 12:00:00', trackCode: 'WSD06' })); p.lastTrackStatusEn = 'Delivery Exception'; });
    // The scan that sets the stage gives the text: the card's own status is about the round before it.
    expect(shop).toMatchObject({ current_stage: 'ready_for_pickup', last_status_text: 'Disponible en tienda(Paquete disponible para entrega en tienda a cliente.)', events: [{ stage: 'ready_for_pickup', stage_source: 'carrier_map' }, { stage: 'out_for_delivery' }, ...shop.events!.slice(2)] });
    const incident = (groupCode: string) => filed(groupCode, p => {
      p.trackItemList.unshift(scan({ trackCode: 'WSD25', oriDescription: 'Incidencia de entrega(Dirección incorrecta)' })); p.lastTrackStatusEn = 'Delivery Exception'; });
    for (const groupCode of ['IN_TRANSIT', 'WARNING']) expect(incident(groupCode)).toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'Incidencia de entrega(Dirección incorrecta)' });
    for (const unread of ['ALL', 'LOST', 'in_transit', '', 5]) expect(() => filed(unread as string)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    // The page files a parcel out for delivery under no group: its scans decide, as under "Pre-alert".
    const unfiled = (edit: (parcel: ReturnType<typeof fixture>) => void = () => {}) => parseLion(changed(p => { delete p.groupCode; edit(p); }).data, NUMBER);
    const out = unfiled(p => { p.trackItemList.unshift(scan({ occurDate: '2026-03-14 12:00:00', icon: 'DISPATCH', trackCode: 'WSD06', description: 'out for delivery' })); p.lastTrackStatusEn = 'Out for delivery'; });
    expect(out).toMatchObject({ status: languageStageStatus('out_for_delivery'), current_stage: 'out_for_delivery', last_status_text: 'Out for delivery', last_update: '2026-03-14T12:00:00-03:00' });
    expect(out).not.toHaveProperty('provider_code');
    const quiet = unfiled(p => { delete p.lastTrackStatusEn; });
    expect(quiet).toMatchObject({ current_stage: 'in_transit', last_status_text: quiet.events![0]!.description });
    expect(() => unfiled(p => { p.trackItemList = [scan({})]; })).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => unfiled(p => { p.trackItemList = []; })).toThrowError(expect.objectContaining({ kind: 'schema' }));
    // The status the card shows, else the group's own wording.
    expect(filed('IN_TRANSIT', p => { p.lastTrackStatusEn = '未知'; }).last_status_text).toBe('In transit.');
    expect(filed('IN_TRANSIT', p => { delete p.destinationCountryEn; }).destination_country).toBeUndefined();
  });

  it("names the last mile's number from the hub's departure, and hands the parcel to J&T", () => {
    const departed = (number: string, country = 'MEXICO', ...more: string[]) => parseLion(changed(p => {
      p.destinationCountryEn = country;
      p.trackItemList = [number, ...more].map(named => scan({ occurDate: '2026-03-02 13:55:54', timeZone: '+8', location: '', oriDescription: '',
        description: `package left operation hub (lastmile tracking number ${named} )`, trackCode: 'DF' }));
    }).data, NUMBER);
    expect(deliveryHandoff('360lion', NUMBER, departed('JMX000000000001'))).toEqual({ carrier: 'j-and-t-mx', number: 'JMX000000000001', basis: 'reference' });
    expect(deliveryHandoff('360lion', NUMBER, departed('888000000000001', 'BRAZIL'))).toEqual({ carrier: 'j-and-t-br', number: '888000000000001', basis: 'reference' });
    // Nine digits name no carrier, and the number is still shown.
    expect(departed('000000001', 'CHILE').delivery_tracking_number).toBe('000000001');
    expect(deliveryHandoff('360lion', NUMBER, departed('000000001', 'CHILE'))).toBeNull();
    // The parcel's own number, or two numbers, name nothing.
    expect(departed(NUMBER)).not.toHaveProperty('delivery_tracking_number');
    expect(departed('JMX000000000001', 'MEXICO', 'JMX000000000002')).not.toHaveProperty('delivery_tracking_number');
    expect(parseLion(fixture().data, NUMBER)).not.toHaveProperty('delivery_tracking_number');
  });

  it('never reads a proof of delivery, the route rail or the transit days', () => {
    const result = parseLion(changed(p => { p.podUrl = 'https://example.invalid/PRIVATE'; p.deliveredDay = 'PRIVATE'; p.trackSub.subDesc = 'PRIVATE'; p.consignee = 'PRIVATE'; }).data, NUMBER);
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|example\.invalid/);
  });

  it('rejects a reply that names another parcel and a malformed one', () => {
    for (const own of ['WSHAR0000000002YQ', `${NUMBER}1`, `1${NUMBER}`, '', 42, null, [NUMBER]]) {
      expect(() => parseLion(changed(p => { p.hawbCode = own; }).data, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    expect(parseLion(changed(p => { p.hawbCode = 'wshar-0000000001yq'; }).data, NUMBER).events).toHaveLength(5);
    // The parcel is found by its code in a longer list.
    expect(parseLion(changed((p, d) => { d.data.trackList.unshift({ ...p, hawbCode: 'WSHAR0000000002YQ', groupCode: 'DELIVERED' }); }).data, NUMBER).current_stage).toBe('in_transit');
    for (const data of [changed(p => { p.trackItemList = {}; }), changed(p => { p.trackItemList = [null]; }), changed(p => { p.trackItemList = Array(301).fill(scan({})); }),
      changed((_p, d) => { d.data.trackList = {}; }), changed((_p, d) => { d.data.trackList = []; }), changed((_p, d) => { d.data.trackList = [null]; })]) {
      expect(() => parseLion(data.data, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    for (const data of [null, [], 'parcel', {}, { trackList: 'parcel' }]) expect(() => parseLion(data, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
  });

  it('tells a missing parcel from an error of the service, a refusal and a page', () => {
    expect(() => parseLionReply(200, JSON.stringify(missing()), NUMBER)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    // A missing-parcel answer for another number, or one with scans, is not this number's.
    expect(() => parseLionReply(200, JSON.stringify(missing('WSHAR0000000002YQ')), NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    const listed = missing(); (listed.data.trackList[0] as Record<string, unknown>).trackItemList = [scan({})];
    expect(() => parseLionReply(200, JSON.stringify(listed), NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseLionReply(200, JSON.stringify({ msg: '访问过于频繁，请稍候再试', code: 500 }), NUMBER)).toThrowError(expect.objectContaining({ kind: 'rate_limited' }));
    expect(() => parseLionReply(200, JSON.stringify({ msg: 'synthetic failure', code: 500 }), NUMBER)).toThrowError(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseLionReply(200, JSON.stringify({ msg: 'unauthorized', code: 401 }), NUMBER)).toThrowError(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseLionReply(404, JSON.stringify(missing()), NUMBER)).toThrowError(expect.objectContaining({ kind: 'transport' }));
    expect(() => parseLionReply(200, '<!doctype html><html><head><title>360LION客户端</title></head><body><div id="app"></div></body></html>', NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseLionReply(200, '<html><head><title>Just a moment...</title></head></html>', NUMBER)).toThrowError(expect.objectContaining({ kind: 'challenge' }));
    expect(() => parseLionReply(200, JSON.stringify({ msg: 'operation successful', code: 200 }), NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    expect(parseLionReply(200, JSON.stringify(fixture()), NUMBER).last_status_text).toBe('Transit in Destination Country');
  });

  it('maps every recorded code and group to its stage, and leaves the stageless groups as gaps', () => {
    for (const entry of statuses.entries as { code: string; wording: string; stage: string; language?: string }[]) {
      const known = lionScan(entry.code, entry.wording) ?? lionGroup(entry.code)!;
      // The replies in Spanish word a scan with its own sentence in brackets, under the same code, and the last mile
      // with the offices it names in 【】.
      if (entry.language !== 'es' && !entry.wording.includes('【')) expect(known.en).toBe(entry.wording);
      expect(known.stage).toBe(entry.stage);
      expect(statusMap.stage(entry.code, entry.wording.toLowerCase())).toBe(entry.stage);
      expect(STAGES).toContain(entry.stage);
    }
    expect(statusMapAnswer({ carrier: '360lion', providerCode: 'WSD02', description: 'Recibido(Ya recibió el paquete.)' })).toMatchObject({ kind: 'mapped', stage: 'in_transit' });
    // An incident on the way, whatever reason its brackets give.
    expect(statusMapAnswer({ carrier: '360lion', providerCode: 'WSDE01', description: 'Incidente en transito(Se marca una incidencia[Motivo de ejemplo].)' }))
      .toEqual({ kind: 'mapped', stage: 'exception' });
    // A delivery incident by its code: the recipient's refusal is a problem, a wrong address a round that did not deliver.
    for (const [providerCode, reason, stage, text] of [['WSD18', 'Rechazado por el cliente en la entrega', 'exception', 'delivery_refused'],
      ['WSD25', 'Dirección incorrecta', 'failed_attempt', 'wrong_address']] as const) {
      const description = `Incidencia de entrega(Se marca una incidencia[${reason}].)`;
      expect(statusMapAnswer({ carrier: '360lion', providerCode, description }), providerCode).toEqual({ kind: 'mapped', stage });
      expect(scanTemplate('360lion', { providerCode, description, stage })?.id, providerCode).toBe(text);
    }
    expect(statusMapAnswer({ carrier: '360lion', providerCode: 'WARNING', description: 'Pre-alert' })).toMatchObject({ kind: 'intentional_gap' });
    expect(statusMapAnswer({ carrier: '360lion', providerCode: 'WSD999', description: 'Synthetic wording' })).toMatchObject({ kind: 'unknown' });
    // The scans at origin: the order's data, the pickup from the shipper, and the operation hub, whose
    // departure names the last mile's number.
    for (const [providerCode, description, stage] of [['IR', 'shipment information received', 'registered'], ['IR01', "pick up at shipper's warehouse", 'accepted'],
      ['AR', 'package received in operation hub', 'accepted'], ['AF', 'package processed in operation hub', 'in_transit'], ['DF', 'package left operation hub (lastmile tracking number SYNTH0000000001 )', 'in_transit']] as const) {
      expect(statusMapAnswer({ carrier: '360lion', providerCode, description }), providerCode).toEqual({ kind: 'mapped', stage });
    }
    const origin = parseLion(changed(p => { p.groupCode = 'PRECESSING'; p.trackItemList = [
      scan({ occurDate: '2026-02-26 18:00:00', timeZone: '+8', location: 'CN', trackCode: 'AF', icon: 'HUB', oriDescription: 'package processed in operation hub' }),
      scan({ occurDate: '2026-02-26 09:00:00', timeZone: '+8', location: 'CN', trackCode: 'IR01', icon: 'HUB', oriDescription: "pick up at shipper's warehouse" }),
      scan({ occurDate: '2026-02-25 12:00:00', timeZone: '+8', location: 'CN', trackCode: 'IR', oriDescription: 'shipment information received' })]; }).data, NUMBER);
    expect(origin.events!.map(event => [event.provider_code, event.stage, event.stage_source])).toEqual([['AF', 'in_transit', 'carrier_map'], ['IR01', 'accepted', 'carrier_map'], ['IR', 'registered', 'carrier_map']]);
    // Customs has the parcel until its release or the last mile's pickup there, whatever the page's customs icon says;
    // under the clearance's own code, J&T Express Brazil's notice and release are read by their words.
    const customs = parseLion(changed(p => { p.groupCode = 'IN_TRANSIT'; p.trackItemList = ([
      ['CD02', 'RECOGIDA EN ADUANA'], ['CD02', 'customs clearance completed'], ['CD01', 'A remessa foi desembaraçada pela aduana'],
      ['CD01', 'in customs clearance'], ['CD01', 'Pacote pre alertado para o destino'],
    ] as const).map(([trackCode, oriDescription], index) => scan({ occurDate: `2026-03-0${9 - index} 10:00:00`, trackCode, icon: 'CUSTOMS', oriDescription })); }).data, NUMBER);
    expect(customs.events!.map(event => event.stage)).toEqual(['in_transit', 'in_transit', 'in_transit', 'customs', 'in_transit']);
    expect(customs.current_stage).toBe('in_transit');
    expect(lionRail('DISPATCH')).toBe('in_transit');
    expect(lionRail('dispatch')).toBeUndefined();
    expect(statusMap.stage(null, 'arrived at airport')).toBeUndefined();
  });

  it("hands on the last mile's number the hub's departure names, and reads the hub's town", () => {
    const hub = (number: string, requested: string, country: string) => parseLion(changed(p => {
      p.hawbCode = requested; p.destinationCountryEn = country; p.trackItemList = [
        scan({ occurDate: '2026-03-03 16:14:46', timeZone: '+8', location: 'DongGuan', trackCode: 'DF', description: 'package left operation hub',
          oriDescription: `package left operation hub (lastmile tracking number ${number} )` }),
        scan({ occurDate: '2026-03-02 09:24:22', timeZone: '+8', location: 'QLYCN', trackCode: 'IR', oriDescription: 'shipment information received' })];
    }).data, requested);
    const mexico = hub('JMX100000000001', 'WSHMX0000000001YQ', 'MEXICO');
    expect(mexico).toMatchObject({ destination_country: 'MX', delivery_tracking_number: 'JMX100000000001' });
    expect(mexico.events!.map(({ location }) => location)).toEqual(['DongGuan', undefined]);
    expect(deliveryHandoff('360lion', 'WSHMX0000000001YQ', mexico)).toMatchObject({ carrier: 'j-and-t-mx', number: 'JMX100000000001' });
    expect(deliveryHandoff('360lion', 'WSHBR0000000001YQ', hub('888000000000001', 'WSHBR0000000001YQ', 'BRAZIL')))
      .toMatchObject({ carrier: 'j-and-t-br', number: '888000000000001' });
    // A parcel followed by the last mile's number already has no other to hand on.
    expect(hub('JMX100000000001', 'JMX100000000001', 'MEXICO')).not.toHaveProperty('delivery_tracking_number');
  });

  it.each([[403, 'challenge'], [429, 'rate_limited'], [500, 'indeterminate']] as const)('preserves HTTP %i without another request', async (status, kind) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({}, status, { 'retry-after': '60' }));
    await expect(new LionTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind, ...(status === 429 ? { retryAfterMs: 60_000 } : {}) });
    expect(fetcher).toHaveBeenCalledOnce();
  });

  it("reports the service's own missing-parcel reply as not found, and a page as a changed service", async () => {
    const absent = vi.fn<typeof fetch>().mockResolvedValue(response(missing()));
    await expect(new LionTracker({ fetcher: absent }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    expect(absent).toHaveBeenCalledOnce();
    const page = vi.fn<typeof fetch>().mockResolvedValue(response('<!doctype html><title>360LION客户端</title>', 200, { 'content-type': 'text/html' }));
    await expect(new LionTracker({ fetcher: page }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
  });

  it('honors cancellation before I/O and in a pending request', async () => {
    const before = new AbortController(); before.abort(); const never = vi.fn();
    expect(() => new LionTracker({ fetcher: never }).fetch(NUMBER, { signal: before.signal })).toThrow();
    expect(never).not.toHaveBeenCalled();
    const during = new AbortController();
    const fetcher: typeof fetch = async (_url, init) => new Promise((_resolve, reject) => {
      init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason), { once: true }); during.abort(new Error('synthetic cancellation'));
    });
    await expect(new LionTracker({ fetcher }).fetch(NUMBER, { signal: during.signal })).rejects.toThrow('synthetic cancellation');
  });

  it('routes an explicit selection', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => response(fixture()));
    const tracker = createTracker({ fetcher, env: {}, providers: [] });
    const result = await tracker.track({ carrier: '360lion', number: NUMBER });
    expect(result.source).toBe('360lion');
    // The answer has five rows, two of them the arrival at the sorting centre, "received" a second before it.
    expect(result.result.events).toHaveLength(4);
    expect(result.result.last_status_text).toBe('Transit in Destination Country');
    for (const number of ['', 'AR00001', 'WSH AR0000000001YQ', 'WSHAR0000000001YQ,AR0000000001', 'WSH-AR0000000001YQ', 'A'.repeat(41)]) expect(() => normalizeLionNumber(number)).toThrow();
    for (const number of [NUMBER, 'AR0000000001', 'wshar0000000001yq']) expect(normalizeLionNumber(` ${number} `)).toBe(number.toUpperCase());
  });
});

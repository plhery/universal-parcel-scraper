import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { createTracker } from '../../facade/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, PTT_ENDPOINT, PttTracker } from './adapter.js';
import { parsePtt } from './parser.js';
import { pttScanStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const DELIVERED = 'KP99000000001';
const COLLECTED = '9900000000001';
const RETURNED = 'KP99000000002';
const ABROAD = 'ZZ000000005TR';
const ABSENT = 'KP99999999999';
const text = (name: string) => readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8');
const fixture = (name: string): unknown => JSON.parse(text(name));
const reply = (body: string, status = 200, headers: Record<string, string> = { 'Content-Type': 'application/json;charset=UTF-8' }) =>
  new Response(body, { status, headers });
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const carrier = (fetcher: typeof fetch) => adapter(environment(fetcher));

type Row = { IMERK: string; ISAAT: string; ISLEM: string; ITARIH: string; siraNo: number };
type Reply = { BARNO?: unknown; GR?: string; TESALAN?: string; sonucKodu: unknown; sonucAciklama?: string; dongu?: Row[] };
const edited = (name: string, change: (payload: Reply) => void): Reply => {
  const payload = fixture(name) as Reply;
  change(payload);
  return payload;
};
const rows = (result: ReturnType<typeof parsePtt>) =>
  result.events!.map(event => [event.local_time, event.description, event.location, event.stage]);

describe('PTT tracking adapter', () => {
  it('posts the whole barcode once as JSON through the supplied transport and records the step', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(text('delivered')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    await expect(new PttTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' }).fetch(' kp 9900 0000 001 ', { budgetMs: 1000.5 }))
      .resolves.toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://pttreklamws.ptt.gov.tr/PttBirlesikMobil/takip/gonderiSorgulav2');
    expect(init).toMatchObject({ method: 'POST', redirect: 'manual', signal: expect.any(AbortSignal), headers: {
      'Accept-Language': 'tr', 'Content-Type': 'application/json', 'User-Agent': 'SyntheticHost/1.0' } });
    expect(JSON.parse(String(init!.body))).toEqual({ barkod: DELIVERED });
    expect(new Headers(init!.headers).has('cookie')).toBe(false);
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'ptt', step: 'direct', outcome: 'ok' }));
    expect(recorder.lookup).toHaveBeenCalledTimes(1);
  });

  it('reads a delivered parcel newest first, as wall clocks, with the names the reply masks', () => {
    const result = parsePtt(fixture('delivered'), DELIVERED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'TESLİM EDİLDİ / Z**** Y****', last_update: null, last_update_local: '2026-03-06T16:40:05', expected_delivery: null,
      weight_kg: 1.25, receiver_name: 'Z**** Y****', signed_by: 'Z**** Y****' });
    expect(viewerText(result)).not.toContain('Z**** Y****');
    // A KP number is a parcel within Turkey; an S10 number of PTT's may go abroad.
    expect(result.destination_country).toBe('TR');
    // The repeated transfer scan appears once, and empty place separators are dropped.
    expect(rows(result)).toEqual([
      ['2026-03-06T16:40:05', 'TESLİM EDİLDİ / Z**** Y****', 'ÖRNEKKÖY ŞUBE ÖRNEKİL-MERKEZ', 'delivered'],
      ['2026-03-06T09:12:41', 'DAĞITIMDA', 'ÖRNEKKÖY ŞUBE ÖRNEKİL-MERKEZ', 'out_for_delivery'],
      ['2026-03-05T22:03:10', 'PTT İşyerine Girdi:PTT İşyerinden Çıktı İL İÇİ AKTARMADA', 'ÖRNEKİL PDM - ÖRNEKİL-MERKEZ', 'in_transit'],
      ['2026-03-05T04:18:34', 'TRANSFER SÜRECİNDE', 'DEMO PKİM', 'in_transit'],
      ['2026-03-04T15:28:40', 'KABUL EDİLDİ', 'DEMO KABUL ŞUBE DEMOİL-YENİİLÇE', 'accepted'],
    ]);
    expect(result.pickup_point).toBeUndefined();
    expect(result.events!.every(event => event.time === undefined)).toBe(true);
    for (const name of ['delivered', 'collected', 'returned', 'abroad']) {
      const number = { delivered: DELIVERED, collected: COLLECTED, returned: RETURNED, abroad: ABROAD }[name]!;
      const serialized = JSON.stringify(parsePtt(fixture(name), number));
      expect(serialized, name).not.toContain('Ö****');
      expect(serialized, name).not.toContain('DEMO KABUL"');
    }
  });

  it('reads who took the item from the delivery itself when the reply has the name only there', () => {
    const signed = (change: (payload: Reply) => void) => parsePtt(edited('delivered', change), DELIVERED);
    const inWords = signed(payload => { payload.TESALAN = ''; });
    expect(inWords).toMatchObject({ signed_by: 'Z**** Y****', events: [{ description: 'TESLİM EDİLDİ / Z**** Y****' }, {}, {}, {}, {}] });
    expect(viewerText(inWords)).not.toContain('Z**** Y****');
    const unnamed = signed(payload => {
      Object.assign(payload, { TESALAN: '', ALICI: '' });
      payload.dongu![0]!.ISLEM = ' TESLİM EDİLDİ   / ';
    });
    for (const field of ['signed_by', 'receiver_name']) expect(unnamed).not.toHaveProperty(field);
  });

  it('reads the customs charges of an item from abroad when they add up to the total', () => {
    const customs = { GUMRUKSUNMAUCR: '50.0', GUMRUKDAMGAUCR: '5.2', GUMRUKVERGIUCR: '100.35', GUMRUKTOPLAMUCR: '155.55', GUMRUKIADEUCR: '0.0' };
    const charges = (changed: object, name = 'delivered', number = DELIVERED) =>
      parsePtt(edited(name, payload => { Object.assign(payload, customs, changed); }), number).import_charges;
    expect(charges({})).toEqual({ currency: 'TRY', customs: 105.55, carrier_fee: 50 });
    expect(charges({ GUMRUKDAMGAUCR: '0.0', GUMRUKVERGIUCR: '0.0', GUMRUKTOPLAMUCR: '50.0' })).toEqual({ currency: 'TRY', carrier_fee: 50 });
    // Nothing owed, parts that miss the total, an amount paid back, a part without its number.
    for (const changed of [{ GUMRUKSUNMAUCR: '0.0', GUMRUKDAMGAUCR: '0.0', GUMRUKVERGIUCR: '0.0', GUMRUKTOPLAMUCR: '0.0' },
      { GUMRUKTOPLAMUCR: '160.0' }, { GUMRUKIADEUCR: '155.55' }, { GUMRUKVERGIUCR: 'null' }]) {
      expect(charges(changed), JSON.stringify(changed)).toBeUndefined();
    }
    expect(charges({}, 'returned', RETURNED)).toBeUndefined();
  });

  it("keeps a centre's unit once when its name ends with it, and leaves out a district PTT writes as null", () => {
    const places = (...offices: string[]) => parsePtt(edited('delivered', payload => {
      payload.dongu = offices.map((office, index) => ({ IMERK: office, ISAAT: `10:0${index}:00`, ISLEM: ' TRANSFER SÜRECİNDE  ', ITARIH: '05/03/2026', siraNo: index + 1 }));
    }), DELIVERED).events!.map(event => event.location).reverse();
    expect(places('ÖRNEKİL BATI KİM BATI KİM ÖRNEKİL(BATI)-YENİİLÇE', 'ÖRNEKİL BATI KİM ÖRNEK KOZMETİK-DEPO ÖRNEKİL(BATI)-YENİİLÇE',
      'DEMO KİM DEMOİL-null', 'ÖRNEKİL PDM - ÖRNEKİL-MERKEZ', 'GÖLKÖY DEMOİL-GÖLKÖY')).toEqual([
      'ÖRNEKİL BATI KİM ÖRNEKİL(BATI)-YENİİLÇE', 'ÖRNEKİL BATI KİM ÖRNEK KOZMETİK-DEPO ÖRNEKİL(BATI)-YENİİLÇE',
      'DEMO KİM DEMOİL', 'ÖRNEKİL PDM - ÖRNEKİL-MERKEZ', 'GÖLKÖY DEMOİL-GÖLKÖY']);
  });

  it('names the office a parcel was collected from, and the one it waits at', () => {
    const collected = parsePtt(fixture('collected'), COLLECTED);
    expect(collected).toMatchObject({ status: 'delivered', current_stage: 'delivered', pickup_point: 'ÖRNEKKÖY ŞUBE ÖRNEKİL-MERKEZ',
      weight_kg: 0.3 });
    expect(rows(collected).slice(1, 3)).toEqual([
      ['2026-03-10T17:45:12', 'PTT İŞYERİNDE', 'ÖRNEKKÖY ŞUBE ÖRNEKİL-MERKEZ', 'ready_for_pickup'],
      ['2026-03-10T12:15:14', 'TESLİM EDİLEMEDİ Adreste Yok/Kapalı-Haber Kağıdı Bırakıldı', 'ÖRNEKKÖY ŞUBE ÖRNEKİL-MERKEZ', 'failed_attempt'],
    ]);
    const waiting = parsePtt(edited('collected', payload => { payload.dongu!.shift(); }), COLLECTED);
    expect(waiting).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', pickup_point: 'ÖRNEKKÖY ŞUBE ÖRNEKİL-MERKEZ' });
    // Brought to the door after a failed attempt: no pickup point.
    const door = parsePtt(edited('collected', payload => { payload.dongu!.splice(1, 1); }), COLLECTED);
    expect(door).toMatchObject({ current_stage: 'delivered' });
    expect(door.pickup_point).toBeUndefined();
    // A notice left with the neighbourhood's headman or the police waits with them, not at the office that recorded it.
    for (const wording of ['21.MAD. GORE MUHTARA TESLiM', '21.MAD.GÖRE ZABITA AMİRİ/MEMURA TESLİM']) {
      const left = parsePtt(edited('collected', payload => { payload.dongu!.shift(); payload.dongu![0]!.ISLEM = wording; }), COLLECTED);
      expect(left, wording).toMatchObject({ current_stage: 'ready_for_pickup' });
      expect(left, wording).not.toHaveProperty('pickup_point');
    }
  });

  it('passes over an instruction given for a waiting item, which keeps its stage and pickup point', () => {
    const instruction = { IMERK: 'ÖRNEKİL/ÖRNEK MÜDÜRLÜĞÜ', ISAAT: '09:30:00', ISLEM: 'Talimat Verildi(Bekleme Suresini Değiştirme)', ITARIH: '11/03/2026', siraNo: 5 };
    const instructed = parsePtt(edited('collected', payload => { payload.dongu!.splice(0, 1, instruction); }), COLLECTED);
    expect(instructed).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', current_stage_source: 'carrier_map',
      pickup_point: 'ÖRNEKKÖY ŞUBE ÖRNEKİL-MERKEZ', last_status_text: 'Talimat Verildi(Bekleme Suresini Değiştirme)' });
    expect(instructed.events![0]!.stage).toBeUndefined();
    // Collected after the instruction: the delivery leads.
    const collected = parsePtt(edited('collected', payload => { payload.dongu!.splice(1, 0, instruction); }), COLLECTED);
    expect(collected).toMatchObject({ current_stage: 'delivered', pickup_point: 'ÖRNEKKÖY ŞUBE ÖRNEKİL-MERKEZ' });
    // Each keeps the stage of the scan before it, so the office's store exit after them keeps the wait at the office.
    for (const description of ['Talimat Verildi(Bekleme Suresini Değiştirme)', 'Talimat Etiketi Üretildi(Bekleme Suresini Değiştirme)',
      'Depodan Gönderi Çıkartıldı']) {
      expect(statusMapAnswer({ carrier: 'ptt', description }), description)
        .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
    }
  });

  it('keeps a delivery when the amount collected on it is paid in to the sender afterwards', () => {
    const paid = { IMERK: 'ÖRNEKKÖY ŞUBE ÖRNEKİL-MERKEZ', ISAAT: '06:04:00', ISLEM: 'Teslim Edilen Gönderi Ücreti Yatırıldı.', ITARIH: '14/03/2026', siraNo: 6 };
    const result = parsePtt(edited('collected', payload => { payload.dongu!.unshift(paid); }), COLLECTED);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Teslim Edilen Gönderi Ücreti Yatırıldı.' });
    expect(result.events![0]!.stage).toBeUndefined();
    expect(statusMapAnswer({ carrier: 'ptt', description: 'Teslim Edilen Gönderi Ücreti Yatırıldı.' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
  });

  it('reads a return and the office holding it as such, not as a delivery or a pickup', () => {
    const result = parsePtt(fixture('returned'), RETURNED);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception',
      last_status_text: 'PTT İŞYERİNDE (MEVKUF) Elde Kalmış Gönderi', weight_kg: 1.016 });
    expect(result.pickup_point).toBeUndefined();
    // The reply names who took an item that was not delivered; that is no signatory.
    expect(result).toMatchObject({ receiver_name: 'Z**** Y****' });
    expect(result).not.toHaveProperty('signed_by');
    expect(rows(result).slice(0, 3).map(row => row[3])).toEqual(['exception', 'exception', 'ready_for_pickup']);
    expect(parsePtt(edited('returned', payload => { payload.dongu!.splice(0, 1); }), RETURNED))
      .toMatchObject({ current_stage: 'exception', last_status_text: 'İADE Tanınmıyor' });
  });

  it('keeps a parcel on its way back an exception until its sender has it', () => {
    const scan = (order: number, day: string, wording: string) =>
      ({ IMERK: 'DEMO KABUL ŞUBE DEMOİL-YENİİLÇE', ISAAT: '10:00:00', ISLEM: ` ${wording}`, ITARIH: `${day}/03/2026`, siraNo: order });
    const back = edited('returned', payload => {
      payload.dongu!.splice(0, 1, scan(12, '25', 'Göndericisine Teslim Edildi / Z**** Y****'), scan(11, '24', '(İADE) PTT İşyerinde Bekliyor'),
        scan(10, '23', 'Dağıtımda'), scan(9, '22', 'Zimmet Edildi'), scan(8, '21', 'İADE-Bekleme Süresi Bitti'));
    });
    const result = parsePtt(back, RETURNED);
    expect(result).toMatchObject({ current_stage: 'returned' });
    expect(result).not.toHaveProperty('signed_by');
    expect(result.pickup_point).toBeUndefined();
    expect(result.events!.map(event => [event.stage, event.provider_leg])).toEqual([
      ['returned', 'return'], ...Array.from({ length: 5 }, () => ['exception', 'return']),
      ['ready_for_pickup', undefined], ['in_transit', undefined], ['failed_attempt', undefined], ['out_for_delivery', undefined],
      ['accepted', undefined]]);
    expect(parsePtt({ ...back, dongu: back.dongu!.slice(1) }, RETURNED)).toMatchObject({ current_stage: 'exception' });
    // A delivery that names no sender is the recipient's: the return was called off.
    const kept = parsePtt({ ...back, dongu: [scan(12, '25', 'TESLİM EDİLDİ / Z**** Y****'), ...back.dongu!.slice(1)] }, RETURNED);
    expect(kept).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(kept.events![0]).not.toHaveProperty('provider_leg');
    // So was one PTT says is called off: what follows is the way to the recipient again.
    const resumed = parsePtt({ ...back, dongu: [scan(12, '25', 'Dağıtıcıya Verildi'), scan(11, '24', 'İade İptal Edildi'), ...back.dongu!.slice(2)] }, RETURNED);
    expect(resumed.events!.slice(0, 3).map(event => [event.stage, event.provider_leg])).toEqual([
      ['out_for_delivery', undefined], ['in_transit', undefined], ['exception', 'return']]);
  });

  // The scans as "country or office: wording", oldest first, a day apart.
  const FOREIGN = 'ZZ000000005DE';
  const OFFICE = 'DEMO ULUSLARARASI PKİM DEMOİL-LİMAN';
  const OUT = 'Gonderi yurt disina sevk edildi (Giden) The item was forwarded to the destination country (Otb)';
  const IN = 'Gonderi (Gelen) alip verme merkezinde alindi Receive item at office of exchange (Inb)';
  const between = (number: string, ...scans: [place: string, wording: string][]) => parsePtt(edited('abroad', payload => {
    payload.BARNO = number;
    payload.dongu = scans.map(([place, wording], index) => ({ IMERK: /^[A-Z][a-zü]/.test(place) ? `-  ${place}${place === 'Türkiye' ? '' : ' (Yurt Disi)'}--` : place,
      ISAAT: '12:00:00', ISLEM: ` ${wording}`, ITARIH: `${String(index + 1).padStart(2, '0')}/03/2026`, siraNo: index + 1 }));
  }), number);
  const legs = (result: ReturnType<typeof parsePtt>) => result.events!.map(event => `${event.stage}${event.provider_leg ? ' back' : ''}`).reverse();

  it('reads an item its destination sent back as returned once its sender has it, and one passing through as on its way', () => {
    const refused: [string, string][] = [[OFFICE, 'KABUL EDİLDİ'], ['Türkiye', OUT], ['Germany', IN], ['Germany', 'Stop item import (Inb)'], ['Germany', OUT]];
    const home: [string, string][] = [[OFFICE, 'PTT İşyerine Girdi Yurtdışı Kabul Geliş Kaydı Yapıldı'], [OFFICE, 'PTT İşyerine Girdi Gümrüğe Sevk Edildi'], [OFFICE, 'TESLİM EDİLDİ']];
    expect(legs(between(ABROAD, ...refused))).toEqual(['accepted', 'in_transit', 'in_transit', 'exception', 'exception back']);
    const returned = between(ABROAD, ...refused, ...home);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned', destination_country: 'DE' });
    expect(returned).not.toHaveProperty('signed_by');
    expect(legs(returned).slice(4)).toEqual(['exception back', 'exception back', 'exception back', 'returned back']);
    // Sent back without a word of why: known once the item is in Türkiye again.
    expect(legs(between(ABROAD, ...refused.filter(([, wording]) => !wording.startsWith('Stop')), ...home)).slice(3))
      .toEqual(['in_transit', 'exception back', 'exception back', 'returned back']);
    // Passing through Austria, then delivered in Germany.
    const through: [string, string][] = [['Türkiye', OUT], ['Austria', IN], ['Austria', OUT], ['Germany', IN], ['Germany', 'Gonderi teslim edildi (Gelen) Deliver item (Inb)']];
    expect(legs(between(ABROAD, ...through))).toEqual(['in_transit', 'in_transit', 'in_transit', 'in_transit', 'delivered']);
    // Sent back, sent out again and delivered.
    expect(legs(between(ABROAD, ...refused, home[0]!, ...through.slice(0, 1), ...through.slice(3))).slice(4))
      .toEqual(['exception back', 'exception back', 'in_transit', 'in_transit', 'delivered']);
  });

  it('reads an item from abroad as PTT sends it back, and as delivered when it stays', () => {
    const arrived: [string, string][] = [['Germany', 'Gonderi yurtdisina sevk edildi Send item abroad (EDI-received)'], ['Türkiye', IN]];
    const back = between(FOREIGN, ...arrived, [OFFICE, 'PTT İŞYERİNDE (MEVKUF) Elde Kalmış Gönderi'], ['Türkiye', OUT],
      [OFFICE, 'PTT İşyerine Girdi Yurtdışına Sevk Edildi'], ['Germany', IN], ['Germany', 'Gonderi teslim edildi (Gelen) Deliver item (Inb)']);
    expect(back).toMatchObject({ current_stage: 'returned' });
    expect(legs(back)).toEqual(['in_transit', 'in_transit', 'exception', 'exception back', 'exception back', 'exception back', 'returned back']);
    // The exchange office taking an item in for abroad does not send it: this one went out for delivery.
    const kept = between(FOREIGN, ...arrived, [OFFICE, 'TESLİM EDİLEMEDİ Adreste Yok'],
      ['Türkiye', 'Gonderi (Giden) alip verme merkezinde alindi Receive item at office of exchange (Otb)'], [OFFICE, 'DAĞITIMDA'], [OFFICE, 'TESLİM EDİLDİ']);
    expect(kept).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(legs(kept)).toEqual(['in_transit', 'in_transit', 'failed_attempt', 'in_transit', 'out_for_delivery', 'delivered']);
  });

  it('gives no pickup point where a relayed event names Türkiye alone', () => {
    const waiting: [string, string][] = [['Türkiye', IN], ['Türkiye', 'Gönderi teslim merkezine alindi (Gelen) Receive item at collection point for pick-up (Inb)']];
    const relayed = between(FOREIGN, ...waiting);
    expect(relayed).toMatchObject({ current_stage: 'ready_for_pickup' });
    expect(relayed).not.toHaveProperty('pickup_point');
    expect(between(FOREIGN, ...waiting, [OFFICE, 'PTT İşyerinde Bekliyor'])).toMatchObject({ pickup_point: OFFICE });
  });

  it('reads a lost parcel, a cancelled delivery and an item destroyed after nobody collected it as exceptions', () => {
    for (const wording of ['Kayıp', 'Araştırma Başlatıldı', 'Teslim İptal Edildi', 'Talimat Bekleniyor', 'Elde Kalmış Gönderi İmhası']) {
      const result = parsePtt(edited('delivered', payload => {
        payload.dongu!.unshift({ ...payload.dongu![0]!, ITARIH: '09/03/2026', ISLEM: wording, siraNo: 99 });
      }), DELIVERED);
      expect(result, wording).toMatchObject({ current_stage: 'exception', last_status_text: wording });
      expect(result, wording).not.toHaveProperty('signed_by');
    }
  });

  it('keeps a foreign post’s relayed events on their own clocks, three hours before the app gives them, and names the country without an offset', () => {
    const result = parsePtt(fixture('abroad'), ABROAD);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update_local: '2026-04-08T08:32:00',
      weight_kg: 0.076 });
    expect(rows(result).slice(0, 7)).toEqual([
      ['2026-04-08T08:32:00', 'Gonderi teslim edildi (Gelen) TESLİM EDİLDİ', 'Examplestan', 'delivered'],
      ['2026-04-08T08:27:00', 'Teslim girisiminde bulunuldu veya Teslim edilemedi (Gelen) TESLİM EDİLEMEDİ', 'Examplestan', 'failed_attempt'],
      ['2026-04-08T03:53:00', 'Gonderi teslim merkezinde alindi (Gelen) TRANSFER SÜRECİNDE Gonderi teslim merkezinde alindi', 'Examplestan',
        'in_transit'],
      ['2026-04-06T19:08:00', 'Gonderi gumrukten çıktı (Gelen) TRANSFER SÜRECİNDE Gönderi gümrükten çıktı', 'Examplestan', 'in_transit'],
      ['2026-04-06T18:57:00', 'Gonderi gumruge sevk edildi (Gelen) TRANSFER SÜRECİNDE Gönderi Gümrüğe Sevk Edildi', 'Examplestan', 'customs'],
      ['2026-04-02T07:18:00', 'Gönderi Yurt Içi Merkezine Sevk Edildi TRANSFER SÜRECİNDE Yurticinde sevk edildi', 'Examplestan', 'in_transit'],
      // PTT's own scans keep the app's clock.
      ['2026-03-30T14:00:03', 'TRANSFER SÜRECİNDE Yurtdışına Sevk Edildi', 'DEMO ULUSLARARASI PKİM DEMOİL-LİMAN', 'in_transit'],
    ]);
  });

  it('names the country whose post took an item in, and no pickup point abroad', () => {
    const sentTo = (country: string, change: (rows: Row[]) => void = () => {}) => parsePtt(edited('abroad', payload => {
      for (const row of payload.dongu!) row.IMERK = row.IMERK.replace('Examplestan', country);
      change(payload.dongu!);
    }), ABROAD);
    expect(sentTo('Germany')).toMatchObject({ destination_country: 'DE' });
    expect(sentTo('Examplestan').destination_country).toBeUndefined();
    // A foreign row without the incoming leg may be a country the item only passes.
    expect(sentTo('Germany', rows => { rows.splice(0, rows.length, ...rows.filter(row => !row.ISLEM.includes('(Gelen)'))); }).destination_country).toBeUndefined();
    expect(sentTo('Germany').pickup_point).toBeUndefined();
    // An item PTT turned back arrives in the country that issued it.
    const returned = JSON.parse(JSON.stringify(fixture('abroad')).replaceAll(ABROAD, 'ZZ000000005DE').replaceAll('Examplestan', 'Germany'));
    expect(parsePtt(returned, 'ZZ000000005DE').destination_country).toBeUndefined();
  });

  it('orders shuffled movements by clock, keeps equal clocks in PTT’s order and reads clocks without seconds', () => {
    const result = parsePtt(fixture('collected'), COLLECTED);
    const shuffled = edited('collected', payload => { payload.dongu!.reverse(); });
    expect(parsePtt(shuffled, COLLECTED).events).toEqual(result.events);
    const tied = edited('collected', payload => {
      payload.dongu![2] = { ...payload.dongu![2]!, ISAAT: '17:45' };
      payload.dongu![1] = { ...payload.dongu![1]!, ISAAT: '17:45' };
      payload.dongu!.reverse();
    });
    expect(parsePtt(tied, COLLECTED).events!.slice(1, 3).map(event => [event.local_time, event.stage])).toEqual([
      ['2026-03-10T17:45:00', 'ready_for_pickup'], ['2026-03-10T17:45:00', 'failed_attempt']]);
  });

  it('stages new wording through the shared rules and keeps the rest visible without a stage', () => {
    const unknown = parsePtt(edited('delivered', payload => { payload.dongu![0]!.ISLEM = ' TARTILDI  '; }), DELIVERED);
    expect(unknown).toMatchObject({ status: 'unknown', last_status_text: 'TARTILDI' });
    expect(unknown.current_stage).toBeUndefined();
    expect(unknown.events![0]).toEqual({ local_time: '2026-03-06T16:40:05', description: 'TARTILDI', location: 'ÖRNEKKÖY ŞUBE ÖRNEKİL-MERKEZ' });
    // An unknown weight is left out.
    expect(parsePtt(edited('delivered', payload => { payload.GR = '1,2'; }), DELIVERED).weight_kg).toBeUndefined();
  });

  it('binds the reply to the whole requested barcode and rejects malformed histories', () => {
    expect(() => parsePtt(fixture('delivered'), RETURNED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parsePtt(fixture('not-found'), DELIVERED)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const many = Array.from({ length: 501 }, (_, index) => ({ IMERK: 'DEMO PKİM', ISAAT: '10:00:00', ISLEM: ' TRANSFER SÜRECİNDE  ',
      ITARIH: '01/03/2026', siraNo: index }));
    for (const payload of [null, [], {}, { sonucKodu: '0' }, { sonucKodu: 0.5 },
      edited('delivered', reply => { delete reply.BARNO; }),
      edited('delivered', reply => { reply.BARNO = 99000000001; }),
      edited('delivered', reply => { reply.BARNO = `${DELIVERED} ${RETURNED}`; }),
      edited('delivered', reply => { delete reply.dongu; }),
      edited('delivered', reply => { reply.dongu = many; }),
      edited('delivered', reply => { reply.dongu![2]!.ISAAT = '25:61:00'; }),
      edited('delivered', reply => { reply.dongu![2]!.ITARIH = '2026-03-05'; }),
      edited('delivered', reply => { reply.dongu![2]!.ITARIH = '31/02/2026'; }),
      edited('delivered', reply => { reply.dongu![2]!.ISLEM = ' / Z**** Y****'; }),
      edited('delivered', reply => { (reply.dongu as unknown[])[2] = 'scan'; }),
      edited('delivered', reply => { (reply.dongu![2] as { ISLEM: unknown }).ISLEM = 7; })]) {
      expect(() => parsePtt(payload, DELIVERED), JSON.stringify(payload)?.slice(0, 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads only the service’s no-movement notice as a missing item', () => {
    expect(() => parsePtt(fixture('not-found'), ABSENT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const english = edited('not-found', reply => { reply.sonucAciklama = 'No tracking history found for the entered barcode.'; });
    expect(() => parsePtt(english, ABSENT)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parsePtt(fixture('invalid'), ABSENT)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    for (const payload of [edited('not-found', reply => { reply.sonucAciklama = 'Sistem hatası.'; }),
      edited('not-found', reply => { reply.sonucKodu = 3; }),
      edited('not-found', reply => { reply.sonucKodu = -1; }),
      edited('delivered', reply => { reply.dongu = []; reply.BARNO = ABSENT; })]) {
      expect(() => parsePtt(payload, ABSENT), JSON.stringify(payload).slice(0, 80)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('takes KP numbers, thirteen-digit barcodes and S10 codes with a valid check digit, and nothing else, without a request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['ZZ000000006TR', 'KP9900000000', 'KP990000000011', '990000000000', '99000000000011', 'ABC']) {
      await expect(carrier(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
      await expect(carrier(fetcher).recognize!(number)).resolves.toEqual({ known: false });
    }
    expect(fetcher).not.toHaveBeenCalled();
    const any = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      const { barkod } = JSON.parse(String(init!.body)) as { barkod: string };
      return reply(text('not-found').replace(ABSENT, barkod));
    });
    for (const number of [ABROAD, 'RR000000014DE', COLLECTED]) {
      await expect(carrier(any).track({ number }), number).rejects.toMatchObject({ kind: 'not_found' });
    }
  });

  it('recognizes a known parcel and the no-movement notice, from plain HTTP', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(reply(text('delivered'))).mockResolvedValueOnce(reply(text('not-found')));
    // A local clock dates the last activity without an instant.
    await expect(carrier(fetcher).recognize!(DELIVERED)).resolves.toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2026-03-06T16:40:05', finished: true });
    await expect(carrier(fetcher).recognize!(ABSENT)).resolves.toEqual({ known: false });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it.each([[302, 'challenge'], [403, 'challenge'], [429, 'rate_limited'], [404, 'transport'], [410, 'transport'],
    [500, 'indeterminate'], [503, 'maintenance']] as const)(
    'keeps HTTP %s as %s during retrieval and recognition, without a retry', async (status, kind) => {
      const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => status === 302
        ? new Response(null, { status, headers: { Location: 'Sayfalar/Anasayfa.aspx' } })
        : reply(text('not-found'), status));
      await expect(carrier(fetcher).track({ number: ABSENT })).rejects.toMatchObject({ kind });
      await expect(carrier(fetcher).recognize!(ABSENT)).rejects.toMatchObject({ kind });
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

  it('keeps block pages, empty and malformed replies apart from missing items', async () => {
    for (const [body, kind] of [
      ['<html><head><title>Request Rejected</title></head><body>The requested URL was rejected.</body></html>', 'challenge'],
      ['<!DOCTYPE html><html><head><title>Just a moment...</title></head><body></body></html>', 'challenge'],
      ['<html><body>Bakım çalışması</body></html>', 'schema'], ['', 'indeterminate'], ['  ', 'indeterminate'],
      ['{"items":[]}', 'schema']] as const) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(reply(body, 200, { 'Content-Type': 'text/html' }));
      await expect(carrier(fetcher).recognize!(DELIVERED), body).rejects.toMatchObject({ kind });
    }
    const bom = vi.fn<typeof fetch>().mockResolvedValue(reply(`\uFEFF${text('delivered')}`));
    await expect(carrier(bom).track({ number: DELIVERED })).resolves.toMatchObject({ status: 'delivered' });
    const large = vi.fn<typeof fetch>().mockResolvedValue(new Response(new Uint8Array(600_000)));
    await expect(carrier(large).track({ number: DELIVERED })).rejects.toThrow('unexpectedly large');
  });

  it('tries once more after a failed connection, inside the caller’s budget', async () => {
    const flaky = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(reply(text('delivered')));
    await expect(carrier(flaky).track({ number: DELIVERED })).resolves.toMatchObject({ status: 'delivered' });
    expect(flaky).toHaveBeenCalledTimes(2);
    const immediate = vi.fn<typeof fetch>().mockResolvedValue(reply(text('delivered')));
    await expect(carrier(immediate).track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) }))
      .rejects.toThrow('cancelled');
    await expect(carrier(immediate).track({ number: DELIVERED }, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(immediate).not.toHaveBeenCalled();
    const slow = vi.fn<typeof fetch>((_input, init) => new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    }));
    await expect(carrier(slow).track({ number: DELIVERED }, { budgetMs: 20.5 }))
      .rejects.toMatchObject({ kind: expect.stringMatching(/^(?:transport|budget)$/) });
    expect(slow.mock.calls.length).toBeLessThanOrEqual(2);
    expect(slow.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  });

  it('routes a parcel filed under PTT to the adapter', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(text('delivered')));
    const answer = await createTracker({ fetcher, providers: [], env: {} }).track({ number: DELIVERED, carrier: 'ptt' }, { budgetMs: 3000 });
    expect(answer).toMatchObject({ carrier: 'ptt', source: 'ptt', result: { current_stage: 'delivered' } });
    expect(fetcher.mock.calls.every(([url]) => String(url) === PTT_ENDPOINT)).toBe(true);
  });

  it('owns KP numbers and is asked about Turkish S10 codes, which detection leaves with the postal fallback', () => {
    expect(detectCarrierMatch(DELIVERED)).toMatchObject({ carrier: 'ptt', confidence: 'high' });
    expect(detectCarrierMatch(ABROAD)).toMatchObject({ carrier: 'intl-post', confidence: 'high' });
    expect(recognitionAskedCarriers(ABROAD)[0]).toBe('ptt');
    expect(recognitionAskedCarriers('ZZ000000006TR')).not.toContain('ptt');
    expect(recognitionAskedCarriers('RR000000014DE')).not.toContain('ptt');
  });

  it('is asked about thirteen digits from 2 with an EAN-13 check digit, only for a parcel in Turkey', () => {
    expect(detectCarrierMatch('2000000000008').candidates).toContain('ptt');
    expect(recognitionAskedCarriers('2000000000008', { countryHint: 'TR' })).toContain('ptt');
    expect(recognitionAskedCarriers('2000000000008')).not.toContain('ptt');
    expect(recognitionAskedCarriers('2000000000008', { countryHint: 'FR' })).not.toContain('ptt');
    // A wrong check digit, or another first digit, is not a PTT barcode.
    expect(detectCarrierMatch('2000000000001').candidates).not.toContain('ptt');
    expect(detectCarrierMatch('3000000000007').candidates).not.toContain('ptt');
  });
});

describe('PTT status vocabulary', () => {
  it("reads the results of PTT's own list by the group it files them under", () => {
    for (const [wording, stage] of [
      // Handed to the PTT office, or to the neighbourhood's headman for an official notice: not to the recipient.
      ['PTT İşyerine Teslim Edildi', 'ready_for_pickup'], ['21.MAD. GORE MUHTARA TESLiM', 'ready_for_pickup'],
      ['Birinci Adreste Aile Bireyine Teslim', 'delivered'], ['İadeten Banka Şubesine Teslim', 'returned'],
      // A round that failed, although it names the round, and customs refusing the import.
      ['Vergi Tebligatı 1. Dağıtımda Tebliğ Edilemedi', 'failed_attempt'], ['Haber Kağıdı Bırakıldı', 'failed_attempt'],
      ['TESLİM EDİLEMEDİ PTT İşyerine Teslim Edildi', 'failed_attempt'], ['Gönderinin İthaline Gümrükçe İzin Verilmedi', 'exception'],
      ['Hasar', 'exception'], ['SMS ile Mesaj Gönderildi Bekliyor', undefined]]) {
      expect(pttScanStage(wording!), wording).toBe(stage);
    }
  });

  it('records every wording the map knows with the stage it gives', () => {
    for (const entry of statuses.entries) {
      const stage = 'stage' in entry ? entry.stage : undefined;
      expect(pttScanStage(entry.wording), entry.wording).toBe(stage);
      expect(statusMap.stage(null, entry.wording.toLowerCase())).toBe(stage);
    }
    expect(pttScanStage('İl   İçi Aktarmada')).toBe('in_transit');
    for (const wording of ['constructor', 'toString', 'PTT İşyerine Girdi', 'PTT İşyerinden Çıktı', 'TESLİMAT']) {
      expect(pttScanStage(wording), wording).toBeUndefined();
    }
    // Leaving the office stays unread alone; sent on to another office, it is transit.
    expect(pttScanStage('PTT İŞYERİNDEN ÇIKTI PTT İŞYERİNE SEVK EDİLDİ')).toBe('in_transit');
    expect(pttScanStage('PTT İşyerinden Çıktı ÖRNEK KİM Merkezine Sevk İşlemi Gerçekleşti.')).toBe('in_transit');
    expect(pttScanStage('CİHET HAZIRLAMA LİSTESİNE EKLENDİ')).toBe('in_transit');
    expect(pttScanStage('İADE TESLİM EDİLDİ')).toBe('returned');
    // The scan names the office the item entered or left before who signed for it.
    for (const wording of ['PTT İşyerine Girdi Zimmet Alındı', 'PTT İşyerinden Çıktı Zimmet Edildi',
      'PTT İşyerine Girdi:PTT İşyerinden Çıktı Zimmet Alındı']) expect(pttScanStage(wording), wording).toBe('in_transit');
    expect(pttScanStage('PTT İşyerine Girdi Cihet Hazırlama Listesine Eklendi')).toBe('in_transit');
    expect(pttScanStage('Gönderi teslim merkezine alindi (Gelen) Hold item at point of delivery (Inb)')).toBe('in_transit');
    // Entering an office stays unread alone; recording an item's arrival from abroad there, it is transit.
    expect(pttScanStage('PTT İŞYERİNE GİRDİ YURTDIŞI KABUL GELİŞ KAYDI YAPILDI')).toBe('in_transit');
    expect(statusMapAnswer({ carrier: 'ptt', description: 'ptt i̇şyerine girdi yurtdışı kabul geliş kaydı yapıldı' }))
      .toEqual({ kind: 'mapped', stage: 'in_transit' });
    // A foreign post's item waiting at the recipient's collection point (the UPU's EDH), with or without PTT's words.
    expect(pttScanStage('Receive item at collection point for pick-up (Inb)')).toBe('ready_for_pickup');
    expect(statusMap.stage('7', 'teslim edildi')).toBeUndefined();
    expect(statusMapAnswer({ carrier: 'ptt', description: 'PTT İŞYERİNDE' })).toEqual({ kind: 'mapped', stage: 'ready_for_pickup' });
    // The item signed over to whoever carries it on to the next office.
    expect(statusMapAnswer({ carrier: 'ptt', description: 'Zimmet Edildi' })).toEqual({ kind: 'mapped', stage: 'in_transit' });
    expect(pttScanStage('Zimmet Alındı')).toBe('in_transit');
    expect(pttScanStage('Gonderi teslim merkezinde alindi (Gelen) Receive item at delivery office (Inb)')).toBe('in_transit');
  });
});

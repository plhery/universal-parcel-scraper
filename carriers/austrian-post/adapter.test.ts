import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { recognitionCandidates } from '../../core/catalog/recognition.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, austrianPostBranch, AustrianPostTracker, normalizeAustrianPostNumber, parseAustrianPostResponse } from './adapter.js';
import type { SameInstantScan } from '../../core/catalog/eventIdentity.js';
import { austrianPostPlace, sameInstantIdentityPolicy } from './identity.js';
import { austrianPostEventStatus, austrianPostSummaryStatus, statusMap } from './status.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { resultStage } from '../../core/result/resolve.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';

const NUMBER = '1000000000000000000001';
const fixture = () => JSON.parse(readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'));
// A returned letter, scanned in the destination country under its delivery area.
const RETURNED = 'LP123456785AT';
const returned = () => JSON.parse(readFileSync(new URL('./fixtures/returned.json', import.meta.url), 'utf8'));
// A Hermes Austria parcel under Hermes's number, left in a Post Empfangsbox and taken out of it.
const HERMES = '10000000000005';
const receivingBox = () => JSON.parse(readFileSync(new URL('./fixtures/receiving-box.json', import.meta.url), 'utf8'));
// A parcel sent to Italy through EURODIS, which the reply names by the partner's barcode once the partner takes it over.
const ABROAD = '1000000000000000000003';
const EURODIS = '019999999999999999999980';
const eurodis = () => JSON.parse(readFileSync(new URL('./fixtures/eurodis.json', import.meta.url), 'utf8'));
// A parcel for Germany under the plate from DHL's number range Austrian Post gives it, announced by its sender.
const PLATE = 'JJATA9999999999999990';
const plate = () => JSON.parse(readFileSync(new URL('./fixtures/germany-plate.json', import.meta.url), 'utf8'));
// A letter Deutsche Post sends to Austria, put through the letterbox.
const INBOUND = 'LY000000005DE';
const inbound = () => JSON.parse(readFileSync(new URL('./fixtures/inbound.json', import.meta.url), 'utf8'));
// An item China Post sends to Austria, held in customs over its declaration.
const HELD = 'LM000000005CN';
const customs = () => JSON.parse(readFileSync(new URL('./fixtures/customs.json', import.meta.url), 'utf8'));

describe('Austrian Post public tracking', () => {
  it('binds history to the item and classifies scans independently of the summary', () => {
    const result = parseAustrianPostResponse(fixture(), NUMBER);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', weight_kg: 0.45, last_update: '2026-03-29T13:00:00.747Z' });
    expect(result.events?.map((event) => event.stage)).toEqual(['delivered', 'failed_attempt', 'out_for_delivery', 'in_transit', 'registered']);
    expect(result.events?.[0]).toMatchObject({ location: 'Synthetic destination' });
  });

  it('follows the newest scan after the round while the summary still reads in delivery', () => {
    // The round (AZT), then a notice under the summary IZ, the page's whole delivery phase.
    const afterRound = (reason: string, wording: string, summary = 'IZ') => {
      const payload = fixture();
      payload.data.einzelsendung.status = summary;
      payload.data.einzelsendung.sendungsEvents = [...payload.data.einzelsendung.sendungsEvents.slice(0, 3),
        { timestamp: '2026-03-28T14:30:00+00:00', status: 'RU', reasontypecode: reason, trackingDesc: wording, eventPlaceName: '' }];
      return parseAustrianPostResponse(payload, NUMBER);
    };
    // A delivery put off to an appointment with the recipient (TV), in German and in the page's English.
    for (const wording of ['Zustellung nach Terminvereinbarung', 'Item will be delivered on appointment']) {
      expect(afterRound('TV', wording)).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: wording });
    }
    expect(afterRound('HB', 'Empfänger nicht angetroffen - brieflich benachrichtigt')).toMatchObject({ current_stage: 'failed_attempt' });
    // An address error that keeps the round from delivering, with no attempt at the door and no reason the map reads.
    expect(afterRound('XX', 'Sendung kann wegen eines Adressfehlers aktuell nicht zugestellt werden. Weitere Info folgt.'))
      .toMatchObject({ status: 'exception', current_stage: 'exception' });
    // The post asking the sender for missing information, logged with the address error: the parcel waits on it.
    const clarification = 'Sendung ist in Klärung mit Versender∗in, weil uns Informationen fehlen. Weitere Info folgt.';
    expect(afterRound('XX', clarification)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(statusMapAnswer({ carrier: 'austrian-post', providerCode: 'CLA', description: clarification })).toEqual({ kind: 'mapped', stage: 'exception' });
    // A delivery that failed at the address, read by its wording whatever its reason, never as a delivery.
    expect(afterRound('XX', 'Sendung konnte nicht an der Lieferadresse zugestellt werden. Weitere Info folgt in Kürze.'))
      .toMatchObject({ status: 'exception', current_stage: 'failed_attempt' });
    expect(afterRound('HS', 'Sendung zur Selbstabholung hinterlegt')).toMatchObject({ current_stage: 'ready_for_pickup' });
    // A notice the map does not read leaves the summary's stage, and so does another summary.
    expect(afterRound('XX', 'Synthetic notice')).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    expect(afterRound('TV', 'Zustellung nach Terminvereinbarung', 'ZU')).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    // Without a round before it, a scan in transit is no outcome of one.
    const early = fixture();
    early.data.einzelsendung.status = 'IZ';
    early.data.einzelsendung.sendungsEvents = early.data.einzelsendung.sendungsEvents.slice(0, 2);
    expect(parseAustrianPostResponse(early, NUMBER)).toMatchObject({ current_stage: 'out_for_delivery' });
  });

  it('reads a delay in processing as the parcel going on, by its event status and by the map', () => {
    const wording = 'Verzögerung bei der Bearbeitung der Sendung';
    expect(austrianPostEventStatus('RU', '', wording)).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(statusMapAnswer({ carrier: 'austrian-post', providerCode: 'RU', description: wording })).toEqual({ kind: 'mapped', stage: 'in_transit' });
  });

  it('follows the newest scan past acceptance when a partner abroad files the parcel under accepted again', () => {
    // The round, a delivery put off to an appointment, then a parcel station abroad taking the parcel in (ANI, reason
    // PSP), which the read words "unknown" and the summary files under accepted (AN).
    const payload = fixture();
    payload.data.einzelsendung.status = 'AN';
    payload.data.einzelsendung.sendungsEvents = [...payload.data.einzelsendung.sendungsEvents.slice(0, 3),
      { timestamp: '2026-03-28T14:30:00+00:00', status: 'RU', reasontypecode: 'TV', trackingDesc: 'Zustellung nach Terminvereinbarung', eventPlaceName: '' },
      { timestamp: '2026-03-28T15:30:00+00:00', status: 'ANI', reasontypecode: 'PSP', trackingDesc: 'unknown', eventPlaceName: '' }];
    const result = parseAustrianPostResponse(payload, NUMBER);
    // post.at's own query labels the scan, which the map leaves without a stage.
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Sendung an Paketstation im Ausland angenommen' });
    // It keeps the stage of the scan before it, so its "angenommen" is not read as an acceptance.
    expect(result.events?.[0]).toEqual({ time: '2026-03-28T15:30:00Z', description: 'Sendung an Paketstation im Ausland angenommen', provider_code: 'ANI', stage: 'in_transit', stage_source: 'none' });
    expect(result.events?.[1]).toMatchObject({ provider_code: 'RU', stage: 'in_transit' });
    // The placeholder of a scan the page has no label for is no wording.
    payload.data.einzelsendung.sendungsEvents[4].reasontypecode = 'XX';
    const unlabelled = parseAustrianPostResponse(payload, NUMBER);
    expect(unlabelled).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Zustellung nach Terminvereinbarung' });
    expect(unlabelled.events?.[0]).toEqual({ time: '2026-03-28T15:30:00Z', provider_code: 'ANI' });
    // Before any scan past acceptance, the summary stands.
    payload.data.einzelsendung.sendungsEvents = payload.data.einzelsendung.sendungsEvents.slice(0, 1);
    expect(parseAustrianPostResponse(payload, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'accepted' });
  });

  it('reads the measured size, the delivery time and scan codes, and never a shipper', () => {
    const payload = fixture();
    payload.data.einzelsendung.dimensions = { length: 35, width: 31, height: 7 };
    payload.data.einzelsendung.shipper = { name: 'PRIVATE NAME', street: 'PRIVATE STREET', postalCode: 'PRIVATE CODE', city: 'PRIVATE CITY' };
    const result = parseAustrianPostResponse(payload, NUMBER);
    expect(result).toMatchObject({ dimensions_text: '35 × 31 × 7 cm', delivered_at: '2026-03-29T13:00:00.747Z' });
    expect(result.sender_name).toBeUndefined();
    expect(result.events?.map((event) => event.provider_code)).toEqual(['IZ', 'RU', 'AZT', 'BEI', 'AV']);
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    payload.data.einzelsendung.dimensions = { length: 35, width: 0, height: 7 };
    const unmeasured = parseAustrianPostResponse(payload, NUMBER);
    expect(unmeasured.dimensions_text).toBeUndefined();
  });

  it('keeps the postcode of a delivery area and of a facility', () => {
    const payload = fixture();
    const scans: Array<{ status: string; eventPlaceName: string }> = payload.data.einzelsendung.sendungsEvents;
    scans.find((scan) => scan.status === 'IZ')!.eventPlaceName = 'PLZ 9873';
    scans.find((scan) => scan.status === 'AZT')!.eventPlaceName = 'Zustellbasis Beispielort, PLZ 8762';
    const result = parseAustrianPostResponse(payload, NUMBER);
    expect(result.events?.[0]?.location).toBe('9873');
    expect(result.events?.map((event) => event.location)).toContain('Zustellbasis Beispielort, 8762');
    expect(JSON.stringify(result)).not.toContain('PLZ');
  });

  it('writes a delivery area abroad as its postcode and country', () => {
    const result = parseAustrianPostResponse(returned(), RETURNED);
    expect(result.events?.map((event) => event.location)).toEqual(['X, DE', '1, DE', 'DE', undefined, 'Synthetic logistics centre', undefined]);
    expect(JSON.stringify(result)).not.toContain('PLZ');
    for (const [area, place] of [['PLZ IT', 'IT'], ['plz at', 'AT'], ['PLZ FR 1', '1, FR'], ['PLZ  NL  X', 'X, NL'],
      ['PLZ GB AB1 2CD', 'AB1 2CD, GB'], ['PLZ 12345', '12345']]) expect(austrianPostPlace(area!), area).toBe(place);
    // A partner's scan abroad names the country after the delivery area.
    for (const [area, place] of [['PLZ 12345, Deutschland', '12345, Deutschland'], ['plz 01234,  Italien', '01234, Italien'],
      ['PLZ DE, Deutschland', 'Deutschland']]) expect(austrianPostPlace(area!), area).toBe(place);
    // A place with the letters inside a word stays.
    for (const place of ['Plzeň', 'PLZEN 1', 'Logistikzentrum Plzeňská', 'Logistikzentrum Beispielstadt, Deutschland']) {
      expect(austrianPostPlace(place), place).toBe(place);
    }
  });

  it("writes a partner's town or an office's code without the word for a postcode, and the network's name as no place", () => {
    const scan = (location: string) => ({ description: 'Synthetic wording', location, stage: 'in_transit', providerCode: 'TRA' }) as unknown as SameInstantScan;
    for (const [given, place] of [['PLZ BEISPIELSTADT 2, Deutschland', 'BEISPIELSTADT 2, Deutschland'], ['PLZ Beispielort, Italien', 'Beispielort, Italien'],
      ['PLZ ATVIEA', 'ATVIEA'], ['PLZ AB1 2CD, GB', 'AB1 2CD, GB'], ['PLZ Eurodis, Rumänien', 'Rumänien'], ['PLZ Eurodis', ''], ['PLZ System', ''],
      ['PLZ Systemstadt, Deutschland', 'Systemstadt, Deutschland'], ['PLZ 987300', '9873'], ['PLZ 987301', '987301']]) {
      expect(austrianPostPlace(given!), given).toBe(place);
      // The row stored with the word is the same scan.
      expect(sameInstantIdentityPolicy.matches!(scan(place!), scan(given!)), given).toBe(true);
    }
    const payload = fixture();
    payload.data.einzelsendung.sendungsEvents.find((event: { status: string }) => event.status === 'BEI').eventPlaceName = 'PLZ Eurodis';
    expect(parseAustrianPostResponse(payload, NUMBER).events!.find((event) => event.provider_code === 'BEI')).not.toHaveProperty('location');
  });

  it('keeps the row of a scan stored without its postcode, or with the word for it', () => {
    const scan = (location: string) => ({ description: 'Synthetic wording', location, stage: 'in_transit', providerCode: 'AZT' }) as unknown as SameInstantScan;
    for (const [incoming, stored] of [['9873', ''], ['9873', 'PLZ 9873'], ['DE', 'PLZ DE'], ['Zustellbasis Beispielort, 8762', 'Zustellbasis Beispielort'],
      ['Zustellbasis Beispielort, 8762', 'Zustellbasis Beispielort, PLZ 8762']]) {
      expect(sameInstantIdentityPolicy.matches!(scan(incoming!), scan(stored!)), `${stored} → ${incoming}`).toBe(true);
    }
    expect(sameInstantIdentityPolicy.matches!(scan('Zustellbasis Beispielort, 8762'), scan('Zustellbasis Musterort'))).toBe(false);
  });

  describe('a parcel in a Post Empfangsbox', () => {
    it('is ready for collection in the box and delivered once taken out, though that scan carries IZ', () => {
      const result = parseAustrianPostResponse(receivingBox(), HERMES);
      expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Sendung aus Postempfangsbox abgeholt',
        delivered_at: '2026-07-03T16:00:00Z', weight_kg: 2.5 });
      expect(result.events?.map((event) => [event.provider_code, event.stage])).toEqual([
        ['IZ', 'delivered'], ['PUG', 'ready_for_pickup'], ['ONT', 'out_for_delivery'], ['BEI', 'in_transit'],
        ['BAU', 'in_transit'], ['PUP', 'in_transit'], ['AN', 'accepted'], ['AV', 'registered'],
      ]);
      expect(JSON.stringify(result)).not.toContain('PLZ');
    });

    it('stays ready for collection until the recipient takes it out', () => {
      const payload = receivingBox();
      payload.data.einzelsendung.status = 'EB';
      payload.data.einzelsendung.sendungsEvents.pop();
      const result = parseAustrianPostResponse(payload, HERMES);
      expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup', last_status_text: 'Sendung in Postempfangsbox abholbereit',
        expected_delivery: null });
      expect(result).not.toHaveProperty('delivered_at');
    });

    it('reads the collection by its reason or its wording alone', () => {
      expect(austrianPostEventStatus('IZ', 'ZPB', 'Synthetic wording')?.stage).toBe('delivered');
      expect(austrianPostEventStatus('IZ', '', 'Sendung aus Postempfangsbox abgeholt')?.stage).toBe('delivered');
      expect(austrianPostEventStatus('PUG', '2034', 'Synthetic wording')?.stage).toBe('ready_for_pickup');
      expect(statusMap.stage('IZ', 'sendung aus postempfangsbox abgeholt')).toBe('delivered');
      // Taken out of a Poststation, where EAW put it.
      expect(austrianPostEventStatus('IZ', 'ZAW', 'Synthetic wording')?.stage).toBe('delivered');
      expect(austrianPostEventStatus('IZ', '', 'Sendung aus Poststation abgeholt')?.stage).toBe('delivered');
      expect(statusMap.stage('IZ', 'sendung aus poststation abgeholt')).toBe('delivered');
      expect(statusMap.stage(null, 'sendung wurde zugestellt')).toBe('delivered');
      // Handed to the recipient, under IZ.
      expect(austrianPostEventStatus('IZ', '', 'Sendung an Empfänger∗in übergeben')?.stage).toBe('delivered');
      expect(statusMap.stage('IZ', 'Sendung an Empfänger*in übergeben')).toBe('delivered');
      // Put in the letterbox, under IZ; the round itself stays out for delivery.
      expect(austrianPostEventStatus('IZ', '', 'Sendung in Postkasten zugestellt')?.stage).toBe('delivered');
      expect(statusMap.stage('IZ', 'sendung in postkasten zugestellt')).toBe('delivered');
      // Handed to a colleague at the delivery address, under IZ.
      expect(austrianPostEventStatus('IZ', '', 'Sendung wurde an Kolleg∗in an Lieferadresse zugestellt')?.stage).toBe('delivered');
      expect(statusMap.stage('IZ', 'sendung wurde an kolleg*in an lieferadresse zugestellt')).toBe('delivered');
      // Delivered at the delivery address itself, under IZ.
      expect(austrianPostEventStatus('IZ', '', 'Sendung wurde an Lieferadresse zugestellt')?.stage).toBe('delivered');
      expect(statusMap.stage('IZ', 'sendung wurde an lieferadresse zugestellt')).toBe('delivered');
      // Handed over at a logistics centre, to the recipient or for its onward transport, under IZ: the delivery, dated.
      const handedOver = 'Sendung dem Empfänger übergeben/zum weiteren Transport an den Empfänger übergeben';
      expect(statusMap.stage('IZ', handedOver.toLowerCase())).toBe('delivered');
      const payload = fixture();
      Object.assign(payload.data.einzelsendung.sendungsEvents.at(-1), { reasontypecode: '', trackingDesc: handedOver });
      expect(parseAustrianPostResponse(payload, NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered',
        last_status_text: handedOver, delivered_at: '2026-03-29T13:00:00.747Z' });
      expect(austrianPostEventStatus('RU', '', 'Sendung konnte nicht an der Lieferadresse zugestellt werden. Weitere Info folgt in Kürze.')?.stage)
        .not.toBe('delivered');
      expect(austrianPostEventStatus('IZ', '', 'Sendung in Zustellung')?.stage).toBe('out_for_delivery');
      // An item sent abroad at Vienna airport, its sentence's full stop and all.
      expect(austrianPostEventStatus('EXP', 'R24', 'Sendung ist am Flughafen angekommen und ins Zielland unterwegs.')?.stage).toBe('in_transit');
      // The reason decides a box scan's stage, so its wording alone does not.
      expect(statusMap.stage('PUG', 'sendung in postempfangsbox abholbereit')).toBeUndefined();
    });
  });

  it('reads a parcel sent abroad under the EURODIS barcode the reply names for its 22-digit number', () => {
    const payload = fixture();
    Object.assign(payload.data.einzelsendung, {
      sendungsnummer: '019999999999999999999980', activeIdentityCode: '019999999999999999999980', originalIdentityCode: NUMBER,
    });
    expect(parseAustrianPostResponse(payload, NUMBER)).toMatchObject({
      status: 'delivered', canonical_tracking_number: '019999999999999999999980',
    });
    expect(parseAustrianPostResponse(fixture(), NUMBER)).not.toHaveProperty('canonical_tracking_number');
    // A barcode alone, without the reply naming the number asked, is another item.
    const unbound = fixture();
    unbound.data.einzelsendung.sendungsnummer = '019999999999999999999980';
    expect(() => parseAustrianPostResponse(unbound, NUMBER)).toThrow('different shipment');
  });

  it('reads a parcel for Germany under its JJATA plate and keeps the plate as its number', () => {
    const result = parseAustrianPostResponse(plate(), PLATE);
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered',
      last_status_text: 'Versender∗in bereitet die Sendung für den Versand vor', last_update: '2026-11-25T13:21:42Z' });
    expect(result).not.toHaveProperty('canonical_tracking_number');
    // Its 22-digit number alone binds the reply only when that number is asked.
    expect(parseAustrianPostResponse(plate(), '1000000000000000000005')).toMatchObject({ canonical_tracking_number: PLATE });
  });

  it("reads a parcel for Germany asked by its second plate, which the reply names by the first", () => {
    const second = 'JJATA9999999999999983';
    const result = parseAustrianPostResponse(plate(), second);
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered' });
    // The plate asked stays the parcel's number.
    expect(result).not.toHaveProperty('canonical_tracking_number');
    // Another kind of number still has to be one the reply names.
    expect(() => parseAustrianPostResponse(plate(), '1000000000000000000013')).toThrow('Austrian Post returned a different shipment');
    const ownOnly = plate();
    ownOnly.data.einzelsendung.originalIdentityCode = null;
    expect(() => parseAustrianPostResponse(ownOnly, second)).toThrow('Austrian Post returned a different shipment');
  });

  it("finds a parcel by its sender's reference and gives the number Austrian Post tracks it under", () => {
    const reference = 'ZOUS00000000000';
    for (const own of [NUMBER, 'CA999999995AT']) {
      const payload = fixture();
      Object.assign(payload.data.einzelsendung, { sendungsnummer: own, activeIdentityCode: own, originalIdentityCode: own });
      expect(parseAustrianPostResponse(payload, reference)).toMatchObject({ current_stage: 'delivered', canonical_tracking_number: own });
      // Any other number still has to be one the reply names.
      expect(() => parseAustrianPostResponse(payload, ABROAD)).toThrow('Austrian Post returned a different shipment');
    }
    const foreign = fixture();
    for (const own of ['', '1', 'CA999999994AT', INBOUND]) {
      foreign.data.einzelsendung.sendungsnummer = own;
      expect(() => parseAustrianPostResponse(foreign, reference), own).toThrow('Austrian Post returned a different shipment');
    }
    expect(() => parseAustrianPostResponse({ data: { einzelsendung: null } }, reference)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(normalizeAustrianPostNumber(reference.toLowerCase())).toBe(reference);
    for (const near of [reference.slice(0, -1), `${reference}0`, reference.replace('ZOUS', 'ZOUT'), `X${reference}`]) {
      expect(() => normalizeAustrianPostNumber(near), near).toThrow(InvalidInputError);
    }
  });

  it('follows an item another post sends to Austria from its posting abroad to the letterbox', () => {
    const result = parseAustrianPostResponse(inbound(), INBOUND);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'eingeworfen',
      delivered_at: '2026-03-06T10:24:35.810Z' });
    expect(result.events?.map((event) => [event.description, event.stage])).toEqual([
      ['eingeworfen', 'delivered'],
      ['Sendung in Zustellung', 'out_for_delivery'],
      ['Sendung in Bearbeitung Österreich', 'in_transit'],
      ['Sendung in Österreich im Logistkzentrum eingetroffen', 'in_transit'],
      ['Sendung in Bearbeitung Aufgabeland', 'in_transit'],
      ['Sendung für Auslandstransport bereit', 'in_transit'],
      ['Sendung ins Zielland unterwegs', 'in_transit'],
      ['Postaufgabe im Ausland', 'accepted'],
    ]);
    expect(statusMap.stage('BNT', 'postaufgabe im ausland')).toBe('accepted');
    expect(statusMap.stage('ANI', 'sendung wurde im ausland angenommen')).toBe('accepted');
    expect(austrianPostEventStatus('ANI', '', 'Sendung wurde im Ausland angenommen')).toMatchObject({ stage: 'accepted' });
    expect(statusMap.stage('EXP', 'sendung ins zielland unterwegs')).toBe('in_transit');
    expect(statusMap.stage('BNT', 'eingeworfen')).toBe('delivered');
    // Only the bare wording: a notice put through the letterbox is no delivery.
    expect(austrianPostEventStatus('BNT', '', 'Benachrichtigung eingeworfen')).toBeUndefined();
  });

  it('reads its first scan of a parcel received for transport as accepted, though BEI usually means processing', () => {
    const payload = fixture();
    payload.data.einzelsendung.status = 'AN';
    payload.data.einzelsendung.sendungsEvents = payload.data.einzelsendung.sendungsEvents.slice(0, 2);
    payload.data.einzelsendung.sendungsEvents[1].trackingDesc = 'Zum Transport erhalten';
    const result = parseAustrianPostResponse(payload, NUMBER);
    expect(result).toMatchObject({ current_stage: 'accepted', last_status_text: 'Zum Transport erhalten' });
    expect(result.events?.map((event) => [event.provider_code, event.stage])).toEqual([['BEI', 'accepted'], ['AV', 'registered']]);
    expect(statusMap.stage('BEI', 'zum transport erhalten')).toBe('accepted');
    expect(austrianPostEventStatus('BEI', 'EZ', 'Sendung im Logistikzentrum in Bearbeitung')?.stage).toBe('in_transit');
  });

  it('reads the customs scans of an item from abroad as customs, which give the parcel its stage', () => {
    const result = parseAustrianPostResponse(customs(), HELD);
    expect(result).toMatchObject({ status: 'unknown', expected_delivery: null,
      last_status_text: 'Zollanmeldungshindernis - Rückmeldung vom Empfänger eingelangt' });
    expect(result.events?.map((event) => [event.provider_code, event.stage])).toEqual([
      ['SN', 'customs'], ['CUD', 'customs'], ['LAG', 'customs'], ['CUS', 'customs'], ['IMP', 'in_transit'], ['IMP', 'in_transit'],
    ]);
    expect(resultStage(result)).toBe('customs');
    expect(statusMap.stage('CUS', 'sendung im zollanmeldungsprozess. weitere info folgt.')).toBe('customs');
    expect(statusMap.stage('LAG', 'lagereingang - zollanmeldungshindernis')).toBe('customs');
    expect(statusMap.stage('SN', 'zollanmeldungshindernis - rückmeldung vom empfänger eingelangt')).toBe('customs');
    // The delay names its reason, whichever it is.
    expect(statusMap.stage('CUD', 'sendung ist im zollprozess verzögert. grund: unplausibler warenwert.')).toBe('customs');
    expect(austrianPostEventStatus('CUD', '', 'Sendung ist im Zollprozess verzögert. Grund: Synthetic reason.')?.stage).toBe('customs');
    expect(austrianPostEventStatus('CUD', '', 'Sendung ist im Zollprozess verzögert.')).toBeUndefined();
    // The customs process under way, then done, after which the item goes on to its delivery.
    expect(austrianPostEventStatus('CUS', '', 'Sendung ist im Zollprozess. Weitere Info folgt.')?.stage).toBe('customs');
    expect(austrianPostEventStatus('CUS', '', 'Zollprozess ist abgeschlossen. In Folge wird die Sendung zugestellt.')?.stage).toBe('in_transit');
    expect(statusMap.stage('CUS', 'zollprozess ist abgeschlossen. in folge wird die sendung zugestellt.')).toBe('in_transit');
  });

  it('rejects a different returned item', () => {
    const payload = fixture();
    payload.data.einzelsendung.sendungsnummer = '1000000000000000000002';
    expect(() => parseAustrianPostResponse(payload, NUMBER)).toThrow('different shipment');
    // Only a 22-digit number may answer under a 24-digit barcode.
    for (const [asked, answered] of [[NUMBER, '01000000000000000000001'], [NUMBER, '0100000000000000000000001'], ['019999999999999999999980', NUMBER]] as const) {
      const other = fixture();
      other.data.einzelsendung.sendungsnummer = answered;
      expect(() => parseAustrianPostResponse(other, asked), answered).toThrow('different shipment');
    }
    // A Hermes number binds the whole reply's number too.
    const box = receivingBox();
    box.data.einzelsendung.sendungsnummer = `00000000${HERMES}`;
    expect(() => parseAustrianPostResponse(box, HERMES)).toThrow('different shipment');
  });

  it('follows a parcel the reply names by its partner’s barcode abroad, under the number Austrian Post gave it', () => {
    const result = parseAustrianPostResponse(eurodis(), ABROAD);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update: '2026-03-12T10:15:00Z' });
    expect(result.events?.map((event) => [event.provider_code, event.stage, event.location])).toEqual([
      ['IZ', 'delivered', '00000, Italien'], ['AZT', 'out_for_delivery', '00000, Italien'], ['IMP', 'in_transit', 'Italien'],
      ['PUG', 'in_transit', 'Synthetic logistics centre'], ['BEI', 'in_transit', 'Synthetic logistics centre'], ['AV', 'registered', undefined],
    ]);
    // The partner's barcode answers for the same parcel.
    expect(parseAustrianPostResponse(eurodis(), EURODIS)).toMatchObject({ status: 'delivered' });
    // Another parcel's original number binds nothing.
    const other = eurodis();
    other.data.einzelsendung.originalIdentityCode = '1000000000000000000002';
    expect(() => parseAustrianPostResponse(other, ABROAD)).toThrow('different shipment');
    // Only Romania's member is known to answer the network's barcode.
    expect(result).not.toHaveProperty('delivery_carrier');
  });

  it('names FAN Courier with the EURODIS barcode for a parcel the network carries in Romania', () => {
    const payload = eurodis();
    for (const event of payload.data.einzelsendung.sendungsEvents) {
      if (typeof event.eventPlaceName === 'string') event.eventPlaceName = event.eventPlaceName.replace('Italien', 'Rumänien');
    }
    expect(parseAustrianPostResponse(payload, ABROAD)).toMatchObject({
      canonical_tracking_number: EURODIS, delivery_carrier: 'fan-courier', delivery_tracking_number: EURODIS,
    });
    expect(parseAustrianPostResponse(payload, EURODIS)).toMatchObject({ delivery_carrier: 'fan-courier', delivery_tracking_number: EURODIS });
    // Before the network names its barcode, there is no number FAN would answer.
    Object.assign(payload.data.einzelsendung, { sendungsnummer: ABROAD, activeIdentityCode: ABROAD });
    expect(parseAustrianPostResponse(payload, ABROAD)).not.toHaveProperty('delivery_carrier');
  });

  describe("a partner's scans abroad", () => {
    const scan = (timestamp: string, status: string, trackingDesc: string, eventPlaceName = '', eventcountry: string | null = null, eventpostalcode = '') => (
      { timestamp: `${timestamp}.000+00:00`, status, reasontypecode: '', trackingDesc, eventPlaceName, eventcountry, eventpostalcode });
    const read = (number: string, sendungsEvents: unknown[], original = number) => parseAustrianPostResponse({ data: { einzelsendung: {
      sendungsnummer: number, activeIdentityCode: number, originalIdentityCode: original, status: 'IV', sendungsEvents } } }, number);
    const times = (result: ReturnType<typeof read>) => result.events!.map((event) => event.time);

    it("reads them on their country's clock, which Austrian Post gives Vienna's offset, and names the destination", () => {
      // The EURODIS member's own tracker had these scans at the same wall clock in Romania.
      const romania = read(EURODIS, [
        scan('2026-12-01T21:46:56', 'BEI', 'Sendung im Logistikzentrum in Bearbeitung', 'Synthetic logistics centre, PLZ 1000', 'AT', '1000'),
        scan('2026-12-02T18:18:00', 'TRA', 'Sendung ist bei Logistikpartner∗in in Bearbeitung', 'PLZ Budapest, Ungarn', 'HU', 'Budapest'),
        scan('2026-12-03T01:54:00', 'IMP', 'Sendung im Zielland angekommen', 'PLZ Eurodis, Rumänien', 'RO', 'Eurodis'),
        scan('2026-12-03T08:44:00', 'AZT', 'Sendung in Zustellung', 'PLZ Beispielort, Rumänien', 'RO', 'Beispielort'),
        // To the second, a scan is Austrian Post's own.
        scan('2026-12-03T09:44:21', 'RU', 'Verzögerung bei der Bearbeitung der Sendung', 'PLZ Beispielort, Rumänien', 'RO', 'Beispielort'),
      ], ABROAD);
      expect(times(romania)).toEqual(['2026-12-03T09:44:21Z', '2026-12-03T09:44:00+02:00', '2026-12-03T02:54:00+02:00', '2026-12-02T18:18:00Z', '2026-12-01T21:46:56Z']);
      expect(romania).toMatchObject({ destination_country: 'RO' });
      expect(romania).not.toHaveProperty('origin_country');
      // Parcelforce's own scans had these an hour later, also at its office of exchange and for the one without a place.
      const britain = read(RETURNED, [
        scan('2026-12-07T10:47:00', 'EXP', 'Sendung ist am Flughafen angekommen und ins Zielland unterwegs.', 'PLZ ATVIEA', null, 'ATVIEA'),
        scan('2026-12-09T20:46:00', 'IMP', 'Sendung im Zielland angekommen', 'PLZ GBCVTA, GB', 'GB', 'GBCVTA'),
        scan('2026-12-10T09:54:00', 'CUS', 'Zollprozess ist abgeschlossen. In Folge wird die Sendung zugestellt.'),
      ]);
      expect(times(britain)).toEqual(['2026-12-10T10:54:00+00:00', '2026-12-09T21:46:00+00:00', '2026-12-07T10:47:00Z']);
      expect(britain).toMatchObject({ destination_country: 'GB' });
      // The row stored with Vienna's offset is the same scan.
      expect(sameInstantIdentityPolicy.relabelledFrom).toBe('Europe/Vienna');
    });

    it("reads the sending post's scans of an item for Austria on that post's clock, but not a dispatch at its office of exchange", () => {
      const named = read('RR123456785RO', [
        scan('2026-11-27T10:03:00', 'ANI', 'Sendung wurde im Ausland angenommen', 'PLZ ROB*00001, Rumänien', 'RO', 'ROB*00001'),
        scan('2026-11-28T13:03:00', 'EXP', 'Sendung ins Zielland unterwegs', 'PLZ ROBUHB, Rumänien', 'RO', 'ROBUHB'),
      ]);
      expect(times(named)).toEqual(['2026-11-28T13:03:00Z', '2026-11-27T11:03:00+02:00']);
      expect(named).not.toHaveProperty('destination_country');
      // Without a place, the sender's scans are its country's until the item arrives.
      const unplaced = read('LP123456785LT', [
        scan('2026-12-08T04:52:00', 'ANI', 'Sendung wurde im Ausland angenommen'),
        scan('2026-12-08T07:28:00', 'EXP', 'Sendung ins Zielland unterwegs'),
        scan('2026-12-11T18:55:52', 'IMP', 'Sendung in Österreich im Logistkzentrum eingetroffen'),
        scan('2026-12-11T19:10:00', 'BNT', 'Sendung in Bearbeitung Österreich'),
      ]);
      expect(times(unplaced)).toEqual(['2026-12-11T19:10:00Z', '2026-12-11T18:55:52Z', '2026-12-08T08:28:00+02:00', '2026-12-08T05:52:00+02:00']);
      expect(unplaced).toMatchObject({ destination_country: 'AT' });
      // Its arrival in Austria is Austrian Post's own scan, on a whole minute too.
      expect(times(read('LP123456785LT', [scan('2026-12-11T18:55:00', 'IMP', 'Sendung in Österreich im Logistkzentrum eingetroffen')])))
        .toEqual(['2026-12-11T18:55:00Z']);
    });
  });

  describe('the branch a parcel waits at', () => {
    const KEY = '10000000000000001';
    const branch = { data: { branch: { branchkey: KEY, longname: 'Filiale 0000 und bank99',
      address: { streetname: 'Beispielgasse', streetnumber: '2a', postalcode: '0000', city: 'Beispielort' } } } };
    // Live shape: the notice after the round, the parcel put at the branch, and the code sent to the recipient.
    const waiting = (summary = 'EB') => {
      const payload = fixture();
      Object.assign(payload.data.einzelsendung, { status: summary, branchkey: KEY, sendungsEvents: [
        { timestamp: '2026-12-09T07:08:54.000+00:00', status: 'AZT', reasontypecode: 'AT', trackingDesc: 'Sendung in Zustellung', eventPlaceName: 'PLZ 0000', eventcountry: 'AT' },
        { timestamp: '2026-12-09T09:09:38.000+00:00', status: 'HIA', reasontypecode: 'HO', trackingDesc: 'Sendung in Filiale/Partner/Shop abholbereit', eventPlaceName: 'PLZ 0000', eventcountry: 'AT' },
        ...(summary === 'ZU' ? [{ timestamp: '2026-12-10T13:24:35.000+00:00', status: 'IZ', reasontypecode: 'ZP', trackingDesc: 'Sendung an Empfänger∗in übergeben', eventPlaceName: 'PLZ 0000', eventcountry: 'AT' }] : [])] });
      return payload;
    };
    const answers = (...bodies: unknown[]) => bodies.reduce<ReturnType<typeof vi.fn<typeof fetch>>>(
      (fetcher, body) => fetcher.mockResolvedValueOnce(new Response(JSON.stringify(body))), vi.fn<typeof fetch>());

    it.each([['EB', 'ready_for_pickup'], ['ZU', 'delivered']])('names it from the website\'s directory (%s)', async (summary, stage) => {
      const fetcher = answers(waiting(summary), branch);
      await expect(new AustrianPostTracker({ fetcher }).fetch(NUMBER)).resolves.toMatchObject({
        current_stage: stage, pickup_point: 'Filiale 0000 und bank99\nBeispielgasse 2a\n0000 Beispielort' });
      expect(fetcher.mock.calls[1]![0]).toBe('https://api.post.at/branchservice/core/graphql');
      expect(JSON.parse(String(fetcher.mock.calls[1]![1]?.body)).query).toContain(`branchKey: "${KEY}"`);
    });

    it('keeps the history when the directory fails or answers another branch', async () => {
      const failing = answers(waiting()).mockRejectedValueOnce(new TypeError('synthetic failure'));
      const result = await new AustrianPostTracker({ fetcher: failing }).fetch(NUMBER);
      expect(result).toMatchObject({ current_stage: 'ready_for_pickup' });
      expect(result).not.toHaveProperty('pickup_point');
      expect(failing).toHaveBeenCalledTimes(2);
      expect(austrianPostBranch(branch, '10000000000000002')).toBeNull();
      expect(austrianPostBranch({ data: { branch: null } }, KEY)).toBeNull();
    });

    it('tells when the branch is open while the parcel waits there', async () => {
      const span = (openinghour: unknown, closinghour: unknown, noon?: [string, string]) => ({ openinghour, closinghour,
        middayclosures: noon ? { closinghour: noon[0], openinghour: noon[1] } : null });
      const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
      const special = (day: string, hours: object) => ({ exceptiondate: `${day}T00:00:00`, ...hours });
      const open = { isactive: true, standardstorehours: [{ dayofweek: 'Montag', ...span('08:00:00', '17:30:00', ['12:00:00', '14:00:00']) },
        { dayofweek: 'Dienstag', ...span('00:00:00', '00:00:00') }, { dayofweek: 'Mittwoch', ...span('18:00:00', '08:00:00') }],
      storehourexceptions: [special(at(-20), span('', '')), special(at(3), span('08:00:00', '12:00:00'))] };
      const read = async (more: object, summary = 'EB') => (await new AustrianPostTracker({
        fetcher: answers(waiting(summary), { data: { branch: { ...branch.data.branch, ...more } } }) }).fetch(NUMBER));
      expect((await read(open)).pickup_hours).toMatchObject({ time_zone: 'Europe/Vienna', days: { [at(3)]: [['08:00', '12:00']] },
        week: [[['08:00', '12:00'], ['14:00', '17:30']], [['00:00', '24:00']], null, [], [], [], []] });
      expect((await read({ ...open, storehourexceptions: null })).pickup_hours).not.toHaveProperty('days');
      expect(await read(open, 'ZU')).not.toHaveProperty('pickup_hours');
      const night = { storehourexceptions: [special(at(3), span('00:00:00', '00:00:00'))] };
      expect((await read({ ...open, ...night })).pickup_hours).toMatchObject({ days: { [at(3)]: [['00:00', '24:00']] } });
      // A coming day that can't be read, or may be one it stays shut, a closed branch and a week without hours tell nothing.
      for (const more of [{ storehourexceptions: [special(at(3), span(null, null))] }, { ...night, standardstorehours: open.standardstorehours.slice(0, 1) }, { isactive: false }, { standardstorehours: [] },
        { standardstorehours: [{ dayofweek: 'Feiertag', ...span('08:00:00', '12:00:00') }] }]) {
        const result = await read({ ...open, ...more });
        expect(result).toMatchObject({ pickup_point: 'Filiale 0000 und bank99\nBeispielgasse 2a\n0000 Beispielort' });
        expect(result).not.toHaveProperty('pickup_hours');
      }
    });

    it('is not asked for a parcel delivered on another round after it waited there', async () => {
      const payload = waiting('ZU');
      payload.data.einzelsendung.sendungsEvents.splice(2, 0,
        { timestamp: '2026-12-10T07:20:00.000+00:00', status: 'AZT', reasontypecode: 'AT', trackingDesc: 'Sendung in Zustellung', eventPlaceName: 'PLZ 0000', eventcountry: 'AT' });
      const fetcher = answers(payload, branch);
      const result = await new AustrianPostTracker({ fetcher }).fetch(NUMBER);
      expect(result).toMatchObject({ current_stage: 'delivered' });
      expect(result).not.toHaveProperty('pickup_point');
      expect(fetcher).toHaveBeenCalledTimes(1);
    });

    it('is not asked for a parcel that never waited there', async () => {
      const payload = fixture();
      payload.data.einzelsendung.branchkey = KEY;
      const fetcher = answers(payload);
      await new AustrianPostTracker({ fetcher }).fetch(NUMBER);
      expect(fetcher).toHaveBeenCalledTimes(1);
    });
  });

  it('separates positive not-found from missing data, query errors and a shipment without scans', () => {
    expect(() => parseAustrianPostResponse({ data: { einzelsendung: null } }, NUMBER)).toThrow('could not locate');
    expect(() => parseAustrianPostResponse({ data: {} }, NUMBER)).toThrow('invalid tracking response');
    expect(() => parseAustrianPostResponse({ data: { einzelsendung: null }, errors: [{ message: 'Unavailable' }] }, NUMBER)).toThrow('could not complete');
    const payload = fixture();
    payload.data.einzelsendung.sendungsEvents = [];
    expect(() => parseAustrianPostResponse(payload, NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('requires explicit timestamp offsets', () => {
    const payload = fixture();
    payload.data.einzelsendung.sendungsEvents[0].timestamp = '2026-03-28T12:00:00';
    expect(() => parseAustrianPostResponse(payload, NUMBER)).toThrow('incomplete scan');
  });

  describe("the reasons and words of Austrian Post's list", () => {
    const stage = (code: string, reason: string, wording: string) => austrianPostEventStatus(code, reason, wording)?.stage;

    it('reads a failed round by its reason under the page\'s vaguer words', () => {
      for (const reason of ['ND', 'OC', 'SF']) expect(stage('ZUH', reason, 'Sendung in Zustellung'), reason).toBe('failed_attempt');
      expect(stage('AZT', 'AT', 'Sendung in Zustellung')).toBe('out_for_delivery');
    });

    it('never reads a notice or a parcel put in a pickup box as a delivery', () => {
      expect(stage('PKI', 'PD', 'Zweite Benachrichtigung zugestellt')).toBeUndefined();
      expect(statusMapAnswer({ carrier: 'austrian-post', providerCode: 'PKI', description: 'Zweite Benachrichtigung zugestellt' }))
        .toMatchObject({ kind: 'intentional_gap' });
      expect(stage('BNT', '2069', 'in Post-Abholwand eingelegt')).toBe('ready_for_pickup');
      expect(stage('BNT', '2070', 'aus Post-Abholwand entnommen')).toBe('delivered');
      expect(stage('PUG', 'UH', 'Sendung in Post-Geschäftsstelle (Postfach)')).toBe('ready_for_pickup');
    });

    it('reads a problem filed under a code of the way', () => {
      expect(stage('BEI', 'BUE', 'Paket wurde beschädigt übernommen')).toBe('exception');
      expect(stage('IMP', 'EDA', 'Verzögerung – Sendung in Klärung')).toBe('exception');
      expect(stage('ZUH', 'AV', 'Annahme verweigert')).toBe('exception');
      expect(stage('CUD', 'CK', 'Verzögerung bei Zollstellung wegen mangelhafter Rechnung')).toBe('customs');
      expect(stage('CUS', 'CR', 'Zollanmeldung abgeschlossen')).toBe('in_transit');
    });

    it("reads the scans after a return as the way back, and the delivery as the sender's", () => {
      const payload = fixture();
      const scans = payload.data.einzelsendung.sendungsEvents;
      const back = { ...scans[3], status: 'RTS', reasontypecode: 'RN', trackingDesc: 'Rücksendung', timestamp: '2026-03-28T20:00:00.000+00:00' };
      scans.push(back, { ...scans[1], timestamp: '2026-03-28T22:00:00.000+00:00' });
      const delivered = parseAustrianPostResponse(payload, NUMBER);
      expect(delivered).toMatchObject({ status: 'exception', current_stage: 'returned' });
      expect(delivered).not.toHaveProperty('delivered_at');
      expect(delivered.events?.slice(0, 3)).toEqual([
        expect.objectContaining({ stage: 'returned' }), expect.objectContaining({ stage: 'exception', return_state: 'under_way' }),
        expect.objectContaining({ description: 'Rücksendung', stage: 'exception', return_state: 'under_way' }),
      ]);
      payload.data.einzelsendung.status = 'RE';
      payload.data.einzelsendung.sendungsEvents = scans.filter((scan: { status: string }) => scan.status !== 'IZ');
      expect(parseAustrianPostResponse(payload, NUMBER)).toMatchObject({ status: 'exception', current_stage: 'exception' });
    });
  });

  describe('a scan without wording', () => {
    // The returned letter's history holds an EXP scan without wording, as the page lists it.
    const wordless = (payload: ReturnType<typeof returned>) => payload.data.einzelsendung.sendungsEvents[2];

    it('keeps its code, with no stage and no wording', () => {
      const result = parseAustrianPostResponse(returned(), RETURNED);
      expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Empfängeradresse ungenügend',
        last_update: '2026-03-04T08:45:00Z', expected_delivery: null, weight_kg: 0.02 });
      expect(result.events?.map((event) => event.provider_code)).toEqual(['RU', 'AZT', 'BNT', 'EXP', 'IV', 'BNT']);
      expect(result.events?.[3]).toEqual({ time: '2026-03-03T03:10:45Z', provider_code: 'EXP' });
    });

    it('never gives the status text, even as the newest scan', () => {
      const payload = returned();
      wordless(payload).timestamp = '2026-03-05T07:00:00.000+00:00';
      const result = parseAustrianPostResponse(payload, RETURNED);
      expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Empfängeradresse ungenügend',
        last_update: '2026-03-05T07:00:00Z' });
      expect(result.events?.[0]).toEqual({ time: '2026-03-05T07:00:00Z', provider_code: 'EXP' });
      for (const scan of payload.data.einzelsendung.sendungsEvents) scan.trackingDesc = null;
      const silent = parseAustrianPostResponse(payload, RETURNED);
      expect(silent).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: null });
      expect(silent.events?.some((event) => event.description || event.stage)).toBe(false);
    });

    it("is in transit as the arrival in the destination country (IMP), in Austrian Post's wording for it", () => {
      const payload = returned();
      wordless(payload).status = 'IMP';
      const result = parseAustrianPostResponse(payload, RETURNED);
      expect(result.events?.[3]).toEqual({ time: '2026-03-03T03:10:45Z', description: 'Sendung im Zielland angekommen',
        stage: 'in_transit', provider_code: 'IMP' });
      expect(result).toMatchObject({ current_stage: 'exception', last_status_text: 'Empfängeradresse ungenügend' });
      wordless(payload).timestamp = '2026-03-05T07:00:00.000+00:00';
      expect(parseAustrianPostResponse(payload, RETURNED).last_status_text).toBe('Sendung im Zielland angekommen');
    });

    it('is skipped without a code', () => {
      const payload = returned();
      wordless(payload).status = '';
      const result = parseAustrianPostResponse(payload, RETURNED);
      expect(result.events?.map((event) => event.provider_code)).toEqual(['RU', 'AZT', 'BNT', 'IV', 'BNT']);
      expect(result.events?.every((event) => event.description)).toBe(true);
    });
  });

  it('deduplicates scans and keeps unfamiliar stages unresolved', () => {
    const payload = fixture();
    payload.data.einzelsendung.status = 'NEW';
    payload.data.einzelsendung.sendungsEvents.push({ ...payload.data.einzelsendung.sendungsEvents[4] });
    Object.assign(payload.data.einzelsendung.sendungsEvents[0], { status: 'NEW', reasontypecode: 'NEW', trackingDesc: 'New milestone' });
    expect(parseAustrianPostResponse(payload, NUMBER)).toMatchObject({ status: 'unknown', events: expect.any(Array) });
    expect(parseAustrianPostResponse(payload, NUMBER).events).toHaveLength(5);
    expect(parseAustrianPostResponse(payload, NUMBER).events?.[4]).not.toHaveProperty('stage');
  });

  describe('delivery estimate', () => {
    // Out for delivery since 13:00 on 28 March, Vienna time (CET).
    const outForDelivery = (estimatedDelivery: unknown, summary = 'IZ') => {
      const payload = fixture();
      payload.data.einzelsendung.status = summary;
      payload.data.einzelsendung.sendungsEvents = payload.data.einzelsendung.sendungsEvents.slice(0, 3);
      payload.data.einzelsendung.estimatedDelivery = estimatedDelivery;
      return payload;
    };
    const day = { startDate: '2026-03-28T00:00:00', endDate: '2026-03-28T00:00:00', startTime: null, endTime: null };
    const window = { ...day, startTime: '2026-03-28T13:00:00.000+01:00', endTime: '2026-03-28T17:00:00.000+01:00' };

    it('reads the window between its start and end times', () => {
      const result = parseAustrianPostResponse(outForDelivery(window), NUMBER);
      expect(result).toMatchObject({ status: 'out_for_delivery', expected_delivery_from: '2026-03-28T13:00:00+01:00', expected_delivery: '2026-03-28T17:00:00+01:00' });
    });

    it('reads dates as Vienna days, and a range of them', () => {
      expect(parseAustrianPostResponse(outForDelivery(day), NUMBER)).toMatchObject({ expected_delivery: '2026-03-28' });
      expect(parseAustrianPostResponse(outForDelivery(day), NUMBER)).not.toHaveProperty('expected_delivery_from');
      const midnight = { ...day, startDate: '2026-03-27T23:00:00.000Z', endDate: '2026-03-27T23:00:00.000+00:00' };
      expect(parseAustrianPostResponse(outForDelivery(midnight), NUMBER).expected_delivery).toBe('2026-03-28');
      const range = parseAustrianPostResponse(outForDelivery({ ...day, endDate: '2026-03-30', startTime: null }, 'IV'), NUMBER);
      expect(range).toMatchObject({ status: 'in_transit', expected_delivery_from: '2026-03-28', expected_delivery: '2026-03-30' });
    });

    it('keeps only the days when the times fall on other days', () => {
      const result = parseAustrianPostResponse(outForDelivery({ ...window, startTime: '0001-01-01T13:00:00+01:00' }), NUMBER);
      expect(result.expected_delivery).toBe('2026-03-28');
      expect(result).not.toHaveProperty('expected_delivery_from');
    });

    it('drops an estimate that does not read', () => {
      for (const estimate of [null, 'tomorrow', { ...day, startDate: 'Samstag' }, { ...day, endDate: '2026-03-27T00:00:00' }]) {
        const result = parseAustrianPostResponse(outForDelivery(estimate), NUMBER);
        expect(result.expected_delivery).toBeNull();
        expect(result).not.toHaveProperty('expected_delivery_from');
      }
    });

    it('shows the estimate only where the tracking page does', () => {
      for (const summary of ['AV', 'EB', 'RE', 'ZU']) {
        expect(parseAustrianPostResponse(outForDelivery(window, summary), NUMBER).expected_delivery).toBeNull();
      }
      const reason = (code: string, summary = 'IZ') => {
        const payload = outForDelivery(window, summary);
        payload.data.einzelsendung.sendungsEvents[2].reasontypecode = code;
        return parseAustrianPostResponse(payload, NUMBER).expected_delivery;
      };
      // A missed delivery out for delivery, a delay and a problem to resolve hide it.
      expect([reason('BN'), reason('FL'), reason('NZ')]).toEqual([null, null, null]);
      expect(reason('BN', 'IV')).toBe('2026-03-28T17:00:00+01:00');
    });

    it('drops an estimate a later scan has passed', () => {
      const payload = outForDelivery(window);
      payload.data.einzelsendung.sendungsEvents[2].timestamp = '2026-03-28T16:30:00+00:00';
      expect(parseAustrianPostResponse(payload, NUMBER).expected_delivery).toBeNull();
      const days = outForDelivery({ ...day, endDate: '2026-03-29T00:00:00' });
      days.data.einzelsendung.sendungsEvents[2].timestamp = '2026-03-29T16:30:00+00:00';
      expect(parseAustrianPostResponse(days, NUMBER).expected_delivery).toBe('2026-03-29');
      days.data.einzelsendung.sendungsEvents[2].timestamp = '2026-03-29T22:30:00+00:00';
      expect(parseAustrianPostResponse(days, NUMBER).expected_delivery).toBeNull();
    });
  });

  it('separates summary and scan vocabularies for pickup, returns and delivery', () => {
    expect(austrianPostSummaryStatus('IZ')?.stage).toBe('out_for_delivery');
    expect(austrianPostEventStatus('IZ', 'ZA', '')?.stage).toBe('delivered');
    expect(austrianPostEventStatus('TRA', '', 'Konsolidierung für Export')?.stage).toBe('in_transit');
    expect(austrianPostEventStatus('TRA', '', 'Synthetic transit wording')).toBeUndefined();
    expect(statusMap.stage('TRA', 'konsolidierung für export')).toBe('in_transit');
    expect(austrianPostEventStatus('TRA', '', 'Transit')?.stage).toBe('in_transit');
    expect(statusMap.stage('TRA', 'transit')).toBe('in_transit');
    // The partner abroad processing an export and breaking its dispatch up again.
    expect(austrianPostEventStatus('TRA', 'TR', 'Sendung ist bei Logistikpartner∗in in Bearbeitung')?.stage).toBe('in_transit');
    expect(statusMap.stage('TRA', 'sendung ist bei logistikpartner∗in in bearbeitung')).toBe('in_transit');
    expect(austrianPostEventStatus('TRA', 'TRD', 'Auflösung einer konsolidierten Sendung')?.stage).toBe('in_transit');
    expect(statusMap.stage('TRA', 'auflösung einer konsolidierten sendung')).toBe('in_transit');
    // That partner keeping the parcel for its recipient to collect.
    expect(austrianPostEventStatus('RU', 'HS', 'Sendung zur Selbstabholung hinterlegt')?.stage).toBe('ready_for_pickup');
    expect(statusMap.stage('RU', 'sendung zur selbstabholung hinterlegt')).toBe('ready_for_pickup');
    // The pickup code sent once the parcel is ready for collection: it still waits there.
    expect(austrianPostEventStatus('PKI', '', 'Abholcode per E-Mail / SMS versendet')?.stage).toBe('ready_for_pickup');
    expect(statusMap.stage('PKI', 'abholcode per e-mail / sms versendet')).toBe('ready_for_pickup');
    // The parcel sent on to the recipient's new address.
    expect(austrianPostEventStatus('RU', '', 'Sendung wird an Ihre neue Adresse nachgesendet')?.stage).toBe('in_transit');
    expect(statusMap.stage('RU', 'sendung wird an ihre neue adresse nachgesendet')).toBe('in_transit');
    // The delivery put off to an appointment with the recipient, after the round.
    expect(austrianPostEventStatus('RU', 'TV', 'Zustellung nach Terminvereinbarung')?.stage).toBe('in_transit');
    expect(statusMap.stage('RU', 'zustellung nach terminvereinbarung')).toBe('in_transit');
    expect(statusMap.stage('RU', 'item will be delivered on appointment')).toBe('in_transit');
    // The parcel undeliverable, its recipient unknown or moved, and going back to its sender: the return under way.
    const back = 'Sendung konnte nicht zugestellt werden, weil Empfänger∗in unbekannt/verzogen ist. Sendung geht zurück an Versender∗in.';
    expect(austrianPostEventStatus('RU', '', back)?.stage).toBe('exception');
    expect(statusMap.stage('RU', back.toLowerCase())).toBe('exception');
    // The arrival's code yields to a return or a delivery round its wording names, as the scan does.
    expect(statusMap.stage('IMP', 'sendung im zielland angekommen')).toBe('in_transit');
    expect(statusMap.stage('IMP', '')).toBe('in_transit');
    expect(austrianPostEventStatus('IMP', '', 'Rücksendung an den Absender')?.stage).toBe('exception');
    expect(statusMap.stage('IMP', 'rücksendung an den absender')).toBe('exception');
    expect(austrianPostEventStatus('IMP', '', 'Sendung in Zustellung')?.stage).toBe('out_for_delivery');
    expect(statusMap.stage('IMP', 'sendung in zustellung')).toBeUndefined();
    // A code alone says nothing the reason could not change.
    expect(statusMap.stage('IZ', 'sendung in zustellung')).toBeUndefined();
    expect(austrianPostEventStatus('IZ', 'BH', '')?.stage).toBe('failed_attempt');
    expect(austrianPostEventStatus('IZ', 'HO', '')?.stage).toBe('ready_for_pickup');
    expect(austrianPostSummaryStatus('RE')?.stage).toBe('exception');
  });

  it('makes one anonymous bounded query and honors caller cancellation', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(fixture())));
    await new AustrianPostTracker({ fetcher }).fetch(NUMBER, { budgetMs: 900.5 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://api.post.at/sendungen/sv/graphqlPublic');
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error' });
    const query = String(JSON.parse(String(init?.body)).query);
    expect(query).toContain(`sendungsnummer: "${NUMBER}"`);
    expect(query).toContain('sendungsnummer activeIdentityCode originalIdentityCode status');
    expect(query).toContain('estimatedDelivery { startDate endDate startTime endTime }');
    // The public page shows the sender only after sign-in; nothing about the recipient either.
    expect(query).not.toContain('shipper');
    expect(query).not.toMatch(/street|postalCode|deliveryAddress/);
    expect(init?.headers).not.toHaveProperty('Authorization');
    const cancelled = AbortSignal.abort();
    await expect(new AustrianPostTracker({ fetcher }).fetch(NUMBER, { signal: cancelled })).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('does not treat an unavailable endpoint as an unknown parcel', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(new AustrianPostTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'transport' });
  });

  it("reads a refusal for the address's spent quota as a rate limit until the quota renews", async () => {
    const refusal = (left: string) => new Response(
      `\n    {\n        "statusCode": 403,\n        "message": "Out of call volume quota. Quota will be replenished in ${left}."\n    }`,
      { status: 403, headers: { 'Content-Type': 'application/json' } },
    );
    const spent = vi.fn<typeof fetch>().mockResolvedValue(refusal('06:08:17'));
    await expect(new AustrianPostTracker({ fetcher: spent }).fetch(NUMBER)).rejects.toMatchObject({
      kind: 'rate_limited', retryAfterMs: ((6 * 60 + 8) * 60 + 17) * 1000,
    });
    const days = vi.fn<typeof fetch>().mockResolvedValue(refusal('1.02:00:05'));
    await expect(new AustrianPostTracker({ fetcher: days }).fetch(NUMBER)).rejects.toMatchObject({
      kind: 'rate_limited', retryAfterMs: ((26 * 60) * 60 + 5) * 1000,
    });
    // Any other refusal keeps its kind, and recognition learns nothing from a spent quota.
    const refused = vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>Access denied</html>', { status: 403 }));
    await expect(new AustrianPostTracker({ fetcher: refused }).fetch(NUMBER)).rejects.not.toMatchObject({ kind: 'rate_limited' });
    const tracker = adapter({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(refusal('00:00:30')), trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(tracker.recognize!(NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
  });

  it('rejects invalid input before network and exposes recognition for ambiguous digits', async () => {
    expect(normalizeAustrianPostNumber(` ${NUMBER} `)).toBe(NUMBER);
    expect(normalizeAustrianPostNumber(`${NUMBER}00`)).toBe(`${NUMBER}00`);
    expect(() => normalizeAustrianPostNumber(`${NUMBER}0`)).toThrow(InvalidInputError);
    expect(() => normalizeAustrianPostNumber(`${NUMBER}"}`)).toThrow(InvalidInputError);
    // Hermes Austria's fourteen-digit numbers, whole.
    expect(normalizeAustrianPostNumber(HERMES)).toBe(HERMES);
    for (const near of [HERMES.slice(1), `${HERMES}0`, `H${HERMES}`]) expect(() => normalizeAustrianPostNumber(near), near).toThrow(InvalidInputError);
    // S10 numbers of its own and of mail from abroad, with a valid check digit.
    expect(normalizeAustrianPostNumber(INBOUND.toLowerCase())).toBe(INBOUND);
    expect(() => normalizeAustrianPostNumber('LY000000006DE')).toThrow(InvalidInputError);
    // The JJATA plate of a parcel for Germany, whole.
    expect(normalizeAustrianPostNumber(PLATE.toLowerCase())).toBe(PLATE);
    for (const near of [PLATE.slice(0, -1), `${PLATE}0`, PLATE.replace('JJATA', 'JJATB'), PLATE.replace('JJATA', 'JJAT'), PLATE.slice(2)]) {
      expect(() => normalizeAustrianPostNumber(near), near).toThrow(InvalidInputError);
    }
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify(fixture())));
    const tracker = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    await expect(tracker.recognize!('123')).resolves.toEqual({ known: false });
    expect(fetcher).not.toHaveBeenCalled();
    await expect(tracker.recognize!(NUMBER)).resolves.toMatchObject({ known: true });
  });
});

describe('Austrian Post detection', () => {
  it('is listed first for the twenty-two-digit numbers that start like its parcel numbers, and only for those', () => {
    expect(detectCarrierMatch(NUMBER)).toMatchObject({ carrier: 'unknown', confidence: 'low',
      candidates: ['austrian-post', 'usps', 'estafeta'], preferred: ['austrian-post'] });
    expect(recognitionCandidates(ABROAD)[0]).toMatchObject({ carrier: 'austrian-post', preferred: true });
    const other = detectCarrierMatch('5000000000000000000001');
    expect(other.candidates).toContain('austrian-post');
    expect(other.preferred).not.toContain('austrian-post');
    expect(detectCarrierMatch('9400100000000000000001').preferred).not.toContain('austrian-post');
    expect(detectCarrierMatch('10000000000000000000001').candidates).not.toContain('austrian-post');
  });

  it('names Austrian Post for the JJATA plate of a parcel it sends to Germany, and only for the whole plate', () => {
    expect(detectCarrierMatch(PLATE)).toMatchObject({ carrier: 'austrian-post', confidence: 'high' });
    for (const near of [PLATE.slice(0, -1), `${PLATE}0`, PLATE.replace('JJATA', 'JJATB'), PLATE.replace('JJATA', 'JJAT')]) {
      expect(detectCarrierMatch(near).candidates, near).not.toContain('austrian-post');
    }
  });
});

it('keeps an unsuccessful recipient handover out of delivered', () => {
  const text = 'Sendung konnte nicht an Empfänger∗in übergeben werden';
  expect(austrianPostEventStatus('IZ', 'BH', text)?.stage).toBe('failed_attempt');
  expect(statusMap.stage('IZ', text)).not.toBe('delivered');
  for (const failed of ['Sendung konnte nicht an Kolleg∗in an Lieferadresse zugestellt werden', 'Sendung konnte nicht an der Lieferadresse zugestellt werden']) {
    expect(austrianPostEventStatus('IZ', '', failed)?.stage).not.toBe('delivered');
    expect(statusMap.stage('IZ', failed)).not.toBe('delivered');
  }
});

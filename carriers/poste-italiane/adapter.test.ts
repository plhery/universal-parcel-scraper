import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { deliveryHandoff } from '../../core/catalog/handoff.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch } from '../../core/detection/index.js';
import { NotFoundError, SchemaError, InvalidInputError } from '../../core/errors/index.js';
import {
  normalizePosteItalianeTrackingNumber,
  posteItalianeTrackingUrl,
  parsePosteItalianeTrackingResponse,
  PosteItalianeTracker,
  adapter,
  CAPTCHA_PAUSE_MS,
  LETTER_POST_PAUSE_MS,
  REFUSED_PAUSE_MS,
  SEARCHES_PER_MINUTE,
} from './adapter.js';
import { trackingLocationCountry, trackingPlace } from '../../places/trackingLocation.js';
import { classifyPosteItalianeStatus, posteItalianeRelayedStage, statusMap } from './status.js';
import { sameInstantIdentityPolicy } from './identity.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { withReturnTrip } from '../../providers/shared/returnTrip.js';
import { CHROME_USER_AGENT } from '../../core/transport/index.js';
import { TrawlClient, type TrawlCapturedResponse } from '../../core/transport/trawl.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { fetchPosteItalianeInBrowser } from './browser.js';
import { SENGI_API } from '../sengi-express/adapter.js';
import { parseSengiExpress } from '../sengi-express/parser.js';

vi.mock('./browser.js', () => ({ fetchPosteItalianeInBrowser: vi.fn() }));

// All identifiers and timestamps below are synthetic. Italian status wordings
// reuse the vendor's fixed texts confirmed against a real parcel by the
// prior-art client, so classification exercises production prose rather than
// paraphrases.
const TRACKING_NUMBER = 'RA00000000001';
const DELIVERED = JSON.parse(
  readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;
const CAPABILITIES = (JSON.parse(
  readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'),
) as { capabilities: string[] }).capabilities;

function movement(wording: string, millis: number) {
  return { statoLavorazione: wording, dataOra: millis, luogo: 'Test Depot' };
}

function parcel(overrides: Record<string, unknown> = {}) {
  return { ...structuredClone(DELIVERED), ...overrides };
}

function response(value: unknown, status = 200) {
  return new Response(typeof value === 'string' ? value : JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => vi.restoreAllMocks());

describe('Poste Italiane tracking normalization', () => {
  it('accepts the detected Poste Italiane families and rejects the rest', () => {
    expect(normalizePosteItalianeTrackingNumber('ra00000000001')).toBe(TRACKING_NUMBER);
    expect(normalizePosteItalianeTrackingNumber('1UW1G2J193065')).toBe('1UW1G2J193065');
    expect(normalizePosteItalianeTrackingNumber('2IMA0051035900')).toBe('2IMA0051035900');
    expect(normalizePosteItalianeTrackingNumber('cw 123 456 785 it')).toBe('CW123456785IT');
    expect(normalizePosteItalianeTrackingNumber('CP123456785IT')).toBe('CP123456785IT');
    // International Express: ZA or ZC, nine digits and IT, whatever the last digit.
    expect(normalizePosteItalianeTrackingNumber('zc 900 000 001 it')).toBe('ZC900000001IT');
    expect(normalizePosteItalianeTrackingNumber('ZA900000001IT')).toBe('ZA900000001IT');
    // PROMOPACCO PLUS: F, three digits, D and eight digits.
    expect(normalizePosteItalianeTrackingNumber('f990d00000001')).toBe('F990D00000001');
    // D, five digits, a letter and six digits.
    expect(normalizePosteItalianeTrackingNumber('d99000a999980')).toBe('D99000A999980');
    // Crono Express: 1P, two digits, a letter and eight digits.
    const crono = `1P99C${'0'.repeat(7)}1`;
    expect(normalizePosteItalianeTrackingNumber(crono.toLowerCase())).toBe(crono);
    for (const raw of [`1P9AC${'0'.repeat(7)}1`, `1P99C${'0'.repeat(6)}A1`, `1P99C${'0'.repeat(8)}1`]) {
      expect(() => normalizePosteItalianeTrackingNumber(raw), raw).toThrow(InvalidInputError);
    }
    // Registered mail: eleven digits and the check digit, printed after a dash or a space.
    expect(normalizePosteItalianeTrackingNumber('99000000001-0')).toBe('990000000010');
    expect(normalizePosteItalianeTrackingNumber('99000000001 0')).toBe('990000000010');
    for (const raw of ['12345', 'Z8328162951', 'CW123456780IT', 'CP123456780FR', 'ZD900000001IT', 'F990D0000001', 'F990E00000001',
      'D9900A000001', 'D990000000001', 'E99000A000001', '990000000011', '99000000001', '9900000000100', '']) {
      expect(() => normalizePosteItalianeTrackingNumber(raw)).toThrow(InvalidInputError);
    }
    expect(posteItalianeTrackingUrl(TRACKING_NUMBER)).toBe(
      'https://www.poste.it/cerca/index.html#/risultati-spedizioni/RA00000000001',
    );
  });

  it('claims PROMOPACCO PLUS codes, and nothing near them', () => {
    for (const number of ['F990D00000001', 'F990C00000001']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'poste-italiane', confidence: 'high' });
    }
    for (const raw of ['F990D0000001', 'F990D000000001', 'F99D00000001', 'F990E00000001', 'G990D00000001']) {
      expect(detectCarrierMatch(raw).carrier, raw).not.toBe('poste-italiane');
    }
  });

  it('claims the Poste Delivery Web and Express codes of parcels booked online, and nothing near them', () => {
    for (const number of ['GF99999999980', 'EF60000000001', 'EG00000000001', 'JG00000000001', 'LF40000000001']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'poste-italiane', confidence: 'high' });
      expect(normalizePosteItalianeTrackingNumber(number.toLowerCase().replace(/^(..)/, '$1 ')), number).toBe(number);
    }
    for (const raw of ['GF0000000001', 'GF000000000001', 'GX00000000001', 'LG00000000001', 'EH00000000001', 'JG000000000001']) {
      expect(detectCarrierMatch(raw).candidates, raw).not.toContain('poste-italiane');
    }
  });

  it('suggests Poste first for a Deliverybox code, whose ninth digit is no S10 check, and claims Posta1 codes', () => {
    expect(detectCarrierMatch('XZ000000004IT')).toMatchObject({ carrier: 'unknown', confidence: 'low', candidates: ['poste-italiane'], preferred: ['poste-italiane'] });
    expect(recognitionAskedCarriers('XZ000000004IT')[0]).toBe('poste-italiane');
    expect(normalizePosteItalianeTrackingNumber('xz 000 000 004 it')).toBe('XZ000000004IT');
    for (const raw of ['XR000000004IT', 'XZ000000004FR', 'XZ00000004IT']) {
      expect(detectCarrierMatch(raw).candidates, raw).not.toContain('poste-italiane');
    }
    for (const number of ['2IVC0000A00001', '2IVC0000000001']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'poste-italiane', confidence: 'high' });
    }
    for (const raw of ['2IVC000000001', '2IVC00000AA001', '2IVD0000000001']) {
      expect(detectCarrierMatch(raw).carrier, raw).not.toBe('poste-italiane');
    }
  });

  it('claims the codes of Postapriority Internazionale letters, and nothing near them', () => {
    for (const number of ['5IVC0000000001', '5IUP0000000001']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'poste-italiane', confidence: 'high' });
      expect(normalizePosteItalianeTrackingNumber(number.toLowerCase().replace(/^(.{4})/, '$1 ')), number).toBe(number);
    }
    for (const raw of ['5IVC000000001', '5IVC00000000001', '5IVC0000A00001', '4IVC0000000001', '5IVD0000000001', '5IPU0000000001']) {
      expect(detectCarrierMatch(raw).candidates, raw).not.toContain('poste-italiane');
    }
  });

  it('claims Business Internazionale Plus codes and the plate wrapping a code, and nothing near them', () => {
    expect(normalizePosteItalianeTrackingNumber('8uw1a2b999980')).toBe('8UW1A2B999980');
    expect(normalizePosteItalianeTrackingNumber('jjita 8uw1a2b999980')).toBe('JJITA8UW1A2B999980');
    for (const number of ['8UW1A2B999980', 'JJITA8UW1A2B999980', 'JJITA1UW1G2J193065']) {
      expect(detectCarrierMatch(number), number).toMatchObject({ carrier: 'poste-italiane', confidence: 'high' });
    }
    for (const raw of ['2UW1A2B345678', 'JJITA8UW1A2B34567', 'JJITA8UW1A2B3456789', 'JJITB8UW1A2B345678', 'JJD8UW1A2B345678']) {
      expect(() => normalizePosteItalianeTrackingNumber(raw), raw).toThrow(InvalidInputError);
      expect(detectCarrierMatch(raw).carrier, raw).not.toBe('poste-italiane');
    }
  });

  it('takes the S10 number of mail from abroad for a hand-off, which detection leaves to the sending post', () => {
    for (const number of ['RR123456785DE', 'LF999999987DE', 'CP123456785FR', 'LX999999987NL', 'RA123456785CN']) {
      expect(normalizePosteItalianeTrackingNumber(number.toLowerCase()), number).toBe(number);
      expect(detectCarrierMatch(number).candidates, number).not.toContain('poste-italiane');
    }
    for (const raw of ['RR123456780DE', 'RR12345678DE', 'RR1234567845DE', 'R1123456785DE']) {
      expect(() => normalizePosteItalianeTrackingNumber(raw), raw).toThrow(InvalidInputError);
    }
  });

  it('takes the DHL Parcel Connect plates partners hand over, which detection leaves to DHL', () => {
    expect(normalizePosteItalianeTrackingNumber('jjd 000000000000000000001')).toBe('JJD000000000000000000001');
    for (const raw of ['JJD00000000000000000001', 'JJD0000000000000000000001', 'JJD0000000000000001', 'JJD00000000000000000000A']) {
      expect(() => normalizePosteItalianeTrackingNumber(raw)).toThrow(InvalidInputError);
    }
    const detected = detectCarrierMatch('JJD000000000000000000001');
    expect(detected).toMatchObject({ carrier: 'dhl', confidence: 'high' });
    expect(detected.candidates).not.toContain('poste-italiane');
  });

  it('uses complete SDA candidates for the request and recognition identity', async () => {
    const environment = (fetcher: typeof fetch) => ({ fetcher, env: {}, trawl: null, browserExecutablePath: null,
      recorder: { step() {}, lookup() {} } });
    for (const number of ['990001A000001', '3C9900A000001', '1C9900A000001', '9C9900A000001', '990A00000001A']) {
      expect(normalizePosteItalianeTrackingNumber(number.toLowerCase())).toBe(number);
      const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
        expect(JSON.parse(String(init?.body)).codiceSpedizione).toBe(number);
        expect(init?.signal).toBeInstanceOf(AbortSignal);
        return response(parcel({ idTracciatura: number }));
      });
      expect(await adapter(environment(fetcher)).recognize!(number)).toEqual({ known: true, lastActivityAt: '2026-01-04T00:00:00.000Z', finished: true });
      expect(fetcher).toHaveBeenCalledTimes(1);
      const wrong = vi.fn<typeof fetch>().mockResolvedValue(response(parcel({ idTracciatura: TRACKING_NUMBER })));
      await expect(adapter(environment(wrong)).recognize!(number)).rejects.toMatchObject({ kind: 'schema' });
    }
    const empty = vi.fn<typeof fetch>().mockResolvedValue(response(parcel({ idTracciatura: '990001A000001', esitoRicerca: '2', listaMovimenti: [] })));
    expect(await adapter(environment(empty)).recognize!('990001A000001')).toEqual({ known: false });
    const letter = vi.fn<typeof fetch>().mockResolvedValue(response({ idTracciatura: '990000000010', tipoSpedizione: 'C', esitoRicerca: '3', stato: '1' }));
    expect(await adapter(environment(letter)).recognize!('990000000010')).toEqual({ known: false });
    const failedCheck = vi.fn<typeof fetch>();
    expect(await adapter(environment(failedCheck)).recognize!('990000000011')).toEqual({ known: false });
    expect(failedCheck).not.toHaveBeenCalled();
    for (const number of ['990001AA000001', '3C9900A0000010', '2C9900A000001', 'ABCDEF0000001']) {
      expect(() => normalizePosteItalianeTrackingNumber(number)).toThrow(InvalidInputError);
    }
  });
});

describe('Poste Italiane response parsing', () => {
  it('rejects identity-only shells and invalid-only history without reporting parcel absence', () => {
    for (const payload of [
      { idTracciatura: TRACKING_NUMBER },
      { idTracciatura: TRACKING_NUMBER, esitoRicerca: '3' },
      parcel({ listaMovimenti: [null, 'not a record', {}, movement('', 1767484800000), movement('Delivered', -1)] }),
      parcel({ listaMovimenti: [movement('Delivered', 1e100)] }),
      parcel({ esitoRicerca: 'unexpected', listaMovimenti: [] }),
    ]) {
      expect(() => parsePosteItalianeTrackingResponse(payload, TRACKING_NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parsePosteItalianeTrackingResponse({ idTracciatura: TRACKING_NUMBER, listaMovimenti: [] }, TRACKING_NUMBER))
      .toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('uses scalar envelope codes without treating an array as delivered', () => {
    const active = { listaMovimenti: [movement('la spedizione è in transito presso', Date.UTC(2026, 0, 2))] };
    for (const stato of ['5', 5]) {
      expect(parsePosteItalianeTrackingResponse(parcel({ ...active, stato }), TRACKING_NUMBER).status).toBe('delivered');
    }
    for (const stato of [['5'], { value: '5' }]) {
      expect(parsePosteItalianeTrackingResponse(parcel({ ...active, stato }), TRACKING_NUMBER).status).toBe('in_transit');
    }
  });

  it('returns delivered history newest-first with UTC epoch times', () => {
    const result = parsePosteItalianeTrackingResponse(parcel(), TRACKING_NUMBER);
    expect(result).toMatchObject({
      status: 'delivered',
      current_stage: 'delivered',
      last_status_text: 'la spedizione è stata consegnata',
      last_update: '2026-01-04T00:00:00.000Z',
      // The estimate is meaningless once delivered, so it is cleared even though
      // the envelope carries dataPrevistaConsegna (checked on active parcels below).
      expected_delivery: null,
    });
    expect(result.events?.map((event) => [(event.description ?? '').slice(0, 30), event.stage, event.time])).toEqual([
      ['la spedizione è stata consegna', 'delivered', '2026-01-04T00:00:00.000Z'],
      ['la spedizione è in consegna', 'out_for_delivery', '2026-01-03T00:00:00.000Z'],
      ['la spedizione è in transito pr', 'in_transit', '2026-01-02T00:00:00.000Z'],
      ['la spedizione è stata presa in', 'accepted', '2026-01-01T00:00:00.000Z'],
    ]);
  });

  it('keeps the stage before a change to the delivery instructions', () => {
    const changed = 'cambio disposizioni di consegna';
    const round = parsePosteItalianeTrackingResponse(parcel({ stato: undefined, listaMovimenti: [
      movement('la spedizione è in transito', 1_000), movement('la spedizione è in consegna', 2_000), movement(changed, 3_000),
    ] }), TRACKING_NUMBER);
    expect(round).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery' });
    expect(round.events?.[0]).toMatchObject({ description: changed, stage: 'out_for_delivery', stage_source: 'none' });
    // Before any scan it has no stage.
    const first = parsePosteItalianeTrackingResponse(parcel({ stato: undefined, listaMovimenti: [movement(changed, 1_000), movement('la spedizione è in consegna', 2_000)] }), TRACKING_NUMBER);
    expect(first.events?.[1]).not.toHaveProperty('stage');
  });

  it('keeps the failed round before the start of its storage, as Ship24 copies SDA', () => {
    expect(statusMapAnswer({ carrier: 'poste-italiane', providerCode: null, description: 'INIZIO GIACENZA' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the one before it/) });
  });

  it('reads a delivery on the return trip as returned to the sender', () => {
    const trip = (flag: boolean | undefined) => ({ ...movement('la spedizione è stata consegnata', 1767657600000),
      ...(flag === undefined ? {} : { flagRitorno: flag }) });
    const history = (last: Record<string, unknown>) => [
      { ...movement('la spedizione è in transito', 1767312000000), flagRitorno: false },
      { ...movement('consegna non andata a buon fine perché l\'indirizzo del destinatario risulta errato o incompleto. Contatta Assistenza', 1767398400000), flagRitorno: false },
      { ...movement('in restituzione al mittente', 1767484800000), flagRitorno: true },
      { ...movement('la spedizione è in transito', 1767571200000), flagRitorno: true },
      last,
    ];
    const returned = parsePosteItalianeTrackingResponse(parcel({ flagRitorno: true, listaMovimenti: history(trip(true)) }), TRACKING_NUMBER);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'returned',
      last_status_text: 'la spedizione è stata consegnata', expected_delivery: null });
    expect(returned.events?.map((event) => event.stage)).toEqual(['returned', 'exception', 'exception', 'failed_attempt', 'in_transit']);
    expect(returned.events?.map((event) => event.provider_leg)).toEqual(['return', 'return', 'return', undefined, undefined]);
    // A movement on the way back, unmapped wording included, is the return under way, whatever it does for its sender.
    for (const wording of ['la spedizione è in transito', 'la spedizione è in consegna', 'una fase non prevista',
      'disponibile per il ritiro dal giorno lavorativo successivo alla data indicata', 'in restituzione al mittente']) {
      expect(parsePosteItalianeTrackingResponse(parcel({ stato: '3', flagRitorno: true,
        listaMovimenti: history({ ...movement(wording, 1767657600000), flagRitorno: true }) }), TRACKING_NUMBER), wording)
        .toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: wording, expected_delivery: null });
    }
    // Without per-movement flags, the envelope flag and the return scan decide.
    expect(parsePosteItalianeTrackingResponse(parcel({ flagRitorno: true, listaMovimenti: history(trip(undefined)) }), TRACKING_NUMBER))
      .toMatchObject({ status: 'exception', current_stage: 'returned' });
    // A delivery outside the return trip stays a delivery.
    expect(parsePosteItalianeTrackingResponse(parcel({ flagRitorno: true, listaMovimenti: history(trip(false)) }), TRACKING_NUMBER))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(parsePosteItalianeTrackingResponse(parcel({ flagRitorno: false, listaMovimenti: history(trip(undefined)) }), TRACKING_NUMBER))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered' });
  });

  it("reads a provider's copy of a return as the way back, and its delivery as the sender's", () => {
    // Synthetic, newest first, with the stages the shared rules give the words.
    const scan = (time: string, description: string, stage: string): CarrierEvent => ({ time, description, stage, stage_source: 'wording:language' });
    const back = [scan('2026-12-04T09:20:00Z', 'la spedizione è in consegna', 'out_for_delivery'), scan('2026-12-03T06:10:00Z', 'la spedizione è in transito', 'in_transit')];
    const out = [scan('2026-12-01T07:30:00Z', 'la spedizione è in transito', 'in_transit')];
    const delivered = scan('2026-12-04T11:05:00Z', 'la spedizione è stata consegnata', 'delivered');
    for (const start of ['in restituzione al mittente', 'Resa al mittente', 'in restituzione al mittente per scadenza dei termini di giacenza']) {
      const history = [...back, scan('2026-12-02T10:00:00Z', start, 'exception'), ...out];
      const underWay = withReturnTrip({ status: 'in_transit', current_stage: 'out_for_delivery', events: history }, 'poste-italiane');
      expect(underWay, start).toMatchObject({ status: 'exception', current_stage: 'exception' });
      expect(underWay.events!.map(({ stage }) => stage), start).toEqual(['exception', 'exception', 'exception', 'in_transit']);
      expect(withReturnTrip({ status: 'delivered', current_stage: 'delivered', events: [delivered, ...history] }, 'poste-italiane'), start)
        .toMatchObject({ status: 'exception', current_stage: 'returned', events: [{ stage: 'returned' }, {}, {}, {}, {}] });
    }
    // Postal Ninja words the start in English, which the shared rules read as the end.
    expect(withReturnTrip({ status: 'exception', current_stage: 'returned', events: [scan('2026-12-02T10:00:00Z', 'RETURNED TO SENDER', 'returned'), ...out] }, 'poste-italiane'))
      .toMatchObject({ status: 'exception', current_stage: 'exception', events: [{ stage: 'exception' }, { stage: 'in_transit' }] });
    // Without a return the delivery is the recipient's.
    const plain: CarrierResult = { status: 'delivered', current_stage: 'delivered', events: [delivered, ...back, ...out] };
    expect(withReturnTrip(plain, 'poste-italiane')).toBe(plain);
  });

  it('reads a movement under the milestone 17TRACK writes before it, and leaves the bare milestone of an intake', () => {
    expect(posteItalianeRelayedStage('In transito, la spedizione è in transito')).toBe('in_transit');
    expect(posteItalianeRelayedStage('In transito, a breve disponibile per il ritiro')).toBe('in_transit');
    expect(posteItalianeRelayedStage('In consegna, consegna non andata a buon fine per destinatario assente.')).toBe('failed_attempt');
    expect(posteItalianeRelayedStage('In transito')).toBe('in_transit');
    expect(posteItalianeRelayedStage('Resa al mittente')).toBe('exception');
    expect(posteItalianeRelayedStage('In restituzione al mittente, la spedizione è in transito')).toBe('exception');
    expect(posteItalianeRelayedStage('In consegna, in data')).toBe('out_for_delivery');
    expect(posteItalianeRelayedStage('Consegnata, con successo in data')).toBe('delivered');
    // Track123 copies the end of the sentence without the milestone.
    expect(posteItalianeRelayedStage('da un nostro operatore')).toBe('accepted');
    expect(posteItalianeRelayedStage('Presa in carico')).toBeUndefined();
    expect(posteItalianeRelayedStage('In consegna, cambio disposizioni di consegna')).toBeUndefined();
  });

  it('maps documented wordings and reports unmapped ones as unknown', () => {
    const cases: Array<[string, string, string]> = [
      ['a seguito di acquisto da poste.it', 'pending', 'registered'],
      // ASCII-apostrophe variant observed live on a delivered parcel.
      ["la spedizione e' stata consegnata", 'delivered', 'delivered'],
      ['completata la fase di verifica per lo svincolo doganale', 'in_transit', 'in_transit'],
      ['consegna non andata a buon fine, riproveremo', 'exception', 'failed_attempt'],
      ['in restituzione al mittente', 'exception', 'exception'],
      ['la spedizione è in attesa di istruzioni da parte del mittente per rifiuto del destinatario', 'exception', 'exception'],
      ['la spedizione è in attesa di istruzioni a seguito del tentativo di consegna non andato a buon fine per destinatario assente', 'exception', 'failed_attempt'],
      ['disponibile per il ritiro dal giorno lavorativo successivo alla data indicata', 'out_for_delivery', 'ready_for_pickup'],
      ['Disponibile per il ritiro entro i termini indicati su SMS/email', 'out_for_delivery', 'ready_for_pickup'],
      ["disponibile per il ritiro presso la sede dell'operatore estero", 'out_for_delivery', 'ready_for_pickup'],
      ["all'estero", 'in_transit', 'in_transit'],
      ['presso il Centro di lavorazione Internazionale', 'in_transit', 'in_transit'],
      ['in lavorazione per la consegna', 'in_transit', 'in_transit'],
      ['in attesa di consegna secondo i tempi previsti', 'in_transit', 'in_transit'],
      ['a breve disponibile per il ritiro', 'in_transit', 'in_transit'],
      ["a breve disponibile per il ritiro entro i termini indicati sull'avviso", 'in_transit', 'in_transit'],
      ['la spedizione è in gestione per locker non disponibile e sarà consegnata il primo giorno lavorativo utile', 'in_transit', 'in_transit'],
      ['sono in corso delle verifiche sulla spedizione. contatta assistenza', 'exception', 'exception'],
      ['Sono in corso delle verifiche, la spedizione al momento non può essere consegnata', 'exception', 'exception'],
      // The states of Poste's own legend: "Resa al mittente" is a parcel it could not deliver, not one its sender has.
      ['Resa al mittente', 'exception', 'exception'],
      ['Sono in corso verifiche sulla spedizione', 'exception', 'exception'],
      ['In attesa di sdoganamento', 'in_transit', 'customs'],
      ['In transito presso il Centro di lavorazione Internazionale', 'in_transit', 'in_transit'],
      ['Ritirata in digitale', 'delivered', 'delivered'],
    ];
    for (const [wording, status, stage] of cases) {
      expect(classifyPosteItalianeStatus(wording)).toEqual({ status, stage });
      const result = parsePosteItalianeTrackingResponse(parcel({
        stato: '4',
        listaMovimenti: [movement(wording, 1767484800000)],
      }), TRACKING_NUMBER);
      expect(result).toMatchObject({ status, current_stage: stage });
    }
    // The Italian estimate text reduces to its local calendar day on active parcels.
    expect(parsePosteItalianeTrackingResponse(parcel({
      stato: '4',
      listaMovimenti: [movement('presso il Centro di lavorazione Internazionale', 1767484800000)],
    }), TRACKING_NUMBER).expected_delivery).toBe('2026-01-02');
    // It is a deadline ("entro"): out for delivery, the parcel is due on its round's day in Italy, here 00:30 on 4 January.
    expect(parsePosteItalianeTrackingResponse(parcel({
      stato: '4',
      listaMovimenti: [movement('la spedizione è in consegna', 1767484800000 - 1_800_000)],
    }), TRACKING_NUMBER).expected_delivery).toBe('2026-01-04');
    expect(classifyPosteItalianeStatus('qualcosa di completamente nuovo')).toBeUndefined();
    const unknown = parsePosteItalianeTrackingResponse(parcel({
      stato: '4',
      listaMovimenti: [movement('qualcosa di completamente nuovo', 1767484800000)],
    }), TRACKING_NUMBER);
    expect(unknown).toMatchObject({ status: 'unknown', last_status_text: 'qualcosa di completamente nuovo' });
    // No explicit mapping means no stage at all: the sync classifies the raw
    // wording and records where the final stage came from.
    expect(unknown.events?.[0]).toMatchObject({ description: 'qualcosa di completamente nuovo' });
    expect(unknown.events?.[0]?.stage).toBeUndefined();
  });

  it('binds the idTracciatura echo and honors the esito envelope', () => {
    expect(() => parsePosteItalianeTrackingResponse(parcel({ idTracciatura: 'RA00000000002' }), TRACKING_NUMBER))
      .toThrow(SchemaError);
    expect(() => parsePosteItalianeTrackingResponse(parcel({ idTracciatura: undefined }), TRACKING_NUMBER))
      .toThrow(SchemaError);
    // Documented unknown outcomes, with or without movements present.
    expect(() => parsePosteItalianeTrackingResponse(parcel({ esitoRicerca: '1', listaMovimenti: [] }), TRACKING_NUMBER))
      .toThrow(NotFoundError);
    expect(() => parsePosteItalianeTrackingResponse(parcel({ esitoRicerca: '2', listaMovimenti: [] }), TRACKING_NUMBER))
      .toThrow(NotFoundError);
    // Observed expired shape: no esitoRicerca, empty movements.
    expect(() => parsePosteItalianeTrackingResponse(
      { idTracciatura: TRACKING_NUMBER, tipoSpedizione: 'P', listaMovimenti: [] }, TRACKING_NUMBER,
    )).toThrow(NotFoundError);
    // Found parcel awaiting its first scan stays pending, not unknown.
    expect(parsePosteItalianeTrackingResponse(parcel({ stato: '4', listaMovimenti: [] }), TRACKING_NUMBER))
      .toMatchObject({ status: 'pending', current_stage: 'registered', events: [] });
    expect(() => parsePosteItalianeTrackingResponse(null, TRACKING_NUMBER)).toThrow(SchemaError);
    expect(() => parsePosteItalianeTrackingResponse(parcel({ listaMovimenti: {} }), TRACKING_NUMBER))
      .toThrow(SchemaError);
  });

  it('reads registered mail held at a post office for collection', () => {
    const REGISTERED = JSON.parse(readFileSync(new URL('./fixtures/registered-mail.json', import.meta.url), 'utf8')) as unknown;
    const result = parsePosteItalianeTrackingResponse(REGISTERED, '99000000001-0');
    expect(result).toMatchObject({
      status: 'out_for_delivery',
      current_stage: 'ready_for_pickup',
      last_update: '2026-01-03T08:00:00.000Z',
      service_name: 'RACC. GENERICHE',
      pickup_point: 'Ufficio Postale PROVA CENTRO\nVIA DI PROVA 3\n00000 PROVA (XX)',
    });
    expect(result.events?.map((event) => [event.stage, event.location, event.time])).toEqual([
      ['ready_for_pickup', 'PROVA CENTRO, PROVA (XX), 00000, IT', '2026-01-03T08:00:00.000Z'],
      ['in_transit', 'CENTRO DI PROVA, PROVA (XX), 00000, IT', '2026-01-02T21:30:00.000Z'],
      ['accepted', 'PROVA 99, PROVA (XX), 00000, IT', '2026-01-01T10:00:00.000Z'],
    ]);
    // The movements' ends of sentences read after the label the page gives their box.
    expect(result.events?.map((event) => event.description)).toEqual([
      'la spedizione sarà disponibile per il ritiro presso l\'Ufficio Postale a partire dal 04/01/26',
      'In transito',
      'Presa in carico da un nostro operatore presso l\'Ufficio Postale',
    ]);
    const serialized = JSON.stringify(result);
    for (const internal of ['9999', '08:20', 'frazionario']) expect(serialized).not.toContain(internal);
  });

  it('words registered mail\'s movements as the official page heads them, by their box', () => {
    const REGISTERED = JSON.parse(readFileSync(new URL('./fixtures/registered-mail.json', import.meta.url), 'utf8')) as {
      listaMovimenti: Array<Record<string, unknown>>;
    };
    const [intake, sorted] = REGISTERED.listaMovimenti as [Record<string, unknown>, Record<string, unknown>];
    const read = (movements: Array<Record<string, unknown>>, stato = '5') => parsePosteItalianeTrackingResponse(
      { ...REGISTERED, stato, listaMovimenti: movements }, '99000000001-0');
    const delivered = read([
      { ...intake, statoLavorazione: 'a seguito di acquisto da poste.it' },
      sorted,
      { ...sorted, dataOra: 1767427200000, statoLavorazione: 'in data', box: '4' },
      { ...sorted, dataOra: 1767427215000, statoLavorazione: 'con successo in data', box: 5 },
    ]);
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Consegnata con successo' });
    expect(delivered.events?.map((event) => [event.description, event.stage])).toEqual([
      ['Consegnata con successo', 'delivered'],
      ['In consegna', 'out_for_delivery'],
      ['In transito', 'in_transit'],
      ['Presa in carico a seguito di acquisto da poste.it', 'registered'],
    ]);
    expect(read([{ ...intake, statoLavorazione: 'da un nostro operatore' }, { ...sorted, statoLavorazione: 'presso il paese estero in data' }], '3')
      .events?.map((event) => [event.description, event.stage])).toEqual([
      ['In transito presso il paese estero', 'in_transit'],
      ['Presa in carico da un nostro operatore', 'accepted'],
    ]);
    // A full sentence, a fragment without a known box and an unknown box keep their wording.
    expect(read([
      { ...intake, statoLavorazione: 'la spedizione è in transito', box: '3' },
      { ...sorted, statoLavorazione: 'in data', box: undefined },
      { ...sorted, dataOra: 1767427200000, statoLavorazione: 'con successo in data', box: '9' },
    ], '3').events?.map((event) => event.description)).toEqual(['con successo in data', 'in data', 'la spedizione è in transito']);
  });

  it('lets a later return outrank a delivery, as for a parcel left at a pickup point and not collected', () => {
    const outbound = [
      movement('la spedizione è in consegna', 1767225600000),
      movement('la spedizione è stata consegnata', 1767312000000),
    ];
    for (const stato of ['5', '4', '6']) {
      // The return scan itself, or a movement on the way back, whatever the flags say.
      for (const back of [
        [movement('in restituzione al mittente', 1767398400000), movement('la spedizione è in consegna', 1767484800000)],
        [{ ...movement('la spedizione è in transito', 1767398400000), flagRitorno: true }],
      ]) {
        expect(parsePosteItalianeTrackingResponse(parcel({ stato, flagRitorno: false, listaMovimenti: [...outbound, ...back] }), TRACKING_NUMBER))
          .toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: back.at(-1)!.statoLavorazione, expected_delivery: null });
      }
    }
    // Movements before the delivery, or after it without a return, leave it delivered.
    const delivered = [movement('in restituzione al mittente', 1767139200000), ...outbound];
    expect(parsePosteItalianeTrackingResponse(parcel({ listaMovimenti: delivered }), TRACKING_NUMBER))
      .toMatchObject({ status: 'delivered', current_stage: 'delivered' });
    expect(parsePosteItalianeTrackingResponse(parcel({
      listaMovimenti: [...outbound, { ...movement('la spedizione è in transito', 1767398400000), flagRitorno: false }],
    }), TRACKING_NUMBER)).toMatchObject({ status: 'delivered', current_stage: 'delivered' });
  });

  it('reads a Punto Poste intake after a pickup notice as the courier taking back an uncollected parcel', () => {
    const waiting = [
      movement('la spedizione è in transito', 1767600000000),
      movement('disponibile per il ritiro entro i termini indicati su sms/email', 1767630000000),
    ];
    const takenBack = movement('la spedizione è stata presa in carico presso il Punto Poste-Locker', 1768200000000);
    const result = parsePosteItalianeTrackingResponse(parcel({ stato: '2', listaMovimenti: [...waiting, takenBack] }), TRACKING_NUMBER);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: takenBack.statoLavorazione });
    expect(result.events?.map((event) => event.stage)).toEqual(['exception', 'ready_for_pickup', 'in_transit']);
    // Without a pickup notice before it, the same wording is the sender's drop-off.
    expect(parsePosteItalianeTrackingResponse(parcel({ stato: '2', listaMovimenti: [takenBack] }), TRACKING_NUMBER))
      .toMatchObject({ current_stage: 'accepted' });
  });

  it('follows an item from abroad under the sending post\'s S10 number', async () => {
    const FROM_ABROAD = JSON.parse(readFileSync(new URL('./fixtures/from-abroad.json', import.meta.url), 'utf8')) as unknown;
    const result = parsePosteItalianeTrackingResponse(FROM_ABROAD, 'lx 123 456 785 jp');
    expect(result).toMatchObject({
      status: 'out_for_delivery', current_stage: 'out_for_delivery', last_update: '2026-01-03T00:00:00.000Z',
      // The envelope's "Consegna prevista entro" day is a deadline: on the round, the parcel is due that day, in Italy.
      expected_delivery: '2026-01-03',
    });
    expect(result.events?.map((event) => [event.stage, event.time])).toEqual([
      ['out_for_delivery', '2026-01-03T00:00:00.000Z'],
      ['in_transit', '2026-01-02T00:00:00.000Z'],
      ['in_transit', '2026-01-01T00:00:00.000Z'],
    ]);
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      expect(JSON.parse(String(init?.body)).codiceSpedizione).toBe('LX123456785JP');
      return response(FROM_ABROAD);
    });
    expect(await new PosteItalianeTracker({ fetcher }).fetch('LX123456785JP')).toMatchObject({ current_stage: 'out_for_delivery' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("reads Poste's intake of an item from abroad as its receipt from the sending post", () => {
    const FROM_ABROAD = JSON.parse(readFileSync(new URL('./fixtures/from-abroad.json', import.meta.url), 'utf8')) as Record<string, unknown>;
    const intake = { dataOra: 1767139200000, statoLavorazione: 'Presa in carico da un nostro operatore' };
    const movements = [intake, ...(FROM_ABROAD.listaMovimenti as unknown[])];
    expect(parsePosteItalianeTrackingResponse({ ...FROM_ABROAD, listaMovimenti: movements }, 'LX123456785JP').events?.at(-1))
      .toMatchObject({ description: intake.statoLavorazione, stage: 'in_transit' });
    expect(parsePosteItalianeTrackingResponse({ ...FROM_ABROAD, idTracciatura: 'RR123456785IT', listaMovimenti: movements }, 'RR123456785IT').events?.at(-1))
      .toMatchObject({ description: intake.statoLavorazione, stage: 'accepted' });
  });

  it('passes on the import charges an item from abroad owes, in euros', () => {
    const FROM_ABROAD = JSON.parse(readFileSync(new URL('./fixtures/from-abroad.json', import.meta.url), 'utf8')) as Record<string, unknown>;
    const oneri = { importoDirittiDoganali: '1234', importoDirittiPostali: '2100', importoDirittiPostaliSmart: '1800' };
    expect(parsePosteItalianeTrackingResponse({ ...FROM_ABROAD, oneri: { ...oneri, statoOneri: 'PAGATO' } }, 'LX123456785JP').import_charges)
      .toEqual({ currency: 'EUR', customs: 12.34, carrier_fee: 21, carrier_fee_online: 18, paid: true, status_code: 'PAGATO' });
    expect(parsePosteItalianeTrackingResponse({ ...FROM_ABROAD, oneri: { ...oneri, statoOneri: 'PAGATO_ONLINE' } }, 'LX123456785JP').import_charges)
      .toMatchObject({ paid: true, status_code: 'PAGATO_ONLINE' });
    // A closed payment window leaves the price on delivery, and says nothing sure about payment.
    expect(parsePosteItalianeTrackingResponse({ ...FROM_ABROAD, oneri: { ...oneri, statoOneri: 'FINESTRA_PAGAMENTO_CHIUSA' } }, 'LX123456785JP')
      .import_charges).toEqual({ currency: 'EUR', customs: 12.34, carrier_fee: 21, status_code: 'FINESTRA_PAGAMENTO_CHIUSA' });
    for (const empty of [undefined, null, {}, { importoDirittiDoganali: '12,34', statoOneri: '' }]) {
      expect(parsePosteItalianeTrackingResponse({ ...FROM_ABROAD, oneri: empty }, 'LX123456785JP')).not.toHaveProperty('import_charges');
    }
  });

  it('reads the bare letter-post answer for a code Poste does not know as not found', () => {
    const unknown = { idTracciatura: '990000000010', tipoSpedizione: 'C', esitoRicerca: '3', stato: '1', sintesiStato: '', azioni: '',
      actionsMap: {}, statoDaVerificare: false };
    expect(() => parsePosteItalianeTrackingResponse(unknown, '990000000010')).toThrow(NotFoundError);
    // A product, a movement list, another state or a parcel type is not that answer.
    for (const changed of [{ tipoProdotto: 'RACC. GENERICHE' }, { stato: '4' }, { tipoSpedizione: 'P' }, { esitoRicerca: undefined }]) {
      expect(() => parsePosteItalianeTrackingResponse({ ...unknown, ...changed }, '990000000010')).not.toThrow(NotFoundError);
    }
    expect(parsePosteItalianeTrackingResponse({ ...unknown, listaMovimenti: [] }, '990000000010'))
      .toMatchObject({ status: 'pending', current_stage: 'registered' });
  });

  it('skips unusable rows without losing the shipment', () => {
    const result = parsePosteItalianeTrackingResponse(parcel({
      listaMovimenti: [
        movement('la spedizione è stata consegnata', 1767484800000),
        movement('la spedizione è stata consegnata', 1767484800000),
        movement('', 1767484800000),
        movement('la spedizione è stata consegnata', -5),
        'not a record',
      ],
    }), TRACKING_NUMBER);
    expect(result.events).toHaveLength(1);
  });

  it('locates a post-office scan at its office with its postcode, without its ids or hours', () => {
    const result = parsePosteItalianeTrackingResponse(parcel({
      stato: '3',
      listaMovimenti: [
        { ...movement('la spedizione è stata presa in carico da un nostro operatore presso l\'Ufficio Postale', 1767225600000),
          idUfficio: '99999', denominazioneUfficio: 'UFFICIO DI PROVA', indirizzoUfficio: 'VIA DI PROVA 1', capUfficio: '00000',
          provinciaUfficio: 'XX', orarioLunedi: '08:20-13:35', frazionario: '99999' },
        movement('la spedizione è in transito', 1767312000000),
      ],
    }), TRACKING_NUMBER);
    expect(result.events?.map((event) => [event.stage, event.location])).toEqual([
      ['in_transit', ''],
      ['accepted', 'UFFICIO DI PROVA, 00000, IT'],
    ]);
    // The parcel does not wait there.
    expect(result).not.toHaveProperty('pickup_point');
    const serialized = JSON.stringify(result);
    for (const internal of ['99999', '08:20', 'Test Depot']) expect(serialized).not.toContain(internal);
  });

  it('reads the town of an office from its address when the movement has no field for it', () => {
    const wording = 'la spedizione è stata presa in carico presso il Punto Poste';
    const place = (denominazioneUfficio: string, luogo: string) => parsePosteItalianeTrackingResponse(parcel({ stato: '3', listaMovimenti: [
      { ...movement(wording, 1767225600000), denominazioneUfficio, indirizzoUfficio: 'VIA DI PROVA 1', capUfficio: '00000', provinciaUfficio: 'XX', luogo },
    ] }), TRACKING_NUMBER).events?.[0]?.location;
    const shop = place('TABACCHERIA N. 9', 'TABACCHERIA N. 9 VIA DI PROVA 1, 00000 EXAMPLE TOWN (XX)');
    expect(shop).toBe('TABACCHERIA N. 9, EXAMPLE TOWN (XX), 00000, IT');
    // An office called after its town is not told twice.
    const office = place('EXAMPLE TOWN', 'Ufficio Postale EXAMPLE TOWN VIA DI PROVA 1, 00000 EXAMPLE TOWN (XX)');
    expect(office).toBe('EXAMPLE TOWN (XX), 00000, IT');
    // A scan stored with the office alone, or with its postcode, gains the town in place.
    const same = (location: string, stored: string) => sameInstantIdentityPolicy.matches!(
      { description: wording, location } as never, { description: wording, location: stored } as never);
    for (const stored of ['TABACCHERIA N. 9', 'TABACCHERIA N. 9, 00000, IT']) expect(same(shop!, stored), stored).toBe(true);
    for (const stored of ['EXAMPLE TOWN', 'EXAMPLE TOWN, 00000, IT']) expect(same(office!, stored), stored).toBe(true);
    expect(same(shop!, 'TABACCHERIA N. 99, 00000, IT')).toBe(false);
    expect(same(shop!, 'TABACCHERIA')).toBe(false);
  });

  it('names the office the envelope holds a waiting parcel at when its scan names none', () => {
    const waiting = movement('disponibile per il ritiro dal giorno lavorativo successivo alla data indicata', 1767484800000);
    expect(parsePosteItalianeTrackingResponse(parcel({ stato: '4', listaMovimenti: [waiting] }), TRACKING_NUMBER))
      .toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'UFFICIO ESEMPIO CENTRALE' });
    const office = { ...waiting, denominazioneUfficio: 'UFFICIO DI PROVA', indirizzoUfficio: 'VIA DI PROVA 1', capUfficio: '00000', comuneUfficio: 'PROVA' };
    expect(parsePosteItalianeTrackingResponse(parcel({ stato: '4', listaMovimenti: [office] }), TRACKING_NUMBER).pickup_point)
      .toBe('UFFICIO DI PROVA\nVIA DI PROVA 1\n00000 PROVA');
  });

  it('gives the opening hours of the point a parcel waits at, from its own scan', () => {
    const DAYS = ['Lunedi', 'Martedi', 'Mercoledi', 'Giovedi', 'Venerdi', 'Sabato', 'Domenica'];
    const daily = (...hours: unknown[]) => Object.fromEntries(DAYS.map((day, index) => [`orario${day}`, hours[Math.min(index, hours.length - 1)]]));
    const shop = { ...movement('disponibile per il ritiro entro i termini indicati su sms/email', 1767312000000),
      luogo: 'TABACCHERIA N. 9 VIA DI PROVA 25, 00000 EXAMPLE TOWN (XX)', denominazioneUfficio: 'TABACCHERIA N. 9' };
    const hours = (change: Record<string, unknown>, more: unknown[] = []) => {
      const result = parsePosteItalianeTrackingResponse(parcel({ stato: '4', listaMovimenti: [{ ...shop, ...change }, ...more] }), TRACKING_NUMBER);
      expect(result.events).toHaveLength(1 + more.length);
      return result.pickup_hours;
    };
    const split = '07:45-12:15/15:20-19:10';
    expect(hours(daily(split, split, 'CHIUSO', split, split, '07:45-12:15', 'CHIUSO'))).toEqual({ time_zone: 'Europe/Rome', read_at: expect.any(String), week: [
      ...[1, 2].map(() => [['07:45', '12:15'], ['15:20', '19:10']]), [], ...[4, 5].map(() => [['07:45', '12:15'], ['15:20', '19:10']]), [['07:45', '12:15']], []] });
    // A post office's older scan writes its week in one line, which leaves Sunday out.
    const office = { luogo: 'Ufficio Postale EXAMPLE in VIA DI PROVA 1, 00000 EXAMPLE (XX)', denominazioneUfficio: 'EXAMPLE' };
    expect(hours({ ...office, orarioUfficio: 'LUN-VEN: 07:50 - 13:05;SAB: 07:50 - 12:10' })?.week)
      .toEqual([...Array<string[][]>(5).fill([['07:50', '13:05']]), [['07:50', '12:10']], null]);
    // A day that can't be read isn't told.
    expect(hours(daily(split, null, { da: '08:00' }, '8-12', '', ['CHIUSO'], '18:00-09:00'))?.week)
      .toEqual([[['07:45', '12:15'], ['15:20', '19:10']], null, null, null, null, null, null]);
    for (const change of [{}, daily('CHIUSO'), { orarioUfficio: '08:20-13:35' }, { orarioUfficio: 'VEN-LUN: 08:20 - 13:35' }, { orarioUfficio: 820 },
      { ...daily(split), denominazioneUfficio: '' }, { ...daily(split), denominazioneUfficio: 'TABACCHERIA N. 99' },
      { ...daily(split), denominazioneUfficio: 'EXAMPLE TOWN' }, { ...daily(split), luogo: 'EXAMPLE TOWN (XX)' }]) {
      expect(hours(change), JSON.stringify(change)).toBeUndefined();
    }
    // Once it moves on or is collected, the point's hours are no longer the parcel's.
    for (const wording of ['la spedizione è in transito', 'la spedizione è stata consegnata']) {
      expect(hours(daily(split), [{ ...movement(wording, 1767398400000), luogo: shop.luogo, ...daily(split) }]), wording).toBeUndefined();
    }
  });

  it('reads a drop-off at a Punto Poste as accepted', () => {
    const result = parsePosteItalianeTrackingResponse(parcel({ stato: '3', listaMovimenti: [
      movement('la spedizione è stata presa in carico presso il Punto Poste', 1767225600000),
    ] }), TRACKING_NUMBER);
    expect(result.events?.map((event) => event.stage)).toEqual(['accepted']);
    expect(result.current_stage).toBe('accepted');
  });

  it('reads the later of two movements sharing an instant as the newer', () => {
    const delivered = parsePosteItalianeTrackingResponse(parcel({ listaMovimenti: [
      movement('la spedizione è in consegna', 1767398400000),
      movement('la spedizione è stata consegnata', 1767398400000),
    ] }), TRACKING_NUMBER);
    expect(delivered.last_status_text).toBe('la spedizione è stata consegnata');
    const moving = parsePosteItalianeTrackingResponse(parcel({ stato: '4', listaMovimenti: [
      movement('la spedizione è in transito', 1767398400000),
      movement('la spedizione è in consegna', 1767398400000),
    ] }), TRACKING_NUMBER);
    expect(moving).toMatchObject({ current_stage: 'out_for_delivery', last_status_text: 'la spedizione è in consegna' });
  });

  it('locates depot scans at their town and province and names the product', () => {
    const result = parsePosteItalianeTrackingResponse(parcel({
      tipoProdotto: 'CRONO ECONOMY',
      listaMovimenti: [
        { ...movement('la spedizione è in transito', 1767225600000), luogo: 'EXAMPLE TOWN (XX)' },
        { ...movement('la spedizione è in consegna', 1767312000000), luogo: 'SAN EXAMPLE DI PROVA XX' },
        { ...movement('la spedizione è stata consegnata', 1767398400000), luogo: 'dalla sede operativa di EXAMPLE TOWN (XX)' },
      ],
    }), TRACKING_NUMBER);
    expect(result.service_name).toBe('CRONO ECONOMY');
    expect(result.events?.map((event) => event.location)).toEqual(['EXAMPLE TOWN (XX), IT', 'SAN EXAMPLE DI PROVA (XX), IT', 'EXAMPLE TOWN (XX), IT']);
    const office = parsePosteItalianeTrackingResponse(parcel({
      tipoProdotto: TRACKING_NUMBER,
      listaMovimenti: [
        { ...movement('la spedizione è stata consegnata', 1767398400000), luogo: 'Ufficio Postale EXAMPLE VIA DI PROVA 1, 00000 EXAMPLE (XX)' },
      ],
    }), TRACKING_NUMBER);
    expect(office.service_name).toBeUndefined();
    expect(office.events?.[0]?.location).toBe('EXAMPLE (XX), 00000, IT');
    expect(JSON.stringify(office)).not.toContain('VIA DI PROVA');
    // A street named with its province is an address, not a town.
    for (const street of ['VIA DI PROVA XX', 'PIAZZA EXAMPLE (XX)', 'CORSO EXAMPLE XX', 'LOCALITÀ EXAMPLE (XX)', 'dalla sede operativa di VIALE EXAMPLE (XX)']) {
      const scan = parsePosteItalianeTrackingResponse(parcel({
        listaMovimenti: [{ ...movement('la spedizione è in transito', 1767225600000), luogo: street }],
      }), TRACKING_NUMBER);
      expect(scan.events?.[0]?.location).toBe('');
    }
  });

  it('reads the point that holds the parcel, and keeps it once collected there', () => {
    const ready = (luogo: string, more: unknown[] = []) => parsePosteItalianeTrackingResponse(parcel({ stato: more.length ? '5' : '4', listaMovimenti: [
      { ...movement('la spedizione è in transito', 1767225600000), luogo: 'EXAMPLE TOWN (XX)' },
      { ...movement('disponibile per il ritiro entro i termini indicati su sms/email', 1767312000000), luogo },
      ...more,
    ] }), TRACKING_NUMBER);
    for (const [luogo, point] of [
      ['TABACCHERIA N. 9 VIA DI PROVA 25, 00000 EXAMPLE TOWN (XX)', 'TABACCHERIA N. 9\nVIA DI PROVA 25\n00000 EXAMPLE TOWN (XX)'],
      ["Ufficio Postale EXAMPLE EST PIAZZA DELL'ESEMPIO 1, 00000 EXAMPLE TOWN (XX)", "Ufficio Postale EXAMPLE EST\nPIAZZA DELL'ESEMPIO 1\n00000 EXAMPLE TOWN (XX)"],
      // A Kipoint is named after its street, and a street can hold another street's word.
      ['KIPOINT VIA PROVA  VIA PROVA 103, 00000 EXAMPLE TOWN (XX)', 'KIPOINT VIA PROVA\nVIA PROVA 103\n00000 EXAMPLE TOWN (XX)'],
      ['EDICOLA PROVA VIALE DELLA STRADA 3, 00000 EXAMPLE TOWN (XX)', 'EDICOLA PROVA\nVIALE DELLA STRADA 3\n00000 EXAMPLE TOWN (XX)'],
      ['LOCKER ESEMPIO, 00000 EXAMPLE TOWN (XX)', 'LOCKER ESEMPIO\n00000 EXAMPLE TOWN (XX)'],
    ] as const) {
      expect(ready(luogo), luogo).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: point, events: [{ location: 'EXAMPLE TOWN (XX), 00000, IT' }, {}] });
      expect(ready(luogo, [{ ...movement('la spedizione è stata consegnata', 1767398400000), luogo }]))
        .toMatchObject({ status: 'delivered', pickup_point: point });
    }
    // A place that is no address leaves the envelope's office, and a delivery elsewhere was not made at the point.
    expect(ready('EXAMPLE TOWN (XX)').pickup_point).toBe('UFFICIO ESEMPIO CENTRALE');
    expect(ready('TABACCHERIA N. 9 VIA DI PROVA 25, 00000 EXAMPLE TOWN (XX)', [
      { ...movement('la spedizione è stata consegnata', 1767398400000), luogo: 'dalla sede operativa di EXAMPLE TOWN (XX)' },
    ])).not.toHaveProperty('pickup_point');
    // The scan stored before its place was read stays the same one.
    const at = '2026-01-02T00:00:00.000Z';
    const wording = 'disponibile per il ritiro entro i termini indicati su sms/email';
    expect(sameInstantIdentityPolicy.matches!({ time: at, description: wording, location: 'EXAMPLE TOWN (XX), IT' } as never,
      { time: at, description: wording, location: '' } as never)).toBe(true);
  });

  it('writes the country after a province that is also a country code', () => {
    // Turin's province is Tonga's code, Naples' Namibia's and Bologna's Bolivia's.
    const result = parsePosteItalianeTrackingResponse(parcel({
      listaMovimenti: ['TORINO (TO)', 'NAPOLI NA', 'BOLOGNA (BO)'].map((luogo, index) => (
        { ...movement('la spedizione è in transito', 1767225600000 + index * 3_600_000), luogo })),
    }), TRACKING_NUMBER);
    const locations = result.events!.map((event) => event.location!);
    expect(locations).toEqual(['BOLOGNA (BO), IT', 'NAPOLI (NA), IT', 'TORINO (TO), IT']);
    for (const location of locations) {
      expect(trackingPlace(location)).toEqual({ country: 'IT', place: location.slice(0, -4) });
      expect(trackingLocationCountry(location)).toBe('IT');
    }
  });

  it('reads a foreign post’s scan of a UPU number on its own country’s clock, which Poste takes for Rome’s', () => {
    const scans = (number: string, luogo: string, dataOra = Date.parse('2026-01-14T20:16:00Z')) => {
      const { events } = parsePosteItalianeTrackingResponse(parcel({
        idTracciatura: number, stato: '3', listaMovimenti: [{ ...movement('In transito', dataOra), luogo }],
      }), number);
      return events?.map((event) => event.time);
    };
    // 21:16 in Rome is the wall clock of the scan in London, in Tokyo, in Berlin.
    expect(scans('RR123456785IT', 'GRAN BRETAGNA')).toEqual(['2026-01-14T21:16:00.000+00:00']);
    expect(scans('RR123456785IT', 'GRAN BRETAGNA', Date.parse('2026-07-14T19:16:00Z'))).toEqual(['2026-07-14T21:16:00.000+01:00']);
    expect(scans('LX123456785JP', 'GIAPPONE')).toEqual(['2026-01-14T21:16:00.000+09:00']);
    expect(scans('RR123456785IT', 'GERMANIA')).toEqual(['2026-01-14T20:16:00.000Z']);
    // A country with several clocks, a scan in Italy, and a number no post abroad scans.
    for (const luogo of ['STATI UNITI', 'MILANO (MI)']) expect(scans('RR123456785IT', luogo), luogo).toEqual(['2026-01-14T20:16:00.000Z']);
    expect(scans(TRACKING_NUMBER, 'GRAN BRETAGNA')).toEqual(['2026-01-14T20:16:00.000Z']);
    // The row stored on Rome's clock is the same scan.
    expect(sameInstantIdentityPolicy).toMatchObject({ relabelledFrom: 'Europe/Rome', requireProviderCode: false });
  });

  it('places a scan abroad in its country, where an item Poste sent is going', () => {
    // Poste relays the scans Royal Mail makes of an item Poste sent to the United Kingdom under "GRAN BRETAGNA".
    const sent = parsePosteItalianeTrackingResponse(parcel({
      idTracciatura: 'RR123456785IT', tipoProdotto: 'RACC. DA/PER ESTERO', tipoSpedizione: 'C', stato: '3',
      listaMovimenti: [
        { ...movement("da un nostro operatore presso l'Ufficio Postale", 1764575501000), denominazioneUfficio: 'UFFICIO DI PROVA' },
        { ...movement('presso il Centro di lavorazione Internazionale', 1764800000000), luogo: 'MILANO (MI)' },
        { ...movement('presso il Centro di lavorazione Internazionale', 1766088960000), luogo: 'GRAN BRETAGNA' },
      ],
    }), 'RR123456785IT');
    expect(sent.events?.map((event) => event.location)).toEqual(['GRAN BRETAGNA', 'MILANO (MI), IT', 'UFFICIO DI PROVA']);
    expect(trackingPlace('GRAN BRETAGNA')).toEqual({ country: 'GB', place: '' });
    expect(sent.destination_country).toBe('GB');
    expect(deliveryHandoff('poste-italiane', 'RR123456785IT', sent)).toEqual({ carrier: 'royal-mail', number: 'RR123456785IT', basis: 'destination' });
    // Mail from abroad names the country it came from there. Italy and other words are no country abroad.
    const received = parsePosteItalianeTrackingResponse(parcel({
      idTracciatura: 'LX123456785JP', stato: '3', listaMovimenti: [{ ...movement("all'estero", 1767225600000), luogo: 'GIAPPONE' }],
    }), 'LX123456785JP');
    expect(received.events?.[0]?.location).toBe('GIAPPONE');
    expect(received).not.toHaveProperty('destination_country');
    for (const luogo of ['ITALIA', 'GB', 'Test Depot', 'NAPOLI NA 80100']) {
      const scan = parsePosteItalianeTrackingResponse(parcel({
        idTracciatura: 'RR123456785IT', stato: '3', listaMovimenti: [{ ...movement('In transito', 1767225600000), luogo }],
      }), 'RR123456785IT');
      expect(scan.events?.[0]?.location, luogo).toBe('');
      expect(scan, luogo).not.toHaveProperty('destination_country');
    }
  });

  it('withdraws the estimate once a delay takes the place of its day', () => {
    const DELAYED = 'La consegna ha subìto un ritardo. Stiamo facendo il possibile affinché la tua spedizione arrivi al più presto';
    const read = (dataPrevistaConsegna: string, statoLavorazione: string, stato = '3') => parsePosteItalianeTrackingResponse(parcel({ stato, dataPrevistaConsegna,
      listaMovimenti: [{ dataOra: 1767225600000, statoLavorazione, luogo: 'NAPOLI (NA)', flagRitorno: false }] }), TRACKING_NUMBER);
    expect(read(DELAYED, 'la spedizione è in transito')).toMatchObject({ current_stage: 'in_transit', expected_delivery: null, expected_delivery_withdrawn: true });
    expect(read('Consegna prevista entro Venerdì 2 Gennaio 2026', 'la spedizione è in transito')).toMatchObject({ expected_delivery: '2026-01-02' });
    // A parcel that waits for its recipient has no delivery to come.
    expect(read('Consegna prevista entro Venerdì 2 Gennaio 2026', 'Disponibile per il ritiro entro i termini indicati su SMS/email'))
      .toMatchObject({ current_stage: 'ready_for_pickup', expected_delivery: null });
    // On the round the day is known again, and a delivery needs none.
    const round = read(DELAYED, 'la spedizione è in consegna', '4');
    expect(round).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-01-01' });
    expect(round).not.toHaveProperty('expected_delivery_withdrawn');
    expect(read(DELAYED, 'la spedizione è stata consegnata', '5')).not.toHaveProperty('expected_delivery_withdrawn');
  });

  it('reads the addressee, their address and who signed, and never retains sender, weight or estimate-source data', () => {
    const result = parsePosteItalianeTrackingResponse(parcel({
      nombre_cliente: 'Example Customer',
      nom_codired: 'OFICINA EXAMPLE',
      dataPrevistaConsegna: 'garbage',
    }), TRACKING_NUMBER);
    expect(result).toMatchObject({
      receiver_name: 'Example Recipient', receiver_address: 'Via Esempio 1, 00100 Roma', signed_by: 'Example Signature',
    });
    const serialized = JSON.stringify(result);
    for (const secret of [
      'Example Customer', 'OFICINA EXAMPLE', 'nombre_cliente', 'nom_codired', 'garbage', 'UFFICIO ESEMPIO CENTRALE',
      'Example Sender S.p.A.', 'Test Depot', 'destinatario', 'firmaDestinatario', 'peso',
    ]) {
      expect(serialized).not.toContain(secret);
    }
    expect(result.expected_delivery).toBeNull();
    // A parcel not yet delivered has nobody who signed for it.
    expect(parsePosteItalianeTrackingResponse(parcel({ stato: '4', listaMovimenti: (DELIVERED.listaMovimenti as unknown[]).slice(0, 1) }), TRACKING_NUMBER))
      .not.toHaveProperty('signed_by');
  });

  it('produces every capability carrier.json declares', () => {
    expect(CAPABILITIES).toEqual(['history', 'eta', 'location', 'destination_country', 'service_name', 'import_charges', 'pickup_point', 'opening_hours']);
    const delivered = parsePosteItalianeTrackingResponse(parcel(), TRACKING_NUMBER);
    expect(delivered.events?.length).toBeGreaterThan(0);
    expect(delivered.service_name).toBe('POSTEDELIVERY EUROPE');
    expect(parsePosteItalianeTrackingResponse(parcel({ oneri: { importoDirittiDoganali: '500' } }), TRACKING_NUMBER).import_charges)
      .toEqual({ currency: 'EUR', customs: 5 });
    const accepted = parsePosteItalianeTrackingResponse(parcel({ listaMovimenti: [
      { ...movement('la spedizione è stata presa in carico', 1767225600000), denominazioneUfficio: 'UFFICIO DI PROVA' },
    ] }), TRACKING_NUMBER);
    expect(accepted.events?.[0]?.location).toBe('UFFICIO DI PROVA');
    // The estimate only exists while the parcel is still moving.
    const active = parsePosteItalianeTrackingResponse(parcel({
      stato: '4',
      listaMovimenti: [movement('presso il Centro di lavorazione Internazionale', 1767484800000)],
    }), TRACKING_NUMBER);
    expect(active.expected_delivery).toBe('2026-01-02');
    // A delivery or return scan ends it before the envelope's stato does.
    for (const wording of ['la spedizione è stata consegnata', 'in restituzione al mittente']) {
      expect(parsePosteItalianeTrackingResponse(parcel({ stato: '4', listaMovimenti: [movement(wording, 1767484800000)] }),
        TRACKING_NUMBER).expected_delivery).toBeNull();
    }
  });
});

describe('Poste Italiane scan identity', () => {
  it('lets a registered-mail movement stored as the end of its sentence take the sentence in place', () => {
    const matches = sameInstantIdentityPolicy.matches!;
    const stored = { stage: 'registered', description: 'da un nostro operatore presso l\'Ufficio Postale', location: 'UFFICIO DI PROVA', providerCode: '' };
    const incoming = { ...stored, stage: 'accepted', description: 'Presa in carico da un nostro operatore presso l\'Ufficio Postale' };
    expect(matches(incoming, stored)).toBe(true);
    expect(matches(incoming, incoming)).toBe(true);
    const pairs: Array<[string, string]> = [['in data', 'In transito'], ['in data', 'In consegna'], ['con successo in data', 'Consegnata con successo']];
    for (const [fragment, sentence] of pairs) {
      expect(matches({ ...stored, description: sentence }, { ...stored, description: fragment })).toBe(true);
    }
    for (const different of [
      { ...stored, description: 'in data' },
      { ...stored, location: 'ALTRO UFFICIO' },
    ]) expect(matches(incoming, different)).toBe(false);
    // A scan abroad stored without a place gains its country.
    const abroad = { stage: 'in_transit', description: 'presso il Centro di lavorazione Internazionale', location: '', providerCode: '' };
    expect(matches({ ...abroad, location: 'GRAN BRETAGNA' }, abroad)).toBe(true);
    expect(matches({ ...abroad, location: 'ITALIA' }, abroad)).toBe(false);
    // One stored with its office alone gains the office's town and postcode.
    for (const location of ['UFFICIO DI PROVA, PROVA (XX), 00000, IT', 'UFFICIO DI PROVA, 00000, IT', 'UFFICIO DI PROVA, PROVA (XX), IT']) {
      expect(matches({ ...incoming, location }, { ...incoming, location: 'UFFICIO DI PROVA' }), location).toBe(true);
    }
    for (const location of ['ALTRO UFFICIO, PROVA (XX), 00000, IT', 'UFFICIO DI PROVA, IT']) {
      expect(matches({ ...incoming, location }, { ...incoming, location: 'UFFICIO DI PROVA' }), location).toBe(false);
    }
    // The sentence does not turn back into its fragment, nor into another box's sentence.
    expect(matches(stored, incoming)).toBe(false);
    expect(matches({ ...stored, description: 'Consegnata con successo' }, { ...stored, description: 'in data' })).toBe(false);
  });
});

describe('PosteItalianeTracker fetch', () => {
  it('tries the private guest browser only after the existing recovery is challenged', async () => {
    const gate = { tipo: 'error', descrizione: 'CAPTCHA required' };
    const service = browser([capture(gate, 400)]);
    vi.mocked(fetchPosteItalianeInBrowser).mockResolvedValueOnce(parcel());
    const step = vi.fn();
    const tracker = new PosteItalianeTracker({ fetcher: async () => response(gate, 400), trawl: service.trawl,
      browserWsEndpoint: 'ws://browser.test/private-path', recorder: { lookup() {}, step } });
    await expect(tracker.fetch(TRACKING_NUMBER)).resolves.toMatchObject({ events: expect.any(Array) });
    expect(fetchPosteItalianeInBrowser).toHaveBeenCalledOnce();
    expect(step.mock.calls.map(([event]) => event.step)).toEqual(['direct', 'trawl', 'browser']);
    expect(vi.mocked(fetchPosteItalianeInBrowser).mock.calls[0]?.[3]).toBeLessThanOrEqual(15000);
  });

  it("names Chrome, and reads the official page when the firewall refuses the client, never through the browser at another address", async () => {
    vi.mocked(fetchPosteItalianeInBrowser).mockClear();
    const blocked = vi.fn<typeof fetch>(async () => new Response('<h2>The request is blocked.</h2>', { status: 403, headers: { 'content-type': 'text/html' } }));
    const service = browser([capture(parcel())]);
    const step = vi.fn();
    const options = { fetcher: blocked, browserWsEndpoint: 'ws://browser.test/private-path', recorder: { lookup() {}, step } };
    await expect(new PosteItalianeTracker({ ...options, trawl: service.trawl }).fetch(TRACKING_NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(new Headers(blocked.mock.calls[0]![1]?.headers).get('user-agent')).toBe(CHROME_USER_AGENT);
    expect(step.mock.calls.map(([event]) => [event.step, event.outcome])).toEqual([['direct', 'challenge'], ['trawl', 'ok']]);
    await expect(new PosteItalianeTracker({ ...options, trawl: browser([]).trawl }).fetch(TRACKING_NUMBER))
      .rejects.toMatchObject({ kind: 'challenge', status: 403 });
    expect(fetchPosteItalianeInBrowser).not.toHaveBeenCalled();
  });

  it('never spends the private browser on HTTP recognition or a paced search', async () => {
    vi.mocked(fetchPosteItalianeInBrowser).mockClear();
    const fetcher = async () => response({ tipo: 'error', descrizione: 'CAPTCHA required' }, 400);
    const entry = adapter({ fetcher, trawl: null, recorder: NOOP_RECORDER, browserExecutablePath: null,
      env: { POSTE_ITALIANE_BROWSER_WS_ENDPOINT: 'ws://browser.test/private-path' } });
    await expect(entry.recognize!(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    await expect(entry.track({ number: TRACKING_NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(fetchPosteItalianeInBrowser).not.toHaveBeenCalled();
  });

  const gate = { id: 2, tipo: 'error', descrizione: 'CAPTCHA required' };
  const endpoint = 'https://www.poste.it/online/dovequando/DQ-REST/ricercasemplice';
  const capture = (payload: unknown, status = 200, url = endpoint): TrawlCapturedResponse => ({ url, status, body: JSON.stringify(payload),
    headers: { 'content-type': 'application/json' }, base64Encoded: false, truncated: false, error: null });
  const browser = (captures: ReturnType<typeof capture>[]) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({ tier: 3, statusCode: 200, html: '', capturedResponses: captures }));
    return { fetcher, trawl: new TrawlClient('http://browser.test', fetcher) };
  };

  it('recovers only a challenge, retaining full history and recovery telemetry in one budget', async () => {
    const service = browser([capture(gate, 400), capture(parcel())]);
    const step = vi.fn();
    const tracker = new PosteItalianeTracker({ fetcher: async () => response(gate, 400), trawl: service.trawl,
      recorder: { lookup() {}, step } });
    expect(await tracker.fetch(TRACKING_NUMBER, { budgetMs: 20_000 })).toEqual(parsePosteItalianeTrackingResponse(parcel(), TRACKING_NUMBER));
    expect(step.mock.calls.map(([row]) => [row.step, row.outcome, row.fallbackReason])).toEqual([
      ['direct', 'challenge', null], ['trawl', 'ok', 'challenge'],
    ]);
    const request = JSON.parse(String(service.fetcher.mock.calls[0]![1]?.body));
    expect(request).toMatchObject({ url: posteItalianeTrackingUrl(TRACKING_NUMBER), skipHttp: true,
      maxTier: 3, captureResponses: [endpoint] });
    expect(request.maxTimeout).toBeLessThan(20_000);
  });

  it('keeps HTTP recognition, definite answers, rate limits and schema failures out of the browser', async () => {
    const service = browser([capture(parcel())]);
    const carrier = adapter({ fetcher: async () => response(gate, 400), trawl: service.trawl,
      recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null });
    await expect(carrier.recognize!(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    for (const reply of [response(parcel()), response(parcel({ esitoRicerca: '1' })), response({}, 429), response({}, 503), response({})]) {
      await new PosteItalianeTracker({ fetcher: async () => reply, trawl: service.trawl }).fetch(TRACKING_NUMBER).catch(() => {});
    }
    expect(service.fetcher).not.toHaveBeenCalled();
  });

  it('preserves final browser failures and rejects mismatched or incomplete captures', async () => {
    const cases: [ReturnType<typeof capture>[], string][] = [
      [[capture(gate, 400)], 'challenge'], [[capture({}, 429)], 'rate_limited'],
      [[capture(parcel({ idTracciatura: 'RA00000000002' }))], 'schema'],
      [[capture(parcel(), 200, endpoint + '/other')], 'challenge'],
      [[{ ...capture(parcel()), truncated: true }], 'transport'],
      [[capture(gate, 400), { ...capture({}, 0), body: null, error: 'Poste tracking request failed' }], 'transport'],
      [[capture(parcel()), { ...capture({}, 0), body: null, error: 'Poste tracking request unfinished' }], 'transport'],
      [[capture(parcel()), capture(gate, 400)], 'challenge'],
      [[capture(parcel({ esitoRicerca: '1' }))], 'not_found'],
    ];
    for (const [captures, kind] of cases) {
      const service = browser(captures);
      await expect(new PosteItalianeTracker({ fetcher: async () => response(gate, 400), trawl: service.trawl })
        .fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind });
    }
  });

  it('fails a browser read TRAWL gave up for lack of time as the budget running out, and its other failures as before', async () => {
    const reply = (reason: string, error = 'Max tier reached without success') => response({ error,
      timings: [{ tier: 3, status: 'error', reason }] }, 500);
    for (const [answer, kind] of [
      [() => reply('Scrape deadline exceeded', 'Scrape deadline exceeded'), 'budget'],
      [() => reply('evaluate: The operation was aborted. '), 'budget'],
      [() => reply('proxy-connection-failed'), 'indeterminate'],
    ] as const) {
      const step = vi.fn();
      const tracker = new PosteItalianeTracker({ fetcher: async () => response(gate, 400),
        trawl: new TrawlClient('http://browser.test', async () => answer()), recorder: { lookup() {}, step } });
      const error: unknown = await tracker.fetch(TRACKING_NUMBER, { budgetMs: 20_000 }).catch((caught: unknown) => caught);
      expect(error).toMatchObject({ kind });
      expect(step.mock.calls.map(([row]) => [row.step, row.outcome])).toEqual([['direct', 'challenge'], ['trawl', kind]]);
      if (kind === 'budget') expect((error as Error).cause).toMatchObject({ status: 500 });
    }
  });

  it('does not launch recovery without enough time or after cancellation', async () => {
    const service = browser([capture(parcel())]);
    const controller = new AbortController();
    await expect(new PosteItalianeTracker({ fetcher: async () => response(gate, 400), trawl: service.trawl })
      .fetch(TRACKING_NUMBER, { budgetMs: 7000 })).rejects.toMatchObject({ kind: 'challenge' });
    const fetcher = vi.fn<typeof fetch>(async () => { controller.abort(); return response(gate, 400); });
    await expect(new PosteItalianeTracker({ fetcher, trawl: service.trawl })
      .fetch(TRACKING_NUMBER, { signal: controller.signal })).rejects.toBeDefined();
    expect(service.fetcher).not.toHaveBeenCalled();
  });

  it('keeps recognition failures distinct from explicit native negatives and meaningful status summaries', async () => {
    const environment = (fetcher: typeof fetch) => ({ fetcher, env: {}, trawl: null, browserExecutablePath: null,
      recorder: { step() {}, lookup() {} } });
    for (const status of [404, 410]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({ idTracciatura: TRACKING_NUMBER, esitoRicerca: '2' }, status));
      await expect(adapter(environment(fetcher)).recognize!(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'transport' });
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
    for (const body of [
      { idTracciatura: TRACKING_NUMBER },
      parcel({ listaMovimenti: [movement('', 1767484800000)] }),
      parcel({ idTracciatura: 'RA00000000002', esitoRicerca: '2' }),
    ]) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response(body));
      await expect(adapter(environment(fetcher)).recognize!(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'schema' });
    }
    for (const esitoRicerca of ['1', '2']) {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({ idTracciatura: TRACKING_NUMBER, esitoRicerca }));
      expect(await adapter(environment(fetcher)).recognize!(TRACKING_NUMBER)).toEqual({ known: false });
    }
    const expired = vi.fn<typeof fetch>().mockResolvedValue(response({ idTracciatura: TRACKING_NUMBER, tipoSpedizione: 'P', listaMovimenti: [] }));
    expect(await adapter(environment(expired)).recognize!(TRACKING_NUMBER)).toEqual({ known: false });
    const pending = vi.fn<typeof fetch>().mockResolvedValue(response(parcel({ stato: '4', listaMovimenti: [] })));
    expect(await adapter(environment(pending)).recognize!(TRACKING_NUMBER)).toEqual({ known: false, lastActivityAt: null });
    const summary = vi.fn<typeof fetch>().mockResolvedValue(response(parcel({ listaMovimenti: [] })));
    expect(await adapter(environment(summary)).recognize!(TRACKING_NUMBER)).toEqual({ known: true, lastActivityAt: null, finished: true });
  });

  it('posts the DoveQuando body with web-channel headers', async () => {
    const seen: Array<{ url: string; body: string }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      seen.push({ url: String(input), body: String(init?.body) });
      return response(parcel());
    });
    const result = await new PosteItalianeTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER);
    expect(result.status).toBe('delivered');
    expect(seen).toHaveLength(1);
    expect(seen[0]!.url).toBe('https://www.poste.it/online/dovequando/DQ-REST-TRUSTED/ricercasemplice');
    expect(JSON.parse(seen[0]!.body)).toEqual({
      codiceSpedizione: TRACKING_NUMBER, tipoRichiedente: 'APP', periodoRicerca: 1,
    });
  });

  it('surfaces transport and schema failures distinctly', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response({}, 503));
    await expect(new PosteItalianeTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER))
      .rejects.toMatchObject({ name: 'UpstreamHttpError', status: 503 });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response({ id: '1', tipo: 'error', descrizione: 'Richiesta non valida' }, 400));
    await expect(new PosteItalianeTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER))
      .rejects.toMatchObject({ name: 'UpstreamHttpError', kind: 'transport', status: 400 });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response('not json', 200));
    await expect(new PosteItalianeTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER))
      .rejects.toThrow(TypeError);
    expect(() => new PosteItalianeTracker({ timeoutMs: 0 })).toThrow(TypeError);
    await expect(new PosteItalianeTracker({ timeoutMs: 1_000 }).fetch('nope'))
      .rejects.toThrow(InvalidInputError);
    // Last: the CAPTCHA pauses the global fetch's searches.
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response({ id: '1', tipo: 'error',
      descrizione: "Non e' possibile effettuare ulteriori richieste senza specificare una captcha valida" }, 400));
    await expect(new PosteItalianeTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER))
      .rejects.toMatchObject({ name: 'ChallengeError', kind: 'challenge' });
  });

  it('asks twice more, a few seconds apart, when Poste answers letter post as unknown, and recognition searches once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const number = '990000000010';
      const unknown = { idTracciatura: number, tipoSpedizione: 'C', esitoRicerca: '2', azioni: '', actionsMap: '{}', statoDaVerificare: false };
      const known = parcel({ idTracciatura: number, tipoSpedizione: 'C', tipoProdotto: 'RACC. GENERICHE' });
      const flaky = (unknowns: number) => {
        const fetcher = vi.fn<typeof fetch>();
        for (let answer = 0; answer < unknowns; answer++) fetcher.mockResolvedValueOnce(response(unknown));
        return fetcher.mockImplementation(async () => response(known));
      };
      const environment = (fetcher: typeof fetch) => ({ fetcher, env: {}, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER });

      // Each further search waits for the pause: one sent at once mostly gets the same answer.
      const tracking = flaky(2);
      const found = adapter(environment(tracking)).track({ number });
      await vi.advanceTimersByTimeAsync(LETTER_POST_PAUSE_MS - 1);
      expect(tracking).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(LETTER_POST_PAUSE_MS + 1);
      expect(await found).toMatchObject({ current_stage: 'delivered' });
      expect(tracking).toHaveBeenCalledTimes(3);
      // An unknown answered three times is not found.
      const always = vi.fn<typeof fetch>(async () => response(unknown));
      const missing = expect(adapter(environment(always)).track({ number })).rejects.toMatchObject({ kind: 'not_found' });
      await vi.advanceTimersByTimeAsync(2 * LETTER_POST_PAUSE_MS);
      await missing;
      expect(always).toHaveBeenCalledTimes(3);
      // A lookup whose budget would not cover the pause and another search stops at the first answer.
      const short = vi.fn<typeof fetch>(async () => response(unknown));
      await expect(new PosteItalianeTracker({ fetcher: short, askLetterPostAgain: true }).fetch(number, { budgetMs: 10_000 }))
        .rejects.toMatchObject({ kind: 'not_found' });
      expect(short).toHaveBeenCalledTimes(1);
      // Recognition, a tracker not asked to, and a parcel answered as unknown search once.
      const recognized = flaky(1);
      expect(await adapter(environment(recognized)).recognize!(number)).toEqual({ known: false });
      expect(recognized).toHaveBeenCalledTimes(1);
      const plain = flaky(1);
      await expect(new PosteItalianeTracker({ fetcher: plain }).fetch(number)).rejects.toMatchObject({ kind: 'not_found' });
      expect(plain).toHaveBeenCalledTimes(1);
      const expired = vi.fn<typeof fetch>(async () => response(parcel({ esitoRicerca: '2', listaMovimenti: [] })));
      await expect(adapter(environment(expired)).track({ number: TRACKING_NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
      expect(expired).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('paces the searches sent through one egress, recognition included, and pauses it after a CAPTCHA', async () => {
    let now = Date.parse('2026-01-05T08:00:00Z');
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const service = browser([capture(parcel())]);
    const fetcher = vi.fn<typeof fetch>(async () => response(parcel()));
    const tracker = new PosteItalianeTracker({ fetcher, trawl: service.trawl });
    const recognition = adapter({ fetcher, trawl: null, recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null });
    for (let search = 1; search < SEARCHES_PER_MINUTE; search++) {
      await tracker.fetch(TRACKING_NUMBER);
      now += 1_000;
    }
    expect(await recognition.recognize!(TRACKING_NUMBER)).toMatchObject({ known: true });
    now += 1_000;
    await expect(tracker.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 45_000, reason: 'self_paced' });
    await expect(recognition.recognize!(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited' });
    expect(fetcher).toHaveBeenCalledTimes(SEARCHES_PER_MINUTE);
    now += 45_000;
    await tracker.fetch(TRACKING_NUMBER);
    expect(fetcher).toHaveBeenCalledTimes(SEARCHES_PER_MINUTE + 1);

    const refused = vi.fn<typeof fetch>(async () => response(gate, 400));
    const paused = new PosteItalianeTracker({ fetcher: refused, trawl: null });
    await expect(paused.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    now += CAPTCHA_PAUSE_MS - 1;
    await expect(paused.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 1, reason: 'self_paced' });
    now += 1;
    await expect(paused.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'challenge' });
    expect(refused).toHaveBeenCalledTimes(2);
    expect(service.fetcher).not.toHaveBeenCalled();
  });

  it('spreads searches over the host\'s datacenter egresses once its own has no turn, and moves past a refused one', async () => {
    let now = Date.parse('2026-01-05T08:00:00Z');
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const own = vi.fn<typeof fetch>(async () => response(parcel()));
    const first = vi.fn<typeof fetch>(async () => new Response('<html>Service unavailable</html>', { status: 429 }));
    const second = vi.fn<typeof fetch>(async () => response(parcel()));
    const entry = adapter({ fetcher: own, trawl: null, recorder: NOOP_RECORDER, env: {}, browserExecutablePath: null,
      egressPools: { datacenter: [{ id: 'dc-1', fetcher: first }, { id: 'dc-2', fetcher: second }] } });
    for (let search = 0; search < SEARCHES_PER_MINUTE; search++) await entry.track({ number: TRACKING_NUMBER });
    expect(own).toHaveBeenCalledTimes(SEARCHES_PER_MINUTE);
    // The first pool egress is refused and rests; the same lookup goes through the second one.
    await expect(entry.track({ number: TRACKING_NUMBER })).resolves.toMatchObject({ status: 'delivered' });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    await entry.track({ number: TRACKING_NUMBER });
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(2);
    now += 60_000;
    await entry.track({ number: TRACKING_NUMBER });
    expect(own).toHaveBeenCalledTimes(SEARCHES_PER_MINUTE + 1);
    // Once rested, the refused egress, which rested longest, takes the next search the host's own one has no turn for.
    now += REFUSED_PAUSE_MS;
    for (let search = 0; search < SEARCHES_PER_MINUTE; search++) await entry.track({ number: TRACKING_NUMBER });
    await expect(entry.track({ number: TRACKING_NUMBER })).resolves.toMatchObject({ status: 'delivered' });
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(3);
  });

  it('waits out an HTTP 429 for its Retry-After, else a two-minute rest, and passes the wait on', async () => {
    let now = Date.parse('2026-01-05T08:00:00Z');
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const limited = (headers: Record<string, string>) => vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('{}', { status: 429, headers })).mockResolvedValue(response(parcel()));
    const named = limited({ 'Retry-After': '120' });
    const tracker = new PosteItalianeTracker({ fetcher: named, trawl: null });
    // The service's own 429 carries no reason; the refusal the pause then makes without a request does.
    await expect(tracker.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 120_000, reason: undefined });
    now += 119_000;
    await expect(tracker.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 1000, reason: 'self_paced' });
    now += 1000;
    await expect(tracker.fetch(TRACKING_NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    expect(named).toHaveBeenCalledTimes(2);

    const dated = limited({ 'Retry-After': new Date(now + 300_000).toUTCString() });
    await expect(new PosteItalianeTracker({ fetcher: dated, trawl: null }).fetch(TRACKING_NUMBER))
      .rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 300_000 });
    for (const value of ['0', new Date(now - 1000).toUTCString()]) {
      const immediate = new PosteItalianeTracker({ fetcher: limited({ 'Retry-After': value }), trawl: null });
      await expect(immediate.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 0 });
      await expect(immediate.fetch(TRACKING_NUMBER)).resolves.toMatchObject({ status: 'delivered' });
    }
    const malformed = new PosteItalianeTracker({ fetcher: limited({ 'Retry-After': '-1' }), trawl: null });
    await expect(malformed.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ retryAfterMs: REFUSED_PAUSE_MS });
    const unnamed = limited({});
    const quiet = new PosteItalianeTracker({ fetcher: unnamed, trawl: null });
    await expect(quiet.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: REFUSED_PAUSE_MS });
    now += REFUSED_PAUSE_MS - 1;
    await expect(quiet.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 1 });
    expect(unnamed).toHaveBeenCalledTimes(1);

    // The browser's 429 pauses the transport the same way, beyond the CAPTCHA that sent the lookup there.
    const gated = vi.fn<typeof fetch>(async () => response(gate, 400));
    const service = browser([{ ...capture({}, 429), headers: { 'retry-after': '3600' } }]);
    const recovering = new PosteItalianeTracker({ fetcher: gated, trawl: service.trawl });
    await expect(recovering.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 3_600_000 });
    now += CAPTCHA_PAUSE_MS;
    await expect(recovering.fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'rate_limited', retryAfterMs: 3_600_000 - CAPTCHA_PAUSE_MS });
    expect(gated).toHaveBeenCalledTimes(1);
    expect(service.fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('Poste Italiane before Poste has a 5P code', () => {
  // Synthetic: a 5P code's shape, and SENGI Express's row for it on its line to Poste ("PI").
  const CODE = '5P00000000001';
  const row = (overrides: Record<string, unknown> = {}) => ({
    description: "Order information received. We're expecting your parcel to arrive with us.", eventCode: '10',
    eventTime: '2026-03-20T09:12:40', location: '-', trackingNumber: CODE, timeZone: 1, relabelTrackingNumber: null,
    channelCode: 'PI', serviceCode: 'CE', ...overrides,
  });
  const notAtPoste = () => response({ idTracciatura: CODE, esitoRicerca: '1' });
  const sengiReplying = (body: unknown, status = 200) => vi.fn<typeof fetch>(async (url) =>
    String(url) === SENGI_API ? response(body, status) : notAtPoste());

  it("answers with SENGI Express's leg on its line to Poste, and recognition reads Poste alone", async () => {
    const body = { [CODE]: [row()] };
    const fetcher = sengiReplying(body);
    const step = vi.fn();
    const carrier = adapter({ fetcher, env: {}, trawl: null, browserExecutablePath: null, recorder: { lookup() {}, step } });
    expect(carrier.steps).toEqual(['direct', 'trawl', 'sengi']);
    const { delivery_carrier: line, ...leg } = parseSengiExpress(body, CODE);
    expect(line).toBe('poste-italiane');
    expect(await carrier.track({ number: CODE.toLowerCase() })).toEqual(leg);
    expect(leg.events).toEqual([expect.objectContaining({ provider_code: '10', time: '2026-03-20T09:12:40+01:00' })]);
    expect(step.mock.calls.map(([event]) => [event.step, event.outcome])).toEqual([['direct', 'not_found'], ['sengi', 'ok']]);
    expect(await carrier.recognize!(CODE)).toEqual({ known: false });
    expect(fetcher.mock.calls.filter(([url]) => String(url) === SENGI_API)).toHaveLength(1);
    // Its coded rows take SENGI's map, its customs release, its way to the last mile and Poste's first scan after it among them.
    for (const [code, wording] of [['60', 'customs clearance completed'], ['70', 'in transit to last mile operator'],
      ['80', 'delivery to last mile operator'], ['100', 'first parcel scan along poste italiane’s logistic network']] as const) {
      expect(statusMap.stage(code, wording)).toBe('in_transit');
    }
    expect(statusMap.stage(null, 'in transit to last mile operator')).toBeUndefined();
  });

  it("leaves Poste's not found when SENGI Express does not show the parcel on its line", async () => {
    for (const [body, status] of [
      [{}, 200], [{ [CODE]: [] }, 200], [{ [CODE]: [row({ channelCode: 'XX' })] }, 200],
      [{ [CODE]: [row({ trackingNumber: '5P00000000002' })] }, 200], [{}, 503],
      ['<html><title>Just a moment...</title></html>', 403],
    ] as const) {
      const carrier = adapter({ fetcher: sengiReplying(body, status), env: {}, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER });
      await expect(carrier.track({ number: CODE }), JSON.stringify(body)).rejects.toMatchObject({ kind: 'not_found', provider: 'Poste Italiane' });
    }
  });

  it('asks SENGI Express only about a 5P code Poste answered not found, within part of the budget', async () => {
    const sengi = vi.fn(async () => parseSengiExpress({ [CODE]: [row()] }, CODE));
    await expect(new PosteItalianeTracker({ fetcher: async () => response({ idTracciatura: TRACKING_NUMBER, esitoRicerca: '1' }), sengi })
      .fetch(TRACKING_NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(new PosteItalianeTracker({ fetcher: async () => response({}, 429), sengi })
      .fetch(CODE)).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(new PosteItalianeTracker({ fetcher: async () => response(parcel({ idTracciatura: CODE })), sengi })
      .fetch(CODE)).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(sengi).not.toHaveBeenCalled();
    await new PosteItalianeTracker({ fetcher: async () => notAtPoste(), sengi }).fetch(CODE, { budgetMs: 60_000 });
    expect(sengi).toHaveBeenCalledWith(CODE, expect.objectContaining({ budgetMs: 15_000, signal: expect.any(AbortSignal) }));
  });

  it("asks SENGI Express about an SDA C waybill Poste does not know yet, as about a 5P code", async () => {
    // Synthetic: an SDA C waybill's shape, on SENGI's line to Poste as a Yanwen parcel for Italy showed it.
    const WAYBILL = '9C9900A000001';
    const sengi = vi.fn(async () => parseSengiExpress({ [WAYBILL]: [row({ trackingNumber: WAYBILL, serviceCode: 'CP' })] }, WAYBILL));
    const notFound = async () => response({ idTracciatura: WAYBILL, esitoRicerca: '1' });
    await expect(new PosteItalianeTracker({ fetcher: notFound, sengi }).fetch(WAYBILL))
      .resolves.toMatchObject({ events: [expect.objectContaining({ provider_code: '10' })] });
    expect(sengi).toHaveBeenCalledWith(WAYBILL, expect.anything());
    sengi.mockClear();
    await expect(new PosteItalianeTracker({ fetcher: notFound, sengi }).fetch('9C9900A00000')).rejects.toBeDefined();
    expect(sengi).not.toHaveBeenCalled();
  });

  it('ends a cancelled lookup as cancelled, not as not found', async () => {
    const controller = new AbortController();
    const sengi = vi.fn(async () => {
      controller.abort(new Error('cancelled'));
      throw new Error('aborted');
    });
    await expect(new PosteItalianeTracker({ fetcher: async () => notAtPoste(), sengi }).fetch(CODE, { signal: controller.signal }))
      .rejects.toThrow('cancelled');
  });
});

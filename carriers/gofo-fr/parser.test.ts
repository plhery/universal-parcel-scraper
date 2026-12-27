import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { NoHistoryError } from '../../core/errors/index.js';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { normalizeGofoSpainNumber, parseGofoSpain } from '../gofo-es/parser.js';
import { sameInstantIdentityPolicy as spanishIdentityPolicy } from '../gofo-es/identity.js';
import { gofoSpainStage } from '../gofo-es/status.js';
import { normalizeGofoItalyNumber, parseGofoItaly } from '../gofo-it/parser.js';
import { gofoItalyStage } from '../gofo-it/status.js';
import { normalizeGofoNetherlandsNumber, parseGofoNetherlands } from '../gofo-nl/parser.js';
import { gofoNetherlandsStage } from '../gofo-nl/status.js';
import { gofoPlace, normalizeGofoFranceNumber, parseGofoFrance, regionalGofoRequestNumber } from './parser.js';
import { sameInstantIdentityPolicy } from './identity.js';
import { gofoFranceStage } from './status.js';
import { viewerText } from '../../testing/viewerText.js';

const cases = [
  { region: 'fr', number: 'GFFR00000000000019', parse: parseGofoFrance, normalize: normalizeGofoFranceNumber, stage: gofoFranceStage, delivery: 'Livré', left: 'Livré En boîte aux lettres', count: 7 },
  { region: 'it', number: 'GFIT00000000000019', parse: parseGofoItaly, normalize: normalizeGofoItalyNumber, stage: gofoItalyStage, delivery: 'Consegnato', left: 'Consegnato da Consegnato al destinatario, Numero civico: PRIVATE', count: 10 },
  { region: 'nl', number: 'GFNL00000000000019', parse: parseGofoNetherlands, normalize: normalizeGofoNetherlandsNumber, stage: gofoNetherlandsStage, delivery: 'Bezorgd', left: 'Bezorgd op het bezorgadres, Deurnummer: PRIVATE', count: 9 },
  { region: 'es', number: 'GFES00000000000019', parse: parseGofoSpain, normalize: normalizeGofoSpainNumber, stage: gofoSpainStage, delivery: 'Entregado', left: 'Entregado por En persona, Número de puerta: PRIVATE', count: 10 },
];
const fixture = (region: string) => JSON.parse(readFileSync(new URL(`../gofo-${region}/fixtures/delivered.json`, import.meta.url), 'utf8'));
const item = (value: ReturnType<typeof fixture>) => value.data[0];
const bind = (value: ReturnType<typeof fixture>) => { item(value).lastTrackEvent = { ...item(value).trackEventList[0] }; item(value).trackEventCount = item(value).trackEventList.length; };

describe('GOFO France acceptance', () => {
  const codes = (value: ReturnType<typeof fixture>) => parseGofoFrance(value, 'GFFR00000000000019').events?.map(event => [event.provider_code, event.stage]);

  it("reads the sorting centre taking the parcel in as the acceptance when it is GOFO's first scan", () => {
    const value = fixture('fr');
    item(value).trackEventList = item(value).trackEventList.filter((row: { processCode: string }) => ['100', '202', '200'].includes(row.processCode));
    bind(value);
    expect(codes(value)).toEqual([['200', 'in_transit'], ['202', 'accepted'], ['100', 'registered']]);
    expect(parseGofoFrance(value, 'GFFR00000000000019')).toMatchObject({ current_stage: 'in_transit' });
  });

  it('keeps a later sorting centre, and one after a cut list, in transit', () => {
    const later = fixture('fr');
    const rows = item(later).trackEventList.filter((row: { processCode: string }) => ['100', '202', '200'].includes(row.processCode));
    item(later).trackEventList = [{ ...rows[1], processDate: rows[0].processDate }, ...rows];
    bind(later);
    expect(codes(later)?.map(([code, stage]) => `${code}:${stage}`)).toEqual(['202:in_transit', '200:in_transit', '202:accepted', '100:registered']);
    const cut = fixture('fr');
    item(cut).trackEventList = rows.slice(0, 2);
    bind(cut);
    item(cut).trackEventCount = 3;
    expect(codes(cut)).toEqual([['200', 'in_transit'], ['202', 'in_transit']]);
  });
});

describe('GOFO France reasons', () => {
  const NUMBER = 'GFFR00000000000019';
  const scanWith = (row: Record<string, unknown>) => {
    const value = fixture('fr');
    item(value).trackEventList[0] = { ...item(value).trackEventList[0], processLocation: '', ...row };
    bind(value);
    return parseGofoFrance(value, NUMBER).events?.[0];
  };

  it('adds the reason a return to the sorting centre gives only in the text under it, as a failed delivery words its own', () => {
    const back = { processCode: '204', processContent: 'Votre colis a été renvoyé au centre de tri', mainContent: 'Votre colis a été renvoyé au centre de tri' };
    expect(scanWith({ ...back, subContent: 'Motif : Refus de livraison par le destinataire. Consultez vos e-mails GOFO pour reprogrammer.' }))
      .toMatchObject({ stage: 'exception', description: 'Votre colis a été renvoyé au centre de tri, motif : Refus de livraison par le destinataire' });
    expect(scanWith({ ...back, subContent: 'Motif : Adresse incorrecte / Destinataire déménagé' })?.description)
      .toBe('Votre colis a été renvoyé au centre de tri, motif : Adresse incorrecte / Destinataire déménagé');
    for (const subContent of [null, '', 'Consultez vos e-mails GOFO.', 'Motif : . Consultez vos e-mails GOFO.', 12]) {
      expect(scanWith({ ...back, subContent })?.description).toBe(back.mainContent);
    }
    // A sentence that names its reason keeps it alone, and the support text under any other scan stays out.
    const named = `${back.mainContent}, motif : Autre`;
    expect(scanWith({ ...back, mainContent: named, subContent: 'Motif : Refus de livraison par le destinataire.' })?.description).toBe(named);
    expect(scanWith({ processCode: '200', mainContent: "Colis en cours d'acheminement", subContent: 'Motif : Autre.' })?.description).toBe("Colis en cours d'acheminement");
  });

  it('reads a failed delivery as a failed attempt whatever its reason', () => {
    expect(gofoFranceStage('206', 'Livraison échouée, motif : Coordonnées de contact incorrectes')).toBe('failed_attempt');
    expect(gofoFranceStage('206', 'Livraison échouée')).toBe('failed_attempt');
    expect(gofoFranceStage('206', 'Alerte')).toBe('exception');
  });

  it('lets a return to the sorting centre stored without its reason keep its row', () => {
    const stored = { stage: 'exception', description: 'Votre colis a été renvoyé au centre de tri', location: '', providerCode: '204' };
    const incoming = { ...stored, description: `${stored.description}, motif : Refus de livraison par le destinataire` };
    expect(sameInstantIdentityPolicy.matches?.(incoming, stored)).toBe(true);
    expect(sameInstantIdentityPolicy.matches?.(incoming, { ...stored, location: 'Example Town' })).toBe(false);
    expect(sameInstantIdentityPolicy.matches?.(incoming, { ...stored, providerCode: '206' })).toBe(false);
    expect(sameInstantIdentityPolicy.matches?.(incoming, { ...stored, description: 'Alerte' })).toBe(false);
  });
});

describe('GOFO Spain reasons', () => {
  const NUMBER = 'GFES00000000000019';
  const scanWith = (row: Record<string, unknown>) => {
    const value = fixture('es');
    item(value).trackEventList[0] = { ...item(value).trackEventList[0], processLocation: 'Madrid', ...row };
    bind(value);
    return parseGofoSpain(value, NUMBER).events?.[0];
  };
  const failed = { processCode: '206', processContent: 'Entrega fallida', mainContent: 'Entrega fallida' };

  it('adds the reason a failed delivery gives only in the text under it, and keeps it a failed attempt', () => {
    expect(scanWith({ ...failed, subContent: ' Motivo: Dirección incorrecta. Por favor, revise sus correos de GOFO para encontrar un formulario y actualizar los datos.' }))
      .toMatchObject({ stage: 'failed_attempt', description: 'Entrega fallida, motivo: Dirección incorrecta' });
    expect(scanWith({ ...failed, subContent: ' Motivo: Destinatario ausente. Organizaremos un nuevo intento de entrega lo antes posible.' }))
      .toMatchObject({ stage: 'failed_attempt', description: 'Entrega fallida, motivo: Destinatario ausente' });
    for (const subContent of [null, '', ' Si tiene alguna pregunta, contacte a GOFO ES.', 'Motivo: .']) {
      expect(scanWith({ ...failed, subContent })).toMatchObject({ stage: 'failed_attempt', description: 'Entrega fallida' });
    }
    // The support text under any other scan stays out.
    expect(scanWith({ processCode: '204', mainContent: 'Devuelto al centro de clasificación', subContent: ' Motivo: Otro.' })?.description)
      .toBe('Devuelto al centro de clasificación');
    expect(gofoSpainStage('206', 'Entrega fallida, motivo: Destinatario ausente')).toBe('failed_attempt');
  });

  it('lets a failed delivery stored without its reason keep its row', () => {
    const stored = { stage: 'failed_attempt', description: 'Entrega fallida', location: 'Madrid', providerCode: '206' };
    const incoming = { ...stored, description: 'Entrega fallida, motivo: Destinatario ausente' };
    expect(spanishIdentityPolicy.matches?.(incoming, stored)).toBe(true);
    expect(spanishIdentityPolicy.matches?.(incoming, { ...stored, location: 'Example Town' })).toBe(false);
    expect(spanishIdentityPolicy.matches?.(incoming, { ...stored, providerCode: '204' })).toBe(false);
    expect(spanishIdentityPolicy.matches?.(incoming, { ...stored, description: 'Alerta' })).toBe(false);
  });
});

describe('What a GOFO country says beside its newest scan', () => {
  const readers = { FR: parseGofoFrance, IT: parseGofoItaly, NL: parseGofoNetherlands, ES: parseGofoSpain };
  const read = (region: keyof typeof readers, row: Record<string, unknown>) => {
    const value = fixture(region.toLowerCase());
    item(value).trackEventList[0] = { ...item(value).trackEventList[0], ...row };
    bind(value);
    return normalizeCarrierResult(readers[region](value, `GF${region}00000000000019`));
  };

  it('tells what happens next after a failed round or on a problem, without the support line', () => {
    const failed = { processCode: '206', mainContent: 'Consegna fallita, tipo:Destinatario assente' };
    expect(read('IT', { ...failed, subContent: ' Effettueremo un nuovo tentativo al più presto. Per qualsiasi domanda, contattare GOFO IT（www.gofoexpress.it）' }))
      .toMatchObject({ current_stage: 'failed_attempt', waiting_reason: 'Effettueremo un nuovo tentativo al più presto.' });
    expect(read('FR', { processCode: '204', mainContent: 'Votre colis a été renvoyé au centre de tri', subContent: 'Motif : Autre. Consultez vos e-mails GOFO.' }))
      .toMatchObject({ current_stage: 'exception', waiting_reason: 'Motif : Autre. Consultez vos e-mails GOFO.' });
    expect(read('NL', { processCode: '206', mainContent: 'Bezorging mislukt, reden: Ontvanger afwezig', subContent: ' We proberen het opnieuw.' }))
      .toMatchObject({ current_stage: 'failed_attempt', waiting_reason: 'We proberen het opnieuw.' });
    for (const subContent of [null, '', 7, {}, [], ' Si tiene alguna pregunta, contacte a GOFO ES (www.gofo.com/es).']) {
      const result = read('ES', { processCode: '206', mainContent: 'Entrega fallida', subContent });
      expect(result.current_stage).toBe('failed_attempt');
      expect(result).not.toHaveProperty('waiting_reason');
    }
    expect(read('NL', { subContent: ' Bewaar dit bericht.' })).not.toHaveProperty('waiting_reason');
  });

  it('tells where a delivered parcel was left, for its owner only', () => {
    const left = (region: keyof typeof readers, mainContent: string) => read(region, { mainContent }).delivery_note;
    expect(left('NL', 'Bezorgd in de brievenbus, PIN: Nee, Deurnummer: - ')).toBe('in de brievenbus');
    expect(left('NL', 'Bezorgd op een veilige plek rond het huis, PIN: Nee, Deurnummer: - ')).toBe('op een veilige plek rond het huis');
    expect(left('FR', 'Livré En boîte aux lettres, PIN: Non.')).toBe('En boîte aux lettres');
    expect(left('IT', 'Consegnato da Portineria/Reception, PIN: No, Numero civico: -')).toBe('Portineria/Reception');
    expect(left('ES', 'Entregado por En el buzón, PIN: No, Número de puerta: -')).toBe('En el buzón');
    for (const handed of ['Bezorgd', 'Bezorgd op het bezorgadres, PIN: Nee, Deurnummer: 7C']) expect(left('NL', handed)).toBeUndefined();
    expect(left('IT', 'Consegnato da Consegnato al destinatario, PIN: No')).toBeUndefined();
    const neighbour = read('NL', { mainContent: 'Bezorgd bij de buren, PIN: Nee, Deurnummer: 7C ' });
    expect(neighbour.delivery_note).toBe('bij de buren, Deurnummer: 7C');
    expect(viewerText(neighbour)).not.toContain('7C');
  });
});

describe('GOFO Netherlands failed deliveries', () => {
  it('reads a failed delivery as a failed attempt whatever its reason, and the bare alert as an exception', () => {
    expect(gofoNetherlandsStage('206', 'Bezorging mislukt, reden: Ontvanger afwezig of afleverlocatie niet bereikbaar')).toBe('failed_attempt');
    expect(gofoNetherlandsStage('206', 'Bezorging mislukt, reden: Adres onjuist')).toBe('failed_attempt');
    expect(gofoNetherlandsStage('206', 'Bezorging mislukt')).toBe('failed_attempt');
    expect(gofoNetherlandsStage('206', 'Waarschuwing')).toBe('exception');
  });
});

describe.each(cases)('GOFO $region identity and history', ({ region, number, parse, normalize, stage, delivery, left, count }) => {
  it('binds the whole national parcel and keeps explicit instants, service and code evidence', () => {
    const result = normalizeCarrierResult(parse(fixture(region), number));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      destination_country: region.toUpperCase(), canonical_tracking_number: number, service_name: 'GOFO Parcel',
      expected_delivery: null, delivered_at: region === 'fr' ? '2026-01-04T12:00:00+01:00' : '2026-01-05T12:00:00+01:00' });
    expect(result.events).toHaveLength(count);
    expect(result.events?.[0]).toMatchObject({ description: left, provider_code: '205', stage: 'delivered', stage_source: 'carrier_map' });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE (?:SUPPORT|REFERENCE|SIGNATURE|PROOF|NOTICE)|proof|\bpin\b|reference/i);
  });

  it("keeps GOFO's expected delivery date until the parcel is delivered or returned, as a date", () => {
    const active = fixture(region); item(active).trackEventList.shift(); item(active).status = 'Transit'; bind(active);
    const estimate = (value: unknown) => { item(active).expectedDeliveryTime = value; return parse(active, number).expected_delivery; };
    expect(estimate('2026-01-06')).toBe('2026-01-06');
    expect(estimate('2026-01-06 18:00:00')).toBe('2026-01-06');
    for (const value of [null, '', '06/01/2026', '2026-13-01', 20260106]) expect(estimate(value)).toBeNull();
    const delivered = fixture(region); item(delivered).expectedDeliveryTime = '2026-01-06';
    expect(parse(delivered, number).expected_delivery).toBeNull();
    const returned = fixture(region); returned.data[0].trackEventList[0] = { ...item(returned).trackEventList[0], processCode: '264', mainContent: 'Returned', processContent: 'Returned' };
    item(returned).expectedDeliveryTime = '2026-01-06'; bind(returned);
    expect(parse(returned, number)).toMatchObject({ current_stage: 'returned', expected_delivery: null });
  });

  it("reads the estimate's window as GOFO's client does", () => {
    const windowed = fixture(region); bind(windowed);
    const latest = { ...item(windowed).trackEventList[0], processCode: '200', mainContent: 'In transit', processContent: 'In transit' };
    windowed.data[0].trackEventList[0] = latest; bind(windowed);
    Object.assign(item(windowed), { status: 'Transit', expectedDeliveryTime: '2026-01-09', edtType: '2',
      edtStartTime: '2026-01-05T09:00:00.000+0100', edtEndTime: '2026-01-05T13:00:00.000+0100' });
    const result = normalizeCarrierResult(parse(windowed, number));
    expect(result).toMatchObject({ expected_delivery_from: '2026-01-05T09:00:00+01:00', expected_delivery: '2026-01-05T13:00:00+01:00' });
    expect(result).not.toHaveProperty('unread_estimates');
    Object.assign(item(windowed), { edtType: 3, edtEndTime: null });
    expect(parse(windowed, number)).toMatchObject({ expected_delivery: '2026-01-05' });
    expect(parse(windowed, number)).not.toHaveProperty('expected_delivery_from');
    Object.assign(item(windowed), { edtType: '1' });
    expect(parse(windowed, number)).toMatchObject({ expected_delivery: '2026-01-09', unread_estimates: ['edtStartTime'] });
  });

  it('reads the weight in kilograms and leaves out an empty one', () => {
    const weighed = fixture(region);
    for (const [weight, kilograms] of [[0.213, 0.213], [0, undefined], [null, undefined], ['1.2', undefined]]) {
      item(weighed).weight = weight;
      expect(parse(weighed, number).weight_kg).toBe(kilograms);
    }
  });

  it("names the estimate's window when GOFO fills it under a type its client does not name", () => {
    expect(parse(fixture(region), number)).not.toHaveProperty('unread_estimates');
    const windowed = fixture(region);
    Object.assign(item(windowed), { edtType: 'RANGE', edtStartTime: '2026-01-05T09:00:00.000+0100', edtEndTime: '2026-01-05T13:00:00.000+0100' });
    // A delivered parcel still shows the window's shape.
    expect(parse(windowed, number)).toMatchObject({ expected_delivery: null, unread_estimates: ['edtStartTime', 'edtEndTime'] });
    item(windowed).edtStartTime = '';
    expect(normalizeCarrierResult(parse(windowed, number)).unread_estimates).toEqual(['edtEndTime']);
  });

  it('accepts only the complete official national families', () => {
    for (const prefix of ['GF', 'CI']) for (const digits of [13, 14]) {
      const candidate = prefix + region.toUpperCase() + '0'.repeat(digits - 1) + '1';
      expect(normalize(candidate.toLowerCase())).toBe(candidate);
    }
    for (const candidate of ['GFUS00000000000001', region === 'nl' ? 'GFIT00000000000019' : 'GFNL00000000000019', region === 'es' ? 'GFFR00000000000019' : 'GFES00000000000019', `${number}0`, number.slice(0, -2), `${number}&other=1`]) {
      expect(() => normalize(candidate)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
  });

  it('rejects a wrong or ambiguous identity, malformed scalar and different national destination', () => {
    for (const [field, value] of [['waybillNo', number.slice(0, -1) + '2'], ['trackingNumber', 'GFUS00000000000001'],
      ['waybillNo', { value: number }], ['trackingNumber', [number]], ['toCountry', region === 'fr' ? 'IT' : 'FR'], ['toCountry', null]]) {
      const wrong = fixture(region); item(wrong)[String(field)] = value;
      expect(() => parse(wrong, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    const duplicate = fixture(region); duplicate.data.push(item(duplicate));
    expect(() => parse(duplicate, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const unbound = fixture(region); item(unbound).trackEventList[1].waybillNo = number.slice(0, -1) + '2';
    expect(() => parse(unbound, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const otherReference = fixture(region); item(otherReference).trackEventList[1].trackingNumber = 'ORDER-2';
    expect(() => parse(otherReference, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('binds a record by its waybill when the shipper reference is missing or free text', () => {
    for (const value of [null, undefined, '', ' ', 'Order #A_1/2', 'SAMPLE ORDER', `${'X'.repeat(60)}1`]) {
      const reply = fixture(region); item(reply).trackingNumber = value;
      expect(parse(reply, number).canonical_tracking_number).toBe(number);
      expect(JSON.stringify(parse(reply, number))).not.toMatch(/order|sample|XXXX/i);
    }
  });

  it('answers an empty list or scan list as no history, and keeps unsuccessful replies inconclusive and malformed envelopes distinct', () => {
    expect(() => parse({ code: 200, data: [] }, number)).toThrow(NoHistoryError);
    expect(() => parse({ code: 200, data: [] }, number)).toThrow(expect.not.objectContaining({ reason: 'listed' }));
    for (const payload of [{ code: 500, data: [] }, { code: '200', data: [] }]) {
      expect(() => parse(payload, number)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
      expect(() => parse(payload, number)).not.toThrow(NoHistoryError);
    }
    for (const payload of [null, {}, { code: 200, data: {} }, { code: 200, data: [null] }]) {
      expect(() => parse(payload, number)).toThrow();
    }
    const empty = fixture(region); item(empty).trackEventList = [];
    expect(() => parse(empty, number)).toThrow(expect.objectContaining({ name: 'NoHistoryError', reason: 'listed' }));
  });

  it('checks the current summary and declares a counter-limited history partial', () => {
    for (const field of ['processCode', 'processDate', 'mainContent', 'processContent', 'processLocation']) {
      const mismatch = fixture(region); item(mismatch).lastTrackEvent[field] = 'Different';
      expect(() => parse(mismatch, number)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    const partial = fixture(region); item(partial).trackEventCount++;
    expect(parse(partial, number).history_truncated).toBe(true);
    const contradictory = fixture(region); item(contradictory).trackEventCount--;
    expect(() => parse(contradictory, number)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const excessive = fixture(region); item(excessive).trackEventList = Array(501).fill(item(excessive).trackEventList[0]); bind(excessive);
    expect(() => parse(excessive, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps local, missing and unparseable clocks unresolved instead of borrowing a delivery instant', () => {
    const local = fixture(region); item(local).trackEventList[0].processDate = '2026-01-05T12:00:00.000'; bind(local);
    const result = parse(local, number);
    expect(result).toMatchObject({ status: 'delivered', last_update: null, last_update_local: '2026-01-05T12:00:00' });
    expect(result).not.toHaveProperty('delivered_at'); expect(result.events?.[0]).not.toHaveProperty('time');
    for (const { date, expected } of [{ date: null, expected: {} }, { date: 'Jan 5', expected: { provider_time_text: 'Jan 5' } }]) {
      const unresolved = fixture(region); item(unresolved).trackEventList[0].processDate = date; bind(unresolved);
      expect(parse(unresolved, number).events?.[0]).toMatchObject(expected);
      expect(parse(unresolved, number).last_update).toBeNull();
    }
  });

  it.each(['2026-02-30T12:00:00Z', '2026-01-05T24:00:00Z', '2026-01-05T12:00:00+99:00', '2026-01-05T12:00:00+02:99', '2026-01-05T12:00:00+14:01'])('rejects impossible or malformed explicit clock %s', processDate => {
    const value = fixture(region); item(value).trackEventList[0].processDate = processDate; bind(value);
    expect(() => parse(value, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('preserves equal and unresolved scan order, unknown operations and bounded completeness', () => {
    const value = fixture(region);
    item(value).trackEventList.unshift({ ...item(value).trackEventList[0], processCode: '999', mainContent: 'Awaiting review' }); bind(value);
    expect(parse(value, number)).toMatchObject({ status: 'unknown', last_status_text: 'Awaiting review' });
    expect(parse(value, number).events?.[1]?.description).toBe(left);
    item(value).trackEventList.push(item(value).trackEventList[0]); bind(value);
    expect(parse(value, number).events).toHaveLength(count + 1);
    for (let i = 0; i < 105; i++) item(value).trackEventList.push({ ...item(value).trackEventList[0], processLocation: `Example ${i}` }); bind(value);
    expect(parse(value, number)).toMatchObject({ history_truncated: true }); expect(parse(value, number).events).toHaveLength(100);
  });

  it("takes GOFO's delivered summary ahead of its delivery scan, undated, only over a round out for delivery", () => {
    const ahead = fixture(region);
    const rows = item(ahead).trackEventList as { processCode: string; mainContent?: string; processContent?: string }[];
    item(ahead).trackEventList = rows.slice(rows.findIndex(row => stage(row.processCode, row.mainContent || row.processContent || '') === 'out_for_delivery'));
    bind(ahead);
    const result = parse(ahead, number);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: delivery, expected_delivery: null });
    expect(result.last_update).toBe(result.events?.[0]?.time);
    expect(result).not.toHaveProperty('delivered_at');
    expect(result.events?.[0]).toMatchObject({ provider_code: '208', stage: 'out_for_delivery' });
    item(ahead).status = 'Transit';
    expect(parse(ahead, number)).toMatchObject({ current_stage: 'out_for_delivery' });
    const earlier = fixture(region); item(earlier).trackEventList = item(earlier).trackEventList.slice(-2); bind(earlier);
    expect(parse(earlier, number).current_stage).not.toBe('delivered');
  });

  it('maps observed milestones and reserves returns for the actual return category', () => {
    const catalogue = JSON.parse(readFileSync(new URL(`../gofo-${region}/statuses.json`, import.meta.url), 'utf8')) as { entries: { code: string; wording: string; stage: string }[] };
    for (const entry of catalogue.entries) expect(stage(entry.code, entry.wording)).toBe(entry.stage);
    expect(stage('203', 'Preparing')).toBe('in_transit'); expect(stage('204', 'Returned to sorting centre')).toBe('exception');
    expect(stage('206', { fr: 'Alerte', it: 'Avviso', nl: 'Waarschuwing', es: 'Alerta' }[region]!)).toBe('exception');
    if (region !== 'nl') expect(parse(fixture(region), number).events?.find(event => event.provider_code === '206')?.stage).toBe('failed_attempt');
    expect(stage('257', 'Returned')).toBe('returned'); expect(stage('__proto__', 'Unknown')).toBeUndefined();
    expect(stage('205', 'Not delivered')).toBeUndefined();
    const contradictory = fixture(region); item(contradictory).trackEventList[0].mainContent = 'Not delivered'; bind(contradictory);
    expect(() => parse(contradictory, number)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
});

it("leaves no place for a GOFO hub's code or the country alone, and keeps a French town written alike", () => {
  const placeOf = (region: 'fr' | 'it', written: string) => {
    const reply = fixture(region); item(reply).trackEventList[0].processLocation = written; bind(reply);
    return region === 'it' ? parseGofoItaly(reply, 'GFIT00000000000019').events?.[0]?.location
      : parseGofoFrance(reply, 'GFFR00000000000019').events?.[0]?.location;
  };
  for (const hub of ['FI-ARS', 'GOFO-NA', 'GOFO- GE']) expect(placeOf('it', hub)).toBeUndefined();
  for (const hub of ['75-LED', 'FR', 'MSL', 'MTP', 'TLS']) expect(placeOf('fr', hub)).toBeUndefined();
  for (const hub of ['GOFO-MD', 'ES']) expect(gofoPlace(hub, 'ES')).toBe('');
  expect(placeOf('fr', 'ST-LO')).toBe('St-Lo');
  for (const town of ['PAU', 'DAX', 'NICE']) expect(placeOf('fr', town)).toBe(town[0] + town.slice(1).toLowerCase());
  expect(gofoPlace('MSL', 'IT')).toBe('MSL');
  expect(gofoPlace('GOFO Netherlands Regional Destination Facility', 'NL')).toBe('');
});

it('writes a space after the comma between a delivery town and its department or province', () => {
  expect(gofoPlace("Bezons,Val-d'Oise", 'FR')).toBe("Bezons, Val-d'Oise");
  expect(gofoPlace('Milano,Milano,Lombardia', 'IT')).toBe('Milano, Milano, Lombardia');
  expect(gofoPlace('Madrid ,Madrid', 'ES')).toBe('Madrid, Madrid');
});

it('writes a French town given in capitals in the case its other scans use', () => {
  for (const [written, place] of [['MARSEILLE', 'Marseille'], ['SAINT-MICHEL-SUR-ORGE', 'Saint-Michel-sur-Orge'],
    ["L'ISLE-D'ABEAU", "L'Isle-d'Abeau"], ['LA SEYNE-SUR-MER,VAR', 'La Seyne-sur-Mer, Var'], ['La seyne-sur-mer', 'La seyne-sur-mer']]) {
    expect(gofoPlace(written!, 'FR')).toBe(place);
  }
  expect(gofoPlace('MILANO', 'IT')).toBe('MILANO');
});

it("answers a shopping agent's reference, with and without Hipobuy's ending, and names GOFO's waybill", () => {
  for (const number of ['Y2601150000000019', 'Y2601150000000019W1']) {
    const value = fixture('fr'); item(value).trackingNumber = number;
    expect(regionalGofoRequestNumber(normalizeGofoFranceNumber(number))).toBe(number);
    expect(parseGofoFrance(value, number)).toMatchObject({ current_stage: 'delivered', canonical_tracking_number: 'GFFR00000000000019' });
    // Another parcel's reply is refused, and the other countries' trackers are not asked.
    expect(() => parseGofoFrance(fixture('fr'), number)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => normalizeGofoItalyNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  }
  for (const number of ['Y2613150000000019', 'Y2601320000000019', 'Y260115000000001', 'Y2601150000000019W', 'Y2601150000000019X1']) {
    expect(() => normalizeGofoFranceNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  }
});

it('reconstructs the French shipper reference and binds it to the national waybill in the same reply', () => {
  const raw = 'PK-0000000000000000001-0', number = normalizeGofoFranceNumber(raw);
  expect(regionalGofoRequestNumber(number)).toBe(raw);
  expect(parseGofoFrance(fixture('fr'), number).canonical_tracking_number).toBe('GFFR00000000000019');
  expect(() => normalizeGofoItalyNumber(number)).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
  const wrong = fixture('fr'); item(wrong).trackingNumber = raw.slice(0, -1) + '1';
  expect(() => parseGofoFrance(wrong, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
  const missing = fixture('fr'); item(missing).trackingNumber = null;
  expect(() => parseGofoFrance(missing, number)).toThrow(expect.objectContaining({ kind: 'schema' }));
});

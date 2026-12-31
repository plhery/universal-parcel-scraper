import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sameInstantIdentityPolicy, statusMapAnswer } from '../../app.js';
import { IndeterminateError, NotFoundError, SchemaError, InvalidInputError } from '../../core/errors/index.js';
import { readNewestStage } from '../../core/result/unstaged.js';
import { scanTemplate } from '../../core/status/templates.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import {
  normalizeCorreosSpainTrackingNumber,
  correosSpainTrackingUrl,
  parseCorreosSpainExpeditionResponse,
  parseCorreosSpainTrackingResponse,
  CorreosSpainTracker,
  adapter,
} from './adapter.js';
import { correosOriginZone, correosUnitCountry } from './clock.js';
import { classifyCorreosSpainStatus, statusMap } from './status.js';

// All identifiers and timestamps below are synthetic. Event codes and Spanish
// wordings reuse the vendor's fixed texts confirmed against a real parcel by
// the prior-art client, so classification exercises production prose rather
// than paraphrases.
const TRACKING_NUMBER = 'PR123456789012345C';
// An expedition code and the parcel code it stands for: the same fifteen
// characters, then the parcel's seven further digits and its own check letter.
const EXPEDITION = 'PL00ZZ000000001Z';
const PARCEL = 'PL00ZZ0000000010100000Y';
const DELIVERED = JSON.parse(
  readFileSync(new URL('./fixtures/delivered.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;
const CAPABILITIES = (JSON.parse(
  readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'),
) as { capabilities: string[] }).capabilities;

function event(code: string, fecha: string, horEvento: string, resumen: string, ampliado = resumen) {
  return { codEvento: code, fecEvento: fecha, horEvento, desTextoResumen: resumen, desTextoAmpliado: ampliado };
}

function envelope(overrides: Record<string, unknown> = {}) {
  return { ...structuredClone(DELIVERED), ...overrides };
}

function response(value: unknown, status = 200) {
  return new Response(typeof value === 'string' ? value : JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => vi.restoreAllMocks());

describe('Correos Spain tracking normalization', () => {
  it('accepts Correos-issued codes case-insensitively and rejects the rest', () => {
    expect(normalizeCorreosSpainTrackingNumber('pr123456789012345c')).toBe(TRACKING_NUMBER);
    expect(normalizeCorreosSpainTrackingNumber('PQ0011223344ES')).toBe('PQ0011223344ES');
    for (const raw of ['ABC', '123', '']) {
      expect(() => normalizeCorreosSpainTrackingNumber(raw)).toThrow(InvalidInputError);
    }
    expect(correosSpainTrackingUrl(TRACKING_NUMBER)).toBe(
      'https://www.correos.es/es/es/herramientas/localizador/envios/detalle?tracking-number=PR123456789012345C',
    );
  });
});

describe('Correos Spain response parsing', () => {
  it('accepts numeric result codes and rejects structured or boolean codes', () => {
    expect(parseCorreosSpainTrackingResponse([envelope({ error: { codError: 0 } })], TRACKING_NUMBER).status).toBe('delivered');
    for (const codError of [[0], { value: 0 }, false, Infinity]) {
      expect(() => parseCorreosSpainTrackingResponse([envelope({ error: { codError } })], TRACKING_NUMBER)).toThrow(SchemaError);
    }
  });

  it('returns delivered history newest-first with Madrid timestamps', () => {
    const result = parseCorreosSpainTrackingResponse([envelope()], TRACKING_NUMBER);
    expect(result).toMatchObject({
      status: 'delivered',
      current_stage: 'delivered',
      last_status_text: 'Entregado',
      last_update: '2026-04-29T13:12:42+02:00',
      expected_delivery: null,
    });
    expect(result.events?.map((item) => [item.description, item.stage, item.time])).toEqual([
      ['Entregado', 'delivered', '2026-04-29T13:12:42+02:00'],
      ['En reparto', 'out_for_delivery', '2026-04-29T08:46:00+02:00'],
      ['Clasificado', 'in_transit', '2026-04-28T15:52:17+02:00'],
      ['Admitido', 'accepted', '2026-04-27T23:03:58+02:00'],
    ]);
  });

  it("places the newest scan in the town of the envelope's unit", () => {
    const places = (overrides: Record<string, unknown>) => parseCorreosSpainTrackingResponse([envelope(overrides)], TRACKING_NUMBER)
      .events?.map(({ location }) => location);
    const sorted = event('P040000V', '28/04/2026', '15:52:17', 'Clasificado');
    const latest = (name: string, codired = '2800001') => places({ codired, nom_codired: name, eventos: [sorted] })?.[0];
    expect(places({ codired: '1826094', nom_codired: 'UD ALBOLOTE-ATARFE', eventos: [event('A010000V', '27/04/2026', '23:03:58', 'Admitido'), sorted] }))
      .toEqual(['ALBOLOTE-ATARFE, ES', '']);
    for (const [name, town] of [['BLANES', 'BLANES'], ['CEUTA OP', 'CEUTA'], ['CTA MADRID', 'MADRID'], ['CAM 4 MADRID ADT', 'MADRID'],
      // The branch in Madrid's Ibiza street.
      ['MADRID SUC 21. IBIZA', 'MADRID'], ['MADRID USE 6', 'MADRID'], ['SABADELL UNIDAD DE REPARTO 2', 'SABADELL'], ['ARONA CIRCULAR 07', 'ARONA'],
      ['URP TORREJÓN DE ARDOZ', 'TORREJÓN DE ARDOZ'], ['CENTRO LOGISTICO INTEGRADO DE BARCELONA', 'BARCELONA'],
      ['CABECERA DE ZONA ADUANERA DE CEUTA', 'CEUTA']] as const) expect(latest(name), name).toBe(`${town}, ES`);
    for (const name of ['UNIDAD DE REPARTO 8', 'UAM DE CLI EXAMPLE', 'OFICINA CAMBIO AVION', 'CORREOS EXPRESS PORTUGAL', 'CEX DELEG. SINTRA', '']) {
      expect(latest(name), name).toBe('');
    }
    // The unit's town is no delivery's nor attempt's: its rounds go to other towns too. A parcel collected at the office was there.
    expect(places({ codired: '1700001', nom_codired: 'BLANES' })).toEqual(['', '', '', '']);
    expect(places({ codired: '1700001', nom_codired: 'BLANES', eventos: [sorted, event('H010930R', '29/04/2026', '10:12:00', 'Intento de entrega')] })).toEqual(['', '']);
    expect(places({ codired: '1700001', nom_codired: 'BLANES', eventos: [sorted, event('H01I330V', '29/04/2026', '16:00:00', 'A disposición del destinatario'),
      event('I01H210V', '30/04/2026', '11:05:00', 'Entregado')] })).toEqual(['BLANES, ES', '', '']);
    // So on the way back: at the sender's door or at the office. A locker or a pickup point can be in another town too.
    const blanes = (...codes: string[]) => places({ codired: '1700001', nom_codired: 'BLANES',
      eventos: [sorted, ...codes.map((code, day) => event(code, `0${day + 1}/05/2026`, '10:00:00', 'Escaneado'))] })?.[0];
    for (const codes of [['O140000V', 'H020000V', 'I01H210V'], ['I020000V'], ['O140000V', 'H010930R'], ['H260800V'], ['H260800V', 'I01H210V'],
      ['GPUDO01V'], ['GPUDO01V', 'I01H210V'], ['X380000V']]) expect(blanes(...codes), codes.join(' ')).toBe('');
    for (const codes of [['O140000V'], ['O140000V', 'H01I330V'], ['O140000V', 'H01I330V', 'I01H210V'], ['G01L020V', 'I010000V'],
      ['H070000V', 'I010000V'], ['O140000V', 'I01H230V']]) {
      expect(blanes(...codes), codes.join(' ')).toBe('BLANES, ES');
    }
    // Another post's office number, an office of exchange's code and a parcel not yet handed over name no unit in Spain.
    for (const codired of ['045000', '8799988', 'ESMADC', 'NO_OFI']) expect(latest('BLANES', codired), codired).toBe('');
    expect(places({ codired: '1700001', nom_codired: 'BLANES', eventos: [event('A090000V', '27/04/2026', '23:03:58', 'Prerregistrado')] })).toEqual(['']);
    // An item from abroad is not in Spain while its origin post scans it, whatever unit the envelope names.
    const inbound = (code: string) => parseCorreosSpainTrackingResponse([envelope({ codEnvio: 'RR123456785IN', codired: '2800001', nom_codired: 'BLANES',
      eventos: [event(code, '29/09/2026', '16:56:00', 'Escaneado')] })], 'RR123456785IN').events?.map(({ location }) => location);
    expect([inbound('B030000V'), inbound('D050000V')]).toEqual([[''], ['BLANES, ES']]);
    // A later reply without the place is no new wording of the stored row, which a consumer can keep.
    expect(sameInstantIdentityPolicy('correos-spain', { supportsScanMatching: true })?.placesNewestScanOnly).toBe(true);
    const scan = { stage: 'in_transit', description: 'Clasificado', providerCode: 'P040000V' };
    const { matches } = sameInstantIdentityPolicy('correos-spain', { supportsScanMatching: true })!;
    expect(matches!({ ...scan, location: '' }, { ...scan, location: 'BLANES, ES' })).toBe(false);
    expect(matches!({ ...scan, location: 'BLANES, ES' }, { ...scan, location: '' })).toBe(true);
    expect(matches!({ ...scan, location: '' }, { ...scan, description: 'Classified', location: '' })).toBe(true);
  });

  it('maps documented event codes and reports unmapped ones as unknown', () => {
    const cases: Array<[string, string, string]> = [
      ['A090000V', 'pending', 'registered'],
      ['A010000V', 'in_transit', 'accepted'],
      ['A050010V', 'in_transit', 'accepted'],
      ['P101110V', 'in_transit', 'in_transit'],
      ['H01I350V', 'out_for_delivery', 'ready_for_pickup'],
      ['H01I330V', 'out_for_delivery', 'ready_for_pickup'],
      ['G01L020V', 'out_for_delivery', 'ready_for_pickup'],
      ['GPUDO01V', 'out_for_delivery', 'ready_for_pickup'],
      ['H010930R', 'exception', 'failed_attempt'],
      ['H010940V', 'exception', 'failed_attempt'],
      ['O140000V', 'exception', 'exception'],
      ['L040000R', 'exception', 'exception'],
      ['X120000V', 'delivered', 'delivered'],
      ['C010000V', 'in_transit', 'in_transit'],
      ['H250000V', 'out_for_delivery', 'out_for_delivery'],
      ['ADV0000V', 'in_transit', 'accepted'],
      ['H01R390V', 'exception', 'failed_attempt'],
      ['H01R420V', 'exception', 'failed_attempt'],
      ['H01R424V', 'exception', 'failed_attempt'],
      ['L03D320R', 'exception', 'exception'],
      ['A170000V', 'in_transit', 'accepted'],
      ['ZPUDO00V', 'in_transit', 'accepted'],
      ['E000001V', 'in_transit', 'customs'],
      ['B170000V', 'in_transit', 'customs'],
      ['E510000V', 'in_transit', 'in_transit'],
      ['E500000V', 'in_transit', 'customs'],
      ['E040000V', 'in_transit', 'customs'],
      ['P260000V', 'in_transit', 'in_transit'],
      ['E050000V', 'in_transit', 'in_transit'],
      ['E020000V', 'in_transit', 'in_transit'],
      ['E819300V', 'in_transit', 'customs'],
      ['E508700V', 'in_transit', 'customs'],
      ['E134630V', 'in_transit', 'customs'],
      ['E314004V', 'in_transit', 'customs'],
      ['E771180R', 'in_transit', 'customs'],
      ['E01E500R', 'in_transit', 'customs'],
      ['E190000V', 'in_transit', 'in_transit'],
      ['I020000V', 'exception', 'returned'],
      ['I01H230V', 'exception', 'returned'],
      ['L03D240R', 'exception', 'exception'],
      ['E150000R', 'exception', 'exception'],
      ['I01E030V', 'delivered', 'delivered'],
      ['I011020V', 'delivered', 'delivered'],
    ];
    for (const [code, status, stage] of cases) {
      expect(classifyCorreosSpainStatus(code)).toEqual({ status, stage });
      const result = parseCorreosSpainTrackingResponse([envelope({
        eventos: [event(code, '29/04/2026', '13:12:42', 'Resumen')],
      })], TRACKING_NUMBER);
      expect(result).toMatchObject({ status, current_stage: stage });
    }
    expect(classifyCorreosSpainStatus('Z999999Z')).toBeUndefined();
    const unknown = parseCorreosSpainTrackingResponse([envelope({
      eventos: [event('Z999999Z', '29/04/2026', '13:12:42', 'Algo nuevo')],
    })], TRACKING_NUMBER);
    expect(unknown).toMatchObject({ status: 'unknown', last_status_text: 'Algo nuevo' });
    // No explicit mapping means no stage at all: the sync classifies the raw
    // wording and records where the final stage came from.
    expect(unknown.events?.[0]).toMatchObject({ description: 'Algo nuevo', provider_code: 'Z999999Z' });
    expect(unknown.events?.[0]?.stage).toBeUndefined();
    expect(statusMapAnswer({ carrier: 'correos-spain', providerCode: 'Z999999Z', description: 'Algo nuevo' })).toEqual({ kind: 'unknown' });
    // A row whose only text is its placeholder-like code is no scan: the map leaves it without a stage on purpose.
    expect(statusMapAnswer({ carrier: 'correos-spain', providerCode: 'A1234568', description: 'A1234568' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the scan before it/) });
    expect(statusMapAnswer({ carrier: 'correos-spain', providerCode: null, description: 'A1234568' })).toEqual({ kind: 'unknown' });
  });

  it('reads the relayed "In delivery" hold after a missed delivery as waiting for collection', () => {
    const result = parseCorreosSpainTrackingResponse([envelope({
      nom_codired: 'OFICINA EXAMPLE',
      eventos: [
        event('G200000V', '20/10/2026', '06:15:00', 'Registration in the delivery unit'),
        event('H01C120V', '20/10/2026', '13:12:00', 'In delivery'),
      ],
    })], TRACKING_NUMBER);
    expect(result.events?.map((item) => [item.provider_code, item.stage, item.stage_source])).toEqual([
      ['H01C120V', 'ready_for_pickup', undefined],
      ['G200000V', 'in_transit', undefined],
    ]);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'ready_for_pickup',
      last_status_text: 'In delivery', pickup_point: 'OFICINA EXAMPLE' });
    expect(statusMap.stage('H01C120V', 'In delivery')).toBe('ready_for_pickup');
    expect(statusMap.stage('H020000V', 'In delivery')).toBe('out_for_delivery');
    // The same event with the measure that sends the item out again.
    expect(statusMap.stage('H01B120V', 'In delivery')).toBe('failed_attempt');
  });

  it('reads a locker with no room as no attempt, the parcel sent on to an office and held there, and customs awaiting documents', () => {
    const result = parseCorreosSpainTrackingResponse([envelope({
      eventos: [
        event('G200000V', '14/10/2026', '10:00:00', 'Alta en la unidad de reparto'),
        event('O031250R', '14/10/2026', '10:01:00', 'Sin hueco en Citypaq'),
        event('O031250R', '15/10/2026', '09:00:00', 'Sin hueco en Citypaq'),
        event('H010920V', '15/10/2026', '09:02:00', 'Reencaminado'),
        event('H070000V', '15/10/2026', '13:30:00', 'A disposición del destinatario'),
      ],
    })], TRACKING_NUMBER);
    expect(result.events?.map((item) => [item.provider_code, item.stage])).toEqual([
      ['H070000V', 'ready_for_pickup'], ['H010920V', 'in_transit'], ['O031250R', 'in_transit'], ['O031250R', 'in_transit'], ['G200000V', 'in_transit'],
    ]);
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup' });
    for (const [code, description, stage] of [['O031250R', 'Sin hueco en Citypaq', 'in_transit'], ['H010920V', 'Reencaminado', 'in_transit'],
      ['H070000V', 'A disposición del destinatario', 'ready_for_pickup'],
      ['OE40000R', 'En tramitación aduanera - pendiente de documentación', 'customs']] as const) {
      expect(statusMapAnswer({ carrier: 'correos-spain', providerCode: code, description }), code).toEqual({ kind: 'mapped', stage });
    }
  });

  it('reads a hold for an incorrect address as a problem, the sender\'s instructions as no step, and its lifting for the return as the way back', () => {
    const hold = [
      event('H020000V', '30/11/2026', '14:03:38', 'En reparto'),
      event('M01E020R', '30/11/2026', '15:53:19', 'Envío a estacionar'),
      event('M01E320R', '01/12/2026', '07:26:01', 'Estacionado'),
      event('M01E330V', '06/12/2026', '02:20:57', 'Recibidas instrucciones'),
    ];
    const returned = parseCorreosSpainTrackingResponse([envelope({ eventos: [...hold,
      event('M02E360V', '07/12/2026', '07:23:00', 'Desestacionado'),
      event('L03D100R', '07/12/2026', '07:23:00', 'Dirección incorrecta')] })], TRACKING_NUMBER);
    expect(returned.events?.map((item) => [item.provider_code, item.stage])).toEqual([
      ['L03D100R', 'exception'], ['M02E360V', 'exception'], ['M01E330V', undefined], ['M01E320R', 'exception'],
      ['M01E020R', 'failed_attempt'], ['H020000V', 'out_for_delivery'],
    ]);
    expect(returned).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Dirección incorrecta' });
    expect(returned.events?.map((item) => item.provider_leg)).toEqual(['return', 'return', undefined, undefined, undefined, undefined]);
    // Instructions received move nothing: the parcel keeps the hold's stage.
    const instructed = readNewestStage(parseCorreosSpainTrackingResponse([envelope({ eventos: hold })], TRACKING_NUMBER));
    expect(instructed).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Recibidas instrucciones' });
    expect(statusMapAnswer({ carrier: 'correos-spain', providerCode: 'M01E330V', description: 'instructions reçues' }))
      .toEqual({ kind: 'intentional_gap', note: expect.stringMatching(/keeps the stage of the hold/) });
    for (const [code, description, stage] of [['M01E320R', 'immobilisé', 'exception'], ['M02E360V', 'immobilisation levée', 'exception'],
      ['L03D100R', 'adresse incorrecte', 'exception']] as const) {
      expect(statusMapAnswer({ carrier: 'correos-spain', providerCode: code, description }), code).toEqual({ kind: 'mapped', stage });
    }
  });

  it('reads the scans after a return starts as the way back, over once the sender has the parcel', () => {
    const eventos = [
      event('H020000V', '01/12/2026', '09:00:00', 'En reparto'),
      event('L03D240R', '01/12/2026', '13:00:00', 'Destinatario desconocido'),
      event('P040000V', '02/12/2026', '20:00:00', 'Clasificado'),
    ];
    const back = parseCorreosSpainTrackingResponse([envelope({ eventos })], TRACKING_NUMBER);
    expect(back).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Clasificado' });
    expect(back.events?.map((item) => [item.stage, item.provider_leg])).toEqual([['exception', 'return'], ['exception', 'return'], ['out_for_delivery', undefined]]);
    for (const [code, wording] of [['I020000V', 'Entregado al remitente'], ['I010000V', 'Entregado']] as const) {
      const over = parseCorreosSpainTrackingResponse([envelope({ eventos: [...eventos, event(code, '05/12/2026', '10:00:00', wording)] })], TRACKING_NUMBER);
      expect(over, code).toMatchObject({ status: 'exception', current_stage: 'returned' });
      expect(over, code).not.toHaveProperty('delivered_at');
    }
  });

  it('reads an admission after Correos sorted the parcel as its take-over on the way, not its acceptance', () => {
    const result = parseCorreosSpainTrackingResponse([envelope({
      eventos: [
        event('A090000V', '09/11/2026', '13:25:01', 'Prerregistrado'),
        event('P040000V', '12/11/2026', '20:32:13', 'Clasificado'),
        event('A010000V', '12/11/2026', '20:33:46', 'Admitido'),
      ],
    })], TRACKING_NUMBER);
    expect(result.events?.map((item) => [item.provider_code, item.stage])).toEqual([
      ['A010000V', 'in_transit'], ['P040000V', 'in_transit'], ['A090000V', 'registered'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    // Admitted first, it is the acceptance.
    const domestic = parseCorreosSpainTrackingResponse([envelope({
      eventos: [event('A010000V', '27/04/2026', '23:03:58', 'Admitido'), event('P040000V', '28/04/2026', '15:52:17', 'Clasificado')],
    })], TRACKING_NUMBER);
    expect(domestic.events?.map((item) => item.stage)).toEqual(['in_transit', 'accepted']);
  });

  it('reads an admission listed twice, an hour apart to the second, once and at the later time', () => {
    const codes = (eventos: unknown[]) => parseCorreosSpainTrackingResponse([envelope({ eventos })], TRACKING_NUMBER).events
      ?.map((item) => [item.provider_code, item.time]);
    expect(codes([
      event('A010000V', '27/04/2026', '16:20:33', 'Admitido.'),
      event('HI10002V', '27/04/2026', '17:18:05', 'Envío recogido'),
      event('A010000V', '27/04/2026', '17:20:33', 'Admitido.'),
    ])).toEqual([['A010000V', '2026-04-27T17:20:33+02:00'], ['HI10002V', '2026-04-27T17:18:05+02:00']]);
    // Another minute, or another scan, is a scan of its own.
    expect(codes([event('A010000V', '27/04/2026', '16:20:32', 'Admitido.'), event('A010000V', '27/04/2026', '17:20:33', 'Admitido.')])).toHaveLength(2);
    expect(codes([event('P040000V', '27/04/2026', '16:20:33', 'Clasificado'), event('P040000V', '27/04/2026', '17:20:33', 'Clasificado')])).toHaveLength(2);
  });

  it('tells why an attempt failed where the title does not', () => {
    const shown = (...scan: Parameters<typeof event>) => {
      const { events } = parseCorreosSpainTrackingResponse([envelope({ eventos: [event('H020000V', '27/04/2026', '08:46:00', 'En reparto'), event(...scan)] })], TRACKING_NUMBER);
      const { description, stage, provider_code: providerCode } = events![0]!;
      return [stage, description, scanTemplate('correos-spain', { description: description!, providerCode })?.id];
    };
    const at = ['27/04/2026', '13:16:00'] as const;
    expect(shown('H01R390V', ...at, 'Realizado intento de entrega', 'Destinatario ausente, se procederá a nuevo intento'))
      .toEqual(['failed_attempt', 'Destinatario ausente, se procederá a nuevo intento', 'recipient_absent']);
    const office = 'Absent recipient. The shipment will be available for collection the next working day after the date of the notice in the relevant Post Office';
    expect(shown('H01R424V', ...at, 'Delivery has been attempted', office)).toEqual(['failed_attempt', office, 'failed_to_pickup_point']);
    const collect = 'Absent recipient. The shipment will be available for collection in the relevant Post Office';
    expect(shown('H010940V', ...at, 'Delivery has been attempted', collect)).toEqual(['failed_attempt', collect, 'failed_to_pickup_point']);
    expect(shown('H010940V', ...at, 'Realizado intento de entrega', '')).toEqual(['failed_attempt', 'Realizado intento de entrega', 'delivery_failed']);
    // In English its title is the one of a parcel out for delivery.
    expect(shown('H06P010V', ...at, 'In delivery', 'Shipment waiting for the next attempt to deliver'))
      .toEqual(['failed_attempt', 'Shipment waiting for the next attempt to deliver', 'delivery_failed_retry']);
    expect(scanTemplate('correos-spain', { description: 'In delivery', providerCode: 'H06P010V' })?.id).toBe('delivery_failed_retry');
    expect(scanTemplate('correos-spain', { description: 'In delivery', providerCode: 'H020000V' })?.id).toBe('out_for_delivery');
    // A title that tells the reason stays, as does any other scan's, and an attempt without the sentence keeps its title.
    expect(shown('H01R420V', ...at, 'Intento de entrega. Ausente', 'Another sentence')).toEqual(['failed_attempt', 'Intento de entrega. Ausente', 'recipient_absent']);
    expect(shown('P040000V', ...at, 'Clasificado', 'Another sentence')).toEqual(['in_transit', 'Clasificado', 'processed_sorting_center']);
    expect(shown('H01R390V', ...at, 'Realizado intento de entrega', '')).toEqual(['failed_attempt', 'Realizado intento de entrega', 'delivery_failed']);
  });

  it('leaves out a row whose only text is its placeholder-like code', () => {
    const result = parseCorreosSpainTrackingResponse([envelope({
      eventos: [event('H01R390V', '27/04/2026', '13:16:00', 'Realizado intento de entrega'), event('A1234568', '28/04/2026', '07:44:00', 'A1234568')],
    })], TRACKING_NUMBER);
    expect(result.events).toHaveLength(1);
    expect(result).toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'Realizado intento de entrega' });
  });

  it('keeps the first scans of a long history', () => {
    const eventos = [event('A090000V', '01/04/2026', '08:00:00', 'Prerregistrado'),
      ...Array.from({ length: 24 }, (_, day) => event('P040000V', `${String(day + 2).padStart(2, '0')}/04/2026`, '08:00:00', 'Clasificado'))];
    expect(parseCorreosSpainTrackingResponse([envelope({ eventos })], TRACKING_NUMBER).events?.at(-1)).toMatchObject({ stage: 'registered' });
  });

  it('keeps scans of one instant in the localizador’s order', () => {
    const result = parseCorreosSpainTrackingResponse([envelope({
      eventos: [
        event('A010000V', '27/04/2026', '23:03:58', 'Admitido'),
        event('P040000V', '28/04/2026', '15:52:17', 'Clasificado'),
        event('H020000V', '28/04/2026', '15:52:17', 'En reparto'),
      ],
    })], TRACKING_NUMBER);
    expect(result.events?.map((item) => item.provider_code)).toEqual(['H020000V', 'P040000V', 'A010000V']);
  });

  it('rewords a scan stored in another language in place, matched by its instant and code', () => {
    // The localizador's replies in every language carry the same codes and clocks.
    expect(sameInstantIdentityPolicy('correos-spain', { supportsScanMatching: true }))
      .toMatchObject({ storedSources: ['correos-spain'], requireProviderCode: true });
  });

  it("reads an origin post's scans on an item from abroad on that post's clock", () => {
    const eventos = [
      event('B030000V', '29/09/2026', '16:56:00', 'En oficina de cambio'),
      event('B170000V', '29/09/2026', '17:01:00', 'En aduana de origen'),
      event('D050000V', '05/10/2026', '09:11:05', 'Llegada a oficina de cambio'),
      event('C010000V', '09/10/2026', '20:42:37', 'Salida de oficina de cambio'),
    ];
    const parse = (number: string, rows = eventos) => parseCorreosSpainTrackingResponse([envelope({ codEnvio: number, eventos: rows })], number);
    const times = (number: string) => parse(number).events?.map((item) => [item.provider_code, item.time ?? `local ${item.local_time}`]);
    // The suffix of the S10 code names the origin; Correos's own scans stay on Madrid's clock.
    expect(times('RR123456785IN')).toEqual([
      ['C010000V', '2026-10-09T20:42:37+02:00'],
      ['D050000V', '2026-10-05T09:11:05+02:00'],
      ['B170000V', '2026-09-29T17:01:00+05:30'],
      ['B030000V', '2026-09-29T16:56:00+05:30'],
    ]);
    // An origin of several clocks gives its main one, and Spain's own items keep Madrid's.
    expect(times('RR123456785US')?.slice(2)).toEqual([['B170000V', '2026-09-29T17:01:00-04:00'], ['B030000V', '2026-09-29T16:56:00-04:00']]);
    expect(times('RR123456785ES')?.slice(2)).toEqual([['B170000V', '2026-09-29T17:01:00+02:00'], ['B030000V', '2026-09-29T16:56:00+02:00']]);
    // The wait for the next dispatch, coded apart from the arrival at the same office, is the origin's too.
    const waiting = [event('B030000V', '29/09/2026', '21:47:00', 'En oficina de cambio'), event('C230000V', '29/09/2026', '21:48:00', 'En oficina de cambio')];
    expect(parse('RR123456785LV', waiting).events?.map((item) => item.time)).toEqual(['2026-09-29T21:48:00+03:00', '2026-09-29T21:47:00+03:00']);
    // A stored row on the Madrid reading is taken over by its code and wall clock.
    expect(sameInstantIdentityPolicy('correos-spain', { supportsScanMatching: true })).toMatchObject({ relabelledFrom: 'Europe/Madrid' });
  });

  it("reads a Canary Islands delivery unit's scans on Madrid's clock, as Correos stamps them", () => {
    const eventos = [
      event('A010000V', '20/10/2026', '10:00:00', 'Admitido'),
      event('G01L010V', '23/10/2026', '07:40:00', 'Alta en unidad de reparto'),
      event('H020000V', '23/10/2026', '09:05:00', 'En reparto'),
      event('I010000V', '26/10/2026', '11:30:00', 'Entregado'),
    ];
    const times = (codired: unknown) => parseCorreosSpainTrackingResponse([envelope({ codired, eventos })], TRACKING_NUMBER)
      .events?.map((item) => [item.provider_code, item.time]);
    // A unit on the islands (35, 38) stamps the same clock as one on the mainland: read on the islands' own, a
    // delivery lands up to an hour after the moment it was first read.
    for (const codired of ['3500010', 3800010, '2800001']) {
      expect(times(codired)).toEqual([
        ['I010000V', '2026-10-26T11:30:00+01:00'],
        ['H020000V', '2026-10-23T09:05:00+02:00'],
        ['G01L010V', '2026-10-23T07:40:00+02:00'],
        ['A010000V', '2026-10-20T10:00:00+02:00'],
      ]);
    }
  });

  it('names the country of a unit abroad by its exchange office code or its British postcode', () => {
    expect(['FRROIC', 'gbcvta', 'AA9 9AA', 'AA99 9AA', 'ESMADB', 'ZZABCD', '133110', '2780001', '', null].map(correosUnitCountry))
      .toEqual(['FR', 'GB', 'GB', 'GB', null, null, null, null, null, null]);
  });

  it("tells relayed copies of an origin post's scans by Correos's summaries", () => {
    const zone = (wording: string, number = 'RR123456785IN') => correosOriginZone(number, { wording });
    expect(zone('En oficina de cambio')).toBe('Asia/Kolkata');
    expect(zone('In the exchange office')).toBe('Asia/Kolkata');
    expect(zone('Admisión, En aduana de origen, El envío está en la aduana del país de origen')).toBe('Asia/Kolkata');
    expect(zone('En aduana de origen', 'RR123456785US')).toBe('America/New_York');
    // The origin customs' release shares its summary with Correos's own customs: its details tell it.
    expect(zone('EN CAMINO, Finalizada tramitación aduanera, El envío ha finalizado el proceso aduanero de exportación en origen')).toBe('Asia/Kolkata');
    expect(zone('Customs processing completed. The shipment has completed the customs export process at origin')).toBe('Asia/Kolkata');
    expect(zone('Finalizada tramitación aduanera')).toBeUndefined();
    // Correos's own scans at its office of exchange, a Spanish item and a non-S10 code stay on Madrid's clock.
    expect(zone('Salida de oficina de cambio')).toBeUndefined();
    expect(zone('Llegada a oficina de cambio')).toBeUndefined();
    expect(zone('En oficina de cambio', 'RR123456785ES')).toBeUndefined();
    expect(zone('En oficina de cambio', TRACKING_NUMBER)).toBeUndefined();
    expect(correosOriginZone('RR123456785IN', { code: 'C010000V' })).toBeUndefined();
  });

  it('refuses a code the localizador finds only as the sender reference of another shipment', () => {
    // A made-up four-digit reference, answered as the localizador answers one: with the shipment's own code.
    const found = (reference: Record<string, unknown>) => [envelope({ codEnvio: '1000000000000001', ...reference })];
    for (const field of ['numReferencia1', 'numReferencia2', 'numReferencia3']) {
      expect(() => parseCorreosSpainTrackingResponse(found({ [field]: '0042' }), '0042'))
        .toThrow(expect.objectContaining({ kind: 'invalid_input', reason: 'sender_reference' }));
    }
    // Another code, without the requested one among its references, stays a changed reply.
    expect(() => parseCorreosSpainTrackingResponse(found({ numReferencia1: '0043' }), '0042')).toThrow(SchemaError);
  });

  it('binds the envelope codEnvio and honors the codError result', () => {
    expect(() => parseCorreosSpainTrackingResponse([envelope({ codEnvio: 'PR123456789012346C' })], TRACKING_NUMBER))
      .toThrow(SchemaError);
    expect(() => parseCorreosSpainTrackingResponse([envelope({ codEnvio: undefined })], TRACKING_NUMBER))
      .toThrow(SchemaError);
    expect(() => parseCorreosSpainTrackingResponse([envelope({ error: { codError: '3', desError: 'Sin Trazabilidad en Minerva.' }, eventos: null })], TRACKING_NUMBER))
      .toThrow(NotFoundError);
    expect(() => parseCorreosSpainTrackingResponse([], TRACKING_NUMBER)).toThrow(SchemaError);
    expect(() => parseCorreosSpainTrackingResponse([envelope({ error: undefined })], TRACKING_NUMBER))
      .toThrow(SchemaError);
    expect(() => parseCorreosSpainTrackingResponse(null, TRACKING_NUMBER)).toThrow(SchemaError);
  });

  it("leaves a Correos Express shipment the group's localizador answers to Correos Express", () => {
    const shipment = '1000000000000017';
    const express = [
      event('X010000V', '13/10/2026', '13:12:02', 'Information'),
      event('X020000V', '13/10/2026', '19:46:32', 'En route to the destination location'),
    ];
    expect(() => parseCorreosSpainTrackingResponse([envelope({ codEnvio: shipment, eventos: express })], shipment))
      .toThrowError(expect.objectContaining({ kind: 'invalid_input', reason: 'other_carrier' }));
    // A Correos scan among them, or a code of Correos's own with letters, keeps the history.
    expect(parseCorreosSpainTrackingResponse([envelope({ codEnvio: shipment, eventos: [
      ...express, event('C010000V', '14/10/2026', '09:00:00', 'In transit'),
    ] })], shipment).events).toHaveLength(3);
    expect(parseCorreosSpainTrackingResponse([envelope({ eventos: express })], TRACKING_NUMBER).events).toHaveLength(2);
  });

  it('names the parcels of an expedition and leaves a large one inconclusive', () => {
    const shipment = (shipmentCode: string, expeditionCode = EXPEDITION) => ({ shipmentCode, expeditionCode, events: [] });
    expect(parseCorreosSpainExpeditionResponse({ type: 'expeditions', shipment: [shipment(PARCEL)] }, EXPEDITION)).toEqual([PARCEL]);
    expect(parseCorreosSpainExpeditionResponse({ shipment: [shipment('pl00zz 0000000010100000y'), shipment(PARCEL)] }, EXPEDITION)).toEqual([PARCEL]);
    expect(parseCorreosSpainExpeditionResponse({ shipment: [shipment(PARCEL), shipment('PL00ZZ0000000020100000F')] }, EXPEDITION))
      .toEqual([PARCEL, 'PL00ZZ0000000020100000F']);
    expect(() => parseCorreosSpainExpeditionResponse({ shipment: Array.from({ length: 7 }, (_, index) => shipment(`PL00ZZ00000000${index}0100000F`)) }, EXPEDITION))
      .toThrow(IndeterminateError);
    // Another expedition's parcel, an empty list and a missing code are no answer about this one.
    for (const payload of [{ shipment: [shipment(PARCEL, 'PL00ZZ000000002S')] }, { shipment: [] }, { shipment: [shipment('')] },
      { shipment: [null] }, { shipment: 'none' }, {}, null]) {
      expect(() => parseCorreosSpainExpeditionResponse(payload, EXPEDITION)).toThrow(SchemaError);
    }
  });

  it('binds a parcel found through its expedition to that expedition', () => {
    const parcel = (codExpedicion: unknown) => [envelope({ codEnvio: PARCEL, codExpedicion })];
    expect(parseCorreosSpainTrackingResponse(parcel(EXPEDITION), PARCEL, EXPEDITION).status).toBe('delivered');
    for (const other of ['PL00ZZ000000002S', null, undefined]) {
      expect(() => parseCorreosSpainTrackingResponse(parcel(other), PARCEL, EXPEDITION)).toThrow(SchemaError);
    }
    // A parcel asked for by its own code needs no expedition.
    expect(parseCorreosSpainTrackingResponse(parcel(null), PARCEL).status).toBe('delivered');
  });

  it('keeps codError-0 parcels without events as unknown with the envelope summary', () => {
    const result = parseCorreosSpainTrackingResponse([envelope({
      eventos: [], resumen_ultimo: 'En camino',
    })], TRACKING_NUMBER);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'En camino', events: [] });
  });

  it('skips unusable rows without losing the shipment', () => {
    const result = parseCorreosSpainTrackingResponse([envelope({
      eventos: [
        event('I01H210V', '29/04/2026', '13:12:42', 'Entregado'),
        event('I01H210V', '29/04/2026', '13:12:42', 'Entregado'),
        event('I01H210V', 'not-a-date', '13:12:42', 'Entregado'),
        event('I01H210V', '29/04/2026', '13:12:42', ''),
        'not a record',
      ],
    })], TRACKING_NUMBER);
    // Empty wording falls back to the code, so two rows survive the sparse input.
    expect(result.events?.map((item) => item.description)).toEqual(['Entregado', 'I01H210V']);
  });

  it('words a collection the English reply leaves without a summary', () => {
    const result = parseCorreosSpainTrackingResponse([envelope({
      eventos: [event('A090000V', '28/04/2026', '09:00:00', 'Pre-registered'), event('HI10002V', '28/04/2026', '13:00:00', '')],
    })], TRACKING_NUMBER);
    expect(result.events?.[0]).toMatchObject({ description: 'Shipment collected', provider_code: 'HI10002V', stage: 'accepted' });
  });

  it('retains the recipient\'s name, weight and parcel data, never raw keys', () => {
    const result = parseCorreosSpainTrackingResponse([envelope()], TRACKING_NUMBER);
    expect(result).toMatchObject({
      receiver_name: 'Example Customer',
      weight_kg: 1.5,
      dimensions_text: '30 x 20 x 10 cm',
      delivered_at: '2026-04-29T13:12:42+02:00',
    });
    const serialized = JSON.stringify(result);
    for (const secret of ['nombre_cliente', 'nom_codired', 'peso', 'largo', 'ancho', 'alto']) {
      expect(serialized).not.toContain(secret);
    }
    // A name of another type, or none, leaves it out.
    for (const name of [null, 42, { name: 'Example' }, ' ']) {
      expect(parseCorreosSpainTrackingResponse([envelope({ nombre_cliente: name })], TRACKING_NUMBER).receiver_name).toBeUndefined();
    }
  });

  it('reads sides given in metres as centimetres', () => {
    const metres = parseCorreosSpainTrackingResponse([envelope({ largo: '0.3', ancho: '0.2', alto: '0.045' })], TRACKING_NUMBER);
    expect(metres.dimensions_text).toBe('30 x 20 x 4.5 cm');
    const thin = parseCorreosSpainTrackingResponse([envelope({ largo: '2', ancho: '30', alto: '0.5' })], TRACKING_NUMBER);
    expect(thin.dimensions_text).toBe('2 x 30 x 0.5 cm');
  });

  it('reads the delivery address and who signed, never the phone', () => {
    const delivered = parseCorreosSpainTrackingResponse([envelope()], TRACKING_NUMBER);
    expect(delivered).toMatchObject({ receiver_address: 'Calle Ejemplo 1, 28001 Madrid', signed_by: 'Example Signature' });
    expect(JSON.stringify(delivered)).not.toMatch(/340000000000|telefono_cliente/);
    // An image, a link or a bare mark is no name.
    for (const firma of ['iVBORw0KGgo=', 'https://example.invalid/firma.png', '-', null, 1]) {
      expect(parseCorreosSpainTrackingResponse([envelope({ firma_receptor: firma })], TRACKING_NUMBER).signed_by).toBeUndefined();
    }
    // Nobody has signed for a parcel still on its way.
    const moving = parseCorreosSpainTrackingResponse([envelope({
      eventos: [event('H020000V', '29/04/2026', '08:46:00', 'En reparto')],
    })], TRACKING_NUMBER);
    expect(moving.signed_by).toBeUndefined();
    expect(moving.receiver_address).toBe('Calle Ejemplo 1, 28001 Madrid');
  });

  it('exposes the office name only while awaiting collection', () => {
    const pickup = parseCorreosSpainTrackingResponse([envelope({
      nom_codired: 'MADRID SUC 37. LA ELIPA',
      eventos: [event('H01I350V', '29/04/2026', '13:12:42', 'En oficina')],
    })], TRACKING_NUMBER);
    expect(pickup).toMatchObject({ pickup_point: 'MADRID SUC 37. LA ELIPA' });
    const held = parseCorreosSpainTrackingResponse([envelope({
      nom_codired: 'MADRID SUC 37. LA ELIPA',
      eventos: [event('G01L020V', '29/04/2026', '13:12:42', 'A disposición del destinatario')],
    })], TRACKING_NUMBER);
    expect(held).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'MADRID SUC 37. LA ELIPA' });
    const delivered = parseCorreosSpainTrackingResponse([envelope()], TRACKING_NUMBER);
    expect(delivered.pickup_point).toBeUndefined();
  });

  it('produces every capability carrier.json declares', () => {
    expect(CAPABILITIES).toEqual(['history', 'pickup_point', 'weight', 'dimensions', 'delivered_at', 'receiver_name', 'opening_hours']);
    const delivered = parseCorreosSpainTrackingResponse([envelope()], TRACKING_NUMBER);
    expect(delivered.events?.length).toBeGreaterThan(0);
    expect(delivered.receiver_name).toBe('Example Customer');
    expect(delivered.weight_kg).toBe(1.5);
    expect(delivered.dimensions_text).toBe('30 x 20 x 10 cm');
    expect(delivered.delivered_at).toBe('2026-04-29T13:12:42+02:00');
    // The office is only a pickup signal while the parcel awaits collection.
    const pickup = parseCorreosSpainTrackingResponse([envelope({
      eventos: [event('H01I350V', '29/04/2026', '13:12:42', 'En oficina')],
    })], TRACKING_NUMBER);
    expect(pickup.pickup_point).toBe('OFICINA EXAMPLE CENTRAL');
  });
});

describe('Correos Spain pickup office address', () => {
  const OFFICES = readFileSync(new URL('./fixtures/offices.json', import.meta.url), 'utf8');
  const LOCATOR = 'https://api1.correos.es/digital-services/searchloc/api/v1/offices?';
  const waiting = (overrides: Record<string, unknown> = {}) => [envelope({
    eventos: [event('G01L020V', '29/04/2026', '13:12:42', 'A disposición del destinatario')],
    ...overrides,
  })];
  const lookup = (data: unknown, offices?: () => Response | Promise<Response>, signal?: AbortSignal) => {
    const fetcher = vi.fn<typeof fetch>(async (url) => (String(url).startsWith(LOCATOR)
      ? (offices ?? (() => new Response(OFFICES)))()
      : response(data)));
    const tracker = new CorreosSpainTracker({ timeoutMs: 1_000, fetcher });
    return { fetcher, tracker, result: tracker.fetch(TRACKING_NUMBER, { signal }) };
  };
  const locatorCalls = (fetcher: ReturnType<typeof lookup>['fetcher']) => fetcher.mock.calls
    .filter(([url]) => String(url).startsWith(LOCATOR));

  it('follows the office name with its street and town while the parcel waits there', async () => {
    const held = lookup(waiting());
    const result = await held.result;
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup',
      pickup_point: 'OFICINA EXAMPLE CENTRAL\nPlaza Ejemplo, 2\n00001 Villaejemplo' });
    expect(JSON.stringify(result)).not.toMatch(/000000004|example\.invalid|40\.42|VECINA|Avenida/);
    const url = new URL(String(locatorCalls(held.fetcher)[0]![0]));
    expect(Object.fromEntries(url.searchParams)).toEqual({ text: 'OFICINA EXAMPLE CENTRAL', searchType: 'otros',
      specialSearch: 'true', sendDelivery: 'OFI', distance: '10000' });
    const delivered = lookup([envelope()]);
    expect((await delivered.result).pickup_point).toBeUndefined();
    expect(delivered.fetcher).toHaveBeenCalledOnce();
  });

  it('tells when the office is open, on the clock of its islands, and reads it again after a day', async () => {
    const offices = (timetables: unknown, postalCode = '00001') => () => {
      const reply = JSON.parse(OFFICES);
      Object.assign(reply.others.offices[1], { timetables, postalCode });
      return Response.json(reply);
    };
    const hours = async (...args: Parameters<typeof offices>) => (await lookup(waiting(), offices(...args)).result).pickup_hours;
    const day = [['08:30', '20:30']];
    const days = (text: string) => Object.fromEntries(['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].map((name) => [`des${name}`, text]));
    const closed = { desSaturday: 'SIN SERVICIO', desHoliday: 'SIN SERVICIO' };
    expect((await lookup(waiting()).result).pickup_hours).toEqual({ time_zone: 'Europe/Madrid', read_at: expect.any(String), week: [day, day, day, day, day, [['09:30', '13:00']], null] });
    expect(await hours({ ...days('DE 08:30 A 20:30'), desTuesday: 'DE 08:30 A 14:30 Y DE 16:30 A 20:00', desFriday: 'SIN SERVICIO', ...closed }, '35001'))
      .toMatchObject({ time_zone: 'Atlantic/Canary', week: [day, [['08:30', '14:30'], ['16:30', '20:00']], day, day, [], null, null] });
    expect(await hours({ desMondayToFriday: 'DE 08:30 A 20:30 SIN SERVICIO SIN SERVICIO', ...closed })).toMatchObject({ week: [day, day, day, day, day, null, null] });
    for (const timetables of [null, {}, { ...days('SIN SERVICIO'), ...closed }, days('CON CITA PREVIA'), days('DE 20:30 A 08:30')]) expect(await hours(timetables)).toBeUndefined();

    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const held = lookup(waiting());
      await held.result;
      vi.setSystemTime(Date.now() + 25 * 3_600_000);
      held.fetcher.mockImplementation(async (url) => (String(url).startsWith(LOCATOR) ? new Response('', { status: 503 }) : response(waiting())));
      const later = await held.tracker.fetch(TRACKING_NUMBER);
      expect(later.pickup_point).toBe('OFICINA EXAMPLE CENTRAL\nPlaza Ejemplo, 2\n00001 Villaejemplo');
      expect(later).not.toHaveProperty('pickup_hours');
    } finally {
      vi.useRealTimers();
    }
  });

  it('remembers the address of an office, and asks again after a failure', async () => {
    const failing = lookup(waiting(), () => new Response('', { status: 503 }));
    expect((await failing.result).pickup_point).toBe('OFICINA EXAMPLE CENTRAL');
    failing.fetcher.mockImplementation(async (url) => (String(url).startsWith(LOCATOR)
      ? new Response(OFFICES) : response(waiting())));
    for (let lookups = 0; lookups < 2; lookups += 1) {
      expect((await failing.tracker.fetch(TRACKING_NUMBER)).pickup_point)
        .toBe('OFICINA EXAMPLE CENTRAL\nPlaza Ejemplo, 2\n00001 Villaejemplo');
    }
    expect(locatorCalls(failing.fetcher)).toHaveLength(2);
  });

  it.each([
    ['another office alone', () => new Response(OFFICES.replace('"officeId": "2800001"', '"officeId": "2800003"'))],
    ['an office without a street', () => new Response(OFFICES.replace('"address": "Plaza Ejemplo, 2"', '"address": null'))],
    ['an office without a town', () => new Response(OFFICES.replace('"cityName": "Villaejemplo",\n        "officeId": "2800001"',
      '"cityName": "",\n        "officeId": "2800001"'))],
    // The locator answers a search that finds nothing with HTTP 200 and this body.
    ['no office found', () => response({ code: '404', message: 'Not Found', moreInformation: { description: 'Not results found.' } })],
    ['a malformed reply', () => new Response('<html>PRIVATE</html>')],
    ['an HTTP error', () => new Response('', { status: 401 })],
    ['an outage', () => { throw new TypeError('fetch failed'); }],
  ])('keeps the office name alone after %s', async (_, offices) => {
    await expect(lookup(waiting(), offices).result).resolves.toMatchObject({ pickup_point: 'OFICINA EXAMPLE CENTRAL' });
  });

  it('asks nothing without a unit code to bind the reply to', async () => {
    for (const codired of [undefined, '', '28 00001', 'ABC']) {
      const unbound = lookup(waiting({ codired }));
      expect((await unbound.result).pickup_point).toBe('OFICINA EXAMPLE CENTRAL');
      expect(unbound.fetcher).toHaveBeenCalledOnce();
    }
    // A numeric code binds as its digits.
    expect((await lookup(waiting({ codired: 2800001 })).result).pickup_point).toContain('Plaza Ejemplo, 2');
  });

  it('ends a lookup cancelled during the office request', async () => {
    const controller = new AbortController();
    const held = lookup(waiting(), () => {
      controller.abort();
      throw new DOMException('aborted', 'AbortError');
    }, controller.signal);
    await expect(held.result).rejects.toThrow();
  });
});

describe('Correos Spain items sent abroad', () => {
  const NUMBER = 'RR123456785ES';
  const SEARCH = 'https://api1.correos.es/digital-services/searchengines/api/v1/envios?';
  const departed = [
    event('A010000V', '26/11/2026', '16:47:20', 'Accepted'),
    event('C010000V', '30/11/2026', '19:18:29', 'Leaving the Exchange Office'),
  ];
  const arrived = event('F010000V', '05/12/2026', '04:34:00', 'Leaving the destination Exchange Office');
  const round = event('H250000V', '05/12/2026', '07:36:00', 'In delivery');
  const abroad = (eventos: unknown[], overrides: Record<string, unknown> = {}) => [envelope({ codEnvio: NUMBER, eventos, codired: '133110', ...overrides })];
  const searched = (units: ReadonlyArray<readonly [Record<string, unknown>, string]>) => ({ shipment: [{ shipmentCode: NUMBER,
    events: units.map(([row, codired]) => ({ eventDate: row.fecEvento, eventTime: row.horEvento, codired })) }] });
  const lookup = async (data: unknown, search: () => Response, lookups = 1) => {
    const fetcher = vi.fn<typeof fetch>(async (url) => (String(url).startsWith(SEARCH) ? search() : response(data)));
    const tracker = new CorreosSpainTracker({ timeoutMs: 1_000, fetcher });
    let result = await tracker.fetch(NUMBER);
    for (let count = 1; count < lookups; count += 1) result = await tracker.fetch(NUMBER);
    return { result, searches: fetcher.mock.calls.filter(([url]) => String(url).startsWith(SEARCH)).length };
  };
  const times = (result: { events?: Array<{ time?: string }> }) => result.events?.map((item) => item.time);

  it("finds the destination by its scans' units, and reads them on its clock", async () => {
    const units = searched([[departed[1]!, 'ESMADB'], [arrived, 'GBCVTA'], [round, '']]);
    const { result, searches } = await lookup(abroad([...departed, arrived, round]), () => response(units), 2);
    expect(result).toMatchObject({ destination_country: 'GB', current_stage: 'out_for_delivery' });
    expect(times(result)).toEqual(['2026-12-05T07:36:00+00:00', '2026-12-05T04:34:00+00:00',
      '2026-11-30T19:18:29+01:00', '2026-11-26T16:47:20+01:00']);
    // The destination is remembered.
    expect(searches).toBe(1);
  });

  it('reads the newest scan\'s unit first, and asks nothing before the item is abroad or on an item from abroad', async () => {
    const named = await lookup(abroad([...departed, round], { codired: 'AA99 9AA' }), () => response({}));
    expect(named).toMatchObject({ searches: 0, result: { destination_country: 'GB' } });
    const waiting = await lookup(abroad(departed, { codired: 'ESMADB' }), () => response({}));
    expect(waiting.searches).toBe(0);
    expect(waiting.result).not.toHaveProperty('destination_country');
    const imported = parseCorreosSpainTrackingResponse(abroad([...departed, arrived], { codEnvio: 'RR123456785IN' }), 'RR123456785IN');
    expect(imported).not.toHaveProperty('destination_country');
  });

  it.each([
    ['names no unit abroad', () => response(searched([[arrived, '133110'], [departed[1]!, 'FRROIC']]))],
    ['lists another shipment', () => response({ shipment: [{ shipmentCode: 'RR123456794ES', events: [] }] })],
    ['fails', () => new Response('', { status: 500 })],
  ])("keeps Madrid's clock when the search %s", async (_, search) => {
    const { result } = await lookup(abroad([...departed, arrived]), search);
    expect(result).not.toHaveProperty('destination_country');
    expect(times(result)?.[0]).toBe('2026-12-05T04:34:00+01:00');
  });

  it('keeps the scans of a destination with several clocks, and of a return, on Madrid\'s', async () => {
    const toUnitedStates = await lookup(abroad([...departed, arrived]), () => response(searched([[arrived, 'USJFKA']])));
    expect(toUnitedStates.result).toMatchObject({ destination_country: 'US', last_update: '2026-12-05T04:34:00+01:00' });
    const back = [event('E150000R', '06/12/2026', '10:00:00', 'Import cancelled'), event('F010000V', '15/12/2026', '10:00:00', 'Leaving')];
    const returned = await lookup(abroad([...departed, arrived, ...back]), () => response(searched([[arrived, 'GBCVTA']])));
    expect(times(returned.result)?.slice(0, 3)).toEqual(['2026-12-15T10:00:00+01:00', '2026-12-06T10:00:00+01:00', '2026-12-05T04:34:00+00:00']);
  });

  it("names no pickup point after another post's office number, which is a Spanish unit's in Correos's table", async () => {
    const held = [...departed, arrived, event('H01C120V', '05/12/2026', '13:12:00', 'In delivery')];
    const foreign = await lookup(abroad(held, { nom_codired: 'OFICINA EXAMPLE' }), () => response(searched([[arrived, 'FRROIC']])));
    expect(foreign.result).toMatchObject({ current_stage: 'ready_for_pickup', destination_country: 'FR' });
    expect(foreign.result.pickup_point).toBeUndefined();
  });
});

describe('CorreosSpainTracker fetch', () => {
  it('calls the localizador endpoint with web-channel params', async () => {
    const seen: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      seen.push(String(input));
      return response([envelope()]);
    });
    const result = await new CorreosSpainTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER);
    expect(result.status).toBe('delivered');
    expect(seen).toEqual([
      'https://localizador.correos.es/canonico/eventos_envio_servicio/PR123456789012345C?codAplicacion=60&codCanal=3&codIdioma=EN&indUltEvento=N',
    ]);
  });

  it("asks for the reader's language when the localizador words scans in it, and English otherwise", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => response([envelope()]));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, env: {}, recorder: NOOP_RECORDER });
    for (const [language, asked] of [['es', 'ES'], ['es-ES', 'ES'], ['pt-BR', 'PT'], ['fr', 'FR'], ['ca', 'EN'], ['de', 'EN'], [null, 'EN']] as const) {
      await instance.track({ number: TRACKING_NUMBER, language });
      expect(new URL(String(fetcher.mock.calls.at(-1)?.[0])).searchParams.get('codIdioma')).toBe(asked);
    }
  });

  it('resolves an expedition code through the public search, then tracks its parcel', async () => {
    const seen: string[] = [];
    const search = 'https://api1.correos.es/digital-services/searchengines/api/v1/envios?text=PL00ZZ000000001Z&language=ES';
    const localizador = (code: string) => `https://localizador.correos.es/canonico/eventos_envio_servicio/${code}?codAplicacion=60&codCanal=3&codIdioma=EN&indUltEvento=N`;
    let found: Response = response({ type: 'expeditions', shipment: [{ shipmentCode: PARCEL, expeditionCode: EXPEDITION }] });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      seen.push(String(input));
      return String(input) === search ? found.clone() : response([envelope({ codEnvio: PARCEL, codExpedicion: EXPEDITION })]);
    });
    const tracker = new CorreosSpainTracker({ timeoutMs: 1_000 });
    expect((await tracker.fetch('pl00zz000000001z')).status).toBe('delivered');
    expect(seen).toEqual([search, localizador(PARCEL)]);
    // The search answers 204 for a code it does not know; the localizador is not asked.
    seen.length = 0;
    found = new Response(null, { status: 204 });
    await expect(tracker.fetch(EXPEDITION)).rejects.toThrow(NotFoundError);
    expect(seen).toEqual([search]);
    found = response({}, 503);
    await expect(tracker.fetch(EXPEDITION)).rejects.toMatchObject({ name: 'UpstreamHttpError', status: 503 });
    // A code the search returns as its own parcel is tracked without an expedition binding.
    seen.length = 0;
    found = response({ type: 'envio', shipment: [{ shipmentCode: EXPEDITION, expeditionCode: EXPEDITION }] });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      seen.push(String(input));
      return String(input) === search ? found.clone() : response([envelope({ codEnvio: EXPEDITION, codExpedicion: null })]);
    });
    expect((await tracker.fetch(EXPEDITION)).status).toBe('delivered');
    expect(seen).toEqual([search, localizador(EXPEDITION)]);
  });

  it('follows the parcel of an expedition still on its way until every one is delivered', async () => {
    const SECOND = 'PL00ZZ0000000020100000F';
    const moving = [event('C010000V', '14/10/2026', '09:00:00', 'In transit')];
    const lookup = (second: Record<string, unknown>) => new CorreosSpainTracker({ timeoutMs: 1_000, fetcher: async (input) => {
      const url = String(input);
      if (url.includes('searchengines')) {
        return response({ type: 'expeditions', shipment: [PARCEL, SECOND].map((shipmentCode) => ({ shipmentCode, expeditionCode: EXPEDITION })) });
      }
      return response([envelope({ codExpedicion: EXPEDITION, ...(url.includes(SECOND) ? { codEnvio: SECOND, ...second } : { codEnvio: PARCEL }) })]);
    } }).fetch(EXPEDITION);
    expect((await lookup({ eventos: moving })).status).toBe('in_transit');
    expect((await lookup({})).status).toBe('delivered');
    // A parcel without scans leaves the expedition open, not unknown.
    await expect(lookup({ eventos: null, error: { codError: '3', desError: 'Sin Trazabilidad en Minerva' } })).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('surfaces transport and schema failures distinctly', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response({}, 503));
    await expect(new CorreosSpainTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER))
      .rejects.toMatchObject({ name: 'UpstreamHttpError', status: 503 });
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response('not json', 200));
    await expect(new CorreosSpainTracker({ timeoutMs: 1_000 }).fetch(TRACKING_NUMBER))
      .rejects.toThrow(TypeError);
    expect(() => new CorreosSpainTracker({ timeoutMs: 0 })).toThrow(TypeError);
    await expect(new CorreosSpainTracker({ timeoutMs: 1_000 }).fetch('ABC'))
      .rejects.toThrow(InvalidInputError);
  });
});

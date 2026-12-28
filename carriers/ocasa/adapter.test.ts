import { describe, expect, it, vi } from 'vitest';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { detectCarrierMatch, parseTrackingInput } from '../../core/detection/index.js';
import { normalizeStatusWording, statusGapNote } from '../../core/status/statusMap.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { TrawlClient } from '../../core/transport/trawl.js';
import { adapter, OCASA_API, ocasaPageUrl } from './adapter.js';
import { OCASA_MAX_BYTES, ocasaWording, parseOcasa } from './parser.js';
import { ocasaMappedStage, ocasaStage, statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import delivered from './fixtures/delivered.json' with { type: 'json' };
import english from './fixtures/delivered-english.json' with { type: 'json' };
import notFound from './fixtures/not-found.json' with { type: 'json' };
import returned from './fixtures/returned.json' with { type: 'json' };

const DELIVERED = delivered.cabecera.nroSeguimiento;
const RETURNED = returned.cabecera.nroSeguimiento;
const UNKNOWN = notFound.cabecera.nroSeguimiento;
const EC = 'EC3QX10000001';
type Result = ReturnType<typeof parseOcasa>;
const rows = (result: Result) => result.events!.map((event) => [event.local_time, event.provider_code, event.stage]);
const withNewest = (change: Record<string, unknown>) => ({ ...delivered, detalle: [{ ...delivered.detalle[0], ...change }, ...delivered.detalle.slice(1)] });

const capture = (data: unknown = delivered, extra: Record<string, unknown> = {}) => ({ url: OCASA_API, status: 200, headers: {}, body: JSON.stringify(data), ...extra });
function harness(captured: unknown[] = [capture()], statusCode = 200) {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({ url: ocasaPageUrl(DELIVERED), html: '<title>OCASA</title>',
    statusCode, tier: 3, capturedResponses: captured }));
  const recorder = { ...NOOP_RECORDER, step: vi.fn() };
  return { fetcher, recorder, carrier: adapter({ fetcher, recorder, env: {}, browserExecutablePath: null, trawl: new TrawlClient('https://trawl.invalid') }) };
}

describe('OCASA tracking adapter', () => {
  it('reads a delivery newest first on its wall clocks, with the codes, the parties and who took it', () => {
    const result = parseOcasa(delivered, DELIVERED);
    expect(result).toMatchObject({
      status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'Entregamos el envio a perez juana. Gracias por utilizar el servicio de OCASA para tus entregas.',
      last_update: null, last_update_local: '2017-11-23T07:10:37', expected_delivery: null, sender_name: 'TIENDA DE PRUEBA',
      receiver_name: 'JUANA PEREZ', receiver_address: 'CALLE INVENTADA 1234 - 9999 - VILLA INVENTADA - ARGENTINA', signed_by: 'PEREZ JUANA',
    });
    expect(rows(result)).toEqual([
      ['2017-11-23T07:10:37', 'POD/Z4', 'delivered'],
      ['2017-11-22T06:28:07', 'POD/05', 'failed_attempt'],
      ['2017-11-21T10:44:41', 'ODP', 'out_for_delivery'],
      ['2017-11-21T07:39:39', 'POD/05', 'failed_attempt'],
      ['2017-11-18T09:11:57', 'ODP', 'out_for_delivery'],
      ['2017-11-14T02:23:10', 'HF1', 'in_transit'],
      ['2017-11-14T02:23:07', 'PUP', 'accepted'],
      ['2017-11-14T02:23:07', 'PUS', 'registered'],
    ]);
    expect(result.events!.every((event) => event.stage_source === 'carrier_map' && !event.time && event.location === undefined)).toBe(true);
    // The centre's code is no place.
    expect(JSON.stringify(result)).not.toContain('Z999');
  });

  it('reads the same history in English, the other language the page asks in', () => {
    const result = parseOcasa(english, DELIVERED);
    expect(rows(result)).toEqual(rows(parseOcasa(delivered, DELIVERED)));
    expect(result.events![6]!.description).toBe('Shipment has been picked up. The shipment is in transit to OCASA distribution center.');
    // The delivery sentence names who took the parcel when the header does not.
    expect(parseOcasa({ ...english, cabecera: { ...english.cabecera, receptor: '' } }, DELIVERED)).toMatchObject({ signed_by: 'perez juana' });
    expect(parseOcasa({ ...delivered, cabecera: { ...delivered.cabecera, receptor: 'JUANA PEREZ DNI 12.345.678' } }, DELIVERED)).toMatchObject({ signed_by: 'JUANA PEREZ' });
  });

  it('reads a closed delivery and the trip back, keeping each event once', () => {
    const result = parseOcasa(returned, RETURNED);
    expect(result).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'El envío está en proceso de devolución al remitente.',
      last_update_local: '2026-09-15T06:51:12', receiver_name: 'ANA TORRES' });
    expect(result).not.toHaveProperty('signed_by');
    expect(rows(result)).toEqual([
      ['2026-09-15T06:51:12', undefined, 'exception'],
      ['2026-09-14T06:19:40', 'END/02', 'exception'],
      ['2026-09-06T22:46:05', 'HF1', 'in_transit'],
      ['2026-09-01T18:57:31', 'POD', 'failed_attempt'],
      ['2026-09-01T06:24:18', 'ODP', 'out_for_delivery'],
      ['2026-08-31T21:24:02', 'POD/05', 'failed_attempt'],
      ['2026-08-31T07:34:50', 'ODP', 'out_for_delivery'],
      ['2026-08-29T15:56:09', 'PUS', 'registered'],
    ]);
    expect(result.events!.map((event) => event.provider_leg)).toEqual(['return', ...Array(7).fill(undefined)]);
    // What follows the turn is the trip back: its delivery is the parcel returned.
    const home = { ...returned, detalle: [{ ...delivered.detalle[0]!, fecha_hora: '18/09/2026 10:00:00' },
      { ...delivered.detalle[2]!, fecha_hora: '18/09/2026 08:00:00' }, ...returned.detalle] };
    const back = parseOcasa(home, RETURNED);
    expect(back).toMatchObject({ current_stage: 'returned' });
    expect(back.events!.slice(0, 2).map((event) => [event.stage, event.provider_leg])).toEqual([['returned', 'return'], ['exception', 'return']]);
    expect(back).not.toHaveProperty('signed_by');
  });

  it('stages an event by its sentence, its code, its heading, then the shared rules, and leaves the rest without a stage', () => {
    const newest = (change: Record<string, unknown>) => parseOcasa(withNewest(change), DELIVERED).events![0];
    expect(newest({ descripcion: 'Otra novedad.' })).toMatchObject({ description: 'Otra novedad.', stage: 'delivered', stage_source: 'carrier_map' });
    expect(newest({ descripcion: 'Otra novedad.', descripcion_Corta: 'Visita sin éxito', motivo: '77' })).toMatchObject({ stage: 'failed_attempt', provider_code: 'POD/77' });
    expect(newest({ descripcion: 'El envío fue entregado al destinatario.', descripcion_Corta: 'Novedad', estado: '', motivo: '' }))
      .toMatchObject({ stage: 'delivered', stage_source: expect.stringMatching(/^wording:/) });
    const unknown = parseOcasa(withNewest({ descripcion: 'Bulto pesado', descripcion_Corta: 'Novedad', motivo: '77' }), DELIVERED);
    expect(unknown).toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'Bulto pesado' });
    expect(unknown.events![0]).toEqual({ local_time: '2017-11-23T07:10:37', description: 'Bulto pesado', provider_code: 'POD/77' });
    expect(newest({ descripcion: '' })).toMatchObject({ description: 'Entregado', stage: 'delivered' });
  });

  it('reads the hours of the round under way as its slot, and the country the address ends in', () => {
    const round = (sentence?: string) => ({ ...returned,
      detalle: returned.detalle.slice(4).map((row, index) => index || sentence === undefined ? row : { ...row, descripcion: sentence }) });
    expect(parseOcasa(round(), RETURNED)).toMatchObject({ current_stage: 'out_for_delivery', expected_delivery: '2026-09-01 09:00–18:00',
      destination_country: 'AR' });
    expect(parseOcasa(round('Hoy estamos pasando a entregar el envío por el domicilio de destino.'), RETURNED).expected_delivery).toBeNull();
    expect(parseOcasa(returned, RETURNED).expected_delivery).toBeNull();
    const unnamed = { ...delivered, cabecera: { ...delivered.cabecera, domicilio_Destino: 'CALLE INVENTADA 1234 - 9999 - VILLA INVENTADA' } };
    expect(parseOcasa(unnamed, DELIVERED)).not.toHaveProperty('destination_country');
  });

  it('reads the milestones the page shows when it has no detail, by the names it gives their states', () => {
    const result = parseOcasa({ ...delivered, detalle: [] }, DELIVERED);
    expect(result.events!.map((event) => [event.local_time, event.description, event.provider_code, event.stage])).toEqual([
      ['2017-11-23T07:10:37', 'Visita realizada', 'POD/Z4', 'delivered'],
      ['2017-11-21T10:44:41', 'En distribución — salió a entregar', 'ODP', 'out_for_delivery'],
      ['2017-11-17T07:20:54', 'Pendiente de distribución', 'HFD', 'in_transit'],
      ['2017-11-14T02:23:07', 'Pedido registrado', 'PUS', 'registered'],
    ]);
  });

  it('keeps who took a parcel, drops phone and ID numbers and the bracketed centre from a sentence, and keeps a branch', () => {
    expect(ocasaWording('Entregamos el envío a J. Perez. Gracias por utilizar el servicio de OCASA para tus entregas.'))
      .toBe('Entregamos el envío a J. Perez. Gracias por utilizar el servicio de OCASA para tus entregas.');
    expect(ocasaWording('Envío entregado. Recibió: Juana Perez, DNI 12.345.678')).toBe('Envío entregado. Recibió: Juana Perez');
    expect(ocasaWording('Envío entregado, firmado por Juana Perez')).toBe('Envío entregado, firmado por Juana Perez');
    expect(ocasaWording('Llamar al 011 4000-0000 para coordinar')).toBe('Llamar al para coordinar');
    expect(ocasaWording('El envío ha llegado al centro de distribución OCASA responsable de la entrega final (Villa Inventada - Argentina).'))
      .toBe('El envío ha llegado al centro de distribución OCASA responsable de la entrega final.');
    const branch = 'El envío está en camino para ser recibido por la sucursal final de destino y llevarlo al domicilio de destino. (Sucursal Centro, Calle 1 de 9 a 18 hs)';
    expect(ocasaWording(branch)).toBe(branch);
    expect(ocasaStage(ocasaWording(branch), 'En camino')).toEqual({ stage: 'in_transit', source: 'carrier_map' });
  });

  it('keeps a missing shipment, one without events, another number and an unreadable reply apart', () => {
    expect(() => parseOcasa(notFound, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const named = { ...notFound, cabecera: { ...notFound.cabecera, destinatario: 'JUANA PEREZ' } };
    expect(() => parseOcasa(named, UNKNOWN)).toThrow(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate' }));
    expect(() => parseOcasa(notFound, 'ECO0000000001')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseOcasa({ ...notFound, cabecera: { nroSeguimiento: '' } }, UNKNOWN)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // A package's number takes only a shipment's eleven digits, and only a package's number does.
    for (const [named, asked] of [[RETURNED, DELIVERED], [EC.replace('QX', 'QY'), EC], ['000000004000000001', EC], [DELIVERED, 'ECO0000000001']]) {
      expect(() => parseOcasa({ ...delivered, cabecera: { ...delivered.cabecera, nroSeguimiento: named } }, asked!), asked).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    for (const reply of [null, [], {}, { cabecera: null }, { cabecera: delivered.cabecera }, { ...delivered, detalle: 'x' }, { ...delivered, detalle: [null] },
      { ...delivered, detalle: Array(301).fill(delivered.detalle[0]) }, withNewest({ fecha_hora: '31/02/2017 10:00:00' }),
      withNewest({ fecha_hora: '2017-11-23 07:10' }), withNewest({ descripcion: '', descripcion_Corta: '' })]) {
      expect(() => parseOcasa(reply, DELIVERED), JSON.stringify(reply)?.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads a package under the Mercado Libre shipment its reply names, and a package OCASA does not hold as missing', async () => {
    const result = parseOcasa(delivered, EC);
    expect(result).toEqual({ ...parseOcasa(delivered, DELIVERED), canonical_tracking_number: DELIVERED });
    expect(parseOcasa(delivered, DELIVERED)).not.toHaveProperty('canonical_tracking_number');
    await expect(harness().carrier.track({ number: EC })).resolves.toMatchObject({ current_stage: 'delivered', canonical_tracking_number: DELIVERED });
    const missing = { ...notFound, cabecera: { ...notFound.cabecera, nroSeguimiento: EC } };
    expect(() => parseOcasa(missing, EC)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const unscanned = { ...notFound, cabecera: { ...notFound.cabecera, nroSeguimiento: DELIVERED } };
    expect(() => parseOcasa(unscanned, EC)).toThrow(expect.objectContaining({ name: 'NoHistoryError', kind: 'indeterminate' }));
  });

  it('has the browser service open the page for the whole number and reads the lookup it captured', async () => {
    const h = harness();
    await expect(h.carrier.track({ number: ' 4000 0000-017 ' })).resolves.toMatchObject({ current_stage: 'delivered' });
    expect(h.fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(h.fetcher.mock.calls[0]![1]!.body))).toMatchObject({ url: `https://tracking.ocasa.com/seguimiento?numero=${DELIVERED}`,
      skipHttp: true, maxTier: 3, captureResponses: ['https://tracking.ocasa.com/api/tracking/search'] });
    expect(h.recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'ocasa', step: 'trawl', outcome: 'ok' }));
    expect(h.carrier).toMatchObject({ id: 'ocasa', steps: ['trawl'] });
    expect(h.carrier.recognize).toBeUndefined();
    // The last reply stands: the page can ask again with a new token.
    await expect(harness([capture(null, { status: 400, body: null }), capture()]).carrier.track({ number: DELIVERED })).resolves.toMatchObject({ current_stage: 'delivered' });
    await expect(harness([capture(notFound)]).carrier.track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it.each([
    ['a token the API refuses', [capture(null, { status: 400, body: null })], 'challenge'],
    ['a block', [capture(null, { status: 403, body: null })], 'challenge'],
    ['a rate limit', [capture(null, { status: 429, body: null, headers: { 'Retry-After': '60' } })], 'rate_limited'],
    ['a gateway that gave up', [capture(null, { status: 504, body: null })], 'indeterminate'],
    ['a reply without its text', [capture(null, { body: null })], 'transport'],
    ['a cut reply', [capture(delivered, { truncated: true })], 'transport'],
    ['an oversized reply', [capture('x'.repeat(OCASA_MAX_BYTES))], 'transport'],
    ['a reply that is no JSON', [capture(null, { body: '<html></html>' })], 'schema'],
    ['no reply', [], 'transport'],
    ['another address', [capture(delivered, { url: 'https://tracking.ocasa.com/api/idioma/sugerido' })], 'transport'],
  ] as const)('keeps %s apart from a missing shipment', async (_, captured, kind) => {
    await expect(harness([...captured]).carrier.track({ number: DELIVERED })).rejects.toMatchObject({ kind });
  });

  it('needs the browser service and time for its page, and takes ten to twenty letters and digits only', async () => {
    const h = harness();
    const bare = adapter({ fetcher: h.fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
    await expect(bare.track({ number: DELIVERED })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(h.carrier.track({ number: DELIVERED }, { budgetMs: 5_000 })).rejects.toMatchObject({ kind: 'budget' });
    await expect(h.carrier.track({ number: DELIVERED }, { signal: AbortSignal.abort(new Error('cancelled')) })).rejects.toThrow('cancelled');
    for (const number of ['264797352', 'ECOABCDEFGH', '4000000001700000000017', 'EC3QX1000000-1/', '']) {
      await expect(h.carrier.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(h.fetcher).not.toHaveBeenCalled();
  });

  it('is a candidate for its EC numbers, reads its links, and never claims eleven digits', () => {
    expect(detectCarrierMatch(EC)).toMatchObject({ confidence: 'low' });
    expect(detectCarrierMatch(EC).candidates).toContain('ocasa');
    for (const number of [DELIVERED, RETURNED]) expect(detectCarrierMatch(number).candidates).not.toContain('ocasa');
    for (const link of [`https://tracking.ocasa.com/Tracking/index?client=&airbillnumber=${DELIVERED}&i=18&url=ocasa`,
      `https://tracking.ocasa.com/TrackingOnline/index?airbillnumber=${DELIVERED}`]) {
      expect(parseTrackingInput(link), link).toMatchObject({ trackingNumber: DELIVERED, carrier: 'ocasa', source: 'link' });
    }
  });
});

describe('OCASA status vocabulary', () => {
  it('records every sentence and heading the map knows with the stage it gives', () => {
    for (const entry of statuses.entries) {
      const stage = 'stage' in entry ? entry.stage : undefined;
      expect(statusMap.stage('code' in entry ? entry.code! : null, normalizeStatusWording(entry.wording)), entry.wording).toBe(stage);
    }
    expect(ocasaMappedStage('  EL ENVIO ha llegado al centro de distribucion OCASA (Otra Ciudad - AR) ')).toBe('in_transit');
    for (const wording of ['constructor', 'toString', 'Envío', 'Entregado hoy']) expect(ocasaMappedStage(wording), wording).toBeUndefined();
    expect(statusMapAnswer({ carrier: 'ocasa', description: 'No se pudo encontrar el domicilio.' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
  });

  it('answers a scan by its code when the words name a person, and leaves a closing without a stage', () => {
    expect(statusMap.stage('POD/Z4', 'entregamos el envio a juana perez.')).toBe('delivered');
    expect(statusMap.stage('ODP/12', 'otra novedad')).toBe('out_for_delivery');
    expect(statusMap.stage('POD/77', 'otra novedad')).toBeUndefined();
    expect(statusMap.stage('END/02', 'envío finalizado')).toBeUndefined();
    expect(statusGapNote(statusMap, 'END/02', 'envío finalizado')).toMatch(/keeps its stage/);
  });
});

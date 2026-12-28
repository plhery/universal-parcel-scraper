import { readFileSync } from 'node:fs';
import { Settings } from 'luxon';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NotFoundError } from '../../core/errors/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { DachserTracker, parseDachserTrackingResponse, validateDachserTrackingUrl } from './adapter.js';
import { eventLabel, shipmentStatus } from './status.js';

const WRONG_DACHSER_NUMBER = '12345678';
const WRONG_DACHSER_URL = 'https://customeriberia.dachser.com/customerarea/'
  + 'utilidades/seguimiento-publico/detalle?numeroUnico=12345678'
  + '&hash=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const SHIPMENT_NUMBER = '9019999999986';

const fixture = (name: string): Record<string, unknown> => JSON.parse(
  readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'),
) as Record<string, unknown>;
const inTransit = () => fixture('in-transit');
const nullResult500 = () => fixture('null-result-500');
const nullMessage500 = () => fixture('null-message-500');
const capabilities = (JSON.parse(
  readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'),
) as { capabilities: string[] }).capabilities;

afterEach(() => vi.restoreAllMocks());

describe('Dachser capability URL', () => {
  it('canonicalizes a complete public detail link and rejects anything else', () => {
    expect(validateDachserTrackingUrl(WRONG_DACHSER_URL, WRONG_DACHSER_NUMBER)).toBe(WRONG_DACHSER_URL);
    expect(() => validateDachserTrackingUrl('http://customeriberia.dachser.com/customerarea/utilidades/seguimiento-publico/detalle?numeroUnico=12345678&hash=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', WRONG_DACHSER_NUMBER))
      .toThrow('must use https://customeriberia.dachser.com');
    expect(() => validateDachserTrackingUrl(WRONG_DACHSER_URL, '99999980'))
      .toThrow('belongs to a different tracking number');
    expect(() => validateDachserTrackingUrl('https://customeriberia.dachser.com/customerarea/utilidades/seguimiento-publico/detalle?numeroUnico=12345678', WRONG_DACHSER_NUMBER))
      .toThrow('must include its access parameters');
    expect(() => validateDachserTrackingUrl('https://customeriberia.dachser.com/customerarea/utilidades/seguimiento-publico/detalle?numeroUnico=12345678&hash=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&unexpected=1', WRONG_DACHSER_NUMBER))
      .toThrow('unsupported parameter');
  });

  it('keeps one form of a link, however its path, number and access parameters were written', () => {
    const page = 'https://customeriberia.dachser.com/customerarea/utilidades/seguimiento-publico/detalle';
    const key = 'numeroUnico=12345678&fecha=20260513&clave=TESTKEY9';
    for (const written of [
      `${page}/?${key}`,
      `https://customeriberia.dachser.com:443/customerarea/utilidades/seguimiento%2Dpublico/detalle?${key}`,
      `${page}?numeroUnico=1234-5678&fecha=20260513&clave=TESTKEY9`,
      `${page}?numeroUnico=12345678%20&fecha=20260513&clave=TESTKEY9`,
      `${page}?numeroUnico=12345678&fecha=20260513&clave=%54ESTKEY9`,
      `${page}?numero%55nico=12345678&fecha=20260513&clave=TESTKEY9`,
    ]) expect(validateDachserTrackingUrl(written, WRONG_DACHSER_NUMBER), written).toBe(`${page}?${key}`);
    // The number beside the link may be written with its separators too.
    expect(validateDachserTrackingUrl(`${page}?${key}`, '1234 5678')).toBe(`${page}?${key}`);
    // What is already in that form keeps its other parameters as they were pasted.
    const pasted = `${page}?cliente=generico&referencia=A/B%20C&${key}`;
    expect(validateDachserTrackingUrl(pasted, WRONG_DACHSER_NUMBER)).toBe(pasted);
    expect(validateDachserTrackingUrl(pasted.replace('=12345678', '=1234.5678'), WRONG_DACHSER_NUMBER))
      .toBe(`${page}?cliente=generico&referencia=A%2FB+C&${key}`);
  });

  it('rejects a link that is not the shipment\'s as invalid input before any request', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const tracker = new DachserTracker({ fetcher });
    await expect(tracker.fetch(WRONG_DACHSER_NUMBER, 'https://example.com/x')).rejects.toMatchObject({
      name: 'InvalidInputError',
      kind: 'invalid_input',
      message: 'Dachser links must use https://customeriberia.dachser.com',
    });
    await expect(tracker.fetch('99999980', WRONG_DACHSER_URL)).rejects.toMatchObject({
      kind: 'invalid_input',
      message: 'The Dachser URL belongs to a different tracking number',
    });
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('Dachser response normalization', () => {
  it('does not derive identity, dates or delivery evidence from structured fields', () => {
    expect(() => parseDachserTrackingResponse({ numUnico: [SHIPMENT_NUMBER] }, SHIPMENT_NUMBER)).toThrow('different shipment');
    const result = parseDachserTrackingResponse({ numUnico: Number(SHIPMENT_NUMBER), estadoExpedicion: ['ENTREGADA'],
      fechaEstado: ['2026-01-01'], fCompromiso: ['2026-01-02'],
      incidenciaExpedicionData: [{ fechaIncidencia: ['2026-01-01'], descripcionIncidencia: 'ENTREGADA' }] }, SHIPMENT_NUMBER);
    expect(result).toMatchObject({ status: 'unknown', last_update: null, expected_delivery: null, events: [] });
    expect(eventLabel(['ENTREGADA']).stage).toBe('in_transit');
  });

  it('keeps only normalized status and event data', () => {
    const result = parseDachserTrackingResponse(inTransit(), SHIPMENT_NUMBER);
    expect(result).toMatchObject({
      status: 'in_transit',
      last_status_text: 'In transit',
      last_update: '2026-09-12T07:45:00+02:00',
      expected_delivery: '2026-09-15',
      timezone: 'Europe/Madrid',
    });
    expect(result.events).toEqual([
      { time: '2026-09-12T07:45:00+02:00', location: '', stage: 'in_transit', description: 'Shipment departed a Dachser facility' },
      { time: '2026-09-11T18:20:00+02:00', location: '', stage: 'in_transit', description: 'Shipment arrived at a Dachser facility' },
      { time: '2026-09-11T09:05:00+02:00', location: '', stage: 'accepted', description: 'Shipment accepted by Dachser' },
      { time: '2026-09-10T16:00:00+02:00', location: '', stage: 'registered', description: 'Shipment registered by Dachser' },
    ]);
  });

  it('orders scans in the repeated autumn hour by instant', () => {
    // Read in winter, when Luxon alone would take the second occurrence.
    const now = Settings.now;
    Settings.now = () => Date.UTC(2026, 0, 15);
    try {
      const result = parseDachserTrackingResponse({ ...inTransit(), incidenciaExpedicionData: [
        { fechaIncidencia: '2025-10-26T02:40:00+02:00', descripcionIncidencia: 'LLEGADA A PLATAFORMA' },
        // Without an offset, the first occurrence.
        { fechaIncidencia: '26/10/2025 02:20', descripcionIncidencia: 'ENVIO ACEPTADO EN ORIGEN' },
        { fechaIncidencia: '2025-10-26T02:10:00+01:00', descripcionIncidencia: 'SALIDA DE PLATAFORMA' },
      ] }, SHIPMENT_NUMBER);
      expect(result.events?.map((event) => event.time))
        .toEqual(['2025-10-26T02:10:00+01:00', '2025-10-26T02:40:00+02:00', '2025-10-26T02:20:00+02:00']);
    } finally {
      Settings.now = now;
    }
  });

  it('reads the sender\'s name and the recipient\'s name and address and discards the contact, signature and internal notes', () => {
    const result = parseDachserTrackingResponse(inTransit(), SHIPMENT_NUMBER);
    expect(result).toMatchObject({ sender_name: 'PRIVATE SENDER SL', receiver_name: 'PRIVATE RECIPIENT', receiver_address: 'PRIVATE STREET 12' });
    expect(viewerText(result)).not.toMatch(/PRIVATE RECIPIENT|PRIVATE STREET/);
    const unnamed = parseDachserTrackingResponse({ ...inTransit(), nombreRemitente: ' ', nombreDestinatario: 42, direccionDestinatario: null }, SHIPMENT_NUMBER);
    expect(unnamed.sender_name).toBeUndefined();
    expect(unnamed.receiver_name).toBeUndefined();
    expect(unnamed.receiver_address).toBeUndefined();
    const serialized = JSON.stringify(result);
    for (const privateValue of [
      '+34000000000',
      'private@example.test',
      'PRIVATE SIGNATURE',
      'PRIVATE INTERNAL NOTE',
    ]) expect(serialized).not.toContain(privateValue);
  });

  it('reads the parties from the records the page\'s script shows them from', () => {
    const rest: Record<string, unknown> = inTransit();
    for (const flat of ['nombreRemitente', 'nombreDestinatario', 'direccionDestinatario']) delete rest[flat];
    const party = (nombre: string) => ({ nombre, direccion: 'CALLE INVENTADA 7', codPostal: '28001', poblacion: 'MADRID', dniNif: '00000000T', telefono: '+34000000001' });
    const result = parseDachserTrackingResponse({ ...rest, datosRemitente: party('EXAMPLE SENDER SL'), datosConsignatario: party('ANA EJEMPLO') }, SHIPMENT_NUMBER);
    expect(result).toMatchObject({ sender_name: 'EXAMPLE SENDER SL', receiver_name: 'ANA EJEMPLO', receiver_address: 'CALLE INVENTADA 7\n28001 MADRID' });
    expect(JSON.stringify(result)).not.toMatch(/00000000T|\+34000000001/);
    expect(viewerText(result)).not.toMatch(/ANA EJEMPLO|CALLE INVENTADA/);
  });

  // The location, the icon's code, the weight and who signed come from the shipmentpointer (shipmentpointer.test.ts).
  it('covers every capability declared in carrier.json', () => {
    expect(capabilities).toEqual(['history', 'location', 'provider_code', 'eta', 'receiver_name', 'receiver_address', 'signed_by', 'sender_name', 'weight']);
    const result = parseDachserTrackingResponse(inTransit(), SHIPMENT_NUMBER);
    expect(result.events?.length).toBeGreaterThan(0);
    expect(result.expected_delivery).toBe('2026-09-15');
    expect(result.receiver_name).toBeTruthy();
    expect(result.receiver_address).toBeTruthy();
  });

  it('classifies a negative or rescheduled notice before the delivery word it contains', () => {
    expect(eventLabel('EXPEDICION NO ENTREGADA')).toMatchObject({ stage: 'failed_attempt' });
    expect(eventLabel('NUEVA FECHA DE ENTREGA')).toMatchObject({ stage: 'in_transit' });
    expect(eventLabel('EXPEDICION ENTREGADA')).toMatchObject({ stage: 'delivered' });
    expect(shipmentStatus('ENTREGADA', true)).toEqual({ status: 'delivered', text: 'Delivered' });
    expect(shipmentStatus('', false)).toEqual({ status: 'unknown', text: 'Tracking update unavailable' });
  });

  it('drops the estimate once the shipment is delivered and rejects a different shipment', () => {
    const delivered = { ...inTransit(), estadoExpedicion: 'ENTREGADA' };
    expect(parseDachserTrackingResponse(delivered, SHIPMENT_NUMBER))
      .toMatchObject({ status: 'delivered', expected_delivery: null });
    expect(() => parseDachserTrackingResponse({ ...inTransit(), numUnico: '9010000009999' }, SHIPMENT_NUMBER))
      .toThrow('different shipment');
    expect(() => parseDachserTrackingResponse({}, SHIPMENT_NUMBER))
      .toThrow('did not return a shipment number');
  });
});

describe('Dachser no-data response', () => {
  it('maps the public endpoint null-result signature to a privacy-safe 404', async () => {
    const fetcher = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      JSON.stringify(nullResult500()),
      { status: 500, headers: { 'Content-Type': 'application/json' } },
    ));

    await expect(new DachserTracker({ timeoutMs: 1_000 }).fetch(WRONG_DACHSER_NUMBER, WRONG_DACHSER_URL))
      .rejects.toBeInstanceOf(NotFoundError);
    const request = new URL(String(fetcher.mock.calls[0]?.[0]));
    expect(request.pathname).toBe('/api/utilidades/seguimiento-publico/detalle');
    expect(request.searchParams.get('numeroUnico')).toBe(WRONG_DACHSER_NUMBER);
  });

  it('does not misclassify unrelated upstream failures as no data', async () => {
    // The catch-all code and the detail path also carry every other unhandled failure.
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      ...nullResult500(),
      message: 'Database unavailable',
    }), { status: 500 }));

    await expect(new DachserTracker({ timeoutMs: 1_000 }).fetch(WRONG_DACHSER_NUMBER, WRONG_DACHSER_URL))
      .rejects.toMatchObject({
        name: 'UpstreamHttpError',
        kind: 'indeterminate',
        status: 500,
        message: 'Dachser tracking returned HTTP 500',
      });
  });

  it('keeps the null-message 500 indeterminate, which no field tells apart from an outage', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(
      JSON.stringify(nullMessage500()),
      { status: 500, headers: { 'Content-Type': 'application/json' } },
    ));

    await expect(new DachserTracker({ timeoutMs: 1_000 }).fetch(WRONG_DACHSER_NUMBER, WRONG_DACHSER_URL))
      .rejects.toMatchObject({
        name: 'UpstreamHttpError',
        kind: 'indeterminate',
        status: 500,
        message: 'Dachser tracking returned HTTP 500',
      });
  });

  it('classifies each reply on its own when the two shapes alternate for one tuple', async () => {
    const reply = (payload: Record<string, unknown>) => new Response(JSON.stringify(payload), { status: 500 });
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(nullResult500()))
      .mockResolvedValueOnce(reply(nullMessage500()))
      .mockResolvedValueOnce(reply(nullResult500()));
    const tracker = new DachserTracker({ timeoutMs: 1_000 });
    const lookup = () => tracker.fetch(WRONG_DACHSER_NUMBER, WRONG_DACHSER_URL);

    await expect(lookup()).rejects.toMatchObject({ kind: 'not_found' });
    await expect(lookup()).rejects.toMatchObject({ kind: 'indeterminate' });
    await expect(lookup()).rejects.toMatchObject({ kind: 'not_found' });
  });
});

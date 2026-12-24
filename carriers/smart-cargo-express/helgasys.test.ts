import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import found from './fixtures/found.json' with { type: 'json' };
import { helgasysAdapter, helgasysSearchUrl, isHelgasysNotFound, parseHelgasys, type HelgasysTenant } from './helgasys.js';
import { statusMap } from './status.js';

// An invented firm and reference on the platform.
const TENANT: HelgasysTenant = { carrier: 'example-firm', provider: 'Example Firm', host: 'example.helgasys.com' };
const NUMBER = 'QZXHG7K2W9';
// The public record, as the platform gives it for the store tracking it holds.
const STORE = found.tracking.toUpperCase();
const record = (changes: Record<string, unknown> = {}) => ({ ...structuredClone(found), ...changes });
const rows = (value: unknown[]) => JSON.stringify(value);
const tracker = (fetcher: typeof fetch) => helgasysAdapter(TENANT)({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const once = (response: Response) => tracker(vi.fn<typeof fetch>().mockResolvedValueOnce(response));
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=UTF-8' } });
const READ_AT = Date.parse('2026-01-01T00:00:00Z');

describe('Helgasys guest tracker', () => {
  it('sends the search the tracking page makes, as a browser, with the caller\'s signal', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(html(JSON.stringify(record({ Sello: NUMBER }))));
    const controller = new AbortController();
    await expect(tracker(fetcher).track({ number: ` ${NUMBER.toLowerCase()} ` }, { signal: controller.signal }))
      .resolves.toMatchObject({ last_status_text: 'CONSOLIDADO' });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(helgasysSearchUrl(NUMBER, TENANT));
    const asked = new URL(String(url));
    expect(asked.origin + asked.pathname).toBe('https://example.helgasys.com/consulta-estado/consultarEstadoTransportadorWSDOS');
    expect(JSON.parse(asked.searchParams.get('datos')!)).toEqual({
      transportadora: '', url_wsdl: false, usuario_ws: '', password_ws: '', url_consulta: '', nombre_ws: '', ws_consulta_guia: false, campo: NUMBER,
    });
    expect(init?.headers).toMatchObject({
      Accept: 'application/json, text/plain, */*', Referer: 'https://example.helgasys.com/consulta-estado/consulta-estado',
      'User-Agent': expect.stringMatching(/^Mozilla\/5\.0 \((?!compatible;)/),
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it('reads the public record: the states newest first on Bogotá\'s clock, their codes and stages', () => {
    const result = parseHelgasys(JSON.stringify(found), STORE, TENANT, READ_AT);
    expect(result).toMatchObject({
      status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map', last_status_text: 'CONSOLIDADO',
      last_update: '2025-04-22T19:23:13-05:00', last_update_local: '2025-04-22T19:23:13', expected_delivery: null,
      destination_country: 'PY', receiver_address: 'Asunción', weight_kg: 0.3,
    });
    expect(result.events).toEqual([
      { time: '2025-04-22T19:23:13-05:00', time_zone: 'America/Bogota', time_zone_basis: 'carrier', local_time: '2025-04-22T19:23:13',
        description: 'CONSOLIDADO', provider_code: 'CONSOLIDADA', stage: 'in_transit', stage_source: 'carrier_map' },
      { time: '2025-04-22T17:40:22-05:00', time_zone: 'America/Bogota', time_zone_basis: 'carrier', local_time: '2025-04-22T17:40:22',
        description: 'DIGITADO', provider_code: 'DIGITADO', stage: 'accepted', stage_source: 'carrier_map' },
    ]);
    // The remarks, places, client and photos stay out.
    expect(JSON.stringify(result)).not.toMatch(/consolidado UNBOX|MIAMI|fotos|ACCESORIOS/);
    expect(result).not.toHaveProperty('delivery_carrier');
  });

  it('reads a destination of three parts that names a country, and a weight above nothing', () => {
    const read = (changes: Record<string, unknown>) => parseHelgasys(JSON.stringify(record({ Sello: NUMBER, ...changes })), NUMBER, TENANT, READ_AT);
    expect(read({ Destino: 'Colombia - Antioquia - Medellín', Peso_kg: '12.50' }))
      .toMatchObject({ destination_country: 'CO', receiver_address: 'Medellín', weight_kg: 12.5 });
    for (const Destino of ['', null, 7, 'Asunción', 'Colombia', 'Bodega - Miami - Doral', 'Colombia - Medellín']) {
      const result = read({ Destino });
      expect(result, String(Destino)).not.toHaveProperty('destination_country');
      expect(result, String(Destino)).not.toHaveProperty('receiver_address');
    }
    for (const Peso_kg of ['0.00', '', null, 'N/A', '1,5', {}]) expect(read({ Peso_kg }), String(Peso_kg)).not.toHaveProperty('weight_kg');
  });

  it('keeps a record only for the reference asked: seal, reference, store tracking or the end of a longer one', () => {
    for (const changes of [{ Sello: NUMBER }, { Referencia: NUMBER.toLowerCase() }, { tracking: `ZZ0000${NUMBER}` }]) {
      expect(parseHelgasys(JSON.stringify(record(changes)), NUMBER, TENANT, READ_AT).events, JSON.stringify(changes)).toHaveLength(2);
    }
    for (const asked of [NUMBER, STORE.slice(-9)]) {
      expect(() => parseHelgasys(JSON.stringify(found), asked, TENANT, READ_AT), asked).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });

  it('takes only the platform\'s sentence naming the reference asked as not found', async () => {
    expect(isHelgasysNotFound(`No se encontró la referencia ${NUMBER}.\n`, NUMBER)).toBe(true);
    expect(isHelgasysNotFound(`No se encontró la referencia ${NUMBER}.`, NUMBER)).toBe(true);
    for (const body of ['No se encontró la referencia QZXHG7K2W8.', `No se encontró la referencia ${NUMBER}`, 'Not Found', '']) {
      expect(isHelgasysNotFound(body, NUMBER), body).toBe(false);
    }
    const sentence = (body: string) => new Response(body, { status: 404, headers: { 'Content-Type': 'text/plain; charset=UTF-8' } });
    await expect(once(sentence(`No se encontró la referencia ${NUMBER}.`)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(once(sentence('No se encontró la referencia QZXHG7K2W8.')).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
    await expect(once(html('<html><title>404 Not Found</title></html>', 404)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
  });

  it('reads refusals, block pages and other pages as failures, never as not found', async () => {
    await expect(once(html('<html><title>403 Forbidden</title></html>', 403)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(once(html('', 429)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(once(html('<html><head><title>Just a moment...</title></head></html>')).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'challenge' });
    await expect(once(html('<html><head><title>Helgasys</title></head></html>')).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'schema' });
    for (const body of ['null', '[]', JSON.stringify({ Sello: NUMBER })]) {
      await expect(once(html(body)).track({ number: NUMBER }), body).rejects.toMatchObject({ kind: 'schema' });
    }
  });

  it('keeps a record without states, or with a malformed one, out of not found', async () => {
    for (const Seguimiento of [null, '[]']) {
      await expect(once(html(JSON.stringify(record({ Sello: NUMBER, Seguimiento })))).track({ number: NUMBER }))
        .rejects.toMatchObject({ kind: 'indeterminate', reason: 'listed' });
    }
    for (const Seguimiento of ['{', rows([{ fecha: '22/04/2025 19:23', estado: 'CONSOLIDADA', estadoAlt: 'CONSOLIDADO' }]), rows([{ fecha: '2025-04-22 19:23:13', estado: 'CONSOLIDADA' }]), rows(['CONSOLIDADA'])]) {
      await expect(once(html(JSON.stringify(record({ Sello: NUMBER, Seguimiento })))).track({ number: NUMBER }), Seguimiento)
        .rejects.toMatchObject({ kind: 'schema' });
    }
  });

  it('stages by the state\'s code, passes a hold over, and keeps a clock ahead of the read as a wall clock', () => {
    const history = rows([
      { fecha: '2026-03-01 10:00:00', estado: 'BLOQUEADO', estadoAlt: 'RETENIDO' },
      { fecha: '2025-05-02 09:00:00', estado: 'ENTREGADA A DESTINATARIO', estadoAlt: 'ENTREGADO' },
      { fecha: '2025-04-30 08:00:00', estado: 'EN RUTA DE ENTREGA', estadoAlt: 'EN REPARTO' },
      { fecha: '2025-04-22 17:40:22', estado: 'RECIBIDO DIGITADO', estadoAlt: 'RECIBIDO' },
    ]);
    const result = parseHelgasys(JSON.stringify(record({ Sello: NUMBER, Seguimiento: history })), NUMBER, TENANT, READ_AT);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'RETENIDO', last_update: null, last_update_local: '2026-03-01T10:00:00' });
    expect(result.events!.map((event) => event.stage ?? null)).toEqual([null, 'delivered', 'out_for_delivery', 'accepted']);
    expect(result.events![0]).not.toHaveProperty('time');
    expect(statusMap.stage('BLOQUEADO', 'retenido')).toBeUndefined();
  });

  it('names the delivery carrier the page opens with its guide, and none it cannot track', () => {
    const handedTo = (descripcion_transportadora: string, Guia_Servientrega: string, url_transportadora: string | null = '') => parseHelgasys(
      JSON.stringify(record({ Sello: NUMBER, descripcion_transportadora, Guia_Servientrega, url_transportadora })), NUMBER, TENANT, READ_AT);
    expect(handedTo('SERVIENTREGA COLOMBIA', '2040000001')).toMatchObject({ delivery_carrier: 'servientrega', delivery_tracking_number: '2040000001' });
    expect(handedTo('TCC CARGO COLOMBIA', '700000001')).toMatchObject({ delivery_carrier: 'tcc-co', delivery_tracking_number: '700000001' });
    expect(handedTo('COORDINADORA', '12345678901')).toMatchObject({ delivery_carrier: 'coordinadora', delivery_tracking_number: '12345678901' });
    for (const result of [handedTo('ENVIA AVEONLINE', '12345678901'), handedTo('SERVIENTREGA COLOMBIA', '2040000001', null), handedTo('SERVIENTREGA COLOMBIA', 'N/A')]) {
      expect(result).not.toHaveProperty('delivery_carrier');
    }
  });

  it('sends nothing for a reference the tracker cannot be asked for', async () => {
    const fetcher = vi.fn<typeof fetch>();
    for (const number of ['AB1', 'ABCDEFGH', 'A1/B2', 'A'.repeat(40) + '1']) {
      await expect(tracker(fetcher).track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});

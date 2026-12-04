import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, LOOKUP } from './adapter.js';
import { parseTracopaReply } from './parser.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const rows: Record<string, unknown>[] = JSON.parse(found);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Tracopa', () => {
  it('reads the dated scans newest first at their 24-hour wall clocks and agencies, staged by the shared wording rules', () => {
    const result = parseTracopaReply(found, ' 990000000001 ');
    expect(result.events!.map(({ local_time, location, description, stage }) => [local_time, location, description, stage])).toEqual([
      ['2026-03-14T16:30:05', 'SAN ISIDRO', 'SU GUIA FUE ENTREGADA AL DESTINATARIO', 'delivered'],
      ['2026-03-14T13:15:44', 'SAN ISIDRO', 'SU GUIA FUE RECIBIDA EN LA AGENCIA DESTINO', 'in_transit'],
      ['2026-03-14T12:30:05', 'SAN ISIDRO', 'SU GUIA FUE RECIBIDA EN LA AGENCIA DESTINO', 'in_transit'],
      ['2026-03-13T09:41:27', 'SAN JOSE', 'SU GUIA FUE RECIBIDA EN LA AGENCIA ORIGEN', 'in_transit'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'wording:language',
      last_status_text: 'SU GUIA FUE ENTREGADA AL DESTINATARIO', last_update: null, last_update_local: '2026-03-14T16:30:05', expected_delivery: null });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    const midnight = parseTracopaReply(JSON.stringify([{ ...rows[0], E_ENC_FECHA: '01/04/2026 12:05:00 AM' }]), '990000000001');
    expect(midnight.events![0]!.local_time).toBe('2026-04-01T00:05:00');
  });

  it('takes the rail’s stand when the latest scan’s wording says nothing', () => {
    const unworded = (stand: number) => JSON.stringify([{ ...rows[0], E_ENC_DETALLE_TRANSACCION: 'GUIA REGISTRADA EN SISTEMA',
      E_ENC_ULTIMO_MOVIMIENTO: 1, E_ENC_ORIGEN_CAMINO_DESTINO: stand }]);
    expect(parseTracopaReply(unworded(1), '990000000001')).toMatchObject({ status: 'in_transit', current_stage: 'accepted', current_stage_source: 'carrier_map' });
    expect(parseTracopaReply(unworded(2), '990000000001')).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    const unknown = parseTracopaReply(unworded(3), '990000000001');
    expect(unknown).toMatchObject({ status: 'unknown', last_status_text: 'GUIA REGISTRADA EN SISTEMA' });
    expect(unknown).not.toHaveProperty('current_stage');
  });

  it('reads an empty list as not found, steps without a time as no history, and another guía as inconclusive', () => {
    expect(() => parseTracopaReply(missing, '999999999999')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTracopaReply('null', '999999999999')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseTracopaReply(JSON.stringify([rows[1]]), '990000000001')).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parseTracopaReply(found, '990000000002')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseTracopaReply(JSON.stringify([rows[0], { ...rows[2], E_ENC_NUMERO_GUIA: 990000000002 }]), '990000000001'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseTracopaReply(JSON.stringify([{ ...rows[0], E_ENC_NUMERO_GUIA: '0990000000001' }]), '990000000001').events).toHaveLength(1);
  });

  it('refuses replies it cannot read', () => {
    for (const body of ['<html></html>', '{}', '["x"]', JSON.stringify([{ ...rows[0], E_ENC_FECHA: '2026-03-13 09:41:27' }]),
      JSON.stringify([{ ...rows[0], E_ENC_FECHA: '31/02/2026 09:41:27 AM' }]), JSON.stringify([{ ...rows[0], E_ENC_FECHA: '13/03/2026 13:41:27 PM' }])]) {
      expect(() => parseTracopaReply(body, '990000000001'), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('posts the guía alone as JSON as the tracking page does, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: '9999 9999 9999' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('999999999999')).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(LOOKUP);
    expect(init).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(init!.body))).toEqual({ E_ENC_BUSQUEDA_CONSULTA: '999999999999' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!('990000000001')).resolves.toMatchObject({ known: true });
    for (const number of ['', 'TR990000000001', '9900000000011', '990,000']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: '990000000001' })).rejects.toMatchObject({ kind: 'rate_limited' });
    const moved = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 404 }));
    await expect(adapter(environment(moved)).track({ number: '990000000001' })).rejects.toMatchObject({ kind: 'transport' });
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, LOOKUP } from './adapter.js';
import { normalizePeruBoxAirNumber, parsePeruBoxAirReply } from './parser.js';

// The synthetic found guide, and the invented guide whose real reply not-found.json keeps.
const FOUND = 'TEST0000000001';
const INVENTED = 'ZZ00000001';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.json');
const missing = fixture('not-found.json');
const reply = JSON.parse(found) as Record<string, unknown>[];
const [summary, ...rows] = reply;
const withRows = (changed: Record<string, unknown>[], head: Record<string, unknown> = summary!) => JSON.stringify([head, ...changed]);
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });

describe('Perú Box Air numbers', () => {
  it('takes 4 to 30 letters, digits and hyphens with a digit, as the tracking page does', () => {
    expect(normalizePeruBoxAirNumber(' pb-30418 ')).toBe('PB-30418');
    expect(normalizePeruBoxAirNumber('test 0000000001')).toBe(FOUND);
    for (const other of ['', 'PB1', 'DEMO', '-PB30418', 'PB/30418', `PB${'0'.repeat(29)}`]) {
      expect(() => normalizePeruBoxAirNumber(other), other).toThrow('4 to 30 letters, digits and hyphens');
    }
  });
});

describe('Perú Box Air replies', () => {
  it('reads the scans newest first at their wall clocks, staged by motive code, customs wording, shared rules and step', () => {
    const result = parsePeruBoxAirReply(found, FOUND);
    expect(result.events!.map(({ local_time, description, provider_code, stage, stage_source }) =>
      [local_time, description, provider_code, stage, stage_source])).toEqual([
      ['2026-03-07T15:22:00', 'ENTREGADO', '15', 'delivered', 'carrier_map'],
      ['2026-03-07T08:10:00', 'EN RUTA DE ENTREGA', '14', 'out_for_delivery', 'wording:language'],
      ['2026-03-06T09:30:00', 'NUMERADO CANAL VERDE', '12', 'customs', 'carrier_map'],
      ['2026-03-04T23:05:00', 'EN TRANSITO A LIMA', '5', 'in_transit', 'wording:language'],
      ['2026-03-03T18:40:00', 'LISTO PARA EMBARQUE', '2', 'in_transit', 'carrier_map'],
      ['2026-03-02T10:15:00', 'RECIBIDO EN ALMACEN MIAMI', '1', 'in_transit', 'wording:language'],
    ]);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'ENTREGADO', last_update: null, last_update_local: '2026-03-07T15:22:00', expected_delivery: null });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    expect(result.signed_by).toBe('PERSONA EJEMPLO');
    expect(viewerText(result)).not.toContain('PERSONA EJEMPLO');
    // The other observations, the user and the document never reach the result.
    expect(JSON.stringify(result)).not.toMatch(/USUARIO|PBA0000001|RECEPCIONADO|TBA000|ARTICULOS/);
    const noted = (obser: string) => parsePeruBoxAirReply(withRows([{ ...rows.at(-1)!, desmot: 'ENTREGADO', codmot: '15', obser }]), FOUND);
    expect(noted('ENTREGADO A: OTRA PERSONA')).toMatchObject({ signed_by: 'OTRA PERSONA' });
    for (const obser of ['ENTREGADO A DOMICILIO 12345678', 'ENTREGADO CONFORME']) expect(noted(obser), obser).not.toHaveProperty('signed_by');
  });

  it('stages a row by its step when nothing else does, and keeps a stated offset as an instant', () => {
    const stepped = parsePeruBoxAirReply(withRows([{ ...rows[0], fecha: '2026-03-02 10:15:00', desmot: 'ARRIBO', codmot: null, ordmot: '1' }]), FOUND);
    expect(stepped.events![0]).toMatchObject({ stage: 'accepted', stage_source: 'carrier_map' });
    expect(stepped.events![0]).not.toHaveProperty('provider_code');
    const unstaged = parsePeruBoxAirReply(withRows([{ ...rows[0], desmot: 'ARRIBO', codmot: '99', ordmot: null }]), FOUND);
    expect(unstaged).toMatchObject({ status: 'unknown', last_status_text: 'ARRIBO' });
    const instant = parsePeruBoxAirReply(withRows([{ ...rows[0], fecha: '2026-03-02T15:15:00.000Z' }]), FOUND);
    expect(instant).toMatchObject({ last_update: '2026-03-02T15:15:00.000Z' });
    expect(instant).not.toHaveProperty('last_update_local');
  });

  it('reads the not-found summary and row, or an empty list, as not found, and a summary without scans as no history', () => {
    expect(() => parsePeruBoxAirReply(missing, INVENTED)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parsePeruBoxAirReply('[]', INVENTED)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parsePeruBoxAirReply(withRows([]), FOUND)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    expect(() => parsePeruBoxAirReply(withRows([{ ...rows[0], fecha: null }]), FOUND)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
  });

  it('refuses replies it cannot read and block pages', () => {
    for (const body of ['<html></html>', '{}', JSON.stringify({ success: false, message: 'error' }), '[1]', JSON.stringify([{ fecha: null }]),
      withRows([{ ...rows[0], fecha: '02/03/2026 10:15' }]), withRows([{ ...rows[0], fecha: '2026-02-30 10:15:00' }]),
      withRows([{ ...rows[0], codmot: 'X1' }])]) {
      expect(() => parsePeruBoxAirReply(body, FOUND), body.slice(0, 60)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parsePeruBoxAirReply('<html><title>Just a moment...</title></html>', FOUND)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });
});

describe('Perú Box Air tracking adapter', () => {
  it("asks Powersys's service for the guide under the courier's site, and recognizes accordingly", async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(fetcher));
    await expect(tracker.track({ number: 'zz00000001' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!(INVENTED)).resolves.toEqual({ known: false });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${LOOKUP}/${INVENTED}`);
    expect(LOOKUP).toBe('https://api.powersys.com.pe/api/v1/tracking/www.peruboxair.pe');
    expect(init).toMatchObject({ method: 'GET', redirect: 'manual' });
    const answered = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(answered)).recognize!(FOUND)).resolves.toMatchObject({ known: true });
    for (const number of ['PB;30418', 'DEMO', 'PB1']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('keeps the rate limit, a site the service no longer serves and other failures apart from a missing guide', async () => {
    const answer = (response: () => Response) => adapter(environment(vi.fn<typeof fetch>().mockImplementation(async () => response())))
      .track({ number: FOUND }, { budgetMs: 2000 }).catch((error: unknown) => error);
    const json = (body: unknown, status: number, headers: Record<string, string> = {}) =>
      new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
    expect(await answer(() => json({ message: 'Too many requests' }, 429, { 'RateLimit-Reset': '840' })))
      .toMatchObject({ kind: 'rate_limited', retryAfterMs: 840_000 });
    expect(await answer(() => json({ success: false, message: 'Cliente no encontrado o inactivo.' }, 404))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => new Response(null, { status: 302, headers: { Location: 'https://powersys.com.pe/' } }))).toMatchObject({ kind: 'transport' });
    expect(await answer(() => json({}, 403))).toMatchObject({ kind: 'challenge' });
    expect(await answer(() => new Response('', { status: 503 }))).toMatchObject({ kind: 'maintenance' });
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NoHistoryError } from '../../core/errors/index.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { adapter, MUNDI_EXPRESS, MundiExpressTracker } from './adapter.js';
import carrier from './carrier.json' with { type: 'json' };
import { irisUrl, irisWallClock, parseIrisPage, type IrisTenant } from './iris.js';
import { normalizeMundiExpressNumber, parseMundiExpress } from './parser.js';
import { irisMappedStage, irisStage, statusMap } from './status.js';

// A made-up number: no Mundi Express number is public.
const NUMBER = 'A0000990000101260302';
// The public number of another courier on the platform, from an archived tracking link, which
// Mundi Express's tenant does not hold.
const PUBLIC = 'A0000312195534260112';
const RUTA_TUR: IrisTenant = { carrier: 'ruta-tur', provider: 'Ruta Tur', host: 'rutatur.factapp.es', agency: 'Ruta Tur' };
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const html = (body: string, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
const row = (clock: string, code: string, detail: string) => `<td>${clock}</td><td>${code}</td><td></td><td>${detail}</td>`;
const OUT = row('03/03/2026 8:31:02', 'EN_REPARTO', 'EN REPARTO (Bulto:1 / RUTA SINTETICA 2)');
const withNewest = (cells: string) => fixture('found.html').replace(OUT, cells);

describe('IRIS tracking page', () => {
  it('asks Mundi Express\'s tenant for the whole number', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(html(fixture('found.html')));
    const recorder = { ...NOOP_RECORDER, step: vi.fn(), lookup: vi.fn() };
    const result = await new MundiExpressTracker({ fetcher, recorder, userAgent: 'SyntheticHost/1.0' })
      .fetch(' a000-0990 000101 260302 ', { budgetMs: 5000 });
    expect(result.current_stage).toBe('out_for_delivery');
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://zaragoza.factapp.es/IRIS/Seguimiento?s=A0000990000101260302');
    expect(String(url)).toBe(carrier.portal.url.replace('{trackingNumber}', NUMBER));
    expect(init).toMatchObject({ redirect: 'manual', signal: expect.any(AbortSignal), headers: { 'User-Agent': 'SyntheticHost/1.0' } });
    expect(init).not.toHaveProperty('method');
    expect(recorder.step).toHaveBeenCalledWith(expect.objectContaining({ carrier: 'mundi-express', step: 'direct', outcome: 'ok' }));
  });

  it('reads another courier\'s public reply newest first on wall clocks, with its codes', () => {
    const result = parseIrisPage(fixture('rutatur-found.html'), PUBLIC, RUTA_TUR);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'ENTREGADO (RIO MOURO G1)', last_update: null, last_update_local: '2026-01-16T09:27:28', expected_delivery: null });
    expect(result.events!.every((event) => event.local_time && !event.time && !event.location)).toBe(true);
    // Twenty rows, one of them listed twice.
    expect(result.events).toHaveLength(19);
    expect(result.events!.slice(0, 3).map((event) => [event.local_time, event.provider_code, event.stage, event.description])).toEqual([
      ['2026-01-16T09:27:28', 'ENTREGADO', 'delivered', 'ENTREGADO (RIO MOURO G1)'],
      ['2026-01-16T09:27:28', 'ENTREGADO', 'delivered', 'ENTREGADO (Bulto:1 / RIO MOURO G1)'],
      ['2026-01-16T08:50:06', 'EN_REPARTO', 'out_for_delivery', 'EN REPARTO (Bulto:1 / RIO MOURO G1)'],
    ]);
    expect(result.events!.slice(-7).map((event) => [event.local_time, event.provider_code, event.stage])).toEqual([
      ['2026-01-13T18:33:17', 'PC_OFICINA', 'in_transit'],
      ['2026-01-13T18:32:00', 'PC_OFICINA', 'in_transit'],
      ['2026-01-13T17:29:58', 'TRANSMITIDO', 'pending'],
      ['2026-01-13T17:29:57', 'PROCESADO', 'pending'],
      ['2026-01-13T17:29:57', 'PROCESADO', 'pending'],
      ['2026-01-13T17:15:15', 'PC_APP_MENSAJERO', 'in_transit'],
      ['2026-01-12T09:42:19', 'DOCUMENTADO', 'registered'],
    ]);
    expect(result.events!.find((event) => event.provider_code === 'INCIDENCIA')).toMatchObject({ stage: 'exception',
      description: 'INCIDENCIA (RIO MOURO G1)DEMORA EN LA ENTREGA POR INCLEMENCIAS METEREOLOGICAS (RIO MOURO G1)' });
  });

  it('reads Mundi Express\'s page in the platform\'s layout, a row without detail by its code', () => {
    const result = parseMundiExpress(fixture('found.html'), NUMBER);
    expect(result).toMatchObject({ status: 'out_for_delivery', current_stage: 'out_for_delivery', current_stage_source: 'carrier_map',
      last_status_text: 'EN REPARTO (Bulto:1 / RUTA SINTETICA 2)', last_update_local: '2026-03-03T08:31:02' });
    expect(result.events!.map((event) => [event.local_time, event.provider_code, event.description])).toEqual([
      ['2026-03-03T08:31:02', 'EN_REPARTO', 'EN REPARTO (Bulto:1 / RUTA SINTETICA 2)'],
      ['2026-03-02T21:47:30', 'EN_TRANSITO', 'EN TRANSITO (Bulto:1 / PLATAFORMA SINTETICA)'],
      ['2026-03-02T19:03:09', 'PC_OFICINA', 'Lectura de Bulto:1 Usuario:7'],
      ['2026-03-02T16:22:41', 'PC_APP_MENSAJERO', 'PC APP MENSAJERO a Alb. nº 0000101 desde App Móvil(xMX)'],
      ['2026-03-02T09:10:00', 'DOCUMENTADO', 'DOCUMENTADO'],
    ]);
  });

  it('passes over the records that move nothing, and stages other codes by the shared rules', () => {
    const processed = parseMundiExpress(withNewest(row('03/03/2026 8:31:02', 'TRANSMITIDO', 'El env&#237;o ha sido registrado')), NUMBER);
    expect(processed).toMatchObject({ current_stage: 'in_transit', last_status_text: 'El envío ha sido registrado' });
    expect(processed.events![0]).toMatchObject({ provider_code: 'TRANSMITIDO', stage: 'pending' });
    const returned = parseMundiExpress(withNewest(row('03/03/2026 8:31:02', 'DEVUELTO', '&nbsp;')), NUMBER);
    expect(returned).toMatchObject({ current_stage: 'returned', current_stage_source: 'wording:language', last_status_text: 'DEVUELTO' });
    const unknown = parseMundiExpress(withNewest(row('03/03/2026 8:31:02', 'EN_DELEGACION', 'Mercancia en almacen')), NUMBER);
    expect(unknown).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Mercancia en almacen' });
    expect(unknown.events![0]).not.toHaveProperty('stage');
  });

  it('reads the platform\'s alert for a number the tenant does not hold as not found', async () => {
    expect(() => parseMundiExpress(fixture('not-found.html'), PUBLIC)).toThrow(expect.objectContaining({ kind: 'not_found' }));
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(html(fixture('not-found.html')));
    await expect(new MundiExpressTracker({ fetcher }).fetch(PUBLIC, { budgetMs: 5000 })).rejects.toMatchObject({ kind: 'not_found' });
  });

  it('binds the page to the courier and the whole number', () => {
    expect(() => parseMundiExpress(fixture('found.html'), 'A0000990000109260302'))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringContaining('without the number') }));
    expect(() => parseMundiExpress(fixture('not-found.html'), NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseMundiExpress(fixture('rutatur-found.html'), PUBLIC))
      .toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringContaining('another courier') }));
    expect(parseIrisPage(fixture('found.html'), NUMBER, { ...MUNDI_EXPRESS, agency: ' mundi  EXPRESS aragon ' }).current_stage).toBe('out_for_delivery');
  });

  it('keeps a notice, a listed shipment, a page without a result and a page cut short apart from not found', () => {
    const notice = fixture('not-found.html').replace('Numero de Seguimiento Inexistente', 'Servicio no disponible');
    expect(() => parseMundiExpress(notice, PUBLIC)).toThrow(expect.objectContaining({ kind: 'indeterminate', message: expect.stringContaining('notice') }));
    const alertBeside = fixture('found.html').replace('</form>', '<script> swal(\'Mensaje\',\'Numero de Seguimiento Inexistente\',\'error\') </script></form>');
    expect(() => parseMundiExpress(alertBeside, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const listed = fixture('found.html').replace(/<\/tr><tr[^>]*>\s*<td>[\s\S]*?(?=\s*<\/tr>\s*<\/table>)/, '');
    expect(listed).toContain('MainContent_GridView1');
    expect(() => parseMundiExpress(listed, NUMBER)).toThrow(NoHistoryError);
    expect(() => parseMundiExpress(listed, NUMBER)).toThrow(expect.objectContaining({ reason: 'listed' }));
    const bare = fixture('not-found.html').replace(/<script> swal\([\s\S]*?<\/script>/, '');
    expect(() => parseMundiExpress(bare, PUBLIC)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const cut = fixture('found.html').slice(0, fixture('found.html').indexOf('Lectura de Bulto'));
    expect(() => parseMundiExpress(cut, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const unnamed = fixture('found.html').replace('id="lblAgencia"', 'id="lblEmpresa"');
    expect(() => parseMundiExpress(unnamed, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('keeps the kind of a refusal, a browser check, another page, a moved page and a malformed table', async () => {
    const run = (respond: () => Response) => new MundiExpressTracker({ fetcher: vi.fn<typeof fetch>().mockImplementation(async () => respond()) })
      .fetch(NUMBER, { budgetMs: 5000 });
    await expect(run(() => html('<html><head><title>Just a moment...</title></head><body></body></html>'))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run(() => html('<!DOCTYPE html><html><title>IRIS</title><body><p>Login</p></body></html>'))).rejects.toMatchObject({ kind: 'schema' });
    await expect(run(() => html('Forbidden', 403))).rejects.toMatchObject({ kind: 'challenge' });
    await expect(run(() => html('Too many requests', 429))).rejects.toMatchObject({ kind: 'rate_limited' });
    await expect(run(() => new Response(null, { status: 301, headers: { location: '/IRIS/Inicio.aspx' } }))).rejects.toMatchObject({ kind: 'transport' });
    await expect(run(() => html('Not Found', 404))).rejects.toMatchObject({ kind: 'transport' });
    await expect(run(() => html(fixture('found.html').replace('02/03/2026 19:03:09', '2026-03-02 19:03:09')))).rejects.toMatchObject({ kind: 'schema' });
    await expect(run(() => html(fixture('found.html').replace('Detalle Estado', 'Observaciones')))).rejects.toMatchObject({ kind: 'schema' });
    await expect(run(() => html(fixture('found.html').replace('<td>EN_TRANSITO</td>', '<td> </td>')))).rejects.toMatchObject({ kind: 'schema' });
    await expect(run(() => html(fixture('found.html').replace('<td>EN_TRANSITO</td><td></td>', '<td>EN_TRANSITO</td>')))).rejects.toMatchObject({ kind: 'schema' });
  });

  it('reads a row\'s day, month, year and clock, and refuses any other time', () => {
    expect(irisWallClock('12/01/2026 9:42:19', 'Test')).toBe('2026-01-12T09:42:19');
    expect(irisWallClock(' 1/2/2026 0:05 ', 'Test')).toBe('2026-02-01T00:05:00');
    for (const value of ['31/02/2026 10:00:00', '2026-01-12 09:42:19', '12/01/2026 24:00:00', '12/01/2026 9.42.19', '12/01/2026', '']) {
      expect(() => irisWallClock(value, 'Test'), value).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('takes a number as letters and digits, without a request for anything else', async () => {
    expect(normalizeMundiExpressNumber(' a000-0990 000101 260302 ')).toBe(NUMBER);
    for (const number of ['A00', 'ABCDEFGH', '9'.repeat(41), 'A0000/990000101', 'A0000990000101é']) {
      expect(() => normalizeMundiExpressNumber(number), number).toThrow(expect.objectContaining({ kind: 'invalid_input' }));
    }
    const fetcher = vi.fn<typeof fetch>();
    await expect(new MundiExpressTracker({ fetcher }).fetch('A00')).rejects.toMatchObject({ kind: 'invalid_input' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(irisUrl(PUBLIC, RUTA_TUR)).toBe('https://rutatur.factapp.es/IRIS/Seguimiento?s=A0000312195534260112');
    expect(MUNDI_EXPRESS).toMatchObject({ host: 'zaragoza.factapp.es', agency: 'Mundi Express Aragón' });
    expect(adapter({ fetcher, recorder: NOOP_RECORDER } as never)).toMatchObject({ id: 'mundi-express', steps: ['direct', 'retry'], recordsSteps: true });
  });

  it('maps the platform\'s codes seen, and leaves other codes to the shared rules', () => {
    for (const [stage, codes] of [
      ['registered', ['DOCUMENTADO']],
      ['in_transit', ['PC_APP_MENSAJERO', 'PC_OFICINA', 'EN_TRANSITO', ' en_transito ']],
      ['pending', ['PROCESADO', 'TRANSMITIDO']],
      ['out_for_delivery', ['EN_REPARTO']],
      ['exception', ['INCIDENCIA']],
      ['delivered', ['ENTREGADO']],
    ] as const) {
      for (const code of codes) {
        expect(irisMappedStage(code), code).toBe(stage);
        expect(statusMap.stage(code, ''), code).toBe(stage);
      }
    }
    expect(irisMappedStage('EN_DELEGACION')).toBeUndefined();
    expect(statusMap.stage(null, 'entregado')).toBeUndefined();
    expect(irisStage('ENTREGADO', 'ENTREGADO (RIO MOURO G1)')).toEqual({ stage: 'delivered', source: 'carrier_map' });
    expect(irisStage('AUSENTE', '')).toMatchObject({ stage: 'failed_attempt' });
    expect(irisStage('EN_DELEGACION', 'Mercancia en almacen')).toBeNull();
    expect(statusMap).toMatchObject({ gaps: [] });
    expect(statusMap.codeKey!(' en_reparto ')).toBe('EN_REPARTO');
  });
});

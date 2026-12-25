import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { viewerText } from '../../testing/viewerText.js';
import { adapter, GUIDE } from './adapter.js';
import { parseGleGuide } from './parser.js';
import { statusMap } from './status.js';
import statuses from './statuses.json' with { type: 'json' };

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const found = fixture('found.html');
const missing = fixture('not-found.html');
const GUIDE_NUMBER = '20130499800';
const environment = (fetcher: typeof fetch) => ({ fetcher, recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null });
const firstRow = found.indexOf('<div class="row rastreoEstadosInfo">');
const rowsEnd = found.indexOf('\n\n\n            </div>', found.lastIndexOf('<div class="row rastreoEstadosInfo'));
const withRows = (rows: string) => `${found.slice(0, firstRow)}${rows}${found.slice(rowsEnd)}`;
const row = (code: string, state: string, detail: string, clock: string, novelty = false) =>
  `<div class="row rastreoEstadosInfo${novelty ? 'Novedad' : ''}"><div class="col-1">${code}</div><div class="col-3">${state}</div>`
  + `<div class="col-3">${detail}</div><div class="col-3">${clock}</div></div>`;

describe('G.L.E.', () => {
  it('reads the public guide\'s scans newest first at their wall clocks, once each, without the customer\'s reference', () => {
    const result = parseGleGuide(found, ` ${GUIDE_NUMBER} `);
    expect(result.events!.map(({ local_time, provider_code, description, stage }) => [local_time, provider_code, description, stage])).toEqual([
      ['2022-09-30T20:50:00', 'E100', 'ENVÍO CREADO - INGRESO A PLATAFORMA BUCARAMANGA MANIFIESTO 2205016950', 'in_transit'],
      ['2022-09-30T19:54:00', 'E200', 'EN TRANSITO - 221200050352', 'in_transit'],
      ['2022-09-30T12:18:00', 'E100', 'ENVÍO CREADO - INGRESO PLATAFORMA BUCARAMANGA MANIFIESTO 2205016950', 'in_transit'],
      ['2022-09-30T00:00:00', 'N4095', 'ENVIO RETENIDO POR SOLICITUD DEL CLIENTE - REMITENTE DITIENE LA ENTREGA', 'in_transit'],
      ['2022-09-29T23:47:00', 'E200', 'EN TRANSITO - MANIFIESTO 2205016950', 'in_transit'],
      ['2022-09-29T23:28:00', 'E200', 'EN TRANSITO - CARGUE TRONCAL 2205003900', 'in_transit'],
      ['2022-09-29T11:16:00', 'E100', 'ENVÍO CREADO - REMESA', 'registered'],
      ['2022-09-29T11:06:00', 'E100', 'ENVÍO CREADO - Guía creada en sistema aGiLE* desde Pantalla', 'registered'],
      ['2022-09-29T00:00:00', 'N1017', 'RECOLECCIÓN NO EFECTIVA POR TRANSPORTADOR - DELICADO ENT.URGENTE - NO RETORNA DOCUMENTOS', 'in_transit'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', current_stage_source: 'carrier_map',
      last_update: null, last_update_local: '2022-09-30T20:50:00', expected_delivery: '2022-10-03', weight_kg: 5, service_name: 'AME-600 Paqueteria' });
    expect(result.events!.every((event) => !event.time)).toBe(true);
    const text = JSON.stringify(result);
    for (const kept of ['0000000000000-01', '20130501572', 'digitalizado', 'MEDELLIN']) expect(text, kept).not.toContain(kept);
  });

  it('stages every code and wording its statuses.json records, and a platform arrival under the creation code by its detail', () => {
    for (const { code, wording, stage } of statuses.entries) expect(statusMap.stage(code ?? null, wording), wording).toBe(stage);
    expect(statusMap.stage('E100', 'envío creado - ingreso a plataforma cali manifiesto 1')).toBe('in_transit');
    expect(statusMap.stage('N4095', 'envio retenido por solicitud del cliente')).toBeUndefined();
    const delivered = parseGleGuide(withRows(row('E300', 'ENTREGADO', 'ENTREGA EFECTIVA', '2022/10/01 03:05:00 PM')
      + row('E200', 'EN TRANSITO', 'MANIFIESTO 1', '2022/09/30 07:54:00 PM')), GUIDE_NUMBER);
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_update_local: '2022-10-01T15:05:00' });
  });

  it('gives the partner\'s guide and the town, and the committed day until the parcel is there or scanned past it', () => {
    const result = parseGleGuide(found, GUIDE_NUMBER);
    expect(result).toMatchObject({ delivery_tracking_number: '222601467741', receiver_address: 'SAN GIL (SNR)' });
    expect(result).not.toHaveProperty('delivery_carrier');
    expect(viewerText(result)).not.toContain('SAN GIL');
    const bare = parseGleGuide(found.replace(/ALDIA LOGISTICA <b>222601467741<\/b>/, '').replace('SAN GIL (SNR)', ''), GUIDE_NUMBER);
    expect(bare).not.toHaveProperty('delivery_tracking_number');
    expect(bare).not.toHaveProperty('receiver_address');
    for (const rows of [row('E300', 'ENTREGADO', 'ENTREGA EFECTIVA', '2022/10/01 03:05:00 PM'), row('E200', 'EN TRANSITO', 'MANIFIESTO 1', '2022/10/04 07:54:00 PM')]) {
      expect(parseGleGuide(withRows(rows), GUIDE_NUMBER).expected_delivery).toBeNull();
    }
  });

  it('leaves out a stray row dated before the guide was created', () => {
    const result = parseGleGuide(withRows(row('E200', 'EN TRANSITO', 'MANIFIESTO 1', '2022/09/30 07:54:00 PM')
      + row('E200', 'EN TRANSITO', '', '2017/02/24 04:35:00 PM')), GUIDE_NUMBER);
    expect(result.events!.map((event) => event.local_time)).toEqual(['2022-09-30T19:54:00']);
    expect(parseGleGuide(found, GUIDE_NUMBER).events!.some((event) => event.local_time!.startsWith('2017'))).toBe(false);
  });

  it('reads the page\'s wording for an unknown guide as not found, a guide without scans as no history, and another guide as inconclusive', () => {
    expect(() => parseGleGuide(missing, '99999999990')).toThrow(expect.objectContaining({ kind: 'not_found' }));
    expect(() => parseGleGuide(found, '20130499801')).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseGleGuide(withRows(''), GUIDE_NUMBER)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    for (const body of ['<html><body></body></html>', missing.replace('No existe o no se encuentra la guía', 'Error'),
      found.replace('aGiLE <b>', 'GUIA <b>'), withRows(row('E200', 'EN TRANSITO', 'X', '30/09/2022 19:54')),
      withRows(row('E200', 'EN TRANSITO', 'X', '2022/02/30 07:54:00 PM')), withRows('<div class="row rastreoEstadosInfo"><div>E200</div></div>')]) {
      expect(() => parseGleGuide(body, GUIDE_NUMBER), body.slice(firstRow, firstRow + 80)).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('opens the guide page as tracking links do, and treats another HTTP answer as an unavailable tracker', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response(found, { status: 200 }));
    await expect(adapter(environment(fetcher)).track({ number: GUIDE_NUMBER })).resolves.toMatchObject({ current_stage: 'in_transit' });
    await expect(adapter(environment(fetcher)).recognize!(GUIDE_NUMBER)).resolves.toMatchObject({ known: true });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe(`${GUIDE}?guia=${GUIDE_NUMBER}`);
    expect(init).toMatchObject({ method: 'GET' });
    const unknown = vi.fn<typeof fetch>().mockImplementation(async () => new Response(missing, { status: 200 }));
    const tracker = adapter(environment(unknown));
    await expect(tracker.track({ number: '99999999990' })).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.recognize!('99999999990')).resolves.toEqual({ known: false });
    for (const number of ['2013049;9800', 'ABCDEFGH', '12345']) {
      await expect(tracker.track({ number }), number).rejects.toMatchObject({ kind: 'invalid_input' });
    }
    const throttled = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 429 }));
    await expect(adapter(environment(throttled)).track({ number: GUIDE_NUMBER })).rejects.toMatchObject({ kind: 'rate_limited' });
    const login = vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 302, headers: { Location: '/GLEWeb/Account/Login' } }));
    await expect(adapter(environment(login)).track({ number: GUIDE_NUMBER })).rejects.toMatchObject({ kind: 'transport' });
  });
});

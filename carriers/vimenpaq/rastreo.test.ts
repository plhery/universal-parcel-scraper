import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { LOS_DORADOS_CARGO } from '../los-dorados-cargo/adapter.js';
import numbers from '../los-dorados-cargo/numbers.json' with { type: 'json' };
import {
  controlboxPageText, controlboxRastreoAdapter, controlboxRastreoUrl, controlboxStatusMap, ControlboxRastreoTracker,
  parseControlboxRastreo, type ControlboxRastreoTenant,
} from './rastreo.js';

const bytes = (name: string) => readFileSync(new URL(`./fixtures/${name}.html`, import.meta.url));
// The Los Dorados page is Latin-1, the DPS page Latin-1 under an ASP error, the generic host's UTF-8 with Latin-1 comments.
const page = (name: string) => controlboxPageText(bytes(name));
const DELIVERED = numbers.records[0]!.number;
const SHIPPED = /class="color-blue-grey">([^<]+)</.exec(page('rastreo-found-500'))![1]!.trim();
// The made-up number the not-found fixtures were asked for.
const UNKNOWN = 'ZZNOTAGUIDE0000';
const TENANT: ControlboxRastreoTenant = {
  carrier: 'controlbox-test', provider: 'ControlBox Test', base: 'https://cbone.controlbox.net/TEST/cbone/app/rastreo/',
  statusMap: controlboxStatusMap([]),
};
const reply = (body: BodyInit, status = 200, headers: HeadersInit = { 'Content-Type': 'text/html' }) => new Response(body, { status, headers });

describe('ControlBox tracking form', () => {
  it('reads a found Latin-1 page newest first, with clocks to the second or the day and the firm’s stages', () => {
    const result = parseControlboxRastreo(page('rastreo-found'), DELIVERED.toLowerCase(), LOS_DORADOS_CARGO);
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', current_stage_source: 'carrier_map',
      last_status_text: 'ENTREGADA', last_update: null, last_update_local: '2024-06-12T12:58:48', expected_delivery: null });
    expect(result.events).toHaveLength(12);
    expect(result.events?.slice(0, 3)).toEqual([
      { local_time: '2024-06-12T12:58:48', description: 'ENTREGADA', stage: 'delivered', stage_source: 'carrier_map' },
      { local_time: '2024-06-12', description: 'EN REPARTO', stage: 'out_for_delivery', stage_source: 'carrier_map' },
      { local_time: '2024-06-12T08:20:23', description: 'EN CONSOLIDADO', stage: 'in_transit', stage_source: 'carrier_map' },
    ]);
    expect(result.events?.at(-1)).toEqual({ local_time: '2024-06-01T10:21:20', description: 'AEROLINEA', stage: 'in_transit', stage_source: 'carrier_map' });
    expect(result.events?.find((event) => event.description === 'ENTR ADUANA')).toMatchObject({ local_time: '2024-06-08', stage: 'customs' });
    // The card gives pounds: "Peso: 19 Lb".
    expect(result.weight_kg).toBe(8.618);
    expect(parseControlboxRastreo(page('rastreo-found').replace('19 Lb', '19'), DELIVERED, LOS_DORADOS_CARGO)).not.toHaveProperty('weight_kg');
    // The comments and pieces stay unread.
    expect(JSON.stringify(result)).not.toMatch(/sin novedad|cons#|Bolsa|PEREIRA/i);
  });

  it('reads a found page served as HTTP 500 above an ASP error, staging rows the map lacks by the shared wording rules', () => {
    const result = parseControlboxRastreo(page('rastreo-found-500'), SHIPPED, TENANT, 500);
    expect(result.events?.map((event) => [event.local_time, event.description, event.stage])).toEqual([
      ['2022-12-22', 'EN DISTRIBUCION ZONA 1 - LA CEIBA Y ALREDEDORES', undefined],
      ['2022-12-20', 'EN BODEGA DE SAN PEDRO SULA / IN SAN PEDRO S WHAREHOUSE', undefined],
      ['2022-12-14', 'DENTRO DE CONTENEDOR EN TRANSITO / IN TRANSIT', 'in_transit'],
      ['2022-12-06', 'DENTRO DE CONTENEDOR EN TRANSITO / IN TRANSIT', 'in_transit'],
      ['2022-12-05', 'DENTRO DE CONTENEDOR EN TRANSITO / IN TRANSIT', 'in_transit'],
      ['2022-12-03T09:30:55', 'CARGADA LISTA PARA SALIDA / LOADED READY FOR DEPARTURE', 'in_transit'],
    ]);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'EN DISTRIBUCION ZONA 1 - LA CEIBA Y ALREDEDORES',
      last_update_local: '2022-12-22' });
  });

  it('reads the missing-guide box as not found, on HTTP 200 or 500, with or without accents', () => {
    for (const [name, status] of [['rastreo-not-found', 200], ['rastreo-not-found-500', 500]] as const) {
      expect(() => parseControlboxRastreo(page(name), UNKNOWN, TENANT, status), name).toThrow(expect.objectContaining({ kind: 'not_found' }));
    }
    expect(page('rastreo-not-found')).toContain('Guía no encontrada');
    expect(page('rastreo-not-found-500')).toContain('no hay guías relacionadas a este número de tracking');
  });

  it('takes no answer for another number', () => {
    expect(() => parseControlboxRastreo(page('rastreo-not-found'), 'ZZNOTAGUIDE0001', TENANT))
      .toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseControlboxRastreo(page('rastreo-found'), SHIPPED, TENANT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // A prefix or a longer number is another number.
    expect(() => parseControlboxRastreo(page('rastreo-found'), `${DELIVERED}1`, TENANT)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('reads the row markup and the not-found wording the scripts and comments hold as no answer', () => {
    const scripts = page('rastreo-not-found-500').replace(/<div class="page-error-box">[\s\S]*?Volver al inicio<\/a>/, '');
    expect(scripts).toMatch(/Guia no encontrada/);
    expect(scripts).toMatch(/widget-activity-item/);
    expect(() => parseControlboxRastreo(scripts, UNKNOWN, TENANT, 500)).toThrow(expect.objectContaining({ kind: 'transport', status: 500 }));
    expect(() => parseControlboxRastreo(scripts, UNKNOWN, TENANT, 200)).toThrow(expect.objectContaining({ kind: 'schema' }));
    const hidden = `<html><body><!-- <h2>Guia no encontrada</h2> --><script>var t = '<p class="color-blue-grey">${UNKNOWN}</p>';</script></body></html>`;
    expect(() => parseControlboxRastreo(hidden, UNKNOWN, TENANT)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });

  it('fails a changed guide page instead of reading part of it', () => {
    const found = page('rastreo-found');
    const cases: [string, string][] = [
      ['count', found.replace(/(id="spnCantStatus"[^>]*>)12</, '$111<')],
      ['no count', found.replace(/<span id="spnCantStatus"[^>]*>12<\/span>/, '')],
      ['day first', found.replace('6/12/2024 12:58:48 PM', '31/5/2024 12:58:48 PM')],
      ['hour', found.replace('6/12/2024 12:58:48 PM', '6/12/2024 13:58:48 PM')],
      ['ISO clock', found.replace('6/12/2024 12:58:48 PM', '2024-06-12 12:58:48')],
      ['no wording', found.replace(/(color:Black">)ENTREGADA\s*</, '$1<')],
      ['two guides', found.replace('<header class="title">', `<p class="color-blue-grey">${DELIVERED}</p><header class="title">`)],
      ['guide and box', found.replace('<header class="title">', '<h2>Guia no encontrada</h2><header class="title">')],
    ];
    for (const [name, changed] of cases) {
      expect(changed, name).not.toBe(found);
      expect(() => parseControlboxRastreo(changed, DELIVERED, LOS_DORADOS_CARGO), name).toThrow(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads a guide with no rows as no history, and a browser check as a challenge', () => {
    const empty = page('rastreo-found').replace(/(<div id="StatusExt">\s*<\/div>)[\s\S]*?(?=<\/div>\s*<\/section>)/, '$1')
      .replace(/(id="spnCantStatus"[^>]*>)12</, '$10<');
    expect(() => parseControlboxRastreo(empty, DELIVERED, LOS_DORADOS_CARGO)).toThrow(expect.objectContaining({ name: 'NoHistoryError' }));
    const check = '<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
    expect(() => parseControlboxRastreo(check, UNKNOWN, TENANT, 403)).toThrow(expect.objectContaining({ kind: 'challenge' }));
  });

  it('decodes each UTF-8 sequence as UTF-8 and every other byte as Windows-1252', () => {
    const mixed = Uint8Array.from([0x47, 0x75, 0xC3, 0xAD, 0x61, 0x20, 0x47, 0x75, 0xED, 0x61, 0x20, 0x93, 0x78, 0x94, 0x20, 0x9D]);
    expect(controlboxPageText(mixed)).toBe('Guía Guía “x” \u009D');
    expect(controlboxPageText(new TextEncoder().encode('Envío ÉXITO ✓'))).toBe('Envío ÉXITO ✓');
  });

  it('posts the whole number in capitals once through the supplied transport, with the caller’s signal', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => reply(bytes('rastreo-found')));
    const result = await new ControlboxRastreoTracker(LOS_DORADOS_CARGO, { fetcher, recorder: NOOP_RECORDER, userAgent: 'SyntheticHost/1.0' })
      .fetch(` ${DELIVERED.toLowerCase()} `, { budgetMs: 1000.5 });
    expect(result.current_stage).toBe('delivered');
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toBe('https://losdorados.controlbox.net/app/rastreo/rastreo.asp');
    expect(init).toMatchObject({ method: 'POST', body: `nrogui=${DELIVERED}&Submit=Buscar&ffw=00001`, redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: LOS_DORADOS_CARGO.base, 'User-Agent': 'SyntheticHost/1.0' } });
    expect(init!.signal).toBeInstanceOf(AbortSignal);
  });

  it('reads a redirect, a missing form or a server failure without the page as transport failures', async () => {
    const carrier = (response: () => Response) => controlboxRastreoAdapter(TENANT)({
      fetcher: vi.fn<typeof fetch>().mockImplementation(async () => response()), recorder: NOOP_RECORDER, env: {}, trawl: null, browserExecutablePath: null,
    });
    // A firm whose subscription lapsed is sent to the start page.
    const lapsed = () => reply('', 302, { Location: 'index.asp?err=pay' });
    for (const response of [lapsed, () => reply('Not Found', 404), () => reply('<html><body>Server Error</body></html>', 500)]) {
      await expect(carrier(response).track({ number: UNKNOWN })).rejects.toMatchObject({ kind: 'transport' });
    }
    await expect(carrier(() => reply(bytes('rastreo-not-found-500'), 500)).recognize!(UNKNOWN)).resolves.toEqual({ known: false });
  });

  it('asks only an HTTPS form address', () => {
    expect(controlboxRastreoUrl(TENANT)).toBe('https://cbone.controlbox.net/TEST/cbone/app/rastreo/rastreo.asp');
    for (const base of ['http://cbone.controlbox.net/TEST/cbone/app/rastreo/', 'https://cbone.controlbox.net/TEST/cbone/app/',
      'https://cbone.controlbox.net/TEST/cbone/app/rastreo/?I=2']) {
      expect(() => controlboxRastreoUrl({ ...TENANT, base }), base).toThrow(TypeError);
    }
  });

  it('maps a recorded wording in any case and spacing, and nothing a code comes with', () => {
    const map = controlboxStatusMap([{ wording: 'EN REPARTO', stage: 'out_for_delivery' }]);
    expect(map.stage(null, ' en  reparto ')).toBe('out_for_delivery');
    expect(map.stage('1', 'EN REPARTO')).toBeUndefined();
    expect(map.stage(null, 'EN BODEGA')).toBeUndefined();
  });
});

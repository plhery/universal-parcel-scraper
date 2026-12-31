import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { describe, expect, it, vi } from 'vitest';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { sameInstantIdentityPolicy } from '../../core/catalog/eventIdentity.js';
import { statusMapAnswer } from '../../core/catalog/statusMaps.js';
import { viewerText } from '../../testing/viewerText.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { NacexTracker, adapter } from './adapter.js';
import { nacexPlace } from './identity.js';
import { nacexPointHours, normalizeNacexNumber, parseNacex, validateNacexBootstrap } from './parser.js';
import { classifyNacexStatus } from './status.js';
import statuses from './statuses.json' with { type: 'json' };
import { InvalidInputError } from '../../core/errors/index.js';

const NUMBER = '9900/99000002';
const OTHER = '9900/99000003';
const html = readFileSync(new URL('./fixtures/history.html', import.meta.url), 'utf8');
const bootstrap = '<form name="seguimientoFormulario" method="post" action="/seguimientoFormulario.do;jsessionid=synthetic.server:node-route"><input name="agencia_origen"><input name="numero_albaran"></form>';
const negative = '<div class="Z3"><h2>Formulario de Seguimiento</h2><div class="t9">No existe ningún albarán introducido en el sistema cumpliendo los criterios especificados.<br>Consulte con su agencia NACEX más cercana.</div></div>';
const detailPath = (number = NUMBER) => { const [agency, albaran] = number.split('/') as [string, string];
  return '/seguimientoDetalle.do?' + new URLSearchParams({ agencia_origen: agency, numero_albaran: albaran, estado: '1', internacional: '0', externo: 'N', usr: 'null', pas: 'null' }).toString(); };
const response = (body = html, headers: HeadersInit = {}) => new Response(Buffer.from(body, 'latin1'), { headers: { 'Content-Type': 'text/html; charset=ISO-8859-1', ...Object.fromEntries(new Headers(headers)) } });
const freshSession = () => response(bootstrap, { 'Set-Cookie': 'JSESSIONID="synthetic.server:first-route"; Path=/; HttpOnly' });
const redirect = (location = detailPath()) => new Response(null, { status: 302, headers: { Location: location, 'Set-Cookie': 'JSESSIONID=synthetic-second; Path=/; HttpOnly' } });
const edit = (change: (document: ReturnType<typeof load>) => void) => { const $ = load(html); change($); return $.html(); };
const environment = (fetcher: typeof fetch) => ({ fetcher, env: {}, trawl: null, browserExecutablePath: null, recorder: { step() {}, lookup() {} } });

describe('NACEX direct tracking', () => {
  it('projects identity-bound calendar-grouped scans, repeated positions and safe movement localities', () => {
    const result = normalizeCarrierResult(parseNacex(html, NUMBER));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Entregado', last_update: null, signed_by: 'JANE EXAMPLE',
      service_name: 'TEST SERVICE', delivery_note: 'LLAMAR ANTES DE ENTREGAR' });
    expect(viewerText(result)).not.toMatch(/JANE|LLAMAR/);
    expect(parseNacex(html.replace('LLAMAR ANTES DE ENTREGAR', 'INCIDENCIA GESTIONADA'), NUMBER)).not.toHaveProperty('delivery_note');
    expect(result.events).toHaveLength(14);
    expect(result.events?.[0]).toMatchObject({ description: 'Entregado', stage: 'delivered', local_time: '2026-01-16' });
    expect(result.events?.[0]!.location).toBeUndefined();
    expect(result.events?.[1]).toMatchObject({ stage: 'out_for_delivery', location: 'TEST LOCALITY' });
    expect(result.events?.[2]!.stage).toBe('ready_for_pickup');
    // The same scan again, but for its place among the day's scans.
    expect({ ...result.events?.[1], tie_order: 0 }).toEqual({ ...result.events?.[3], tie_order: 0 });
    expect(result.events?.[4]).toMatchObject({ description: 'Cambio de dirección', local_time: '2026-01-15', stage: 'in_transit' });
    expect(result.events?.[5]).toMatchObject({ description: 'Solución de entrega concertada (LLAMAR ANTES DE ENTREGAR)',
      provider_status: 'Solución de entrega concertada', stage: 'in_transit' });
    expect(result.events?.[5]!.location).toBeUndefined();
    expect(result.events?.[6]!.stage).toBe('failed_attempt');
    expect(result.events?.[11]).toMatchObject({ description: 'Notificado', stage: 'accepted', stage_source: 'none' });
    expect(result.events?.[13]).toMatchObject({ description: 'Notificado', stage: 'registered' });
    expect(result.events?.[13]!.stage_source).toBeUndefined();
    // A heading dates its scans to the day: no clock time, offset or instant is invented.
    expect(result.events?.every(event => !event.time && /^\d{4}-\d{2}-\d{2}$/.test(String(event.local_time))
      && !event.provider_time_text && !event.provider_code)).toBe(true);
    expect(result.events?.[13]!.local_time).toBe('2026-01-14');
    expect(result.last_update_local).toBe('2026-01-16');
    expect(result.delivered_at).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain('PRIVATE_SYNTHETIC');
    for (const entry of statuses.entries) expect(classifyNacexStatus(entry.wording)?.stage).toBe(entry.stage);
    for (const word of ['constructor', 'toString', 'Sin estado', 'Será entregado']) expect(classifyNacexStatus(word)).toBeUndefined();
  });

  it('gives the service the detail names in both its layouts, and none when they differ or are empty', () => {
    const second = (service: string) => parseNacex(edit($ => {
      const block = $('.fuente_label').filter((_, node) => $(node).text() === 'Servicio').parent();
      block.after(block.clone().html(`<font class="fuente_label">Servicio</font><br>${service}`));
    }), NUMBER).service_name;
    expect(second('TEST SERVICE')).toBe('TEST SERVICE');
    expect(second('OTHER SERVICE')).toBeUndefined();
    expect(parseNacex(html.replace('<br>TEST SERVICE', '<br>'), NUMBER)).not.toHaveProperty('service_name');
  });

  it('names who took the parcel, from the delivery scan or the signature field', () => {
    const signedBy = (scan: string, signature: string) => parseNacex(edit($ => {
      $('.sg_hist_desc').first().html(`<font class="fuente_titulo_green">Entregado</font>${scan}`);
      $('.fuente_label').filter((_, node) => $(node).text() === 'Firma/sello').parent().html(`<font class="fuente_label">Firma/sello</font><br>${signature}`);
    }), NUMBER).signed_by;
    expect(signedBy('<br>9901 - JANE EXAMPLE', 'J EXAMPLE')).toBe('JANE EXAMPLE');
    expect(signedBy('', 'J EXAMPLE')).toBe('J EXAMPLE');
    // The label cuts a long name the field gives in full.
    expect(signedBy('<br>9901-13 - JANE Q. EXAMPLE SYNT', 'JANE Q. EXAMPLE SYNTHETIC')).toBe('JANE Q. EXAMPLE SYNTHETIC');
    expect(signedBy('<br>9901 - PIN', 'J EXAMPLE')).toBe('J EXAMPLE');
    // An agency's code, a dash, a picture, a stamp or a collection code names nobody.
    for (const [scan, signature] of [['<br>9901 - ', '-'], ['', 'SELLO'], ['<br>9901 - PIN', 'PIN'], ['', 'https://example.invalid/firma.png'], ['', '<img src="firma.png">']]) {
      expect(signedBy(scan!, signature!)).toBeUndefined();
    }
    expect(parseNacex(edit($ => {
      $('#tabla_estado tr').eq(1).children('td').last().text('En reparto');
      $('.sg_hist_desc').first().parent().remove();
    }), NUMBER).signed_by).toBeUndefined();
  });

  it("keeps an incident's note after its label, and the row stored without it", () => {
    const missed = parseNacex(edit($ => {
      $('#tabla_estado tr').eq(1).children('td').last().text('Ausente');
      $('#table_historico').html('<tr><td class="sg_hist_fecha" colspan="2">15 January 2026</td></tr>'
        + '<tr><td class="sg_hist_desc"><b>Ausente</b><br>9901 - PORTAL CERRADO</td></tr><tr><td class="sg_hist_desc"><b>En reparto</b><br>9901 - TEST LOCALITY</td></tr>');
    }), NUMBER);
    expect(missed).toMatchObject({ current_stage: 'failed_attempt', last_status_text: 'Ausente (PORTAL CERRADO)' });
    expect(missed.events?.[0]).toMatchObject({ description: 'Ausente (PORTAL CERRADO)', provider_status: 'Ausente', stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'nacex', providerCode: null, description: 'Ausente (PORTAL CERRADO)' })).toEqual({ kind: 'mapped', stage: 'failed_attempt' });
    expect(statusMapAnswer({ carrier: 'nacex', providerCode: null, description: 'Sin estado (TEST NOTE)' }).kind).toBe('intentional_gap');
    const { matches } = sameInstantIdentityPolicy('nacex', { supportsScanMatching: true })!;
    const stored = { stage: 'failed_attempt', description: 'Ausente', location: '', providerCode: '' };
    expect(matches!({ ...stored, description: 'Ausente (PORTAL CERRADO)' }, stored)).toBe(true);
    expect(matches!({ ...stored, description: 'Contacta con agencia (PORTAL CERRADO)' }, stored)).toBe(false);
    expect(matches!({ ...stored, description: 'Ausente (PORTAL CERRADO)' }, { ...stored, location: 'TEST LOCALITY' })).toBe(false);
    expect(matches!(stored, stored)).toBe(false);
  });

  it('reads headings in Spanish as well as English', () => {
    const body = edit($ => $('.sg_hist_fecha').each((index, node) => { $(node).text(['16 enero 2026', '15 ENERO 2026', '14 Septiembre 2026'][index]!); }));
    expect([...new Set(parseNacex(body, NUMBER).events?.map(event => event.local_time))]).toEqual(['2026-01-16', '2026-01-15', '2026-09-14']);
    for (const text of ['16 constructor 2026', '16 de enero de 2026', '16/01/2026']) {
      const event = parseNacex(edit($ => $('.sg_hist_fecha').first().text(text)), NUMBER).events?.[0];
      expect(event).toMatchObject({ provider_time_text: text });
      expect(event?.local_time).toBeUndefined();
    }
  });

  it('times the delivery and keeps the estimate from the block above the history', () => {
    const block = (heading: string, date: string, label: string, clock: string, part = 'fecha_entrega') => `<div class="sg_fondo_estado">${heading}<br>`
      + `<div class="text_capitalize ${part}"><div><span>Friday</span><br><font size="+1"> ${date}</font></div></div>`
      + `<div class="div_hr_vertical"><hr class="hr_vertical"></div><div class="${part}"><div><span>${label}</span><br><font size="+1"> ${clock}</font></div></div></div>`;
    const delivered = (markup: string) => parseNacex(edit($ => { $('#tabla_estado').after(markup); }), NUMBER);
    const result = normalizeCarrierResult(delivered(block('FECHA DE ENTREGA', '16/01', 'Hora entrega', '17:02')));
    expect(result).toMatchObject({ status: 'delivered', last_update_local: '2026-01-16T17:02:00' });
    expect(result.events?.[0]).toMatchObject({ stage: 'delivered', local_time: '2026-01-16T17:02:00' });
    expect(result.events?.slice(1).every(event => /^\d{4}-\d{2}-\d{2}$/.test(String(event.local_time)))).toBe(true);
    expect(result.expected_delivery ?? undefined).toBeUndefined();
    expect(result.delivered_at).toBeUndefined();
    // No place names a zone: the delivery takes the home clock of NACEX's first country.
    expect(dateLocalClocks('nacex', result).events?.[0]).toMatchObject({ local_time: '2026-01-16T17:02:00', time_zone: 'Europe/Madrid', time_zone_basis: 'carrier' });
    // The time binds only to a delivery on the block's day, in its delivered form.
    for (const markup of [block('FECHA DE ENTREGA', '15/01', 'Hora entrega', '17:02'), block('FECHA DE ENTREGA', '16/01', 'Hora máxima', '17:02'),
      block('FECHA DE ENTREGA', '16/01', 'Hora entrega', '25:00'), block('FECHA DE ENTREGA', '16-01', 'Hora entrega', '17:02'),
      block('FECHA', '16/01', 'Hora entrega', '17:02'), block('FECHA DE ENTREGA', '16/01', 'Hora entrega', '17:02').repeat(2)]) {
      expect(delivered(markup).events?.[0]!.local_time).toBe('2026-01-16');
    }
    const progress = (date: string, newest = '15 January 2026', status = 'En reparto', part = 'fecha_objetivo', before: [day: string, label: string, note: string][] = []) => parseNacex(edit($ => {
      $('#tabla_estado').after(block('FECHA ESTIMADA DE ENTREGA', date, 'Hora máxima', '19:00', part));
      $('#tabla_estado tr').eq(1).children('td').last().text(status);
      $('#table_historico').html(`<tr><td class="sg_hist_fecha" colspan="2">${newest}</td></tr>`
        + `<tr><td class="sg_hist_desc"><b>${status}</b><br>9901 - TEST LOCALITY</td></tr>`
        + before.map(([day, label, note]) => `<tr><td class="sg_hist_fecha" colspan="2">${day}</td></tr><tr><td class="sg_hist_desc"><b>${label}</b><br>${note}</td></tr>`).join(''));
    }), NUMBER);
    expect(progress('15/01')).toMatchObject({ status: 'out_for_delivery', expected_delivery: '2026-01-15', last_update_local: '2026-01-15' });
    expect(progress('15/01').events?.[0]!.local_time).toBe('2026-01-15');
    expect(progress('19/01').expected_delivery).toBe('2026-01-19');
    expect(progress('02/01', '31 December 2026').expected_delivery).toBe('2027-01-02');
    // The page keeps an estimate the history has passed, and so does a parcel nobody delivered yet, an open incident's
    // too; one that waits at a point has arrived.
    expect(progress('14/01').expected_delivery).toBe('2026-01-14');
    expect(progress('14/01', undefined, 'Contacta con agencia')).toMatchObject({ current_stage: 'exception', expected_delivery: '2026-01-14' });
    expect(progress('14/01', undefined, 'Disponible en punto NACEX').expected_delivery).toBeUndefined();
    expect(progress('16/01', undefined, 'Disponible en punto NACEX').expected_delivery).toBe('2026-01-16');
    expect(progress('31/02').expected_delivery).toBeUndefined();
    expect(progress('15/01', undefined, undefined, 'fecha_entrega').expected_delivery).toBeUndefined();
    // An incident closed without success keeps the estimate it missed, which no longer holds.
    expect(progress('15/01', undefined, 'Solucionado sin OK')).toMatchObject({ status: 'exception', current_stage: 'exception' });
    expect(progress('15/01', undefined, 'Solucionado sin OK').expected_delivery).toBeUndefined();
    // The day of a missed visit, of the arrival at a point or of a delivery taken back is over, also once the parcel moves again; on its way back none holds.
    for (const label of ['Ausente', 'Disponible en punto NACEX', 'Solucionado sin OK', 'Entregado']) {
      const next = (date: string) => progress(date, '16 January 2026', 'En tránsito', undefined, [['15 January 2026', label, '9901']]);
      expect(next('15/01'), label).toMatchObject({ current_stage: 'in_transit' });
      for (const date of ['14/01', '15/01']) expect(next(date), `${label} ${date}`).not.toHaveProperty('expected_delivery');
      expect(next('19/01').expected_delivery, label).toBe('2026-01-19');
    }
    for (const date of ['14/01', '15/01']) expect(progress(date, undefined, 'Ausente'), date).not.toHaveProperty('expected_delivery');
    expect(progress('19/01', undefined, 'Ausente')).toMatchObject({ current_stage: 'failed_attempt', expected_delivery: '2026-01-19' });
    for (const date of ['14/01', '19/01']) {
      expect(progress(date, '16 January 2026', 'En tránsito', undefined, [['15 January 2026', 'Solucionado sin OK', '9901 - Devuelto']]), date).not.toHaveProperty('expected_delivery');
    }
  });

  it('validates composite input and both summary and expanded detail identity', () => {
    expect(normalizeNacexNumber('9900 / 99000002')).toBe(NUMBER);
    for (const number of ['', '123', '990099000002', '9900/9900002', '9900/990000002', NUMBER + '?', 'ABCD/99000002']) expect(() => normalizeNacexNumber(number)).toThrow(InvalidInputError);
    for (const body of [edit($ => $('#tabla_estado tr').first().children('td').last().text(OTHER)),
      edit($ => $('#tabla_estado').clone().appendTo('body')), edit($ => $('#table_historico').clone().appendTo('body')),
      edit($ => $('.fuente_label').filter((_,n) => $(n).text() === 'Agencia origen').first().parent().append('9')),
      edit($ => $('.fuente_label').filter((_,n) => $(n).text() === 'Nº Albarán').parent().remove()),
      edit($ => $('#tabla_estado tr').eq(1).children('td').first().text('Different field'))]) {
      expect(() => parseNacex(body, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('uses only the explicit scoped no-shipment page, never a hidden phrase or empty guest summary', () => {
    expect(() => parseNacex(negative, NUMBER)).toThrowError(expect.objectContaining({ kind: 'not_found' }));
    for (const body of [bootstrap + negative.replace('class="Z3"', 'class="hidden"'), '<html>Maintenance</html>',
      negative.replace('No existe ningún albarán', 'Servicio no disponible'), edit($ => $('#table_historico').remove())]) {
      expect(() => parseNacex(body, NUMBER)).toThrow();
      expect(() => parseNacex(body, NUMBER)).not.toThrowError(expect.objectContaining({ kind: 'not_found' }));
    }
  });

  it('keeps unknown current wording and unresolved newest date labels without deriving older delivery', () => {
    for (const clock of ['', 'Tomorrow', '31 February 2026']) {
      const body = edit($ => {
        $('#tabla_estado tr').eq(1).children('td').last().text('Nuevo estado');
        $('.sg_hist_fecha').first().text(clock);
        $('.sg_hist_desc').first().children('font').text('Nueva gestión');
        $('.sg_hist_desc').eq(1).children('b').text('Entregado');
      });
      const result = parseNacex(body, NUMBER);
      expect(result).toMatchObject({ status: 'unknown', last_status_text: 'Nuevo estado', last_update: null });
      expect(result.current_stage).toBeUndefined();
      expect(result.delivered_at).toBeUndefined();
      expect(result.events?.[0]!.description).toBe('Nueva gestión (JANE EXAMPLE)');
      expect(result.events?.[0]!.provider_time_text).toBe(clock || undefined);
      expect(result.events?.[0]!.local_time).toBeUndefined();
      expect(result.last_update_local).toBeUndefined();
    }
  });

  it('stages incident handling, keeps a notice on the stage before it and drops pickup point codes from labels', () => {
    const history = (summary: string, rows: string[]) => edit($ => {
      $('#tabla_estado tr').eq(1).children('td').last().text(summary);
      $('#table_historico').html('<tr><td class="sg_hist_fecha" colspan="2">15 January 2026</td></tr>'
        + rows.map(row => `<tr><td class="sg_hist_desc">${row}</td></tr>`).join(''));
    });
    const notice = parseNacex(history('Sin estado', ['<b>Sin estado</b>: TEST NOTE', '<b>Ausente</b>', '<b>En reparto</b><br>9901 - TEST LOCALITY',
      '<b>Notificado</b><br>TEST ORIGIN', '<b>Aceptada</b><br>9900 - TEST ORIGIN', '<b>Notificado</b><br>TEST ORIGIN']), NUMBER);
    expect(notice).toMatchObject({ status: 'exception', current_stage: 'failed_attempt', last_status_text: 'Sin estado (TEST NOTE)' });
    expect(notice.events?.map(event => [event.stage, event.stage_source])).toEqual([['failed_attempt', 'none'], ['failed_attempt', undefined],
      ['out_for_delivery', undefined], ['accepted', 'none'], ['accepted', undefined], ['registered', undefined]]);
    expect(parseNacex(history('Notificado', ['<b>Notificado</b><br>TEST ORIGIN']), NUMBER)).toMatchObject({ status: 'pending', current_stage: 'registered' });
    const incident = parseNacex(history('Solucionado sin OK', ['<b>Solucionado sin OK</b><br>9901 - TEST NOTE',
      '<b>Solución de entrega en punto (9901-123)</b>', '<b>Solución de entrega concertada</b><br>9901 - TEST NOTE',
      '<b>Contacta con agencia (9901)</b>', '<b>En reparto</b><br>9901 - TEST LOCALITY']), NUMBER);
    expect(incident).toMatchObject({ status: 'exception', current_stage: 'exception', last_status_text: 'Solucionado sin OK (TEST NOTE)' });
    expect(incident.events?.map(event => [event.provider_status, event.stage, event.location])).toEqual([
      ['Solucionado sin OK', 'exception', undefined], ['Solución de entrega en punto', 'in_transit', undefined],
      ['Solución de entrega concertada', 'in_transit', undefined], ['Contacta con agencia', 'exception', undefined],
      ['En reparto', 'out_for_delivery', 'TEST LOCALITY']]);
    // A label with a comma, the agency's handling of a missed round, is a scan like the others.
    const delayed = parseNacex(history('Entregado', ['<b>Entregado</b><br>TEST RECIPIENT', '<b>Solución de entrega concertada</b>',
      '<b>Gestión de servicio, posible demora</b>', '<b>En reparto</b><br>9901 - TEST LOCALITY']), NUMBER);
    expect(delayed.events?.map(event => [event.provider_status, event.stage])).toEqual([['Entregado', 'delivered'],
      ['Solución de entrega concertada', 'in_transit'], ['Gestión de servicio, posible demora', 'in_transit'], ['En reparto', 'out_for_delivery']]);
    expect(parseNacex(history('Gestión de servicio, posible demora', ['<b>Gestión de servicio, posible demora</b>',
      '<b>En reparto</b><br>9901 - TEST LOCALITY']), NUMBER)).toMatchObject({ current_stage: 'in_transit', last_status_text: 'Gestión de servicio, posible demora' });
    expect(parseNacex(history('Cambio de dirección (9901)', ['<b>Cambio de dirección (9901)</b>', '<b>En reparto</b><br>9901 - TEST LOCALITY']), NUMBER))
      .toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Cambio de dirección' });
    const pickup = edit($ => {
      $('#tabla_estado tr').eq(1).children('td').last()
        .html('<font class="fuente_titulo_green">Disponible en punto NACEX (9901-123)</font><a href="#">990001</a>');
      $('#table_historico').html('<tr><td class="sg_hist_fecha" colspan="2">15 January 2026</td></tr>'
        + '<tr><td class="sg_hist_desc"><font class="fuente_titulo_green">Disponible en punto NACEX</font><a href="#">990001</a><br>9901 - TEST LOCALITY</td></tr>');
    });
    expect(parseNacex(pickup, NUMBER)).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup', last_status_text: 'Disponible en punto NACEX' });
  });

  it("reads a platform's town without the \"PLAT\" before it", () => {
    const transit = (locality: string) => parseNacex(edit($ => {
      $('#tabla_estado tr').eq(1).children('td').last().text('En tránsito');
      $('#table_historico').html('<tr><td class="sg_hist_fecha" colspan="2">15 January 2026</td></tr>'
        + `<tr><td class="sg_hist_desc"><b>En tránsito</b><br>9900-12 - ${locality}</td></tr>`);
    }), NUMBER).events?.[0]?.location;
    expect(transit('PLATTESTVILLE')).toBe('TESTVILLE');
    expect(transit('PLAT TEST TOWN')).toBe('TEST TOWN');
    expect(transit('PLATJA D ARO')).toBe('PLATJA D ARO');
    expect(nacexPlace('PLATJAEN')).toBe('JAEN');
    expect(transit('PLAT.TESTVILLE')).toBe('TESTVILLE');
    expect(transit('PLAT. TEST TOWN')).toBe('TEST TOWN');
  });

  it('gives a town in whole where NACEX cuts its name short, on the row stored with the cut one', () => {
    for (const [cut, town] of [['PLATBARCELON', 'BARCELONA'], ['PAÇOS DE FERREI', 'PAÇOS DE FERREIRA'], ['VIANA DO CASTEL', 'VIANA DO CASTELO']] as const) {
      expect(nacexPlace(cut)).toBe(town);
      expect(nacexPlace(town)).toBe(town);
    }
    const { matches } = sameInstantIdentityPolicy('nacex', { supportsScanMatching: true })!;
    const stored = { stage: 'in_transit', description: 'En tránsito', location: 'BARCELON', providerCode: '' };
    expect(matches!({ ...stored, location: 'BARCELONA' }, stored)).toBe(true);
    expect(matches!({ ...stored, location: 'VALENCIA' }, { ...stored, location: 'PLAT. VALENCIA' })).toBe(true);
    expect(matches!({ ...stored, location: 'VALENCIA' }, stored)).toBe(false);
  });

  it("keeps NACEX's own word for a delivery, and no empty brackets where a note links an agency", () => {
    const closed = (note: string) => parseNacex(edit($ => {
      $('#tabla_estado tr').eq(1).children('td').last().text('Solucionado sin OK');
      $('#table_historico').html('<tr><td class="sg_hist_fecha" colspan="2">15 January 2026</td></tr>'
        + `<tr><td class="sg_hist_desc"><b>Solucionado sin OK</b><br>${note}</td></tr><tr><td class="sg_hist_desc"><b>En reparto</b><br>9901 - TEST LOCALITY</td></tr>`);
    }), NUMBER).events?.[0];
    expect(closed('9901 - Contacta con agencia (<a href="#">9901</a>)')).toMatchObject({ description: 'Solucionado sin OK (Contacta con agencia)', stage: 'exception' });
    expect(closed('9901 - Contacta con agencia (<a href="#">9901</a>)')).not.toHaveProperty('return_state');
    // An incident closed with the parcel sent back.
    expect(closed('9901 - Devuelto')).toMatchObject({ description: 'Solucionado sin OK (Devuelto)', stage: 'exception', return_state: 'under_way' });
    const { matches } = sameInstantIdentityPolicy('nacex', { supportsScanMatching: true })!;
    const delivered = { stage: 'delivered', description: 'Entregado', location: '', providerCode: '' };
    expect(matches!(delivered, { ...delivered, description: 'Delivered' })).toBe(true);
    expect(matches!({ ...delivered, stage: 'in_transit', description: 'En tránsito' }, { ...delivered, description: 'Delivered' })).toBe(false);
    const incident = { stage: 'exception', description: 'Solucionado sin OK (Contacta con agencia)', location: '', providerCode: '' };
    expect(matches!(incident, { ...incident, description: 'Solucionado sin OK (Contacta con agencia ( ))' })).toBe(true);
  });

  it('registers a shipment booked through the web channel until its first movement', () => {
    const history = (summary: string, rows: string[]) => edit($ => {
      $('#tabla_estado tr').eq(1).children('td').last().text(summary);
      $('#table_historico').html('<tr><td class="sg_hist_fecha" colspan="2">15 January 2026</td></tr>'
        + rows.map(row => `<tr><td class="sg_hist_desc">${row}</td></tr>`).join(''));
    });
    const booked = parseNacex(history('Notificado', ['<b>Notificado</b>', '<b>Aceptada</b><br>9900 - WEB']), NUMBER);
    expect(booked).toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Notificado' });
    expect(booked.events?.map(event => [event.provider_status, event.stage, event.stage_source, event.location]))
      .toEqual([['Notificado', 'registered', 'none', undefined], ['Aceptada', 'registered', undefined, undefined]]);
    expect(parseNacex(history('Aceptada', ['<b>Aceptada</b><br>9900 - WEB', '<b>Notificado</b>']), NUMBER))
      .toMatchObject({ status: 'pending', current_stage: 'registered', last_status_text: 'Aceptada' });
    const moving = parseNacex(history('En tránsito', ['<b>En tránsito</b><br>9900 - TEST ORIGIN', '<b>Notificado</b>', '<b>Aceptada</b><br>9900 - WEB']), NUMBER);
    expect(moving).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' });
    expect(moving.events?.map(event => event.stage)).toEqual(['in_transit', 'registered', 'registered']);
    expect(parseNacex(history('Aceptada', ['<b>Aceptada</b><br>9900 - TEST ORIGIN']), NUMBER))
      .toMatchObject({ status: 'in_transit', current_stage: 'accepted', events: [{ stage: 'accepted', location: 'TEST ORIGIN' }] });
  });

  it('reads the newest labelled scan when an empty newest row leaves the summary empty', () => {
    const history = (summary: string, rows: string[]) => edit($ => {
      $('#tabla_estado tr').eq(1).children('td').last().html(summary);
      $('#table_historico').html('<tr><td class="sg_hist_fecha" colspan="2">15 January 2026</td></tr>'
        + rows.map(row => `<tr><td class="sg_hist_desc">${row}</td></tr>`).join(''));
    });
    const moving = ['<b>En tránsito</b><br>9900-01 - TEST DEPOT', '<b>Aceptada</b><br>9900 - TEST ORIGIN'];
    const blank = parseNacex(history('<b></b>', ['<b></b>', ...moving]), NUMBER);
    expect(blank).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'En tránsito', last_update_local: '2026-01-15' });
    expect(blank.events).toEqual(parseNacex(history('En tránsito', moving), NUMBER).events);
    // An empty summary over a scan with a label, or a malformed one over an empty row, is still a changed page.
    for (const body of [history('', moving), history('<b>???</b>', ['<b></b>', ...moving])]) {
      expect(() => parseNacex(body, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseNacex(history('', ['<b></b>']), NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
  });

  it('rejects a delivered header contradicted by the newest mapped scan, allowing newer administrative rows', () => {
    const contradiction = edit($ => {
      $('.sg_hist_desc').first().children('font').text('En reparto');
      $('.sg_hist_desc').eq(1).children('b').text('Entregado');
    });
    expect(() => parseNacex(contradiction, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    const administrative = edit($ => $('.sg_hist_fecha').first().parent().after('<tr><td class="sg_hist_desc"><b>Notificado</b></td></tr>'));
    expect(parseNacex(administrative, NUMBER)).toMatchObject({ status: 'delivered' });
  });

  it('rejects incomplete history, unsafe labels and administrative-only shells while bounding retained rows', () => {
    for (const body of [edit($ => $('#table_historico tr').first().children('td').attr('colspan', '1')),
      edit($ => $('.sg_hist_desc').first().append('<td>Extra column</td>')),
      edit($ => $('.sg_hist_desc').first().children('font').remove()),
      edit($ => $('.sg_hist_desc').first().append('<b>Another status</b>')),
      edit($ => $('.sg_hist_desc').first().children('font').text('')),
      edit($ => $('#table_historico').html('<tr><td class="unknown">Unexpected content</td></tr>')),
      edit($ => $('#table_historico').append('<tr><td class="sg_hist_desc"><b>En reparto</b></td></tr>'.repeat(501)))]) {
      expect(() => parseNacex(body, NUMBER)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
    expect(() => parseNacex(edit($ => $('#table_historico').empty()), NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    // An empty row between two scans records nothing; a history of empty rows has no scan.
    const blank = parseNacex(edit($ => $('.sg_hist_desc').eq(1).parent().after('<tr><td class="sg_hist_desc"><b></b></td></tr>')), NUMBER);
    expect(blank.events).toEqual(parseNacex(html, NUMBER).events);
    expect(() => parseNacex(edit($ => $('#table_historico').html('<tr><td class="sg_hist_desc"><b></b></td></tr>')), NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseNacex(edit($ => $('#table_historico').html('<tr><td class="sg_hist_desc"><b>Sin estado</b>: TEST NOTE</td></tr>')), NUMBER)).toThrowError(expect.objectContaining({ kind: 'indeterminate' }));
    expect(parseNacex(edit($ => $('#table_historico').append('<tr><td class="sg_hist_desc"><b>En reparto</b></td></tr>'.repeat(120))), NUMBER).events).toHaveLength(100);
  });

  it('requires the current anonymous form shape, with only a same-origin observed target', () => {
    expect(() => validateNacexBootstrap(bootstrap)).not.toThrow();
    for (const body of ['', bootstrap.replace('method="post"', 'method="get"'), bootstrap + bootstrap,
      bootstrap.replace('/seguimientoFormulario.do;jsessionid=synthetic.server:node-route', 'https://other.test/seguimientoFormulario.do'),
      bootstrap.replace('synthetic.server:node-route', 'a'.repeat(257)),
      bootstrap.replace('synthetic.server:node-route', 'synthetic%3Aroute'),
      bootstrap.replace('name="agencia_origen"', 'name="other"')]) {
      expect(() => validateNacexBootstrap(body)).toThrowError(expect.objectContaining({ kind: 'schema' }));
    }
  });

  it('reads the maintenance notice the site shows under HTTP 200 as an outage, not as a changed form', async () => {
    const notice = '<html lang="es"><head><title>Aviso importante: mantenimiento web</title></head><body><h1>Aviso importante: mantenimiento web</h1></body></html>';
    const fetcher = vi.fn<typeof fetch>(async () => response(notice));
    await expect(adapter(environment(fetcher)).track({ number: NUMBER })).rejects.toMatchObject({ kind: 'maintenance' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(() => parseNacex(notice, NUMBER)).toThrowError(expect.objectContaining({ kind: 'maintenance' }));
  });

  it('uses an isolated anonymous cookie with two form fields, one exact redirect and no browser or verification input', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url, init): Promise<Response> => {
      const index = fetcher.mock.calls.length - 1;
      expect(init).toMatchObject({ cache: 'no-store', redirect: 'manual' });
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      const headers = new Headers(init?.headers);
      expect(headers.has('authorization')).toBe(false);
      if (index === 0) { expect(String(url)).toBe('https://www.nacex.es/irSeguimiento.do'); expect(headers.has('cookie')).toBe(false); return freshSession(); }
      if (index === 1) {
        expect(String(url)).toBe('https://www.nacex.es/seguimientoFormulario.do');
        expect(init?.method).toBe('POST');
        expect(String(init?.body)).toBe('agencia_origen=9900&numero_albaran=99000002');
        expect(headers.get('cookie')).toBe('JSESSIONID="synthetic.server:first-route"');
        expect(headers.has('origin')).toBe(false); expect(headers.has('referer')).toBe(false);
        return redirect();
      }
      expect(String(url)).toBe('https://www.nacex.es' + detailPath());
      expect(headers.get('cookie')).toBe('JSESSIONID=synthetic-second');
      return response();
    });
    const instance = adapter(environment(fetcher));
    expect(await instance.track({ number: NUMBER, postcode: 'PRIVATE_SYNTHETIC_POSTCODE' })).toMatchObject({ status: 'delivered' });
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("gives the agency's note beside the incident that holds a parcel as the reason it waits", () => {
    const at = (...scans: [label: string, note: string][]) => parseNacex(edit($ => {
      $('#tabla_estado tr').eq(1).children('td').last().text(scans[0]![0]);
      $('#table_historico').html('<tr><td class="sg_hist_fecha" colspan="2">15 January 2026</td></tr>'
        + scans.map(([label, note]) => `<tr><td class="sg_hist_desc"><b>${label}</b><br>${note}</td></tr>`).join(''));
    }), NUMBER);
    const absent = at(['Ausente', '9901 - PORTAL CERRADO'], ['En reparto', '9901 - TEST LOCALITY']);
    expect(absent).toMatchObject({ current_stage: 'failed_attempt', waiting_reason: 'PORTAL CERRADO' });
    expect(viewerText(absent)).not.toContain('waiting_reason":"');
    // A notice after it leaves the incident standing, and the note is its own.
    expect(at(['Notificado', '9901 - TEST TOWN'], ['Contacta con agencia', '9901 - FALTAN DATOS'])).toMatchObject({ current_stage: 'exception', waiting_reason: 'FALTAN DATOS' });
    expect(at(['Sin estado', ': LIMITE INTENTOS DE ENTREGA EXCEDIDO'], ['Ausente', '9901'])).toMatchObject({ current_stage: 'failed_attempt', waiting_reason: 'LIMITE INTENTOS DE ENTREGA EXCEDIDO' });
    expect(at(['Sin estado', ': ENVIADO SMS/EMAIL A DESTINATARIO'], ['Ausente', '9901'])).not.toHaveProperty('waiting_reason');
    expect(at(['Ausente', '9901'])).not.toHaveProperty('waiting_reason');
    // NACEX's own label beside the incident, a link to the agency on the page, is no reason.
    for (const note of ['Contacta con agencia (<a href="#">9901</a>)', 'Contacta con agencia (9901)']) expect(at(['Solucionado sin OK', note]), note).not.toHaveProperty('waiting_reason');
    expect(at(['Sin estado', ': LIMITE INTENTOS DE ENTREGA EXCEDIDO'], ['Ausente', 'Contacta con agencia (<a href="#">9901</a>)'])).toMatchObject({ waiting_reason: 'LIMITE INTENTOS DE ENTREGA EXCEDIDO' });
    expect(at(['Solucionado sin OK', '9901 - Devuelto'])).not.toHaveProperty('waiting_reason');
    expect(at(['En reparto', '9901 - TEST LOCALITY'], ['Ausente', '9901 - PORTAL CERRADO'])).not.toHaveProperty('waiting_reason');
  });

  it("reads the point's week from its record, Sunday first, on the clock its postcode tells", () => {
    const readAt = new Date('2026-01-16T10:00:00Z');
    const split = [900, 1400, 1700, 2030], short = [930, 1330, 0, 0], none = [0, 0, 0, 0];
    const hours = (horario: unknown, codigoPostal: unknown = '99001') => nacexPointHours({ data: { horario, codigoPostal } }, readAt);
    const both = [['09:00', '14:00'], ['17:00', '20:30']];
    expect(hours([none, split, split, split, split, split, short])).toEqual({ time_zone: 'Europe/Madrid', read_at: '2026-01-16T10:00:00Z',
      week: [both, both, both, both, both, [['09:30', '13:30']], []] });
    expect(hours([none, split, split, split, split, split, none], '35001')!.time_zone).toBe('Atlantic/Canary');
    expect(hours([none, split, split, split, split, split, none], 4000001)!.time_zone).toBe('Europe/Lisbon');
    // A day that can't be read is unknown.
    for (const odd of [null, [900, 1400], [900, 0, 0, 0], [900, 1475, 0, 0], ['900', '1400', 0, 0], 'cerrado']) expect(hours([none, odd, split, split, split, split, none])!.week![0]).toBeNull();
    for (const odd of [undefined, null, {}, [], 'L-V', Array(7).fill(none), Array(7).fill(null)]) expect(hours(odd)).toBeNull();
    expect(hours([none, split, split, split, split, split, none], 'AD500')).toBeNull();
  });

  it("asks for the record of the point a parcel waits at, and answers without it when it fails", async () => {
    const waiting = edit($ => {
      $('#tabla_estado tr').eq(1).children('td').last().text('Disponible en punto NACEX');
      $('.sg_hist_desc').slice(0, 2).parent().remove();
      $('.sg_hist_desc').first().html("<font class='fuente_titulo_green'>Disponible en punto NACEX</font><a onClick='datoshop(9001)' id='shopshop'> 9901-02</a><br>9901 - TEST LOCALITY");
    });
    const record = { codigo: 9001, alias: '9901-02', nombre: 'LIBRERÍA EJEMPLO', direccion: 'CL EJEMPLO, 1', codigoPostal: '99001', poblacion: 'TEST TOWN', horario: [[0, 0, 0, 0], ...Array(5).fill([900, 1400, 1700, 2030]), [0, 0, 0, 0]],
      nif: 'PRIVATE_SYNTHETIC_NIF', contacto: 'PRIVATE_SYNTHETIC_CONTACT', email: 'private@example.test' };
    const track = async (point: () => Response, page = waiting) => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(freshSession()).mockResolvedValueOnce(redirect()).mockResolvedValueOnce(response(page))
        .mockImplementation(async () => point());
      return { result: await adapter(environment(fetcher)).track({ number: NUMBER }), fetcher };
    };
    const { result, fetcher } = await track(() => response(JSON.stringify({ data: record })));
    expect(result).toMatchObject({ current_stage: 'ready_for_pickup', pickup_point: 'LIBRERÍA EJEMPLO\nCL EJEMPLO, 1\n99001 TEST TOWN',
      pickup_hours: { time_zone: 'Europe/Madrid' } });
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_SYNTHETIC|private@/);
    expect(String(fetcher.mock.calls[3]![0])).toBe('https://www.nacex.es/irDatosNacexShop.do?IDENTIFICADOR=9001&tipo=JSON');
    expect(fetcher.mock.calls[3]![1]).toMatchObject({ method: 'POST' });
    // An agency's own counter shows no company name.
    expect((await track(() => response(JSON.stringify({ data: { ...record, alias: '9901-00' } })))).result.pickup_point).toMatch(/^FRANQUICIA NACEX\n/);
    for (const failure of [() => response(''), () => new Response('', { status: 500 }), () => response(JSON.stringify({ data: { ...record, codigo: 9002 } }))]) {
      const answered = (await track(failure)).result;
      expect(answered).toMatchObject({ current_stage: 'ready_for_pickup' });
      expect(answered).not.toHaveProperty('pickup_point');
    }
    // A delivered parcel, and a scan without the link, ask for nothing.
    for (const page of [html, waiting.replace(/<a [^>]*datoshop[^>]*>/i, '<a href="#">')]) expect((await track(() => response(''), page)).fetcher).toHaveBeenCalledTimes(3);
  });

  it('recognizes matching history without ranking calendar days and reports only proven negatives as absent', async () => {
    const positive = vi.fn().mockResolvedValueOnce(freshSession()).mockResolvedValueOnce(redirect()).mockResolvedValueOnce(response());
    const instance = adapter(environment(positive));
    expect(await instance.recognize!('invalid')).toEqual({ known: false });
    expect(positive).not.toHaveBeenCalled();
    expect(await instance.recognize!(NUMBER)).toEqual({ known: true, lastActivityAt: null, lastActivityLocal: '2026-01-16T00:00:00', finished: true });
    const absent = vi.fn().mockResolvedValueOnce(freshSession()).mockResolvedValueOnce(response(negative));
    expect(await adapter(environment(absent as unknown as typeof fetch)).recognize!(NUMBER)).toEqual({ known: false });
    expect(absent).toHaveBeenCalledTimes(2);
    const outage = vi.fn().mockResolvedValueOnce(freshSession()).mockResolvedValueOnce(response('<html>Unavailable</html>'));
    await expect(adapter(environment(outage as unknown as typeof fetch)).recognize!(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' });
  });

  it('follows the redirect to a shipment\'s international detail page, which has the same layout', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(freshSession())
      .mockResolvedValueOnce(redirect(detailPath().replace('internacional=0', 'internacional=1'))).mockResolvedValueOnce(response());
    expect(await new NacexTracker({ fetcher: fetcher as unknown as typeof fetch }).fetch(NUMBER)).toMatchObject({ status: 'delivered' });
    expect(String(fetcher.mock.calls[2]?.[0])).toContain('internacional=1');
  });

  it('rejects different, duplicated, credentialed or unknown redirect parameters before requesting them', async () => {
    const paths = [detailPath(OTHER), detailPath().replace('estado=1', 'estado='), detailPath().replace('internacional=0', 'internacional=2'),
      detailPath().replace('externo=N', 'externo=S'), detailPath().replace('usr=null', 'usr=private'), detailPath().replace('pas=null', 'pas=private'),
      detailPath() + '&agencia_origen=9900', detailPath() + '&other=1', detailPath() + '#fragment',
      'https://other.test' + detailPath(), 'https://user:password@www.nacex.es' + detailPath(),
      '/other.do?' + detailPath().split('?')[1], 'not a URL'];
    for (const location of paths) {
      const fetcher = vi.fn().mockResolvedValueOnce(freshSession()).mockResolvedValueOnce(redirect(location));
      await expect(new NacexTracker({ fetcher: fetcher as unknown as typeof fetch }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'schema' });
      expect(fetcher).toHaveBeenCalledTimes(2);
    }
  });

  it('keeps session jars separate and refuses missing/oversized issued state without leaking it across lookups', async () => {
    for (const cookie of [undefined, 'JSESSIONID=', 'JSESSIONID=' + 'a'.repeat(257), 'JSESSIONID="' + 'a'.repeat(257) + '"', 'JSESSIONID="unterminated', 'JSESSIONID=invalid/value']) {
      const fetcher = vi.fn(async () => response(bootstrap, cookie ? { 'Set-Cookie': cookie } : {})) as unknown as typeof fetch;
      await expect(new NacexTracker({ fetcher }).fetch(NUMBER)).rejects.toBeInstanceOf(Error);
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
    const fetcher = vi.fn().mockResolvedValueOnce(freshSession()).mockResolvedValueOnce(response(negative))
      .mockResolvedValueOnce(freshSession()).mockResolvedValueOnce(response(negative));
    const tracker = new NacexTracker({ fetcher: fetcher as unknown as typeof fetch });
    await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    await expect(tracker.fetch(NUMBER)).rejects.toMatchObject({ kind: 'not_found' });
    expect(new Headers(fetcher.mock.calls[2]![1].headers).has('cookie')).toBe(false);
  });

  it('preserves HTTP failure taxonomy at every phase and limits streaming bodies without retries', async () => {
    for (const [status, kind] of [[404, 'indeterminate'], [410, 'indeterminate'], [403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance']] as const) {
      for (const phase of [0, 1, 2]) {
        const fetcher = vi.fn();
        if (phase > 0) fetcher.mockResolvedValueOnce(freshSession());
        if (phase > 1) fetcher.mockResolvedValueOnce(redirect());
        fetcher.mockResolvedValueOnce(new Response(negative, { status }));
        await expect(new NacexTracker({ fetcher: fetcher as unknown as typeof fetch }).fetch(NUMBER)).rejects.toMatchObject({ kind });
        expect(fetcher).toHaveBeenCalledTimes(phase + 1);
      }
    }
    const fetcher = vi.fn(async () => new Response(new Uint8Array(1_000_001))) as unknown as typeof fetch;
    await expect(new NacexTracker({ fetcher }).fetch(NUMBER)).rejects.toThrow('unexpectedly large');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('honors caller cancellation before and during bootstrap without continuing the session', async () => {
    const immediate = vi.fn(async () => freshSession()) as unknown as typeof fetch;
    await expect(new NacexTracker({ fetcher: immediate }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toBeInstanceOf(Error);
    await expect(new NacexTracker({ fetcher: immediate }).fetch(NUMBER, { budgetMs: 0 })).rejects.toMatchObject({ kind: 'budget' });
    expect(immediate).not.toHaveBeenCalled();
    const controller = new AbortController();
    const waiting = vi.fn(async (_url, init) => {
      await new Promise((_resolve, reject) => { init?.signal?.throwIfAborted(); init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true }); });
      return freshSession();
    }) as unknown as typeof fetch;
    const active = new NacexTracker({ fetcher: waiting }).fetch(NUMBER, { signal: controller.signal });
    controller.abort();
    await expect(active).rejects.toMatchObject({ kind: 'transport' });
    expect(waiting).toHaveBeenCalledTimes(1);
  });

  it('recomputes a fractional whole-lookup deadline and rejects any late response', async () => {
    for (const phase of [0, 1, 2]) {
      const fetcher = vi.fn<typeof fetch>(async (): Promise<Response> => {
        const index = fetcher.mock.calls.length - 1;
        // Simulate a transport that finishes after ignoring its cancellation. The budget
        // leaves the requests before it time to answer under a loaded test run.
        if (index === phase) await new Promise(resolve => setTimeout(resolve, 150));
        return index === 0 ? freshSession() : index === 1 ? redirect() : response();
      });
      await expect(new NacexTracker({ fetcher }).fetch(NUMBER, { budgetMs: 120.5 })).rejects.toMatchObject({ kind: 'budget' });
      expect(fetcher).toHaveBeenCalledTimes(phase + 1);
    }
  });
});

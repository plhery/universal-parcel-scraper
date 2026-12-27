import { readFileSync } from 'node:fs';
import { load } from 'cheerio';
import { describe, expect, it, vi } from 'vitest';
import { normalizeCarrierResult } from '../../core/result/index.js';
import { resolveResult } from '../../core/result/resolve.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { DEFAULT_USER_AGENT } from '../../core/transport/index.js';
import { adapter, EstafetaTracker } from './adapter.js';
import { normalizeEstafetaNumber, parseEstafetaHistory, parseEstafetaLookup } from './parser.js';
import { estafetaStatus } from './status.js';
import { InvalidInputError } from '../../core/errors/index.js';
import { recognitionAskedCarriers } from '../../core/catalog/recognition.js';
import { askedOnlyWhenNamed } from '../../core/testing/recognition.js';
import { universalCarrierHints } from '../../providers/shared/hints.js';
import { viewerText } from '../../testing/viewerText.js';

const NUMBER = '9000000001';
const GUIDE = '100000000000000A00TEST';
const OTHER = '100000000000000A00TES2';
const lookupHtml = () => readFileSync(new URL('./fixtures/delivered-lookup.html', import.meta.url), 'utf8');
const historyHtml = () => readFileSync(new URL('./fixtures/delivered-history.html', import.meta.url), 'utf8');
const lookup = () => parseEstafetaLookup(lookupHtml(), NUMBER);
const negative = '<html><head><title>Resultado</title></head><body><div class="TimeLineErrorRow"><div class="fontWaybill">Numero de Guia:<span class="fontWaybillBold"></span></div><h4>Lo sentimos, no se encontró información</h4></div></body></html>';

describe('Estafeta bound history', () => {
  it('accepts the full guide with one or two letters after twelve digits without extracting a short code', () => {
    const guide = '900000000001A000000002';
    const html = readFileSync(new URL('./fixtures/full-guide-lookup.html', import.meta.url), 'utf8');
    const history = readFileSync(new URL('./fixtures/full-guide-history.html', import.meta.url), 'utf8');
    expect(normalizeEstafetaNumber('900000000001a000000002')).toBe(guide);
    const full = parseEstafetaLookup(html, guide);
    const short = parseEstafetaLookup(html, NUMBER);
    expect(full).toMatchObject({ number: guide, guide });
    expect(short.guide).toBe(guide);
    expect(parseEstafetaHistory(history, full).canonical_tracking_number).toBeUndefined();
    expect(parseEstafetaHistory(history, short).canonical_tracking_number).toBe(guide);
    expect(normalizeEstafetaNumber('900000000001fr00000002')).toBe('900000000001FR00000002');
    for (const number of ['A'.repeat(22), '900000000001A00000000?', '90000000000A1000000002', '90000000000FR000000002']) {
      expect(() => normalizeEstafetaNumber(number)).toThrow(InvalidInputError);
    }
    const pieces = load(html); pieces('.shipmentInfoDiv').append('<ul class="multiplesWaybillList"><li><a class="MultipleLink">900000000001A000000003</a></li></ul>');
    expect(() => parseEstafetaLookup(pieces.html(), guide)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it('binds a two-day guide whose service letter takes the 14th place', () => {
    const guide = '9999999999980D00000002';
    const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8').replaceAll('900000000001A000000002', guide);
    const history = fixture('full-guide-history.html');
    expect(normalizeEstafetaNumber('9999999999980d00000002')).toBe(guide);
    expect(parseEstafetaHistory(history, parseEstafetaLookup(fixture('full-guide-lookup.html'), guide)).canonical_tracking_number).toBeUndefined();
    expect(parseEstafetaHistory(history, parseEstafetaLookup(fixture('full-guide-lookup.html'), NUMBER)).canonical_tracking_number).toBe(guide);
    for (const number of ['9000000000001DD0000002', '90000000000001D0000002']) {
      expect(() => normalizeEstafetaNumber(number)).toThrow(InvalidInputError);
    }
  });
  it('binds the short-code alias to the canonical guide and retains local clocks, who took the parcel and the postcode of its delivery', () => {
    const result = normalizeCarrierResult(parseEstafetaHistory(historyHtml(), lookup()));
    expect(result).toMatchObject({ status: 'delivered', current_stage: 'delivered', canonical_tracking_number: GUIDE, last_update: null, last_update_local: '2026-01-04T12:00:00', expected_delivery: null, signed_by: 'JANE EXAMPLE' });
    expect(viewerText(result)).not.toContain('JANE EXAMPLE');
    expect(result.events).toHaveLength(4);
    expect(result.events?.[0]).toMatchObject({ description: 'Entregado', location: 'Example City, 00000', local_time: '2026-01-04T12:00:00' });
    // Only the scan the summary dates gains the postcode, and only when both name the same town.
    expect(result.events?.[1]).toMatchObject({ location: 'Example City' });
    const elsewhere = parseEstafetaHistory(historyHtml(), parseEstafetaLookup(lookupHtml().replace('00000, Example City', '00000, Other City'), NUMBER));
    expect(elsewhere.events?.[0]).toMatchObject({ location: 'Example City' });
    for (const html of [lookupHtml().replace('JANE EXAMPLE', ' - '), lookupHtml().replace(/<p>Recibió:.*?<\/p>/, '')]) {
      expect(parseEstafetaHistory(historyHtml(), parseEstafetaLookup(html, NUMBER))).not.toHaveProperty('signed_by');
    }
    expect(result.events?.at(-1)).toMatchObject({ stage: 'accepted', local_time: '2026-01-03T12:00:00' });
    expect(result.events?.some(event => event.time)).toBe(false); expect(result).not.toHaveProperty('delivered_at');
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE|scheduledDate|signature|proof|generateReport/);
    const full = parseEstafetaHistory(historyHtml(), parseEstafetaLookup(lookupHtml(), GUIDE)); expect(full).not.toHaveProperty('canonical_tracking_number');
    const metadata = JSON.parse(readFileSync(new URL('./carrier.json', import.meta.url), 'utf8'));
    const evidence: Record<string, boolean> = { history: !!result.events?.length, location: !!result.events?.some(event => event.location), service_name: result.service_name === 'Terrestre',
      pickup_point: !!parseEstafetaHistory(historyHtml().replace('En proceso de entrega a domicilio', 'Disponible en Oficina'),
        { ...lookup(), office: 'Estafeta Ejemplo\nCalle Ejemplo 1' }).pickup_point };
    for (const capability of metadata.capabilities) expect(evidence[capability], capability).toBe(true);
  });
  it('rejects wrong or duplicate structured identities and history targets', () => {
    const wrongCode = lookupHtml().replace(NUMBER, '9000000002');
    const wrongGuide = lookupHtml().replaceAll(GUIDE, OTHER);
    const duplicateField = load(lookupHtml()); duplicateField('.shipmentInfoDiv').append(`<div class="shipmentInfoSeparator"><div class="fontRoman">Código de rastreo:</div><div class="fontBold">${NUMBER}</div></div>`);
    const wrongTarget = load(lookupHtml()); wrongTarget('.showHistory').attr('data-shipment-index', OTHER);
    for (const html of [wrongCode, duplicateField.html(), wrongTarget.html()]) expect(() => parseEstafetaLookup(html, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseEstafetaLookup(wrongGuide, GUIDE)).toThrow(expect.objectContaining({ kind: 'schema' }));
    expect(() => parseEstafetaLookup('<html>Unavailable</html>', NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
  it('rejects colliding cards, collision markers and master-piece lists before selecting a history target', () => {
    const cards = load(lookupHtml()); cards('body').append(cards('.shipmentByOne').clone());
    const marker = load(lookupHtml()); marker('.shipmentByOne').attr('data-tracking-code', 'clsn9000000001');
    const pieces = load(lookupHtml()); pieces('.shipmentInfoDiv').append(`<ul class="multiplesWaybillList"><li><a class="MultipleLink">${OTHER}</a></li></ul>`);
    for (const html of [cards.html(), marker.html(), pieces.html()]) expect(() => parseEstafetaLookup(html, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it('keeps the generic unknown page and empty history inconclusive without fabricating a terminal scan', () => {
    expect(() => parseEstafetaLookup(negative, NUMBER)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    for (const html of ['', '<div class="NoHistory">Por el momento, no hay información</div>']) expect(() => parseEstafetaHistory(html, lookup())).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it('rejects challenges in either response while ignoring unrelated hidden no-information dialogs', () => {
    for (const html of ['<html><title>Just a moment</title></html>', '<div class="g-recaptcha"></div>']) {
      expect(() => parseEstafetaLookup(html, NUMBER)).toThrow(expect.objectContaining({ kind: 'challenge' }));
      expect(() => parseEstafetaHistory(html, lookup())).toThrow(expect.objectContaining({ kind: 'challenge' }));
    }
    expect(parseEstafetaHistory(`${historyHtml()}<div class="NoHistory" hidden>Unavailable</div>`, lookup()).events).toHaveLength(4);
  });
  it('requires every date group to identify the canonical guide and rejects detached or malformed scans', () => {
    const wrong = historyHtml().replace(`data-shipmentindex="${GUIDE}"`, `data-shipmentindex="${OTHER}"`);
    const wrongTarget = historyHtml().replace(`#remainigEventInfo${GUIDE}0`, `#remainigEventInfo${OTHER}0`);
    const missing = historyHtml().replace(`data-shipmentindex="${GUIDE}"`, '');
    const untargeted = load(historyHtml()); untargeted('.historyEventRow').first().removeAttr('data-target').find('.remainingHistoryEvents').remove();
    const duplicate = load(historyHtml()); duplicate('.historyEventRow').first().find('.col-xs-9').append(`<div class="remainingHistoryEvents" data-shipmentindex="${GUIDE}"></div>`);
    const malformed = load(historyHtml()); malformed('.eventInfo').eq(1).append('<div>Extra</div>');
    const detached = load(historyHtml()); detached('body').append(detached('.eventInfo').first().clone());
    for (const html of [wrong, wrongTarget, missing, untargeted.html(), duplicate.html(), malformed.html(), detached.html()]) expect(() => parseEstafetaHistory(html, lookup())).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
  it('binds a day with a single scan, which has no collapse of later scans, by the target naming the guide', () => {
    const single = load(historyHtml()); single('.historyEventRow').first().find('.remainingHistoryEvents').remove();
    expect(parseEstafetaHistory(single.html(), lookup())).toMatchObject({ current_stage: 'delivered', events: [{ description: 'Entregado' }, { description: 'En tránsito' }, { description: 'Recibido por estafeta' }] });
    const other = load(single.html()); other('.historyEventRow').first().attr('data-target', `#remainigEventInfo${OTHER}0`);
    const longer = load(single.html()); longer('.historyEventRow').first().attr('data-target', `#remainigEventInfo${GUIDE}0A`);
    for (const html of [other.html(), longer.html()]) expect(() => parseEstafetaHistory(html, lookup())).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
  it('rejects latest-clock disagreement even when the terminal description matches', () => {
    const day = load(historyHtml()); day('.historyEventRow').first().children('.col-xs-2').text('05/01/2026');
    const time = load(historyHtml()); time('.eventInfo').first().children().first().text('12:01 hrs.');
    for (const html of [day.html(), time.html()]) expect(() => parseEstafetaHistory(html, lookup())).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it('does not turn a completed summary into delivery when the actual newest scan differs', () => {
    const $ = load(historyHtml()); $('.eventInfo').first().children().last().text('En tránsito');
    expect(() => parseEstafetaHistory($.html(), lookup())).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseEstafetaHistory(historyHtml(), { ...lookup(), state: 'En tránsito' })).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    const result = parseEstafetaHistory($.html(), { ...lookup(), state: 'En tránsito' }); expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit' }); expect(result).not.toHaveProperty('delivered_at');
  });
  it.each(['30/02/2026', 'January 4'])('retains incomplete newest dates %s literally without borrowing the summary date', date => {
    const $ = load(historyHtml()); $('.historyEventRow').first().children('.col-xs-2').text(date);
    const result = parseEstafetaHistory($.html(), { ...lookup(), latestDate: date });
    expect(result).toMatchObject({ last_update: null, last_update_local: null }); expect(result.events?.[0]).toMatchObject({ provider_time_text: `${date} 12:00 hrs.` }); expect(result.events?.[0]).not.toHaveProperty('local_time');
  });
  it.each(['24:00', '12:99', 'no clock'])('retains invalid newest clocks %s without normalizing them to another day', clock => {
    const $ = load(historyHtml()); $('.eventInfo').first().children().first().text(`${clock} hrs.`);
    const result = parseEstafetaHistory($.html(), { ...lookup(), latestClock: clock }); expect(result.events?.[0]).not.toHaveProperty('local_time'); expect(result.last_update).toBeNull();
  });
  it('reads the current step Estafeta shows in red while the parcel waits to be scheduled for a round', () => {
    const $ = load(lookupHtml());
    $('.stateDescription.fontColorCurrentProcess').removeClass('fontColorCurrentProcess').addClass('fontColorError').text('En Tránsito');
    $('.fontColorCurrentProcessMessage').html('08:57<br>04/01/2026<br>Example City');
    const held = parseEstafetaLookup($.html(), NUMBER);
    expect(held).toMatchObject({ guide: GUIDE, state: 'En Tránsito', latestClock: '08:57', latestDate: '04/01/2026', held: true });
    // The summary dates the step's own scan; the notice holding the parcel comes three minutes later.
    const history = load(historyHtml());
    const [notice, step] = history('.historyEventRow').first().find('.eventInfo').toArray().map((row) => history(row).children());
    notice!.first().text('09:00 hrs.'); notice!.last().text('Pendiente programación para salida a ruta (Ver fecha programada de entrega )');
    step!.first().text('08:57 hrs.'); step!.last().text('En tránsito');
    const result = parseEstafetaHistory(history.html(), held);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_update_local: '2026-01-04T09:00:00' });
    expect(result.events?.[0]?.description).toMatch(/^Pendiente programación/);
    // Later the step shows as under way while the notice is still the newest scan: the summary still dates the step's scan.
    expect(parseEstafetaHistory(history.html(), { ...held, held: undefined }))
      .toMatchObject({ current_stage: 'in_transit', last_update_local: '2026-01-04T09:00:00' });
    expect(() => parseEstafetaHistory(history.html(), { ...held, latestClock: '08:58' })).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseEstafetaHistory(history.html(), { ...held, held: undefined, latestClock: '08:58' })).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    // The history can leave out the step's scan of the summary's day, as with the parcel's arrival at the office that
    // then holds it: the summary still dates it, before the notice. A summary after the notice stays inconclusive.
    step!.last().text('Recibido en oficina');
    expect(parseEstafetaHistory(history.html(), { ...held, latestClock: '08:58' }))
      .toMatchObject({ current_stage: 'in_transit', last_update_local: '2026-01-04T09:00:00' });
    expect(() => parseEstafetaHistory(history.html(), { ...held, latestClock: '09:01' })).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseEstafetaHistory(history.html(), { ...held, latestDate: '05/01/2026' })).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    step!.last().text('En tránsito');
    // Under way after any other newer scan, the summary must date the newest scan.
    notice!.last().text('Recibido por Estafeta');
    expect(() => parseEstafetaHistory(history.html(), { ...held, held: undefined })).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    $('.stateStatusLineDiv').append('<p class="stateDescription fontColorCurrentProcess">Entregado</p>');
    expect(() => parseEstafetaLookup($.html(), NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
  it('matches the summary to its step\'s scan while a delay on the road is the newest scan', () => {
    // A blockage holds the parcel days after its last transit scan; the summary still dates that scan, under way.
    const $ = load(historyHtml()); $('.historyEventRow').first().find('.remainingHistoryEvents').remove();
    const notice = $('.eventInfo').first().children();
    notice.last().text('CARGA DEMORADA POR BLOQUEO O ACCIDENTE EXTERNO EN VIA FEDERAL');
    const summary = { ...lookup(), state: 'En Tránsito', latestClock: '18:00', latestDate: '03/01/2026' };
    expect(parseEstafetaHistory($.html(), summary)).toMatchObject({ current_stage: 'in_transit', last_update_local: '2026-01-04T12:00:00' });
    notice.last().text('Posible demora en la entrega por lluvias');
    expect(parseEstafetaHistory($.html(), summary).last_update_local).toBe('2026-01-04T12:00:00');
    expect(() => parseEstafetaHistory($.html(), { ...summary, latestClock: '18:01' })).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    notice.last().text('En proceso de entrega a domicilio');
    expect(() => parseEstafetaHistory($.html(), summary)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it('reads a parcel past a customer\'s report, which the summary never dates', () => {
    const $ = load(historyHtml());
    const row = $('.historyEventRow').first().find('.eventInfo').first();
    const report = row.clone(); report.children().first().text('13:00 hrs.'); report.children().last().text('REPORTE GENERADO POR EL CLIENTE');
    row.before(report);
    const delivered = parseEstafetaHistory($.html(), lookup());
    expect(delivered).toMatchObject({ status: 'delivered', current_stage: 'delivered', last_status_text: 'Entregado',
      last_update_local: '2026-01-04T12:00:00', signed_by: 'JANE EXAMPLE' });
    expect(delivered.events).toHaveLength(5);
    expect(delivered.events?.[0]).toMatchObject({ description: 'REPORTE GENERADO POR EL CLIENTE', local_time: '2026-01-04T13:00:00' });
    expect(delivered.events?.[0]?.stage).toBeUndefined();
    // Any other scan after the delivery still leaves the answer open.
    report.children().last().text('En tránsito'); row.prev().children().last().text('En tránsito');
    expect(() => parseEstafetaHistory($.html(), lookup())).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it('accepts a step whose whole day the history leaves out when only notices follow it, and gives the day the delivery is scheduled for', () => {
    // The transit scan of the 3rd is on the summary alone: the history goes from the 2nd to the notices of the 4th.
    const $ = load(historyHtml());
    $('.historyEventRow').eq(1).children('.col-xs-2').text('02/01/2026');
    for (const row of $('.historyEventRow').first().find('.eventInfo').toArray()) $(row).children().last().text('Pendiente programación para salida a ruta (Ver fecha programada de entrega )');
    const summary = { ...lookup(), state: 'En Tránsito', latestClock: '08:01', latestDate: '03/01/2026' };
    expect(parseEstafetaHistory($.html(), summary)).toMatchObject({ current_stage: 'in_transit', last_update_local: '2026-01-04T12:00:00', expected_delivery: '2026-01-05' });
    // The parcel is still expected once the day has passed, and no longer after the delivery.
    expect(parseEstafetaHistory($.html(), { ...summary, scheduled: '2026-01-03' }).expected_delivery).toBe('2026-01-03');
    expect(lookup().scheduled).toBe('2026-01-05');
    expect(parseEstafetaHistory(historyHtml(), lookup()).expected_delivery).toBeNull();
    // Not before every scan, nor with another step after it.
    expect(() => parseEstafetaHistory($.html(), { ...summary, latestDate: '01/01/2026' })).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    $('.eventInfo').eq(1).children().last().text('En proceso de entrega a domicilio');
    expect(() => parseEstafetaHistory($.html(), summary)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it('accepts a held summary dating the newest scan, the hub\'s mark that the parcel is fragile after a delay on the road', () => {
    const $ = load(historyHtml());
    const [mark, delay] = $('.historyEventRow').first().find('.eventInfo').toArray().map((row) => $(row).children());
    mark!.first().text('08:03 hrs.'); mark!.last().text('ITEM FRAGIL O DE MANEJO ESPECIAL');
    delay!.last().text('CARGA DEMORADA POR BLOQUEO O ACCIDENTE EXTERNO EN VIA FEDERAL');
    const held = { ...lookup(), state: 'En Tránsito', latestClock: '08:03', latestDate: '04/01/2026', held: true as const };
    const result = parseEstafetaHistory($.html(), held);
    expect(result).toMatchObject({ status: 'unknown', last_status_text: 'ITEM FRAGIL O DE MANEJO ESPECIAL', last_update_local: '2026-01-04T08:03:00' });
    expect(result).not.toHaveProperty('current_stage');
    expect(resolveResult(result).current_stage).toBe('in_transit');
    // Under way, the summary still dates the step's scan while the mark is the newest scan.
    expect(parseEstafetaHistory($.html(), { ...held, held: undefined, latestClock: '18:00', latestDate: '03/01/2026' }).last_update_local).toBe('2026-01-04T08:03:00');
    expect(() => parseEstafetaHistory($.html(), { ...held, latestClock: '08:04' })).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    expect(() => parseEstafetaHistory($.html(), { ...held, latestClock: '08:00' })).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it('takes a step the summary shows after the newest scan, the parcel waiting at the office the history does not list yet', () => {
    const $ = load(lookupHtml());
    $('.stateDescription.fontColorCurrentProcess').removeClass('fontColorCurrentProcess').addClass('fontColorError')
      .html(' Disponible en Oficina <br><a data-toggle="modal" data-target="#deliveryOfficeInfo0 ">Ver Dirección</a> ');
    $('.fontColorCurrentProcessMessage').html('12:04<br>04/01/2026<br>00000, Example City');
    const office = parseEstafetaLookup($.html(), NUMBER);
    expect(office).toMatchObject({ state: 'Disponible en Oficina', latestClock: '12:04', latestDate: '04/01/2026', held: true });
    const history = load(historyHtml());
    history('.eventInfo').first().children().last().text('En proceso de entrega a oficina');
    const result = parseEstafetaHistory(history.html(), office);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'ready_for_pickup', last_status_text: 'Disponible en Oficina', last_update_local: '2026-01-04T12:04:00' });
    expect(result.events?.slice(0, 2)).toMatchObject([
      { description: 'Disponible en Oficina', stage: 'ready_for_pickup', local_time: '2026-01-04T12:04:00', location: 'Example City, 00000' },
      { description: 'En proceso de entrega a oficina', stage: 'in_transit', local_time: '2026-01-04T12:00:00', location: 'Example City' },
    ]);
    expect(result).not.toHaveProperty('signed_by');
    expect(result).not.toHaveProperty('pickup_point');
    // The link opens the office's name and address, which the page keeps in a block of its own.
    $('body').append('<div><p>Oficina Estafeta</p><p>Estafeta Ejemplo</p></div><div class="container officeInfoValues">'
      + '<div class="row"><div class="officeInfoLabel"><span> Dirección: </span></div><div class="officeInfoValue"><span> Calle Ejemplo 1 , Colonia Ejemplo 00000, Example City. </span></div></div>'
      + '<div class="row"><div class="officeInfoLabel"><span> Horario: </span></div><div class="officeInfoValue"><span> Lunes a Viernes 09:00 a 18:00 </span></div></div></div>');
    const named = parseEstafetaLookup($.html(), NUMBER);
    expect(parseEstafetaHistory(history.html(), named).pickup_point).toBe('Estafeta Ejemplo\nCalle Ejemplo 1, Colonia Ejemplo 00000, Example City');
    // Delivered from there, or after a further leg.
    for (const [before, point] of [['Disponible en Oficina', named.office], ['En proceso de entrega a domicilio', undefined]] as const) {
      const delivered = load(historyHtml());
      delivered('.eventInfo').eq(1).children().last().text(before);
      expect(parseEstafetaHistory(delivered.html(), { ...lookup(), office: named.office! }).pickup_point, before).toBe(point);
    }
    $('.stateDescription a').remove();
    expect(parseEstafetaLookup($.html(), NUMBER)).not.toHaveProperty('office');
    // A summary before the newest scan, naming a step the history lists, a delivery no scan shows or an unknown step stays inconclusive.
    for (const summary of [{ ...office, latestClock: '11:59' }, { ...office, latestDate: '03/01/2026' }, { ...office, state: 'En Tránsito' },
      { ...office, state: 'Entregado' }, { ...office, state: 'Desconocido' }]) {
      expect(() => parseEstafetaHistory(history.html(), summary)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
  });
  it('keeps the history as listed when the summary dates a later transit scan of the newest scan\'s step', () => {
    const history = load(historyHtml());
    history('.eventInfo').first().children().last().text('En tránsito');
    const transit = { ...lookup(), state: 'En Tránsito', latestDate: '05/01/2026', latestClock: '03:17' };
    const result = parseEstafetaHistory(history.html(), transit);
    expect(result).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'En tránsito', last_update_local: '2026-01-04T12:00:00' });
    expect(result.events).toHaveLength(parseEstafetaHistory(history.html(), { ...transit, latestDate: '04/01/2026', latestClock: '12:00' }).events!.length);
    // A summary before the newest scan, another step than the newest scan's, or a held parcel stays inconclusive.
    for (const summary of [{ ...transit, latestDate: '04/01/2026', latestClock: '11:59' }, { ...transit, state: 'En proceso de entrega a domicilio' },
      { ...transit, held: true as const }]) {
      expect(() => parseEstafetaHistory(history.html(), summary)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
    }
    history('.eventInfo').first().children().last().text('Recibido por Estafeta');
    expect(() => parseEstafetaHistory(history.html(), transit)).toThrow(expect.objectContaining({ kind: 'indeterminate' }));
  });
  it('reads a receipt after an earlier scan under way as transit, as the row and as the newest scan', () => {
    const $ = load(historyHtml()); const [newest, , transit, receipt] = $('.eventInfo').toArray().map((row) => $(row).children());
    newest!.last().text('Recibido por estafeta');
    const summary = { ...lookup(), state: 'Recibido por Estafeta' };
    const read = () => parseEstafetaHistory($.html(), summary);
    expect(read()).toMatchObject({ status: 'in_transit', current_stage: 'in_transit', last_status_text: 'Recibido por estafeta' });
    expect(read().events!.map((event) => event.stage)).toEqual(['in_transit', 'out_for_delivery', 'in_transit', 'accepted']);
    // The first receipt can share its minute with the first scan under way, in either order: it stays the acceptance.
    receipt!.first().text(transit!.first().text());
    expect(read().events!.at(-1)).toMatchObject({ description: 'Recibido por estafeta', stage: 'accepted' });
    transit!.last().text('Recibido por estafeta'); receipt!.last().text('En tránsito');
    expect(read().events!.at(-2)).toMatchObject({ description: 'Recibido por estafeta', stage: 'accepted' });
  });
  it('leaves out the code that can stand before the name of who took the parcel', () => {
    const signed = (receiver: string) => parseEstafetaHistory(historyHtml(), parseEstafetaLookup(lookupHtml().replace('JANE EXAMPLE', receiver), NUMBER)).signed_by;
    expect(['SOE: JANE EXAMPLE', 'ORI: JANE EXAMPLE', 'JANE EXAMPLE'].map(signed)).toEqual(['JANE EXAMPLE', 'JANE EXAMPLE', 'JANE EXAMPLE']);
    // The code alone names no one.
    expect(signed('SOE:')).toBeUndefined();
  });
  it('keeps external transport delays nonterminal', () => {
    expect(estafetaStatus('CARGA DEMORADA POR BLOQUEO O ACCIDENTE EXTERNO EN VIA FEDERAL')).toEqual({ status: 'in_transit', stage: 'in_transit' });
    expect(estafetaStatus('No entregado')).toBeUndefined();
    expect(estafetaStatus('Envio recibido en oficina De Ejemplo 100 A,Centro,Ejemplo')).toEqual({ status: 'in_transit', stage: 'accepted' });
    expect(estafetaStatus('Envio recibido en oficina')).toBeUndefined();
  });
  it('preserves unknown and equal-time scans in provider order, deduplicating and bounding output', () => {
    const $ = load(historyHtml()); const latest = $('.eventInfo').first(); latest.children().last().text('__proto__');
    const context = { ...lookup(), state: 'En tránsito' };
    const result = parseEstafetaHistory($.html(), context); expect(result).toMatchObject({ status: 'unknown', last_status_text: '__proto__' }); expect(result.events?.[0]).not.toHaveProperty('stage'); expect(estafetaStatus('__proto__')).toBeUndefined();
    $('.remainingHistoryEvents').first().append(latest.clone()); expect(parseEstafetaHistory($.html(), context).events).toHaveLength(4);
    for (let i = 0; i < 110; i++) { const row = latest.clone(); row.children().eq(1).text(`Example ${i}`); $('.remainingHistoryEvents').first().append(row); }
    expect(parseEstafetaHistory($.html(), context).events).toHaveLength(100);
    for (let i = 0; i < 400; i++) $('.remainingHistoryEvents').first().append(latest.clone()); expect(() => parseEstafetaHistory($.html(), context)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
});

describe('Estafeta direct retrieval', () => {
  it('sends the full guide unchanged with the official full-guide search type through the factory', async () => {
    const guide = '900000000001A000000002';
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      const address = new URL(String(url));
      if (address.pathname.endsWith('/searchByGet')) {
        expect(Object.fromEntries(address.searchParams)).toEqual({ wayBill: guide, wayBillType: '1', isShipmentDetail: 'True' });
        return new Response(lookupHtml().replaceAll(GUIDE, guide));
      }
      expect(init?.body).toBe(`waybill=${guide}`);
      return new Response(historyHtml().replaceAll(GUIDE, guide));
    });
    const instance = adapter({ fetcher, env: {}, recorder: NOOP_RECORDER, trawl: null, browserExecutablePath: null });
    const result = await instance.track({ number: guide });
    expect(result.status).toBe('delivered'); expect(result.canonical_tracking_number).toBeUndefined();
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('uses a fresh identity-bound GET and form history POST without reusing session cookies', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async url => new Response(String(url).includes('GetTrackingItemHistory') ? historyHtml() : lookupHtml(), { headers: { 'Set-Cookie': 'session=PRIVATE_SYNTHETIC_TOKEN' } }));
    const instance = adapter({ fetcher, trawl: null, browserExecutablePath: null, recorder: NOOP_RECORDER, env: {} });
    await instance.track({ number: NUMBER }); await instance.track({ number: '100000000000000a00test' }); expect(fetcher).toHaveBeenCalledTimes(4);
    for (let index = 0; index < fetcher.mock.calls.length; index++) {
      const [rawUrl, init] = fetcher.mock.calls[index]!; const url = new URL(String(rawUrl));
      expect(init).toMatchObject({ cache: 'no-store', redirect: 'error' }); expect(init?.signal).toBeInstanceOf(AbortSignal);
      const headers = new Headers(init?.headers); expect(headers.has('Cookie') || headers.has('Authorization')).toBe(false);
      expect(headers.get('User-Agent')).toBe(DEFAULT_USER_AGENT);
      if (index % 2 === 0) expect(Object.fromEntries(url.searchParams)).toEqual({ wayBill: index === 0 ? NUMBER : GUIDE, wayBillType: index === 0 ? '0' : '1', isShipmentDetail: 'True' });
      else { expect(url.origin + url.pathname).toBe('https://cs.estafeta.com/es/Tracking/GetTrackingItemHistory'); expect(init?.method).toBe('POST'); expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({ waybill: GUIDE }); }
    }
    expect(normalizeEstafetaNumber('90000-00001')).toBe(NUMBER);
  });
  it('reports a guide Estafeta has not yet received as registered without requesting history', async () => {
    const $ = load(lookupHtml());
    $('.stateDescription.fontColorCurrentProcess').removeClass('fontColorCurrentProcess').addClass('fontColorPending');
    $('.fontColorCurrentProcessMessage').remove();
    $('.shipmentInfoDiv').append('<div class="fontBold" id="i09">La guía ha sido generada sin embargo el envío aún no es depositado en Estafeta</div>');
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response($.html()));
    const result = normalizeCarrierResult(await new EstafetaTracker({ fetcher }).fetch(NUMBER));
    expect(fetcher).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ status: 'pending', current_stage: 'registered', service_name: 'Terrestre', canonical_tracking_number: GUIDE, summary_only: true, events: [], expected_delivery: null });
    expect(result.last_status_text).toMatch(/aún no es depositado/);
    const other = load($.html()); other('#i09').text('Aviso desconocido');
    const twice = load($.html()); twice('.shipmentInfoDiv').append('<div id="i09">Otro aviso</div>');
    for (const html of [other.html(), twice.html()]) expect(() => parseEstafetaLookup(html, NUMBER)).toThrow(expect.objectContaining({ kind: 'schema' }));
  });
  it('confirms a number it holds in recognition, leaves its generic page unknown, and is asked first only for a Mexican parcel', async () => {
    const $ = load(lookupHtml());
    $('.stateDescription.fontColorCurrentProcess').removeClass('fontColorCurrentProcess').addClass('fontColorPending');
    $('.fontColorCurrentProcessMessage').remove();
    $('.shipmentInfoDiv').append('<div class="fontBold" id="i09">La guía ha sido generada sin embargo el envío aún no es depositado en Estafeta</div>');
    const recognize = (html: string) => adapter({ fetcher: vi.fn<typeof fetch>().mockResolvedValue(new Response(html)), recorder: NOOP_RECORDER,
      env: {}, trawl: null, browserExecutablePath: null }).recognize!(NUMBER);
    await expect(recognize($.html())).resolves.toEqual({ known: true, lastActivityAt: null });
    await expect(recognize(negative)).resolves.toEqual({ known: false });
    expect(recognitionAskedCarriers(NUMBER, { countryHint: 'MX' })[0]).toBe('estafeta');
    expect(recognitionAskedCarriers(NUMBER, { countryHint: 'ES' })).not.toContain('estafeta');
    expect(askedOnlyWhenNamed(NUMBER, 'estafeta')).toBe(true);
    // A guide of 22 digits is a run others print too; one with a letter near its end is asked about from anywhere.
    const digits = '9999999999991799999999';
    expect(recognitionAskedCarriers(digits, { countryHint: 'MX' })).toContain('estafeta');
    expect(askedOnlyWhenNamed(digits, 'estafeta', { countryHint: 'US' })).toBe(true);
    // A provider's name leads to Estafeta, whose own lookup, for a parcel filed under it, takes the number.
    expect(universalCarrierHints(['Estafeta'], digits).discovered_carrier).toBe('estafeta');
    expect(normalizeEstafetaNumber(digits)).toBe(digits);
    expect(recognitionAskedCarriers('999999999999999999999A', { countryHint: 'US' })).toContain('estafeta');
  });
  it('stops after one request for collision, piece and generic unknown responses', async () => {
    const pieces = `${lookupHtml()}<ul class="multiplesWaybillList"></ul>`;
    for (const html of [negative, pieces]) { const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(html)); await expect(new EstafetaTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind: 'indeterminate' }); expect(fetcher).toHaveBeenCalledOnce(); }
  });
  it.each([[404, 'transport'], [410, 'transport'], [403, 'challenge'], [429, 'rate_limited'], [503, 'maintenance']])('keeps HTTP %s separate from unknown parcel data in either request', async (status, kind) => {
    for (const second of [false, true]) {
      const fetcher = vi.fn<typeof fetch>(); if (second) fetcher.mockResolvedValueOnce(new Response(lookupHtml())); fetcher.mockResolvedValueOnce(new Response('Failure', { status: Number(status) }));
      await expect(new EstafetaTracker({ fetcher }).fetch(NUMBER)).rejects.toMatchObject({ kind }); expect(fetcher).toHaveBeenCalledTimes(second ? 2 : 1);
    }
  });
  it('rejects invalid input and cancellation before I/O and limits both response bodies', async () => {
    const unused = vi.fn<typeof fetch>(); for (const number of ['123', `${NUMBER}&wayBill=OTHER`, 'ABC1234567', 'X'.repeat(23)]) await expect(new EstafetaTracker({ fetcher: unused }).fetch(number)).rejects.toThrow(InvalidInputError);
    await expect(new EstafetaTracker({ fetcher: unused }).fetch(NUMBER, { signal: AbortSignal.abort() })).rejects.toThrow(); expect(unused).not.toHaveBeenCalled();
    for (const second of [false, true]) { const fetcher = vi.fn<typeof fetch>(); if (second) fetcher.mockResolvedValueOnce(new Response(lookupHtml())); fetcher.mockResolvedValueOnce(new Response('x'.repeat(1_000_001))); await expect(new EstafetaTracker({ fetcher }).fetch(NUMBER)).rejects.toThrow('unexpectedly large'); }
  });
  it('passes the remaining total fractional deadline into the actual second request', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(lookupHtml())).mockImplementationOnce(async (_url, init) => {
      await new Promise<void>(resolve => init?.signal?.addEventListener('abort', () => resolve(), { once: true })); init?.signal?.throwIfAborted(); return new Response('');
    });
    await expect(new EstafetaTracker({ fetcher }).fetch(NUMBER, { budgetMs: 100.5 })).rejects.toThrow(); expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

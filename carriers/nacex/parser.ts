import { load, type CheerioAPI } from '../../core/transport/html.js';
import { IndeterminateError, InvalidInputError, MaintenanceError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { dayHours, pickupHours, pointTimeZone, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { waitingReason } from '../../core/result/waitingReason.js';
import { dayStands } from '../../core/result/window.js';
import { calendarDay } from '../../core/time/index.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import type { ClassifiedStatus } from '../../core/status/index.js';
import { nacexPlace } from './identity.js';
import { classifyNacexStatus, isNacexArrangement, isNacexMovement, isNacexNotice, isNacexUnsolved } from './status.js';

// Headings name the month in the request's language: English without one, Spanish with `es`.
const MONTHS = new Map([['january', 'enero'], ['february', 'febrero'], ['march', 'marzo'], ['april', 'abril'],
  ['may', 'mayo'], ['june', 'junio'], ['july', 'julio'], ['august', 'agosto'], ['september', 'septiembre'],
  ['october', 'octubre'], ['november', 'noviembre'], ['december', 'diciembre']]
  .flatMap((names, index) => names.map(name => [name, index + 1] as const)));

/** A calendar heading's day, or null for any other text. */
function headingDay(text: string): string | null {
  const match = /^(\d{1,2}) (\p{L}{3,10}) (\d{4})$/u.exec(text);
  const month = match ? MONTHS.get(match[2]!.toLocaleLowerCase('es-ES')) : undefined;
  return match && month ? calendarDay(Number(match[3]), month, Number(match[1])) : null;
}

/**
 * The block above the history: "FECHA DE ENTREGA" with "Hora entrega" once delivered,
 * "FECHA ESTIMADA DE ENTREGA" with "Hora máxima", the latest time, before. Its date has no year.
 */
const SUMMARY_FORMS = [
  { delivered: true, heading: 'FECHA DE ENTREGA', parts: '.fecha_entrega', label: 'Hora entrega' },
  { delivered: false, heading: 'FECHA ESTIMADA DE ENTREGA', parts: '.fecha_objetivo', label: 'Hora máxima' },
];

function summaryDate($: CheerioAPI): { delivered: boolean; monthDay: string; month: number; day: number; clock: string } | null {
  const block = $('.sg_fondo_estado');
  const heading = clean(block.contents().filter((_, node) => node.nodeType === 3).map((_, node) => $(node).text()).get().join(' '), 80);
  const form = SUMMARY_FORMS.find(candidate => candidate.heading === heading);
  const parts = form ? block.children(form.parts) : undefined;
  if (block.length !== 1 || !form || parts?.length !== 2 || clean(parts.eq(1).find('span').text(), 40) !== form.label) return null;
  const date = /^(\d{2})\/(\d{2})$/.exec(clean(parts.eq(0).find('font').text(), 20));
  const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/.exec(clean(parts.eq(1).find('font').text(), 20))?.[0];
  return date && clock ? { delivered: form.delivered, monthDay: `${date[2]}-${date[1]}`, month: Number(date[2]), day: Number(date[1]), clock } : null;
}

/** The day of `month` and `day` nearest `near`, a day of the history. */
function nearestDay(near: string, month: number, day: number): string | null {
  const year = Number(near.slice(0, 4));
  const distance = (candidate: string) => Math.abs(Date.parse(candidate) - Date.parse(near));
  return [year - 1, year, year + 1].map(candidate => calendarDay(candidate, month, day)).filter(candidate => candidate !== null)
    .sort((a, b) => distance(a) - distance(b))[0] ?? null;
}

/**
 * The note after a scan's label, a comment, an instruction or who took the parcel, without the
 * agency's code before it: ": LLAMAR ANTES DE ENTREGAR", "9901 - CERRADO". Brackets the page puts around a link
 * to an agency, "9901 - Contacta con agencia (9901)", are empty in the text.
 */
function noteText(trailing: string): string {
  const note = trailing.replace(/^[\s:-]+/, '').replace(/^\d{4}(?:-\d{1,3})?\s*-\s*/, '').replace(/\s*\(\s*\)$/, '');
  return /\p{L}{2}/u.test(note) && !/^(?:https?:|data:|n\/a$)/i.test(note) ? note : '';
}

const AGENCY_CODE = /\s*\(\d{4}(?:-\d{1,3})?\)$/;
/** An acceptance placed at the agency's web channel: the shipment is booked online, not yet in NACEX's hands. */
const WEB_CHANNEL = /^\d{4}(?:-\d{1,3})?\s*-\s*WEB$/i;
/** The note of an incident closed with the parcel sent back: "Solucionado sin OK", "9901 - Devuelto". */
const SENT_BACK = /^DEVUELTO$/i;
/** An administrative note that no other round follows by itself: "Sin estado (LIMITE INTENTOS DE ENTREGA EXCEDIDO)". */
const ATTEMPTS_OVER = /^L[IÍ]MITE INTENTOS\b/i;
const BOOKED: ClassifiedStatus = { status: 'pending', stage: 'registered' };
const NO_HISTORY ='No existe ningún albarán introducido en el sistema cumpliendo los criterios especificados. Consulte con su agencia NACEX más cercana.';

export function normalizeNacexNumber(raw: string): string {
  const number = raw.replace(/\s/g, '');
  if (!/^\d{4}\/\d{8}$/.test(number)) throw new InvalidInputError('NACEX', 'NACEX requires an agency and eight-digit shipment number');
  return number;
}

/** The title of the notice the site shows in place of its pages while it is down for maintenance, under HTTP 200. */
const MAINTENANCE = /^aviso importante: mantenimiento\b/i;

function assertOpen($: CheerioAPI): void {
  if (MAINTENANCE.test(clean($('title').first().text(), 80))) throw new MaintenanceError('NACEX');
}

export function validateNacexBootstrap(html: string): void {
  const $ = load(html);
  assertOpen($);
  const form = $('form[name="seguimientoFormulario"]');
  let action: URL;
  try { action = new URL(form.attr('action') ?? '', 'https://www.nacex.es'); }
  catch { throw new SchemaError('NACEX', 'NACEX tracking form changed'); }
  if (form.length !== 1 || form.attr('method')?.toLowerCase() !== 'post'
    || action.origin !== 'https://www.nacex.es' || action.search || action.hash
    || action.pathname.replace(/;jsessionid=[A-Za-z0-9._:-]{1,256}$/, '') !== '/seguimientoFormulario.do'
    || form.find('input[name="agencia_origen"]').length !== 1
    || form.find('input[name="numero_albaran"]').length !== 1) {
    throw new SchemaError('NACEX', 'NACEX tracking form changed');
  }
}

export function parseNacex(html: string, raw: string): CarrierResult {
  const number = normalizeNacexNumber(raw);
  const [agency, albaran] = number.split('/');
  const $ = load(html);
  assertOpen($);
  const summary = $('#tabla_estado');
  const history = $('#table_historico');
  if (!summary.length && !history.length) {
    const negative = $('.Z3 .t9').clone();
    negative.find('br').replaceWith(' ');
    // This is a scoped result of the submitted anonymous form, not a generic
    // HTTP error or a hidden no-results message in the initial form.
    if ($('.Z3 h2').length === 1 && clean($('.Z3 h2').text(), 80) === 'Formulario de Seguimiento'
      && negative.length === 1 && clean(negative.text(), 300) === NO_HISTORY) {
      throw new NotFoundError('NACEX');
    }
    throw new IndeterminateError('NACEX', 'NACEX did not return shipment history');
  }
  if (summary.length !== 1 || history.length !== 1) throw new SchemaError('NACEX', 'NACEX returned ambiguous shipment history');
  const summaryRows = summary.find('tr');
  const identity = summaryRows.eq(0).children('td');
  const statusCells = summaryRows.eq(1).children('td');
  if (identity.length !== 2 || clean(identity.eq(0).text(), 40) !== 'Envío:' || clean(identity.eq(1).text(), 40) !== number
    || statusCells.length !== 2 || clean(statusCells.eq(0).text(), 40) !== 'Estado:') {
    throw new SchemaError('NACEX', 'NACEX returned a different or incomplete shipment');
  }
  const metadata = $('#capa_detalle_no_loginado .fuente_label');
  const detail = (label: string, limit: number) => metadata.filter((_, node) => clean($(node).text(), 40) === label).map((_, node) => {
    const parent = $(node).parent().clone();
    parent.children().remove();
    return clean(parent.text(), limit);
  }).get();
  for (const [label, expected] of [['Agencia origen', agency], ['Nº Albarán', albaran]] as const) {
    const values = detail(label, 40);
    if (!values.length || values.length > 2 || values.some(value => value !== expected)) {
      throw new SchemaError('NACEX', 'NACEX returned a different or ambiguous shipment detail');
    }
  }
  // The current status is a label like a scan's, with the same pickup point
  // link or parenthetical agency or pickup point code after it.
  const summaryCell = statusCells.eq(1);
  const summaryLabels = summaryCell.children('b, font.fuente_titulo_green');
  const summaryLabel = clean(summaryLabels.length === 1 ? summaryLabels.text() : summaryCell.text(), 120).replace(AGENCY_CODE, '');
  // The summary repeats the newest history row. When that row is one of the empty rows NACEX can
  // print, the summary is empty too, and the newest scan with a label gives the current status.
  const newestRow = history.find('td.sg_hist_desc').first();
  const blankSummary = !clean(summaryCell.text(), 300) && newestRow.length === 1 && !clean(newestRow.text(), 300);
  if (!blankSummary && (!summaryLabel || !/^[\p{L}][\p{L}\s().,-]{1,119}$/u.test(summaryLabel))) {
    throw new SchemaError('NACEX', 'NACEX returned an invalid current status');
  }
  const rows = history.find('tr');
  if (!rows.length) throw new IndeterminateError('NACEX', 'NACEX returned empty shipment history');
  if (rows.length > 500) throw new SchemaError('NACEX', 'NACEX returned too many scans');
  const scans: { event: CarrierEvent; mapped?: ClassifiedStatus; notice: boolean; note: string }[] = [];
  let dayText = '';
  let day: string | null = null;
  for (const row of rows.toArray()) {
    const cells = $(row).children('td');
    if (cells.length !== 1) throw new SchemaError('NACEX', 'NACEX history columns changed');
    const cell = cells.eq(0);
    if (cell.hasClass('sg_hist_fecha')) {
      if (cell.attr('colspan') !== '2') throw new SchemaError('NACEX', 'NACEX history date layout changed');
      dayText = clean(cell.text(), 64);
      day = headingDay(dayText);
      continue;
    }
    if (!cell.hasClass('sg_hist_desc')) throw new SchemaError('NACEX', 'NACEX history scan layout changed');
    // A row whose cell holds no text at all, an empty `<b></b>`, can stand between two scans: it records nothing.
    if (!clean(cell.text(), 300)) continue;
    const labels = cell.children('b, font.fuente_titulo_green');
    // Comments, the person who took the parcel and contact instructions follow
    // this label as separate text nodes. A parenthetical agency or pickup point
    // is routing detail, not code.
    const label = clean(labels.text(), 160).replace(AGENCY_CODE, '');
    if (labels.length !== 1 || !/^[\p{L}][\p{L}\s.,-]{1,119}$/u.test(label)) {
      throw new SchemaError('NACEX', 'NACEX returned an invalid scan label');
    }
    const trailing = clean(cell.contents().filter((_, node) => node.nodeType === 3).map((_, node) => $(node).text()).get().join(' '), 300);
    const booked = classifyNacexStatus(label)?.stage === 'accepted' && WEB_CHANNEL.test(trailing);
    const mapped = booked ? BOOKED : classifyNacexStatus(label);
    // The same trailing column holds who took the parcel after delivery, and an incident's note. Only the
    // observed depot/locality shape of a movement scan is a location. A notice names the agency's town.
    const locality = !booked && isNacexMovement(label) && /^\d{4}(?:-\d{1,3})?\s*-\s*([\p{L}][\p{L}\s.()-]{1,99})$/u.exec(trailing)?.[1];
    const note = isNacexMovement(label) || classifyNacexStatus(label)?.stage === 'registered' ? '' : noteText(trailing);
    const description = mapped?.status !== 'delivered' && note ? `${label} (${note})` : label;
    scans.push({ mapped, notice: isNacexNotice(label), note, event: { description,
      provider_status: label, ...(mapped?.stage === 'exception' && SENT_BACK.test(note) ? { return_state: 'under_way' as const } : {}), ...(day ? { local_time: day } : dayText ? { provider_time_text: dayText } : {}),
      ...(locality ? { location: nacexPlace(locality) } : {}) } });
  }
  // Rows run newest first. A notice keeps the stage of the scan before it.
  let previous: ClassifiedStatus | undefined;
  const applied = new Map<CarrierEvent, ClassifiedStatus>();
  for (const scan of [...scans].reverse()) {
    if (scan.notice && previous) {
      applied.set(scan.event, previous);
      Object.assign(scan.event, { stage: previous.stage, stage_source: 'none' });
    } else if (scan.mapped) {
      previous = scan.mapped;
      applied.set(scan.event, scan.mapped);
      scan.event.stage = scan.mapped.stage;
    }
  }
  const events = scans.map(scan => scan.event);
  if (!events.length || !events.some(event => event.stage)) throw new IndeterminateError('NACEX', 'NACEX returned no actual tracking scans');
  // Calendar headings have no scan clock or zone: a scan keeps its day alone.
  // Preserve provider order, including same-day repeated scans.
  // The summary repeats the newest scan's label, read as that scan is.
  const shown = blankSummary ? String(events[0]!.provider_status) : summaryLabel;
  const mapped = classifyNacexStatus(shown);
  const current = isNacexNotice(shown) || shown === events[0]!.provider_status ? applied.get(events[0]!) ?? mapped : mapped;
  const latestPhysical = scans.find(scan => scan.mapped && !scan.notice);
  if (mapped?.stage === 'delivered' && latestPhysical?.mapped?.stage !== 'delivered') {
    throw new SchemaError('NACEX', 'NACEX current status contradicts its latest shipment scan');
  }
  // The block above the history times the delivery on the newest scan's day, on a wall clock
  // in no stated zone. Before it, the page keeps its estimate past its day and through an incident. It no longer
  // holds once an incident closed without success or the parcel goes back, nor after the visit or the wait it was for.
  const block = summaryDate($);
  const newestDay = /^\d{4}-\d{2}-\d{2}$/.test(events[0]!.local_time ?? '') ? events[0]!.local_time! : null;
  if (block?.delivered && newestDay?.slice(5) === block.monthDay && scans[0]!.mapped?.stage === 'delivered' && !scans[0]!.notice) {
    events[0]!.local_time = `${newestDay}T${block.clock}:00`;
  }
  const estimate = block && !block.delivered && newestDay && current?.stage !== 'delivered' && !isNacexUnsolved(shown) && !isNacexUnsolved(String(latestPhysical?.event.provider_status))
    && !events.some(event => event.return_state) ? nearestDay(newestDay, block.month, block.day) : null;
  const holds = !!estimate && (estimate >= newestDay! || current?.stage !== 'ready_for_pickup')
    && dayStands(estimate, scans.filter(scan => !scan.notice).map(scan => scan.event), event => event.local_time,
      event => isNacexUnsolved(String(event.provider_status)));
  // What the agency notes beside the incident that holds the parcel, or since, that it was tried as often as it may be.
  // A note that is itself a label, "Contacta con agencia", tells no reason.
  const incident = !latestPhysical || latestPhysical.mapped?.stage !== current?.stage || latestPhysical.event.return_state ? ''
    : scans.slice(0, scans.indexOf(latestPhysical)).find(scan => ATTEMPTS_OVER.test(scan.note))?.note
      ?? (classifyNacexStatus(latestPhysical.note.replace(AGENCY_CODE, '')) ? '' : latestPhysical.note);
  // Who took the parcel, written after the delivery's label, where a long name is cut to twenty letters, or in full in
  // the signature field of the detail. A stamp or a code in place of a signature names nobody.
  const person = (written: string) => /^(?:pin|sello)$/i.test(written) ? '' : written;
  const signature = person(noteText(detail('Firma/sello', 160)[0] ?? ''));
  const taker = person(latestPhysical?.note ?? '');
  const signer = mapped?.status !== 'delivered' ? '' : taker && !signature.startsWith(taker) ? taker : signature;
  // What was agreed for the next delivery, "LLAMAR ANTES DE ENTREGAR"; not that the agency dealt with an incident.
  const agreed = scans.find(scan => isNacexArrangement(String(scan.event.provider_status)) && scan.note && !/^INCIDENCIA\b/i.test(scan.note))?.note;
  // The detail names the service twice, once in each of its layouts.
  const services = new Set(detail('Servicio', 80).filter(Boolean));
  return { status: current?.status ?? 'unknown', ...(current ? { current_stage: current.stage } : {}),
    ...(services.size === 1 ? { service_name: [...services][0]! } : {}),
    last_status_text: shown === events[0]!.provider_status ? events[0]!.description : shown,
    last_update: null, ...(events[0]!.local_time ? { last_update_local: events[0]!.local_time } : {}),
    ...(holds ? { expected_delivery: estimate } : {}),
    ...waitingReason(current?.stage, incident), ...(signer ? { signed_by: signer } : {}),
    ...(agreed ? { delivery_note: agreed } : {}), events: events.slice(0, 100) };
}

/**
 * The code of the NACEX point a parcel waits at, from the link beside the newest scan that leaves it at one. The page opens
 * that point's record with it; the text of the link is only the point's number.
 */
export function nacexPointCode(html: string): string {
  const $ = load(html);
  for (const node of $('#table_historico td.sg_hist_desc').toArray()) {
    if (classifyNacexStatus(clean($(node).children('b, font.fuente_titulo_green').text(), 160).replace(AGENCY_CODE, ''))?.stage !== 'ready_for_pickup') continue;
    return /^\s*datoshop\(\s*'?(\d{1,8})'?\s*\)/.exec($(node).children('a[onclick]').first().attr('onclick') ?? '')?.[1] ?? '';
  }
  return '';
}

/**
 * The point's name, street and postcode with its town, from the record of the code asked. An agency's own counter, whose
 * number ends in 00, has the name of the company that runs it: the page shows "FRANQUICIA NACEX" instead.
 */
export function nacexPoint(record: unknown, code: string): string {
  const point = isRecord(record) && isRecord(record.data) ? record.data : {};
  if (String(point.codigo) !== code) return '';
  const field = (key: string) => typeof point[key] === 'string' ? clean(point[key], 160) : '';
  const name = /-00$/.test(field('alias')) ? 'FRANQUICIA NACEX' : field('nombre');
  const street = field('direccion');
  return name && street ? [name, street, [field('codigoPostal'), field('poblacion')].filter(Boolean).join(' ')].filter(Boolean).join('\n') : '';
}

// A week in the record, Sunday first, a day as four clocks written as numbers, "[900, 1400, 1700, 2030]": two openings,
// of which zeros are none.
const CLOCKS_A_DAY = 4;

function openings(day: unknown): DayHours | null {
  if (!Array.isArray(day) || day.length !== CLOCKS_A_DAY || !day.every(clock => clock === 0 || (Number.isInteger(clock) && clock >= 100 && clock <= 2400))) return null;
  const [from, until, again, close] = (day as number[]).map(clock => clock ? `${Math.floor(clock / 100)}:${String(clock % 100).padStart(2, '0')}` : '');
  const ranges = ([[from, until], [again, close]] as const).filter(range => range.some(Boolean));
  return ranges.every(range => range.every(Boolean)) ? dayHours(ranges) : null;
}

/** The point's opening hours, as its record gives them and the page shows them. The postcode tells the country: five digits Spain, seven Portugal. */
export function nacexPointHours(record: unknown, readAt: Date): PickupHours | null {
  const point = isRecord(record) && isRecord(record.data) ? record.data : {};
  if (!Array.isArray(point.horario) || point.horario.length !== 7) return null;
  const listed: unknown[] = point.horario;
  const week = [1, 2, 3, 4, 5, 6, 0].map(day => openings(listed[day]));
  const postcode = cleanScalar(point.codigoPostal, 12);
  const country = /^\d{5}$/.test(postcode) ? 'ES' : /^\d{4}-?\d{3}$/.test(postcode) ? 'PT' : null;
  // Seven days closed are a point without hours, not one that never opens.
  return week.some(day => day?.length) ? pickupHours({ time_zone: pointTimeZone(country, postcode), read_at: readAt.toISOString(), week }) : null;
}

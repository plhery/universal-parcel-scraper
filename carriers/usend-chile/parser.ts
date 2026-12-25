import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { AnyNode } from 'domhandler';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { courierFields, sinceLastMove } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { calendarDay } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { usendStage } from './status.js';

export const PROVIDER = 'USEND';
// A delivered guide's page, with its pieces, photos and map, is about 120 kilobytes.
export const USEND_MAX_BYTES = 1024 * 1024;
// Guides and the codes the tracker is offered: letters and digits, with at least one digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,20}$/;
// A guide, "WB" and its serial: the number the page's not-found notice speaks for.
const GUIDE = /^WB\d{6,12}$/;
// Bot checks a CDN or firewall could put in place of the page.
const CHALLENGE = /_cf_chl_opt|cf-turnstile|challenge-platform|<title>\s*(?:Just a moment|Attention Required)|AwsWafIntegration|awswaf\.com|g-recaptcha|h-captcha/i;
// The day over a group of movements, "Tuesday, 18 de June del 2024": English names whatever the language asked.
const DAY = /^(?:[a-záéíóúñ]+,\s*)?(\d{1,2})\s+de\s+([a-zé]+)\s+del?\s+(\d{4})$/i;
const CLOCK = /^(\d{1,2}):(\d{2})\s*([ap])\.?\s*m\.?$/i;
const MONTHS: ReadonlyMap<string, number> = new Map([
  ...['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
    .map((name, index) => [name, index + 1] as const),
  ...['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre']
    .map((name, index) => [name, index + 1] as const),
  ['setiembre', 9],
]);
/**
 * Movements of the signed delivery receipt (the "cargo") on its way back to the
 * origin agency and the shipper after the delivery: not the parcel's.
 */
const RECEIPT = new Set(['cargo enviado a origen', 'cargo llego a origen', 'se retornado el cargo']);
// Where a movement happened, as its detail line names the agency: "Agencia: CONCEPCION",
// "En Agencia:SANTIAGO", "Arribó en Agencia (SANTIAGO)", or a dispatch's "Desde: SANTIAGO --> Hacia: CONCEPCION".
const PLACES = [
  /^(?:en\s+)?agencia\s*:\s*([^:()]+)$/i,
  /^arrib[oó]\s+en\s+agencia\s*\(([^()]+)\)$/i,
  /^desde\s*:\s*(.+?)\s*(?:-->|->)?\s*hacia\s*:/i,
];
const MAX_ITEMS = 400;
const MAX_EVENTS = 100;

/** A number for USEND's tracker, in upper case as the tracker reads it; anything else is not one USEND issues. */
export function normalizeUsendNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'USEND numbers are six to twenty letters and digits');
  return number;
}

function wordingKey(value: string): string {
  return value.toLocaleLowerCase('es').trim().split(/\s+/).join(' ');
}

/** The calendar day over a group of movements, or null for text that is not one. */
function dayOf(value: string): string | null {
  const match = DAY.exec(value);
  const month = match ? MONTHS.get(match[2]!.toLowerCase()) : undefined;
  return match && month ? calendarDay(Number(match[3]), month, Number(match[1])) : null;
}

/** A movement's clock, "10:07 pm", on its day: the agency's wall clock, to the minute. */
function wallClock(day: string, value: string): string {
  const match = CLOCK.exec(value);
  const hour = match ? Number(match[1]) : NaN;
  const minute = match ? Number(match[2]) : NaN;
  if (!match || hour < 1 || hour > 12 || minute > 59) throw new SchemaError(PROVIDER, 'USEND returned an invalid movement time');
  const hours = (hour % 12) + (match[3]!.toLowerCase() === 'p' ? 12 : 0);
  return `${day}T${String(hours).padStart(2, '0')}:${match[2]}:00`;
}

/** The agency a movement's detail line names, or nothing. Signatories, vehicles and creation notes name none. */
function placeOf(detail: string): string | undefined {
  for (const pattern of PLACES) {
    const name = pattern.exec(detail)?.[1]?.trim();
    if (name && /^[A-Za-zÁÉÍÓÚÑáéíóúñ][A-Za-zÁÉÍÓÚÑáéíóúñ .'-]{0,59}$/.test(name)) return name;
  }
  return undefined;
}

/** The text of the page's own notices and headings, whitespace collapsed. */
function textOf($: CheerioAPI, selector: Parameters<CheerioAPI>[0]): string {
  return clean($(selector).first().text(), 200);
}

/** The value a card of the page shows under a label, such as `Destinatario`. The forms below the cards repeat some labels, blank. */
function field($: CheerioAPI, label: string): string {
  const labels = $('.form-group > label').filter((_, node) => clean($(node).text(), 60) === label).first();
  const control = labels.siblings('.form-control').first();
  const value = clean(control.is('input') ? control.attr('value') : control.text(), 300);
  return /\p{L}/u.test(value) ? value : '';
}

/**
 * The guide's shipper, without the client number before the name, and its recipient.
 * The address reads "street - commune - city / Zona: …": the zone is USEND's own.
 */
function details($: CheerioAPI): Pick<CarrierResult, 'sender_name' | 'receiver_name' | 'receiver_address'> {
  const sender = field($, 'Remitente').replace(/^\d+\s*-\s*/, '');
  const recipient = field($, 'Destinatario');
  const parts = field($, 'Dirección de Entrega').replace(/\s*\/\s*Zona\s*:.*$/i, '').split(/\s+-\s+/).filter(Boolean);
  const address = parts.length > 2 ? `${parts.slice(0, -2).join(' - ')}\n${parts.slice(-2).join(', ')}` : parts.join(', ');
  return {
    ...(sender ? { sender_name: sender } : {}),
    ...(recipient ? { receiver_name: recipient } : {}), ...(address ? { receiver_address: address } : {}),
  };
}

// Words for whoever took it, which name nobody.
const NOBODY = /^(?:(?:el|la) )?(?:mism[oa]|titular|cliente|destinatari[oa]|recepci[oó]n)$/iu;

/** What a movement's detail line says after a label: "Firma Recibio : <name>", "Operador: <name>". */
function personOf($: CheerioAPI, movement: Cheerio<AnyNode>, label: RegExp): string {
  const next = movement.find('.timeline-content > p strong').filter((_, node) => label.test(clean($(node).text(), 40))).get(0)?.nextSibling;
  const name = next?.nodeType === 3 ? clean($(next).text(), 120) : '';
  return /\p{L}/u.test(name) && !NOBODY.test(name) ? name : '';
}

/** A run by the day over it and its wording, which numbers the visit. A piece's clock can differ from the guide's. */
const runKey = (day: string, wording: string): string => JSON.stringify([day, wording]);
const wordingOf = (movement: Cheerio<AnyNode>): string => clean(movement.find('h3.timeline-title').first().text(), 200);

/** The courier each run names. Only the pieces' own timelines, which repeat the guide's movements, give one. */
function couriersOf($: CheerioAPI): ReadonlyMap<string, string> {
  const couriers = new Map<string, string>();
  for (const list of $('.fold-content ul.timeline').toArray()) {
    let day = '';
    for (const item of $(list).children('li.timeline-item').toArray()) {
      const node = $(item);
      if (node.hasClass('period')) day = clean(node.find('.timeline-title').first().text(), 80);
      const key = runKey(day, wordingOf(node));
      // "<name> (G) <name>": the courier, then in some runs a second person.
      const courier = clean(personOf($, node, /^Operador\s*:$/i).split('(', 1)[0], 120);
      if (courier && !couriers.has(key)) couriers.set(key, courier);
    }
  }
  return couriers;
}

/** A movement of the guide, with who signed and the courier of its run. */
interface Movement { event: CarrierEvent; signer: string; courier: string }

/**
 * The movements of the guide's "Historial", newest first as the page lists them.
 * Each day is a `period` item over its movements; a movement gives its clock,
 * its wording and a detail line. The agency and the person who signed are kept
 * from the detail: it also names the vehicle, the signer's ID number and the
 * staff who created the guide. The pieces' own timelines repeat the
 * guide's and give only the courier of a run.
 */
function history($: CheerioAPI): Movement[] {
  const card = $('h6.card-title').filter((_, heading) => clean($(heading).text(), 40).toLowerCase() === 'historial').first().closest('.card');
  const lists = card.find('ul.timeline');
  if (!card.length || lists.length !== 1) throw new SchemaError(PROVIDER, 'USEND returned a page without its history');
  const items = lists.first().children('li.timeline-item');
  if (items.length > MAX_ITEMS) throw new SchemaError(PROVIDER, 'USEND returned an oversized history');
  const movements: Movement[] = [];
  const seen = new Set<string>();
  const couriers = couriersOf($);
  let day: string | null = null;
  let heading = '';
  for (const item of items.toArray()) {
    const node = $(item);
    if (node.hasClass('period')) {
      heading = clean(node.find('.timeline-title').first().text(), 80);
      day = dayOf(heading);
      if (!day) throw new SchemaError(PROVIDER, 'USEND returned an invalid history day');
      continue;
    }
    const wording = wordingOf(node);
    if (!wording || RECEIPT.has(wordingKey(wording))) continue;
    if (!day) throw new SchemaError(PROVIDER, 'USEND returned a movement without its day');
    const local = wallClock(day, clean(node.find('.timeline-info span').first().text(), 20));
    const location = placeOf(clean(node.find('.timeline-content > p').first().text(), 300));
    const key = JSON.stringify([local, wording, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const staged = usendStage(wording);
    const event: CarrierEvent = {
      local_time: local,
      ...(location ? { location } : {}),
      description: wording,
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
    };
    movements.push({ event, signer: personOf($, node, /^Firma Recibi[oó]\s*:$/i), courier: couriers.get(runKey(heading, wording)) ?? '' });
  }
  return movements;
}

/**
 * The guest tracker's page for a guide, `portal.usend.cl/rastrear-shipper/{guide}`.
 * Its heading names the guide it shows. For a guide it does not hold it answers
 * HTTP 200 with an empty heading and a notice that the guide "no existe"; it
 * answers the same for the shipment's other codes it does not look up by, so
 * the notice settles only a guide.
 */
export function parseUsend(html: string, raw: string): CarrierResult {
  const number = normalizeUsendNumber(raw);
  const $ = load(html);
  const shown = normalizeTrackingNumber(textOf($, '#basic-layout-form strong'));
  if (!shown) {
    const notice = $('.alert.alert-danger').filter((_, alert) => /no existe/i.test($(alert).text())).first();
    if (notice.length) {
      const asked = normalizeTrackingNumber(clean(notice.find('strong').first().text(), 64));
      if (asked !== number) throw new IndeterminateError(PROVIDER, 'USEND answered for another number');
      if (GUIDE.test(number)) throw new NotFoundError(PROVIDER, 'USEND has no guide under the number');
      throw new IndeterminateError(PROVIDER, 'USEND\'s tracker shows nothing for the number', { reason: 'portal_not_found' });
    }
    if (CHALLENGE.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'USEND answered with a browser check');
    throw new SchemaError(PROVIDER, 'USEND returned a page without a guide');
  }
  if (shown !== number) throw new IndeterminateError(PROVIDER, 'USEND answered for another shipment');
  const movements = history($);
  const events = movements.map(({ event }) => event);
  if (!events.length) throw new NoHistoryError(PROVIDER, 'USEND lists the guide without movements', { reason: 'listed' });
  const newest = events[0]!;
  const staged = events.find((event) => event.stage);
  const stage = staged?.stage as Stage | undefined;
  const signer = stage === 'delivered' ? movements.find(({ event }) => event === staged)?.signer : '';
  const couriers = new Map(movements.map(({ event, courier }) => [event, courier]));
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: staged!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time,
    expected_delivery: null,
    ...details($),
    ...(signer ? { signed_by: signer } : {}),
    ...(stage === 'returned' ? {} : courierFields(sinceLastMove(events).map((event) => ({ name: couriers.get(event) })))),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}

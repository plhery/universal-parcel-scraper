import { load, type CheerioAPI } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { CARRIER_DEFINITIONS } from '../../core/catalog/definitions.js';
import { brandCarrierIds } from '../../core/catalog/hints.js';
import { isBrtCustomerParcelId, isBrtTrackingNumber } from '../../core/detection/brt.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { collectByDay } from '../../core/result/pickup.js';
import { plannedEvent, plannedEvents } from '../../core/result/planned.js';
import { languageStageStatus, type ClassifiedStatus, type Stage } from '../../core/status/index.js';
import { onReturnLeg, returnLegStage } from '../../core/status/returnLeg.js';
import type { CarrierId } from '../../generated/catalog.js';
import { paddedDate } from '../../core/time/fields.js';
import { calendarDay, countryCode, countryTimeZone, isoTime, sharedClockZone } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { API_LABELS } from '../dpd/status.js';
import { DEPOT, isBrtCarrierDepot } from './depot.js';
import { brtEnglishLabel, classifyBrtStatus, DPD_INTAKE, DPD_TRANSIT, isBrtClaim, startsBrtReturn } from './status.js';

/**
 * The identifier BRT's form takes. A shipment number typed after BRT's name is its twelve digits, and the
 * eighteen digits of a parcel label's barcode open with the parcel ID.
 */
export function normalizeBrtNumber(raw: string): string {
  const number = raw.replace(/\s/g, '').toUpperCase();
  if (!isBrtTrackingNumber(number)) {
    throw new InvalidInputError('BRT', 'BRT requires a twelve-digit shipment number, fourteen-digit BRTcode or parcel ID');
  }
  if (/^\d{18}$/.test(number)) return number.slice(0, 15);
  return /^BRT\d{12}$/.test(number) ? number.slice(3) : number;
}

/**
 * A parcel ID ("ID collo"), searched through the form's customer parcel ID
 * route: fifteen digits, or a customer parcel ID of EOB and seventeen digits.
 */
export function isBrtParcelId(number: string): boolean {
  return /^\d{15}$/.test(number) || isBrtCustomerParcelId(number);
}

/** The label in a table's first cell of a row, as BRT prints it. */
function rowLabel($: CheerioAPI, row: Parameters<CheerioAPI>[0]): string {
  return clean($(row).children('td').first().text(), 40);
}

/**
 * The shipment's own detail table. A held parcel ("giacenza") adds a second
 * table of the same class, headed by its storage number, which is not shipment
 * identity.
 */
function shipmentTables($: CheerioAPI) {
  return $('table.table_dati_spedizione').filter((_, table) =>
    $(table).find('tr').toArray().some((row) => ['N. spedizione', 'BRTcode'].includes(rowLabel($, row))));
}

/**
 * The scan table, with its four columns. A shipment handed to DPD abroad adds a
 * two-column link box of the same class, which is not history.
 */
function scanTables($: CheerioAPI) {
  return $('table.table_stato_dati').filter((_, table) => $(table).find('tr').first().children('td, th').length === 4);
}

/**
 * The last day to collect a parcel waiting at a BRT-fermopoint or locker, as DD.MM.YYYY, or ''. BRT writes it at the end
 * of a sentence, in a table of its own under the shipment's.
 */
function collectionEnd($: CheerioAPI): string {
  const days = $('table.table_dati_spedizione td').toArray()
    .map((cell) => /\bBRT[- ](?:fermopoint|locker)\b[^\d]{1,40}(\d{2}\.\d{2}\.\d{4})$/i.exec(clean($(cell).text(), 200))?.[1] ?? '').filter(Boolean);
  return new Set(days).size === 1 ? days[0]! : '';
}

/**
 * The day BRT's page expects the delivery on, in a box of its own: "il 23.12.2026", or the day alone on the English page.
 * Without that box, the day the delivery was asked for, which BRT keeps to: "on 21.12.2026 09.00", among the shipment's
 * data. Its hour is the one asked for, not the courier's.
 */
function expectedDay($: CheerioAPI): string {
  const dayIn = (labels: readonly string[], form: RegExp): string => {
    const rows = $('table.table_dati_spedizione tr').filter((_, row) => labels.includes(rowLabel($, row)));
    const day = rows.length === 1 ? form.exec(clean(rows.children('td').last().text(), 40)) : null;
    return day ? calendarDay(Number(day[3]), Number(day[2]), Number(day[1])) ?? '' : '';
  };
  return dayIn(['Consegna stimata', 'Expected delivery date'], /^(?:il )?(\d{2})\.(\d{2})\.(\d{4})$/)
    || dayIn(['Consegna richiesta'], /^(?:il|on) (\d{2})\.(\d{2})\.(\d{4})(?: \d{2}\.\d{2})?$/);
}

// BRT's reply for a shipment number it has not found, which also answers a
// shipment it has not processed yet, in English and in Italian. The parcel ID
// search replies without the code.
const NOT_FOUND_OR_PROCESSING = [
  'Shipment not found or still being processed in our systems. Correct the entered parameter or wait and then repeat the search',
  'Spedizione non trovata oppure ancora in elaborazione nei nostri sistemi. '
    + 'Correggere il parametro immesso oppure attendere e ripetere successivamente la ricerca',
];

/** "Spedizione mancante o errata" (missing or wrong shipment): BRT's error for a BRTcode it shows no shipment for, known by its code in either language. */
const MISSING_SHIPMENT = /^TIS0734 \S/;

/** The message of the failure MISSING_SHIPMENT gives. Recognition asks such a code again soon, as BRT may still show it. */
export const BRT_NOT_PROCESSED = 'BRT has not processed the shipment yet';

/** The error the portal reports under its "Errori riscontrati" heading, or '' when it reports none. */
function portalError($: CheerioAPI): string {
  const scope = $('#box_tool_content');
  const heading = scope.children('h3.separatore');
  const errors = scope.children('#box_contenuti').clone();
  errors.find('script, style').remove();
  return scope.length === 1 && errors.length === 1 && heading.length === 1 && clean(heading.text(), 80) === 'Errori riscontrati'
    ? clean(errors.text(), 300) : '';
}

/** Explains a page without shipment details: BRT's own negative or not-found reply, else inconclusive. */
function throwPortalError($: CheerioAPI, number: string): never {
  const error = portalError($);
  if (number.length === 14 && [`TIS0868 Parcel Label number ${number} not found`, `TIS0868 Parcel label number ${number} non trovato`].includes(error)) {
    throw new NotFoundError('BRT');
  }
  if (number.length === 14 && MISSING_SHIPMENT.test(error)) {
    throw new IndeterminateError('BRT', BRT_NOT_PROCESSED, { reason: 'portal_not_found' });
  }
  if (NOT_FOUND_OR_PROCESSING.some((reply) => error === `TIS0564 ${reply}` || (isBrtParcelId(number) && error === reply))) {
    throw new IndeterminateError('BRT', 'BRT has not found the shipment or not processed it yet', { reason: 'portal_not_found' });
  }
  throw new IndeterminateError('BRT', 'BRT did not return shipment history');
}

/**
 * The link from a parcel-ID result to its list of parcels, which names each
 * parcel's BRT and customer IDs. Only a relative link to that list for the
 * same shipment is followed.
 */
export function brtParcelListPath(html: string, number: string): string {
  const $ = load(html);
  const shipments = shipmentTables($);
  // The search covers about two months, so an older parcel ID is not found either.
  if (!shipments.length && !scanTables($).length) throwPortalError($, number);
  const shipment = shipments.length === 1
    ? shipments.find('tr').filter((_, row) => rowLabel($, row) === 'N. spedizione').children('td').last().text()
    : '';
  const href = $('a#aColli').attr('href') ?? '';
  const url = /^sped_colli_lista\.htm\?[^#\s]*$/.test(href) ? new URL(href, 'https://vas.brt.it/vas/') : null;
  if (!url || !/^\d{12}$/.test(clean(shipment, 20)) || url.searchParams.get('nspediz') !== clean(shipment, 20)) {
    throw new SchemaError('BRT', 'BRT returned no parcel list for the parcel ID');
  }
  url.searchParams.set('lang', 'en');
  return `${url.pathname}${url.search}`;
}

/**
 * The shipment number a fourteen-digit number holds after the two digits of its year. BRT's search covers a year,
 * so the year is this one or the last.
 */
export function brtDatedShipment(number: string, now = new Date()): { readonly shipment: string; readonly year: string } | null {
  const year = `20${number.slice(0, 2)}`;
  const age = now.getUTCFullYear() - Number(year);
  return /^\d{14}$/.test(number) && (age === 0 || age === 1) ? { shipment: number.slice(2), year } : null;
}

/** The year BRT files a shipment under, which its page's link to the shipment's parcels names, or null. */
export function brtShipmentYear(html: string): string | null {
  return /^sped_colli_lista\.htm\?(?:[^#\s]*&)?AnnoSpedizione=(\d{4})(?:&|$)/.exec(load(html)('a#aColli').attr('href') ?? '')?.[1] ?? null;
}

/**
 * Whether a parcel list's cell names the parcel ID. For some shipments BRT masks
 * each ID in the list but its last four characters with asterisks: such a cell
 * names it when its length and visible characters agree.
 */
function namesParcel(cell: string, number: string): boolean {
  const visible = /^\*+([0-9A-Z]{4,})$/.exec(cell)?.[1];
  return cell === number || (visible !== undefined && cell.length === number.length && number.endsWith(visible));
}

/** Whether BRT's parcel list for the shipment names the requested parcel ID. */
export function brtParcelListNames(html: string, number: string): boolean {
  const $ = load(html);
  const tables = $('table.table_spedizione').filter((_, table) =>
    $(table).find('tr').first().children('td, th').map((__, node) => clean($(node).text(), 40)).get().join('|') === 'ID collo BRT|ID collo cliente');
  if (tables.length !== 1) throw new SchemaError('BRT', 'BRT parcel list changed');
  const rows = tables.find('tr').slice(1).toArray();
  if (rows.length === 0 || rows.length > 500) throw new SchemaError('BRT', 'BRT parcel list changed');
  return rows.some((row) => $(row).children('td').toArray().some((cell) => namesParcel(clean($(cell).text(), 40), number)));
}

// BRT's depots in Italy keep Italian civil time: DPD's tracking of the same
// parcels gives their scans the same clocks with Italy's offset.
const HOME_ZONE = 'Europe/Rome';
/** The stages that show a parcel moved before a scan dated after them. */
const MOVED: ReadonlySet<string> = new Set(['in_transit', 'customs', 'out_for_delivery', 'failed_attempt', 'ready_for_pickup']);
// The countries on another clock whose depots BRT's page shows on Italy's: DPD Portugal's tracking gives
// the same scans an hour earlier, at Lisbon's offset.
const HOME_CLOCK_ABROAD = new Set(['Europe/Lisbon']);

/**
 * The zones of the countries a depot's name gives. The DPD network's depots
 * abroad, through which BRT sends and receives parcels, come in the same form
 * as BRT's, named after their country ("DPD-ROV-GERMANIA", "BELGIO/LUSSEMBURGO")
 * or DPD and their region ("DPD FR NORD"). Null for a place that is not a
 * depot or names a country of several zones; empty when it names none.
 */
function depotZones(place: string): string[] | null {
  const name = DEPOT.exec(place)?.[1];
  if (!name) return null;
  const words = name.split(/[^\p{L}]+/u).filter(Boolean);
  const zones = new Set<string>();
  // Every run of words, so that "REGNO UNITO" counts. Two letters would read as a country code.
  for (let start = 0; start < words.length; start += 1) {
    for (let end = start + 1; end <= words.length; end += 1) {
      const run = words.slice(start, end).join(' ');
      const country = run.length > 2 ? countryCode(run) : null;
      if (!country) continue;
      const zone = countryTimeZone(country);
      if (!zone) return null;
      zones.add(zone);
    }
  }
  return [...zones];
}

/**
 * The zones a depot's two-letter words give as country codes, as "FR" in
 * "CHR-FR SUD". BRT's own depots open with their province's two letters, which
 * can be another country's code ("NA-…" is Naples and Namibia). Null when a
 * word is no code of a single-zone country, or the name has none.
 */
function codeZones(place: string): string[] | null {
  const codes = DEPOT.exec(place)?.[1]?.split(/[^\p{L}]+/u).filter((word) => word.length === 2) ?? [];
  const zones = new Set<string>();
  for (const code of codes) {
    const zone = countryTimeZone(code);
    if (!zone) return null;
    zones.add(zone);
  }
  return zones.size ? [...zones] : null;
}

// BRT's out-of-home depot, which delivers to its BRT-fermopoint points and lockers, is named "OOH" and its town
// ("OOH MILANO (550)"); a parcel for such a point gets no arrival depot on its page.
const OUT_OF_HOME = /^OOH\s/i;

/**
 * The clocks a scan's place may keep. A depot named after a country keeps
 * that country's clock or BRT's own, Italy's; a Portuguese one is known to be
 * on Italy's. A depot naming none is one of
 * BRT's in Italy only where the caller knows it to be or where it is BRT's
 * out-of-home depot; elsewhere a two-letter country code in its name counts as
 * its country.
 */
function clockZones(place: string, inItaly: boolean): string[] | null {
  const zones = depotZones(place);
  if (!zones) return null;
  if (zones.length === 1 && HOME_CLOCK_ABROAD.has(zones[0]!)) return [HOME_ZONE];
  if (zones.length) return [HOME_ZONE, ...zones];
  if ((inItaly || OUT_OF_HOME.test(place)) && !/^DPD\b/i.test(place)) return [HOME_ZONE];
  const codes = codeZones(place);
  return codes ? [HOME_ZONE, ...codes] : null;
}

/**
 * A scan's date and clock. A clock that reads as the same instant on each of
 * its place's zones, and only once on Italy's, is that instant; other clocks
 * stay local times. A scan BRT dates by its day alone, as it does a delivery
 * round, keeps that day; any other date or clock stays provider text.
 */
function scanClock(date: string, clock: string, zones: readonly string[] | null): { time?: string; local_time?: string; provider_time_text?: string } {
  const match = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(paddedDate(date));
  const day = match && calendarDay(Number(match[3]), Number(match[2]), Number(match[1]));
  if (day && !clock) return { local_time: day };
  const time = /^(\d{1,2})\.(\d{2})$/.exec(clock);
  if (day && time && Number(time[1]) < 24 && Number(time[2]) < 60) {
    const wall = `${day}T${time[1]!.padStart(2, '0')}:${time[2]}:00`;
    if (zones && DateTime.fromISO(wall, { zone: HOME_ZONE }).getPossibleOffsets().length === 1 && sharedClockZone(zones, wall)) {
      const placed = isoTime(wall, HOME_ZONE);
      if (placed?.iso.startsWith(wall)) return { time: placed.iso };
    }
    return { local_time: wall };
  }
  const raw = clean(`${date} ${clock}`, 64);
  return raw ? { provider_time_text: raw } : {};
}

// The zone furthest ahead of UTC, for a place no zone settles.
const LATEST_ZONE = 'Etc/GMT-14';

/**
 * Whether a scan is dated by a day alone that has not begun on any clock its place may keep, as
 * BRT dates the delivery round it lists from the day before: the plan's, not a scan yet.
 */
function comingDay(event: CarrierEvent, zones: readonly string[] | null, readAt: number): boolean {
  const day = event.local_time;
  return typeof day === 'string' && day.length === 10
    && (zones ?? [LATEST_ZONE]).every((zone) => day > (DateTime.fromMillis(readAt, { zone }).toISODate() ?? day));
}

/**
 * The network that delivers a parcel BRT sent abroad: DPD's in the single
 * country that the DPD depot of its newest scan is named after ("DPD DE …",
 * "DPD-ROV-GERMANIA"), or Chronopost, DPD's sister in France, at a "DPD CHR …"
 * depot. BRT copies that network's scans, often with their dates
 * alone; the network itself dates them.
 */
function dpdNetwork(place: string): string | undefined {
  if (/^DPD CHR\b/.test(place)) return 'chronopost';
  const words = (/^DPD\b/.test(place) ? DEPOT.exec(place)?.[1] : undefined)?.split(/[^\p{L}]+/u).filter(Boolean) ?? [];
  const countries = new Set<string>();
  for (let start = 0; start < words.length; start += 1) {
    for (let end = start + 1; end <= words.length; end += 1) {
      const country = countryCode(words.slice(start, end).join(' '));
      if (country) countries.add(country);
    }
  }
  const [country] = countries;
  return countries.size === 1
    ? brandCarrierIds('DPD').find((id) => CARRIER_DEFINITIONS[id as CarrierId]?.countries?.[0] === country) : undefined;
}

/** A partner that brings parcels to BRT from abroad under BRT's own code. */
export type BrtOriginPartner = 'chronopost' | 'dpd';

/**
 * The partner that brought a shipment to BRT, named by the depot of its oldest
 * scan: Chronopost's import depots open with `CHR-` and the DPD network's with
 * `DPD`. A shipment that started at one of BRT's own depots has none.
 */
function brtOriginPartner(place: string): BrtOriginPartner | null {
  return /^CHR-/.test(place) ? 'chronopost' : /^DPD\b/.test(place) ? 'dpd' : null;
}

/**
 * A label's reading in a shipment. Where a partner brought the parcel from
 * abroad, BRT's collection is its hand-over from that partner, which had
 * already accepted and moved the parcel: in transit.
 */
function brtStatus(label: string, partner: BrtOriginPartner | null): ClassifiedStatus | undefined {
  const mapped = classifyBrtStatus(label);
  return mapped?.stage === 'accepted' && partner ? { status: 'in_transit', stage: 'in_transit' } : mapped;
}

/**
 * Projects one BRT detail page. A parcel ID's page does not repeat the ID, so
 * it is only read together with the shipment's parcel list naming that ID.
 */
export function parseBrt(html: string, raw: string, parcelList?: string, readAt = Date.now()): CarrierResult {
  return readBrt(html, raw, parcelList, readAt).result;
}

/** One BRT detail page, read at `readAt`, with the partner that brought the shipment to BRT, if any. */
export function readBrt(html: string, raw: string, parcelList?: string, readAt = Date.now()): {
  result: CarrierResult; partner: BrtOriginPartner | null;
  /** The DPD number of a parcel BRT sent abroad, while no DPD network abroad has it yet. */
  onward: string | null } {
  const number = normalizeBrtNumber(raw);
  const $ = load(html);
  const metadata = shipmentTables($);
  const history = scanTables($);
  if (!metadata.length && !history.length) throwPortalError($, number);
  if (metadata.length !== 1 || history.length > 1) throw new SchemaError('BRT', 'BRT returned ambiguous shipment details');
  const parcelId = isBrtParcelId(number);
  const identityLabel = number.length === 14 ? 'BRTcode' : 'N. spedizione';
  const identityRows = metadata.find('tr').filter((_, node) => rowLabel($, node) === identityLabel);
  const identity = identityRows.children('td');
  const shown = clean(identity.last().text(), 40);
  if (identityRows.length !== 1 || identity.length !== 2
    || (parcelId ? !/^\d{12}$/.test(shown) || parcelList === undefined || !brtParcelListNames(parcelList, number) : shown !== number)) {
    throw new SchemaError('BRT', 'BRT returned a different or incomplete shipment');
  }
  if (!history.length) throw new IndeterminateError('BRT', 'BRT returned no tracking scans');
  const rows = history.find('tr');
  if (rows.length > 501) throw new SchemaError('BRT', 'BRT returned too many tracking scans');
  const header = rows.first().children('td, th').map((_, node) => clean($(node).text(), 40)).get();
  if (header.join('|') !== 'Data|Ora|Filiale|Evento') throw new SchemaError('BRT', 'BRT tracking columns changed');
  const scans = rows.slice(1).toArray().map((row) => {
    const cells = $(row).children('td');
    if (cells.length !== 4) throw new SchemaError('BRT', 'BRT returned an incomplete scan');
    const label = clean(cells.eq(3).text(), 160);
    // The Italian page labels a missed delivery `Destin.Assente:LASCIATO AVVISO`.
    if (!label || !/^[\p{L}][\p{L}\p{N}\s().,:'/-]{1,159}$/u.test(label)) throw new SchemaError('BRT', 'BRT returned an invalid scan label');
    return { date: clean(cells.eq(0).text(), 40), clock: clean(cells.eq(1).text(), 24), location: clean(cells.eq(2).text(), 120), label };
  });
  if (!scans.length) throw new NoHistoryError('BRT', 'BRT lists the shipment without scans', { reason: 'listed' });
  // BRT names the depot that delivers a shipment in Italy. A shipment it hands
  // to a partner abroad names none, and of its depots naming no country only
  // the first, where the shipment started, is surely in Italy.
  const arrival = metadata.find('tr').filter((_, node) => rowLabel($, node) === 'Filiale di arrivo').children('td');
  const deliveredHome = arrival.length === 2 && clean(arrival.last().text(), 80) !== '';
  const origin = scans.at(-1)!.location;
  const broughtBy = brtOriginPartner(origin);
  // BRT's FOR DELIVERY at the depot of the DPD network abroad that delivers a parcel it sent there is its copy of that
  // network's round of the day, dated alone and listed up to hours before the round, which the network's own scan starts.
  const staged = (label: string, location: string): ClassifiedStatus | undefined => {
    const mapped = brtStatus(label, broughtBy);
    return mapped?.stage === 'out_for_delivery' && !deliveredHome && dpdNetwork(location)
      ? { status: 'in_transit', stage: 'in_transit' } : mapped;
  };
  const read = scans.map(({ date, clock, location, label }) => {
    const mapped = staged(label, location);
    const zones = clockZones(location, deliveredHome || location === origin);
    // A delivery reads as BRT's DELIVERED, or as its CONSEGNATA on the Italian page.
    const delivered = brtEnglishLabel(label) ? 'Consegnata' : 'Delivered';
    const event: CarrierEvent = { description: mapped?.status === 'delivered' ? delivered : label, provider_status: label,
      ...(mapped ? { stage: mapped.stage } : {}), ...(startsBrtReturn(label) ? { return_state: 'under_way' as const } : {}),
      ...(location && !isBrtCarrierDepot(location) ? { location } : {}), ...scanClock(date, clock, zones) };
    return { event, location, coming: comingDay(event, zones, readAt) };
  });
  // A round on a day still to come is held back from the scans as a planned step until that day.
  const listed = read.filter((scan) => !scan.coming);
  const upcoming = plannedEvents(read.filter((scan) => scan.coming).map((scan) => plannedEvent(scan.event)));
  if (!listed.length) throw new NoHistoryError('BRT', 'BRT lists only a delivery round still to come', { reason: 'listed', plannedEvents: upcoming });
  // Source order also carries undated scans and clocks of several zones, so scans are not sorted. Only a round dated by its
  // day and listed under the scans of the days before, the evening's departure for instance, comes first.
  const round = listed.findIndex(({ event }) => event.local_time?.length === 10);
  if (round > 0 && listed.slice(0, round).every(({ event }) => event.time && dayOf(event.time) < listed[round]!.event.local_time!)) {
    listed.unshift(...listed.splice(round, 1));
  }
  const events = listed.map((scan) => scan.event);
  const latest = events[0]!;
  // A claim filed on a shipment that reached its end, or goes back, leaves it so: the scan before decides.
  const claims = events.findIndex((event) => !isBrtClaim(String(event.provider_status)));
  const sentBack = events.map((event) => event.return_state).lastIndexOf('under_way');
  const decides = claims > 0 && (events[claims]!.stage === 'delivered' || sentBack >= claims) ? claims : 0;
  const decider = events[decides]!;
  let mapped = staged(String(decider.provider_status), listed[decides]!.location);
  // BRT writes RETURNED TO SENDER as the way back starts: the scans above it carry the shipment back, and its
  // DELIVERED there is the sender's.
  for (const event of events.slice(0, Math.max(0, sentBack))) if (event.stage) Object.assign(event, onReturnLeg(event.stage as Stage));
  if (mapped && sentBack > decides) mapped = { status: 'exception', stage: returnLegStage(mapped.stage) };
  for (const event of events.slice(0, decides)) Object.assign(event, { stage: mapped!.stage, stage_source: 'none' });
  // BRT can date the collection after the departure or an arrival, at the end of the depot's round: the parcel is on its way.
  const at = (event: CarrierEvent) => Date.parse(event.time ?? '');
  for (const event of events) {
    if (event.stage !== 'accepted' || !events.some((other) => at(other) < at(event) && MOVED.has(String(other.stage)))) continue;
    event.stage = 'in_transit';
    if (event === decider) mapped = { status: 'in_transit', stage: 'in_transit' };
  }
  const goodsRows = metadata.find('tr').filter((_, node) => rowLabel($, node) === 'Natura merce');
  const weightText = goodsRows.length === 1 ? clean(goodsRows.children('td').last().text(), 300) : '';
  const weightLabels = weightText.match(/\bPeso \(kg\):/g) ?? [];
  const weightMatch = /\bPeso \(kg\):\s*(\d+(?:[,.]\d{1,4})?)(?=\s+Volume\b|$)/.exec(weightText);
  const parcels = [...weightText.matchAll(/\bColli:\s*(\d+)/g)];
  const single = parcels.length === 1 && parcels[0]![1] === '1';
  // The declared weight is the whole shipment's: the parcel's own only when the shipment is that one parcel.
  const weight = single && weightLabels.length === 1 && weightMatch ? Number(weightMatch[1]!.replace(',', '.')) : NaN;
  // The sender's name, then a no-break space and their province or country in up to three letters.
  const senderRow = metadata.find('tr').filter((_, node) => rowLabel($, node) === 'Mittente').children('td');
  const sender = senderRow.length === 2 ? clean(senderRow.last().text().replace(/\u00a0\s*\p{Lu}{0,3}\s*$/u, ''), 160) : '';
  // A shipment of one parcel that BRT sent from Italy and DPD delivers abroad: the detail
  // names the parcel's DPD number. BRT's DPD import depots in Italy go by their province's letters.
  const dpdRow = metadata.find('tr').filter((_, node) => rowLabel($, node) === 'Parcel number dpd').children('td');
  const dpdNumber = dpdRow.length === 2 ? clean(dpdRow.last().text(), 40) : '';
  const exported = !deliveredHome && !/^DPD\b/.test(origin) && single && /^\d{14}$/.test(dpdNumber);
  const partner = exported ? dpdNetwork(scans[0]!.location) : undefined;
  const result: CarrierResult = { status: mapped?.status ?? 'unknown', ...(mapped ? { current_stage: mapped.stage } : {}),
    last_status_text: decider.description, last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(mapped?.stage === 'delivered' && decider.time ? { delivered_at: decider.time } : {}),
    ...collectByDay(mapped?.stage, collectionEnd($)),
    ...(Number.isFinite(weight) && weight > 0 && weight <= 100_000 ? { weight_kg: weight } : {}),
    ...(/\p{L}/u.test(sender) ? { sender_name: sender } : {}),
    ...(partner ? { delivery_carrier: partner, delivery_tracking_number: dpdNumber } : {}),
    ...(upcoming.length ? { planned_events: upcoming } : {}),
    events: events.slice(0, 100) };
  return { result: withEstimate(result, { expected_delivery: expectedDay($) }), partner: broughtBy, onward: exported && !partner ? dpdNumber : null };
}

// The fields of a result's current status.
const STATUS_FIELDS = ['status', 'current_stage', 'current_stage_source', 'last_status_text', 'last_update', 'last_update_local', 'delivered_at'] as const;
// The fields of a result's delivery estimate.
const ESTIMATE_FIELDS = ['expected_delivery', 'expected_delivery_from'] as const;

/** The fields of `answer` that `fields` names and it gives. */
function picked(answer: CarrierResult, fields: readonly string[]): Partial<CarrierResult> {
  return Object.fromEntries(fields.flatMap((field) => answer[field] === undefined ? [] : [[field, answer[field]]]));
}

/** The calendar day a clock or an estimate opens with, or ''. */
function dayOf(value: unknown): string {
  return typeof value === 'string' ? /^\d{4}-\d{2}-\d{2}/.exec(value)?.[0] ?? '' : '';
}

/**
 * An estimate, BRT's own or another tracker's, stands for a shipment BRT has not delivered,
 * turned back or left at a pickup point, until BRT misses the delivery that day or scans the parcel on
 * a later one. Beside a day BRT's page gives, another tracker's adds only its hours on that day.
 */
export function withEstimate(result: CarrierResult, estimate: CarrierResult): CarrierResult {
  const expected = dayOf(estimate.expected_delivery);
  const own = dayOf(result.expected_delivery);
  const newest = result.events?.[0];
  const scanned = dayOf(newest?.time ?? newest?.local_time);
  if (!expected || (own && own !== expected) || result.status === 'delivered'
    || ['delivered', 'returned', 'ready_for_pickup'].includes(String(result.current_stage)) || newest?.return_state
    || expected < scanned || (expected === scanned && newest?.stage === 'failed_attempt')) return result;
  return { ...result, ...picked(estimate, ESTIMATE_FIELDS) };
}

/**
 * The shipment with the leg its partner carried it on before BRT: the
 * partner's dated scans before BRT's first scan beyond the shipping data it was
 * sent, which may have come before them. A clock without an offset may be up
 * to 14 hours ahead of UTC, so a scan before one is dated more than 14 hours
 * before its reading as UTC. These scans and BRT's shipping data follow BRT's other
 * scans, in time order when all are dated. While BRT has only the shipping
 * data, the partner's newer scan gives the current status. The partner's
 * delivery estimate stands while BRT's scans have not overtaken it.
 */
export function withOriginLeg(result: CarrierResult, partner: CarrierResult): CarrierResult {
  return withEstimate(originLeg(result, partner), partner);
}

function originLeg(result: CarrierResult, partner: CarrierResult): CarrierResult {
  const events = result.events ?? [];
  let handover = events.length - 1;
  while (handover >= 0 && events[handover]!.stage === 'registered') handover -= 1;
  const scan = events[handover];
  const before = !scan ? Infinity
    : scan.time ? Date.parse(scan.time)
      : typeof scan.local_time === 'string' ? Date.parse(`${scan.local_time}Z`) - 14 * 3_600_000 : NaN;
  const leg = (partner.events ?? []).filter((event) => event.time && Date.parse(event.time) < before);
  if (!leg.length) return result;
  const older = [...leg, ...events.slice(handover + 1)];
  if (older.every((event) => event.time)) older.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  const merged: CarrierResult = { ...result, events: [...events.slice(0, handover + 1), ...older].slice(0, 100) };
  if (scan || older[0] !== partner.events![0]) return merged;
  for (const field of STATUS_FIELDS) delete merged[field];
  return { ...merged, ...picked(partner, STATUS_FIELDS) };
}

/**
 * A parcel BRT sent abroad, with the DPD group's answer for the DPD number its detail gives,
 * while BRT's newest scan is still its own. DPD's milestones after that scan, each once at its
 * newest date and without a place, come first and give the current status. The parcel was
 * BRT's already, so DPD's hand-over and intake are in transit. The DPD estimate stands as a
 * partner's does.
 */
export function withOnwardLeg(result: CarrierResult, dpd: CarrierResult): CarrierResult {
  const events = result.events ?? [];
  const since = events[0]?.time ? Date.parse(events[0].time) : NaN;
  const leg = Number.isFinite(since) ? (dpd.events ?? []).filter((event) => event.time && Date.parse(event.time) > since)
    .map((event) => (event.stage === 'accepted' || event.stage === 'registered' ? { ...event, stage: 'in_transit' } : event)) : [];
  if (!leg.length) return withEstimate(result, dpd);
  const latest = leg[0]!;
  const stage = latest.stage as Stage | undefined;
  const merged: CarrierResult = { ...result, events: [...leg, ...events].slice(0, 100),
    last_status_text: latest.description ?? result.last_status_text, last_update: latest.time ?? null };
  delete merged.last_update_local;
  if (stage) {
    delete merged.delivered_at;
    Object.assign(merged, { status: languageStageStatus(stage), current_stage: stage }, stage === 'delivered' ? { delivered_at: latest.time } : {});
  }
  // BRT's own day is judged again: DPD's scans can have overtaken it.
  const { expected_delivery, ...told } = merged;
  return withEstimate(withEstimate(told, { expected_delivery }), dpd);
}

// A place in Italy as the partners write it: Chronopost's "Town - IT (depot 82)", DPD's "Town, IT".
const ITALIAN_PLACE = /(?:^|, | - )(?:IT|Italy|Italia)(?: \(depot \d{1,6}\))?$/;

/**
 * A partner's answer for a BRTcode BRT has not processed yet, standing for
 * BRT's own when it shows the parcel bound for Italy, where the DPD group's
 * network is BRT: an Italian destination or a scan placed in Italy. Otherwise
 * null, and none of its scans are BRT's.
 */
export function partnerShipment(partner: CarrierResult): CarrierResult | null {
  const events = partner.events ?? [];
  if (!events.length || (partner.destination_country !== 'IT'
    && !events.some((event) => ITALIAN_PLACE.test(event.location ?? '')))) return null;
  return { ...picked(partner, [...STATUS_FIELDS, ...ESTIMATE_FIELDS]), destination_country: 'IT', events: events.slice(0, 100) };
}

/**
 * The DPD group's guest reply for a BRTcode it places in Italy, where the group's network is BRT:
 * each milestone once, staged as in DPD's leg. The hand-over is to BRT, as myBRT says.
 */
export function groupShipment(result: CarrierResult): CarrierResult {
  const staged = stagedDpdLeg(result);
  const handed = (text: string) => (text === API_LABELS.PARCEL_HANDED ? 'Parcel handed to BRT' : text);
  return { ...staged,
    ...(staged.last_status_text ? { last_status_text: handed(staged.last_status_text) } : {}),
    events: staged.events?.map((event) => (event.provider_code === 'PARCEL_HANDED' && event.description
      ? { ...event, description: handed(event.description) } : event)) };
}

// A hand-over or intake DPD records again within hours is the same step recorded twice, not a move on.
const INTAKE_AGAIN_MS = 12 * 3_600_000;

/**
 * DPD's scans that its own map leaves without a stage (carriers/dpd): there an origin depot's
 * intake can follow an import's customs. In the leg that brought a parcel to BRT, all of it
 * before BRT's hand-over, the hand-over to DPD and its depot's intake are the acceptance, unless
 * DPD had already staged the parcel past it. The same hand-over or intake again days later moves
 * the parcel on. The scans worded as moving it on are transit once DPD has it; SPL, worded so,
 * also comes before the origin depot, and stays unstaged there.
 */
export function stagedDpdLeg(result: CarrierResult): CarrierResult {
  if (!result.events?.length) return result;
  let taken = false;
  let moved = false;
  let attempted = false;
  const intakes = new Map<string, number>();
  const events = [...result.events].reverse().map((event) => {
    const code = event.provider_code ?? '';
    // Back at the delivery center after a missed delivery, the parcel waits there for the next round.
    if (attempted && !event.stage && code === 'AT_DELIVERY_CENTER') return { ...event, stage: 'failed_attempt', stage_source: 'none' };
    const at = event.time ? Date.parse(event.time) : NaN;
    const first = intakes.get(code);
    const again = first !== undefined && at - first >= INTAKE_AGAIN_MS;
    if (DPD_INTAKE.has(code) && first === undefined && Number.isFinite(at)) intakes.set(code, at);
    const stage = event.stage
      ?? (DPD_INTAKE.has(code) ? (moved || again ? 'in_transit' : 'accepted') : DPD_TRANSIT.has(code) && taken ? 'in_transit' : undefined);
    if (stage && stage !== 'registered') taken = true;
    if (event.stage && event.stage !== 'registered' && event.stage !== 'accepted') moved = true;
    if (stage) attempted = stage === 'failed_attempt';
    return stage === event.stage ? event : { ...event, stage };
  }).reverse();
  // DPD reads the parcel's stage from its summary scan; one its map left unstaged gets the stage given it here.
  const summary = result.current_stage ? undefined : events.find((event) => event.description === result.last_status_text);
  return { ...result, ...(summary?.stage ? { current_stage: summary.stage } : {}), events };
}

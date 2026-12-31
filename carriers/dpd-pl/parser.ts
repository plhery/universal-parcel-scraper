import { load } from '../../core/transport/html.js';
import { dpdParcelNumber } from '../../core/detection/dpd.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import {
  dpdPlScanStage, isDpdPlCollection, isDpdPlNotice, isDpdPlPointPassage, isDpdPlPointScan, isDpdPlReaddress, isDpdPlReturnStart,
} from './status.js';

export const PROVIDER = 'DPD Poland';

// The history's heading, columns and package label on the English page and on the Polish one.
const PAGES = [
  { heading: 'Parcel history', columns: 'Date|Time|Description|Depot', pack: 'Package' },
  { heading: 'Historia przesyłki', columns: 'Data|Godzina|Opis|Oddział', pack: 'Paczka' },
];
// The page's answer for a number it does not know, in English and in Polish.
const ABSENT = [/^There is no trace for this parcel \(([^()]{1,40})\)$/, /^Wprowadzono błędny numer przesyłki \(([^()]{1,40})\)$/];
// A Polish depot code, alone or with a pickup point, or a pickup point alone.
const POLISH_DEPOT = /^(?:[A-Z]{2}[A-Z0-9](?:\/PL\d{3,8})?|\/PL\d{3,8})$/;
// The town of each depot whose code public parcels settle, by the points it serves: Warsaw's first depot, its regional
// sorting centre in Parzniew, the central one in Dobra by Stryków, and Wrocław's. DPD publishes no list, so any other
// code gives no place, even one that reads like a city.
const DEPOT_TOWNS: ReadonlyMap<string, string> = new Map([['NCS', 'Dobra'], ['WA1', 'Warszawa'], ['WRO', 'Wrocław'], ['WRS', 'Parzniew']]);
// A scan's wording in plain words. A row whose first line reads otherwise,
// empty or with an email or markup, is left out.
const WORDING = /^[\p{L}\d][\p{L}\d\s,.;()'’"„”/&+!?%-]{1,149}$/u;

/** A domestic waybill (thirteen digits and a letter) or a DPD parcel number, without its check character. */
export function normalizeDpdPlNumber(raw: string): string {
  const value = normalizeTrackingNumber(raw);
  const number = /^\d{13}[A-Z]$/.test(value) ? value : dpdParcelNumber(value);
  if (!number) throw new InvalidInputError(PROVIDER, 'DPD Poland requires a thirteen-digit waybill with its letter or a fourteen-digit DPD parcel number');
  return number;
}

function challenged(html: string): boolean {
  return /<title>\s*Just a moment|\bcf[-_]chl/i.test(html);
}

/** The anonymous search form whose session the parcel lookup reuses. */
export function validateDpdPlBootstrap(html: string): void {
  const $ = load(html);
  const form = $('form#searchForm');
  if (form.length === 1 && form.attr('action') === './parcelDetails' && form.find('input[name="p1"]').length
    && form.find('input[name="typ"][value="1"]').length === 1) return;
  if (challenged(html)) throw new ChallengeError(PROVIDER, 'DPD Poland asked for a browser check');
  throw new SchemaError(PROVIDER, 'DPD Poland tracking form changed');
}

const text = (value: string | undefined, max = 200) => clean(value, max);

// The name on the line under a delivery, in English and in Polish.
const TAKEN_BY = /^(?:Recipient|Odbiorca)\s*:\s*(.+)$/i;

// The number a parcel goes on under, in the lines below the scan that gives it: "New parcel number: <number>", and for a
// parcel sent abroad "Destination country: BG" before it. The Polish page's words for both scans have not been seen, and
// it is then asked for in English.
const NEW_NUMBER = /\bNew parcel number:\s*([A-Z0-9]{8,20})\b/;
const DESTINATION = /\bDestination country:\s*([A-Z]{2})\b/;
// DPD's own network in the countries seen, whose waybills have eleven digits. Speedy is DPD in Bulgaria.
const PARTNERS: Readonly<Record<string, string>> = { BG: 'speedy', GR: 'dpd-gr' };

interface Described {
  /** The first line up to a colon: the words the map stages. */
  wording: string;
  /** The first line whole. */
  line: string;
  /** Who took the parcel, from the line under a delivery. */
  takenBy: string;
  /** The pickup point the lines below link to: its name, then the address the link's title holds. */
  point: string;
  /** The number the parcel goes on under from this scan. */
  renamed: string;
  /** The country a parcel sent abroad under that number goes to. */
  destination: string;
}

/** A description's first line, the scan's own words, and what the lines below it name. */
function described(html: string): Described {
  const first = html.split(/<br\b[^>]*>/i, 1)[0]!;
  const line = text(load(first, null, false).root().text());
  const below = load(html.slice(first.length), null, false);
  const link = below('a[title]').first();
  const name = text(link.text(), 120);
  const address = text(link.attr('title'), 200);
  const lines = text(load(html.slice(first.length).replace(/<br\b[^>]*>/gi, ' '), null, false).root().text(), 300);
  return {
    wording: line.replace(/\s*:.*$/, ''), line: /[<>@]/.test(line) ? line.replace(/\s*:.*$/, '') : line,
    takenBy: TAKEN_BY.exec(text(below.root().text()))?.[1] ?? '',
    point: name ? [name, address === name ? '' : address].filter(Boolean).join('\n') : '',
    renamed: NEW_NUMBER.exec(lines)?.[1] ?? '', destination: DESTINATION.exec(lines)?.[1] ?? '',
  };
}

/** The Pickup points the page links to: DPD's id of each, by the point as `pickup_point` has it, the newest row's for two of one text. */
export function dpdPlPointIds(html: string): Map<string, string> {
  const $ = load(html);
  const ids = new Map<string, string>();
  for (const cell of $('table.table-track tbody > tr > td:nth-child(3)').toArray()) {
    const { point } = described($(cell).html() ?? '');
    const id = /^https?:\/\/dpck\.pl\/(PL\d{5})$/.exec($(cell).find('a[title]').first().attr('href') ?? '')?.[1];
    if (point && id && !ids.has(point)) ids.set(point, id);
  }
  return ids;
}

/** Every package of a parcel of several, as the page's own list names them, this one among them. */
function shipmentOf(parcel: string, packages: string[], number: string): Pick<CarrierResult, 'shipment_number' | 'piece_numbers'> {
  const numbered = [parcel, ...packages].every(value => /^\d{13}[A-Z\d]$/.test(value));
  return numbered && packages.length > 1 && packages.includes(number) ? { shipment_number: parcel, piece_numbers: packages } : {};
}

/** The stages a scan after the return started shows as the return under way. */
const RETURN_LEG_STAGES = new Set(['accepted', 'in_transit', 'customs', 'out_for_delivery']);

/**
 * The point of a parcel's last wait: its intake links to it, and the scans that count the parcel there afterwards, or
 * that ask for its collection, name none.
 */
function waitingPoint(scans: readonly { point: string; event: CarrierEvent }[]): string {
  const moves = scans.filter(({ event }) => event.stage && event.stage_source === 'carrier_map');
  // Delivered from the point: a depot or a round between the two is a parcel that left it.
  const wait = moves.slice(Math.max(0, moves.findIndex(({ event }) => event.stage !== 'delivered')));
  const before = wait.findIndex(({ event }) => event.stage !== 'ready_for_pickup');
  return wait.slice(0, before < 0 ? undefined : before).find(({ point }) => point)?.point ?? '';
}

/**
 * The page's parcel reply: the requested package's scans, newest first. A
 * parcel of several packages lists them all, and each has its own history.
 */
export function parseDpdPl(html: string, raw: string): CarrierResult {
  const number = normalizeDpdPlNumber(raw);
  const $ = load(html);
  const root = $('div.single-package');
  if (root.length !== 1) {
    if (challenged(html)) throw new ChallengeError(PROVIDER, 'DPD Poland asked for a browser check');
    throw new IndeterminateError(PROVIDER, 'DPD Poland did not return a parcel');
  }
  const table = root.find('table.table-track');
  if (!table.length) {
    const sections = root.children('fieldset');
    const message = text(sections.children('p').first().text());
    const named = ABSENT.map(pattern => pattern.exec(message)?.[1]).find(value => value !== undefined);
    if (sections.length === 1 && named !== undefined) {
      if (named === number) throw new NotFoundError(PROVIDER);
      throw new SchemaError(PROVIDER, 'DPD Poland answered for a different number');
    }
    throw new IndeterminateError(PROVIDER, 'DPD Poland did not return parcel history');
  }
  if (table.length !== 1) throw new SchemaError(PROVIDER, 'DPD Poland returned ambiguous parcel history');
  // The session sets the language, English or Polish, and the page's heading
  // and columns are all in it.
  const headers = table.find('thead th').map((_, node) => text($(node).text(), 40)).get().join('|');
  const heading = text(root.find('h3').first().text(), 80);
  const language = PAGES.find(page => page.columns === headers && page.heading === heading);
  if (!language) throw new SchemaError(PROVIDER, 'DPD Poland history columns changed');
  // The package the history belongs to. A second package of a parcel keeps
  // the first one's number as the parcel's.
  const packages = root.find('input.js-waybill-paczki');
  const options = root.find('select[name="parcel"] option').map((_, node) => text($(node).attr('value'), 80)).get();
  const shown = root.find('.form-group').filter((_, node) => text($(node).children('.label').first().text(), 80) === language.pack);
  // The package's number, followed on a delivery round by its state, such as "Currently being delivered".
  const shownNumber = text(shown.find('.input-text').text(), 120).split(' ', 1)[0];
  if (packages.length !== 1 || text(packages.attr('value'), 80) !== number || root.find('input.js-waybill').length !== 1
    || shown.length !== 1 || shownNumber !== number
    || (options.length && !options.includes(number))) {
    throw new SchemaError(PROVIDER, 'DPD Poland returned a different parcel');
  }
  const rows = table.find('tbody > tr');
  if (!rows.length) throw new IndeterminateError(PROVIDER, 'DPD Poland returned empty parcel history');
  if (rows.length > 500) throw new SchemaError(PROVIDER, 'DPD Poland returned too many scans');
  const scans: (Omit<Described, 'line'> & { event: CarrierEvent; depot: string })[] = [];
  const seen = new Set<string>();
  for (const row of rows.toArray()) {
    const cells = $(row).children('td');
    if (cells.length !== 4) throw new SchemaError(PROVIDER, 'DPD Poland history columns changed');
    const day = text(cells.eq(0).text(), 16);
    const time = text(cells.eq(1).text(), 16);
    const { line, ...scan } = described(cells.eq(2).html() ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{2}:\d{2}:\d{2}$/.test(time)) {
      throw new SchemaError(PROVIDER, 'DPD Poland returned an invalid scan');
    }
    if (!WORDING.test(scan.wording)) continue;
    // A Polish depot or pickup point keeps Polish time. Rows without one, as
    // the parcel's registration and another country's scans, have no
    // established zone.
    const depot = text(cells.eq(3).text(), 40);
    const polish = POLISH_DEPOT.test(depot);
    const clock = zonedTime(`${day} ${time}`, 'yyyy-MM-dd HH:mm:ss', polish ? 'Europe/Warsaw' : 'UTC');
    if (!clock) throw new SchemaError(PROVIDER, 'DPD Poland returned an invalid scan time');
    const event: CarrierEvent = {
      ...(polish ? { time: clock.iso } : { local_time: clock.iso.slice(0, 19), provider_time_text: `${day} ${time}` }),
      description: line,
    };
    const identity = JSON.stringify(event);
    if (seen.has(identity)) continue;
    seen.add(identity);
    scans.push({ ...scan, event, depot });
  }
  // Oldest first: a collection accepts the parcel unless an earlier scan
  // already moved it, and a notice keeps the stage of the scan before it.
  // Once the return starts, a move or a round is the return under way and a
  // delivery is the parcel back with its sender. A pickup point's own system
  // can log its intake, or the end of the wait there, after the delivery that
  // ended it: the parcel stays delivered.
  let previous: Stage | undefined;
  let moved = false;
  let returning = false;
  let decider: (typeof scans)[number] | undefined;
  const oldestFirst = [...scans].reverse();
  const moves = oldestFirst.filter(scan => !isDpdPlNotice(scan.wording));
  for (const scan of oldestFirst) {
    const { wording, event } = scan;
    if (isDpdPlNotice(wording) || (previous === 'delivered' && isDpdPlPointScan(wording) && !scan.point)) {
      Object.assign(event, { stage: previous ?? 'registered', stage_source: 'none' });
      continue;
    }
    decider = scan;
    let stage: Stage | undefined = isDpdPlCollection(wording) ? (moved ? 'in_transit' : 'accepted') : dpdPlScanStage(wording);
    const move = moves.indexOf(scan);
    if (isDpdPlPointPassage(wording, moves[move - 1]?.wording, moves[move + 1]?.wording)) stage = 'in_transit';
    if (returning && stage === 'delivered') stage = 'returned';
    else if (returning && RETURN_LEG_STAGES.has(stage ?? '')) stage = 'exception';
    returning ||= isDpdPlReturnStart(wording);
    if (!stage) continue;
    Object.assign(event, { stage, stage_source: 'carrier_map' });
    // A depot's own scans and the start of its round are in its town. The courier's others name the depot they work
    // from, not the door, and a pickup point can be in another town than its depot.
    const town = DEPOT_TOWNS.get(scan.depot);
    if (town && !isDpdPlCollection(wording) && (stage === 'in_transit' || stage === 'out_for_delivery')) event.location = `${town}, PL`;
    previous = stage;
    moved ||= stage !== 'registered';
  }
  const events = scans.map(scan => scan.event);
  if (!decider) throw new IndeterminateError(PROVIDER, 'DPD Poland returned no parcel scans');
  const stage = decider.event.stage as Stage | undefined;
  const latest = events[0]!;
  // The delivery names who took the parcel; the scan that put it at a pickup point links to the point.
  const signer = stage === 'delivered' ? decider.takenBy : '';
  const point = stage === 'ready_for_pickup' || stage === 'delivered' ? waitingPoint(scans) : '';
  // A parcel sent on to a new address goes on in this tracker under a new number, and its history here ends with that
  // scan. One sent abroad under a new number is the destination's DPD network's from there.
  const readdressed = isDpdPlReaddress(decider.wording) ? decider.renamed : '';
  const abroad = scans.find(scan => scan.destination);
  const partner = abroad && /^6\d{10}$/.test(abroad.renamed) && !returning && stage !== 'delivered' ? PARTNERS[abroad.destination] : undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown', ...(stage ? { current_stage: stage } : {}),
    last_status_text: decider.event.description ?? null, last_update: latest.time ?? null,
    ...(latest.time ? {} : { last_update_local: latest.local_time }),
    ...(stage === 'delivered' && decider.event.time ? { delivered_at: decider.event.time } : {}),
    ...(signer ? { signed_by: signer } : {}), ...(point ? { pickup_point: point } : {}),
    ...(abroad ? { destination_country: abroad.destination, ...(abroad.renamed ? { delivery_tracking_number: abroad.renamed } : {}),
      ...(partner ? { delivery_carrier: partner } : {}) } : {}),
    ...(readdressed ? { delivery_carrier: 'dpd-pl', delivery_tracking_number: readdressed } : {}),
    ...shipmentOf(text(root.find('input.js-waybill').attr('value'), 80), options, number),
    events: events.slice(0, 100),
  };
}

/**
 * The whole history of a parcel that went on under a new number, `later` being that number's. The parcel had moved by
 * then, so the new number's registration and collection are neither its first step nor its acceptance. The parcel's
 * packages are those listed beside the number asked.
 */
export function continuedDpdPl(earlier: CarrierResult, later: CarrierResult): CarrierResult {
  const moving = (stage: string | undefined) => stage === 'registered' || stage === 'accepted' ? 'in_transit' : stage;
  const stage = moving(later.current_stage ?? undefined) as Stage | undefined;
  const events = [...(later.events ?? []).map(event => event.stage ? { ...event, stage: moving(event.stage)! } : event), ...earlier.events ?? []];
  const { delivery_carrier, delivery_tracking_number } = later.delivery_tracking_number ? later : earlier;
  const { shipment_number, piece_numbers } = earlier;
  const rest = { ...later };
  delete rest.shipment_number;
  delete rest.piece_numbers;
  return {
    ...rest, ...(shipment_number ? { shipment_number } : {}), ...(piece_numbers ? { piece_numbers } : {}),
    ...(stage ? { status: languageStageStatus(stage), current_stage: stage } : {}),
    ...(delivery_carrier ? { delivery_carrier } : {}), ...(delivery_tracking_number ? { delivery_tracking_number } : {}),
    events: events.slice(0, 100),
  };
}

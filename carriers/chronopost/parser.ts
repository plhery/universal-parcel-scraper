import { DateTime } from 'luxon';
import { dpdParcelNumber, isValidDpdParcelNumber } from '../../core/detection/dpd.js';
import { isAnotherPostItemAtChronopost } from '../../core/detection/chronopost.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { bookedDeliveryDay } from '../../core/result/booked.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { lastMovement } from '../../core/result/pickup.js';
import { plannedEvent, plannedEvents } from '../../core/result/planned.js';
import { withoutShortenedScans } from '../../core/result/repeats.js';
import { windowEstimate, type WindowEstimate } from '../../core/result/window.js';
import { broughtToAddress } from '../../core/status/deliveredTo.js';
import { languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { returnLegStage } from '../../core/status/returnLeg.js';
import { paddedDate } from '../../core/time/fields.js';
import { calendarDay, countryCode, countryTimeZone, explicitOffsetTime, firstOccurrence } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { xmlDocument, type XmlNode } from '../../core/transport/xml.js';
import { isChronopostSender, isChronopostService } from './identity.js';
import { chronopostStage, isChronopostNotification, isOtherPickupPoint, isPickupDropOff, isReturnToSender } from './status.js';

export const CHRONOPOST_MAX_BYTES = 2_000_000;
const SOAP = 'http://schemas.xmlsoap.org/soap/envelope/';
export const CHRONOPOST_NAMESPACE = 'http://cxf.tracking.soap.chronopost.fr/';
const MAX_EVENTS = 500;
const UNMOVED: ReadonlySet<Stage> = new Set(['pending', 'registered', 'accepted']);
const UNANNOUNCED: ReadonlySet<Stage> = new Set(['pending', 'registered']);
// "Tri effectué dans l'agence de départ".
const DEPARTURE_SORTS: ReadonlySet<string> = new Set(['SC', 'EC']);
// The courier's drop-off at the pickup point (RB) is part of the round that carries the parcel
// there, and comes before the point's arrival scan or just after it: it keeps either stage.
const DROP_OFF_KEEPS: ReadonlySet<Stage> = new Set(['out_for_delivery', 'ready_for_pickup']);
// A hold (IP) whose comment leaves the parcel to a point yet to be named ends the round: "Votre colis sera déposé dans un
// point de proximité dans un délai de 24h".
const POINT_TO_COME = /sera déposé dans un point de proximité dans un délai de \d+ ?h/i;
// "Colis pris en charge par le transporteur", and a pickup point's hand-over to the courier,
// "Colis remis par le relais Pickup au chauffeur".
const TAKE_OVERS: ReadonlySet<string> = new Set(['PC', 'PE', 'TT']);
// The DPD networks that look a Geopost reference up for a parcel Chronopost
// sends to their country.
const GEOPOST_PARTNERS: ReadonlyMap<string, string> = new Map([['DE', 'dpd-de'], ['PT', 'dpd-pt']]);

export function normalizeChronopostNumber(raw: string): string {
  const value = raw.toUpperCase().replace(/[\s.-]/g, '');
  // A DPD parcel number, with its check character or without it as notices often
  // print it: Chronopost answers either form, echoing the number as asked. Its
  // tracker also answers two letters and twelve digits, with or without a check
  // character, a digit or a letter, behind more letters than can be listed.
  if (!/^[A-Z]{2}(?:\d{9}[A-Z]{2}|\d{12}[0-9A-Z]?)$/.test(value) && dpdParcelNumber(value) === null) {
    throw new InvalidInputError('Chronopost', 'Chronopost requires a postal-shaped identifier, two letters and twelve digits with or without their check character, or a DPD parcel number');
  }
  return value;
}

function children(node: XmlNode, name: string, uri = ''): XmlNode[] {
  return node.children.filter(child => child.name === name && child.uri === uri);
}

function one(node: XmlNode, name: string, uri = ''): XmlNode {
  const found = children(node, name, uri);
  if (found.length !== 1) throw new SchemaError('Chronopost', 'Chronopost returned an invalid tracking structure');
  return found[0]!;
}

function scalar(node: XmlNode, name: string, required = false): string {
  const found = children(node, name);
  if (found.length > 1 || found[0]?.children.length || (required && found.length !== 1)) {
    throw new SchemaError('Chronopost', 'Chronopost returned an invalid tracking field');
  }
  return found[0]?.text.trim() ?? '';
}

function clock(raw: string): { time?: string; local_time?: string; provider_time_text?: string } {
  // Reject impossible offsets that Luxon otherwise normalizes.
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(raw)) {
    const parsed = explicitOffsetTime(raw);
    if (parsed) return { time: parsed.iso };
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(raw) && DateTime.fromISO(raw, { zone: 'UTC' }).isValid) {
    return { local_time: raw };
  }
  return raw ? { provider_time_text: clean(raw, 64) } : {};
}

/** A partner's depot or town ending the scan's place: "Example Town - PT (depot 0001)", "Example Town - GB". */
const PARTNER_PLACE = / - ([A-Z]{2})(?: \(depot \d{1,6}\))?$/;

/**
 * The country whose wall clock a scan shows: a partner's place abroad, or Guadeloupe, whose customs, agency and
 * pickup points do the same. Chronopost's own gateway to another country ("Chronopost networks - EXAMPLE - XX") keeps
 * its instant: no scan has shown its clock.
 */
function clockCountry(place: string): string | undefined {
  if (/^(?:Chronopost networks - )?GUADELOUPE\b|, GP$/i.test(place)) return 'GP';
  return /^Chronopost networks - /i.test(place) ? undefined : PARTNER_PLACE.exec(place)?.[1];
}

/**
 * Such a scan carries that wall clock under Paris's offset. Where the country keeps
 * another clock, the scan keeps its wall clock alone, for its place to date.
 */
function placeClock(raw: string, place: string): ReturnType<typeof clock> {
  const read = clock(raw);
  const zone = countryTimeZone(clockCountry(place));
  const wall = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d+)?[+-]/.exec(raw)?.[1];
  if (!read.time || !zone || !wall) return read;
  const paris = firstOccurrence(DateTime.fromISO(wall, { zone: 'Europe/Paris' })).offset;
  return DateTime.fromISO(raw, { setZone: true }).offset === paris && firstOccurrence(DateTime.fromISO(wall, { zone })).offset !== paris
    ? { local_time: wall } : read;
}

/** The recipient's chosen redelivery day, printed as dd/MM/yyyy. */
function redeliveryDay(value: string): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(paddedDate(value));
  return match ? calendarDay(Number(match[3]), Number(match[2]), Number(match[1])) : null;
}

/** One end of an appointment, printed as dd/MM/yyyy HH:mm[:ss], a wall clock without an offset. */
function appointmentEnd(value: string): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4}) ([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(paddedDate(value));
  if (!match) return null;
  const day = calendarDay(Number(match[3]), Number(match[2]), Number(match[1]));
  return day ? `${day} ${match[4]}:${match[5]}` : null;
}

/**
 * An appointment window, within one day or across days: that day's slot, or the days it
 * runs from and to. Both ends must be readable and the window must end after it starts.
 */
function appointmentWindow(start: string, end: string): WindowEstimate | null {
  const [from, to] = [appointmentEnd(start), appointmentEnd(end)];
  return from && to && from < to ? windowEstimate(from, to) : null;
}

/**
 * A relay or locker, given as `name - street - postcode - city - country`: its name, then its
 * street and town on their own lines when the address has that layout. A post office can come as
 * its name alone, which a point's own reference ("99999Y") is not.
 */
function relayPoint(point: string): string {
  const parts = point.split(' - ').map(part => clean(part, 200));
  const name = parts[0]!;
  if (parts.length === 1) return /^\p{L}{2}[\p{L}\p{M}\p{N} .,'’&()/-]*$/u.test(name) && !/\d{4}/.test(name) ? name : '';
  if (parts.length < 3 || !/\p{L}/u.test(name) || !/^[\p{L}\p{M}\p{N} .,'’&()/-]+$/u.test(name)) return '';
  const street = parts.slice(1, -3).join(' - ');
  const [postcode, city] = parts.slice(-3, -1);
  return /\p{L}/u.test(street) && /^(?=.*\d)[A-Z\d][A-Z\d -]{1,9}$/.test(postcode!) && /\p{L}/u.test(city!)
    ? `${name}\n${street}\n${postcode} ${city}` : name;
}

/** The recipient's delivery point, in the same layout: its name, street, then postcode and town, or the parts it has. */
function deliveryAddress(point: string): string {
  const parts = point.split(' - ').map(part => clean(part, 200)).filter(Boolean);
  if (parts.length < 2) return '';
  const lines = relayPoint(point);
  return lines.includes('\n') ? lines : parts.join(', ');
}

/**
 * Geopost's form of the skybill itself: its letters and nine digits, a service code and a
 * check character. It names no other network's parcel, unlike the reference of a partner abroad.
 */
function ownReference(reference: string, skybill: string): boolean {
  return reference === skybill || (/^[A-Z]{2}\d{9}/.test(skybill) && reference.startsWith(skybill.slice(0, 11)));
}

// What a courier types for the letterbox in place of who took the parcel: "BAL", "boîte aux lettres".
const LETTERBOX = /^(?:bal|bo[iî]te aux lettres)$/i;
// The recipient's instruction for another day, which the estimate gives.
const NEW_DAY = /^reprogrammation de la date\b/i;
// An instruction to keep the parcel where the recipient collects it ("Mise à disposition dans un relais Pickup", "à l'agence"):
// the delivery point on that scan is the relay or the agency.
const TO_COLLECT = /^mise à disposition\b|\b(?:relais|agence|consigne|bureau de poste|point de (?:retrait|proximité))/i;

/** The calendar day of a scan's own clock, or '' without one. */
const clockDay = (event: CarrierEvent) => {
  const clock = event.time ?? event.local_time;
  return typeof clock === 'string' ? /^\d{4}-\d{2}-\d{2}/.exec(clock)?.[0] ?? '' : '';
};

/** The coming Monday that "Livraison prévue lundi prochain" (IS) plans the delivery for, or null when the scan names no day. */
function nextMonday(code: string, description: string, event: CarrierEvent): string | null | undefined {
  if (code !== 'IS' || description.trim().toLowerCase() !== 'livraison prévue lundi prochain') return undefined;
  return bookedDeliveryDay(description, clockDay(event));
}

/** Stages on the way to a planned delivery. */
const ONGOING = new Set<Stage>(['pending', 'registered', 'accepted', 'in_transit', 'customs', 'out_for_delivery']);
/** How soon a scan written again is the same scan. */
const REPEAT_MS = 2 * 60_000;
// A depot as the network abroad names it, "Roissy - Paris - FR", which Chronopost names as its own, "ROISSY INTER CHRONOPOST".
const NETWORK_DEPOT = /^([\p{L}\p{M}][\p{L}\p{M} .'’-]*?) - (?:.+ - )?FR$/u;
// A failed attempt told again for the same round comes within minutes of the first.
const SAME_ATTEMPT_MS = 30 * 60_000;
/** How far past the read a row's clock may run before it is a step written ahead rather than a scan. */
const AHEAD_MS = 15 * 60_000;

/**
 * A scan's operational place: its town and country, or its office. The contact block after a shop's town and
 * an office label that names a service ("Web Services", "Service d'avisage") are no place.
 */
function location(office: string, place: string): string {
  if (/^[\p{L}\p{M} .,'’()-]{1,100} - [A-Z]{2}(?: \(depot \d{1,6}\))?$/u.test(place)) return place;
  const shop = /^([\p{L}\p{M} .,'’-]{1,100}) - ([A-Z]{2}) - /u.exec(office);
  if (shop) return `${shop[1]}, ${shop[2]}`;
  return /^[\p{L}\p{M} .,'’()/-]{1,160}$/u.test(office) && !isChronopostService(office) ? office : '';
}

export function parseChronopostTrackingXml(xml: string, rawNumber: string, readAt = Date.now()): CarrierResult {
  const requested = normalizeChronopostNumber(rawNumber);
  const root = xmlDocument(xml, CHRONOPOST_MAX_BYTES);
  if (!root || root.name !== 'Envelope' || root.uri !== SOAP) {
    if (/<title>\s*Just a moment|cf-chl-|challenge-platform/i.test(xml)) throw new ChallengeError('Chronopost');
    throw new SchemaError('Chronopost', 'Chronopost returned invalid tracking XML');
  }
  const body = one(root, 'Body', SOAP);
  if (children(body, 'Fault', SOAP).length) throw new IndeterminateError('Chronopost', 'Chronopost tracking returned a SOAP fault');
  if (body.children.length !== 1) throw new SchemaError('Chronopost', 'Chronopost returned ambiguous tracking results');
  const response = one(body, 'trackSkybillV2Response', CHRONOPOST_NAMESPACE);
  const result = one(response, 'return');
  const errorCode = scalar(result, 'errorCode', true);
  if (!/^\d+$/.test(errorCode)) throw new SchemaError('Chronopost', 'Chronopost returned an invalid tracking error code');
  if (Number(errorCode) !== 0) throw new IndeterminateError('Chronopost', 'Chronopost tracking is unavailable');
  const history = one(result, 'listEventInfoComp');
  // Compare the entire identity, without truncation or accepting a linked parcel as an alias.
  const identity = scalar(history, 'skybillNumber', true).toUpperCase().replace(/[\s.-]/g, '');
  if (identity !== requested) {
    throw new SchemaError('Chronopost', 'Chronopost returned a different shipment');
  }
  const scans = children(history, 'events');
  if (!scans.length) throw new NotFoundError('Chronopost');
  if (scans.length > MAX_EVENTS) throw new SchemaError('Chronopost', 'Chronopost returned excessive tracking history');

  const references = new Set<string>();
  const geoReferences = new Set<string>();
  const destinations = new Set<string>();
  const read = scans.map((scan, index) => {
    const description = clean(scalar(scan, 'eventLabel', true), 500);
    const code = clean(scalar(scan, 'code'), 40);
    if (!description) throw new SchemaError('Chronopost', 'Chronopost returned an empty tracking event');
    const extras = children(scan, 'infoCompList');
    let place = '';
    let redelivery: string | null | undefined;
    let start: string | undefined;
    let end: string | undefined;
    let collection = '';
    let point = '';
    let relay = '';
    let taker = '';
    let instruction = '';
    const notes = new Set<string>();
    for (const extra of extras) {
      const name = scalar(extra, 'name');
      const value = scalar(extra, 'value');
      if (name === 'Lieu') place = value;
      if (name === 'Date de relivraison') redelivery = redeliveryDay(value);
      if (name === 'Début créneau RDV') start = value;
      if (name === 'Fin créneau RDV') end = value;
      // How the parcel is collected, or the reference of the relay the scan was made at.
      if (name === 'Type de retrait' || name === 'Point de proximité') collection ||= value;
      if (name === 'Point de retrait') relay = value;
      if (name === 'Commentaire' || name === 'Motif' || name === 'Raison') notes.add(clean(value, 300));
      // A round that asks the recipient for something says so here ("Livraison avec Chrono Pass sécurisé").
      if (name === 'Type de livraison' && !/^livraison standard$/i.test(value.trim())) notes.add(clean(value, 300));
      if (name === 'Nom du réceptionnaire') taker = clean(value, 120);
      if (name === 'Instruction choisie') instruction = clean(value, 200);
      if (name === 'Numéro partenaire') {
        const match = /^(?:GEO\/)?([A-Z0-9]{4,40})$/.exec(value.toUpperCase());
        if (match && !ownReference(match[1]!, requested)) {
          references.add(match[1]!);
          if (value.toUpperCase().startsWith('GEO/') && isValidDpdParcelNumber(match[1]!)) geoReferences.add(match[1]!);
        }
      }
      if (name === 'Point de livraison') {
        point = value;
        const country = countryCode(/ - ([A-Z]{2})$/.exec(value)?.[1]);
        if (country) destinations.add(country);
      }
    }
    const named = location(scalar(scan, 'officeLabel'), place);
    const at = isChronopostSender(description, named) ? '' : named;
    const event: CarrierEvent = {
      ...placeClock(scalar(scan, 'eventDate'), at),
      description,
      location: at,
      ...(code ? { provider_code: code } : {}),
    };
    const mapped = chronopostStage(code, description);
    const collected = Boolean(collection) || TO_COLLECT.test(instruction);
    return { event, mapped, notification: isChronopostNotification(description), index, redelivery,
      monday: nextMonday(code, description, event),
      appointment: start === undefined && end === undefined ? undefined : appointmentWindow(start ?? '', end ?? ''),
      taker: /\p{L}{2}/u.test(taker) ? taker : '', instruction: NEW_DAY.test(instruction) ? '' : instruction,
      dropOff: isPickupDropOff(code, description), returnStart: isReturnToSender(code, description),
      otherPoint: isOtherPickupPoint(code, description),
      comment: [...notes].filter(note => note && !description.toLowerCase().includes(note.toLowerCase())).join(', '),
      // A delivery point is a relay only when the scan names how it is collected, the relay's reference or the
      // recipient's wish to collect. Another is where the parcel is delivered, but not the one the sender announces:
      // that is the relay it chose, which only the scans of the point name as one.
      address: collected || mapped.stage === 'registered' ? '' : deliveryAddress(point),
      pickup: relay ? relayPoint(relay) : collected && point ? relayPoint(point) : '' };
  });
  // A row dated after the read, such as the sender's announcement dated at the drop-off it plans, is no scan: it is
  // kept as a planned step and its clock named in `written_ahead`.
  const ahead = read.filter((scan) => (explicitOffsetTime(scan.event.time)?.timestamp ?? Number.NEGATIVE_INFINITY) > readAt + AHEAD_MS);
  const writtenAhead = [...new Set(ahead.map((scan) => scan.event.time!))];
  const planned = plannedEvents(ahead.map((scan) => plannedEvent({ ...scan.event, ...(scan.mapped.source === 'none' ? {} : { stage: scan.mapped.stage }) })));
  const projected = read.filter((scan) => !ahead.includes(scan));
  if (!projected.length) {
    throw new NoHistoryError('Chronopost', 'Chronopost lists only rows dated after the read', { reason: 'written_ahead', writtenAhead, plannedEvents: planned });
  }
  // The operation returns oldest first. Reorder only when all scan clocks
  // establish instants, so mixed local clocks cannot create a guessed order.
  if (projected.every(scan => explicitOffsetTime(scan.event.time))) {
    projected.sort((left, right) => explicitOffsetTime(left.event.time)!.timestamp
      - explicitOffsetTime(right.event.time)!.timestamp || left.index - right.index);
  }
  let stage: Stage = 'pending';
  let stageSource = 'none';
  let pickupPoint = '';
  let deliveredAt: string | undefined;
  let taker = '';
  let returning = false;
  let attemptAt: number | undefined;
  for (const scan of projected) {
    // A failed attempt minutes after another, with no round between, is that attempt told again, as the
    // courier records the reason the recipient's instruction asks for ("changement d'adresse nécessaire").
    const at = explicitOffsetTime(scan.event.time)?.timestamp;
    const retold = scan.mapped.stage === 'failed_attempt' && stage === 'failed_attempt' && attemptAt !== undefined && at !== undefined
      && at - attemptAt >= 0 && at - attemptAt <= SAME_ATTEMPT_MS;
    // An alert or an instruction records activity, but does not regress delivery or prove
    // movement. Nor does a drop-off scan that follows the round carrying the parcel to its
    // pickup point, or the point's arrival scan. Nor does the sender's announcement once the
    // carrier has the parcel: the sender's data can reach Chronopost after the departure sort.
    // Nor does the drop-off point's hand-over to the courier (TT) written once the parcel is delivered.
    const late = (scan.mapped.stage === 'registered' && !UNANNOUNCED.has(stage))
      || (scan.event.provider_code === 'TT' && stage === 'delivered');
    const roundOver = stage === 'out_for_delivery' && POINT_TO_COME.test(scan.comment);
    const kept = scan.notification || retold || late || (scan.dropOff && DROP_OFF_KEEPS.has(stage) && !roundOver);
    // Once the parcel starts back to the sender, the scans that follow are the return's,
    // and a delivery reaches the sender.
    if (returning) scan.event.provider_leg = 'return';
    returning ||= scan.returnStart;
    // Right after the sender's announcement, the departure agency's sort is the collection, which has no scan of its own.
    const collected = stage === 'registered' && DEPARTURE_SORTS.has(scan.event.provider_code ?? '') && scan.mapped.stage === 'in_transit';
    // Before the parcel has moved, a pickup point's scan of it at another point than the one
    // planned is the sender's drop-off there: the point hands the parcel to the courier next.
    // Once the parcel has moved, the carrier taking it over again, as the delivery agency does days after
    // a round or a courier does from a point that will not keep the parcel, is the parcel going on, not its acceptance.
    const again = scan.mapped.stage === 'accepted' && TAKE_OVERS.has(scan.event.provider_code ?? '') && !UNMOVED.has(stage);
    const mapped: ClassifiedWording = (scan.otherPoint && UNMOVED.has(stage)) || collected ? { stage: 'accepted' as const, source: 'carrier_map' }
      : returning && !scan.returnStart ? { ...scan.mapped, stage: returnLegStage(scan.mapped.stage) }
        : again ? { ...scan.mapped, stage: 'in_transit' as const } : scan.mapped;
    if (!kept && mapped.source !== 'none') {
      // The point's receipt of the parcel can come under two codes, one of which names no point.
      const waiting = stage === 'ready_for_pickup' && !scan.otherPoint ? pickupPoint : '';
      stage = mapped.stage;
      stageSource = mapped.source;
      if (stage === 'ready_for_pickup') pickupPoint = scan.pickup || waiting;
      // The delivery's own point comes before the one of the wait, which it can follow at an address.
      if (stage === 'delivered') {
        pickupPoint = scan.pickup || (scan.address || LETTERBOX.test(scan.taker) || broughtToAddress(scan.event.description) ? '' : pickupPoint);
      }
      if (stage === 'delivered') {
        deliveredAt = scan.event.time;
        taker = scan.taker || taker;
      }
      if (stage === 'failed_attempt') attemptAt = at;
    }
    scan.event.stage = kept ? stage : mapped.stage;
    scan.event.stage_source = kept ? 'none' : mapped.source;
  }
  // The newest scan that names a redelivery day, an appointment window or the
  // coming Monday decides, even when its value is unreadable; a redelivery day
  // replaces the window on the same scan. A later scan that is not progress
  // towards that delivery, or that falls after its last day, ends it.
  let promised: WindowEstimate | null = null;
  for (const scan of projected) {
    if (scan.redelivery !== undefined) promised = scan.redelivery ? { expected_delivery: scan.redelivery } : null;
    else if (scan.monday !== undefined) promised = scan.monday ? { expected_delivery: scan.monday } : null;
    else if (scan.appointment !== undefined) promised = scan.appointment;
    else if (promised && (clockDay(scan.event) > (promised.expected_delivery ?? '').slice(0, 10)
      || (!scan.notification && !ONGOING.has(scan.mapped.stage)))) {
      promised = null;
    }
  }
  // Chronopost can write a scan twice, under one code or two, seconds to a minute apart: the
  // arrival at the pickup point, a sort at the depot, a notice. In the same words at the same
  // place, it is one scan.
  // It can also file one scan at one of its depots under the network's name for it, at the same second and code: the row under
  // its own name stays.
  const ownName = ({ event }: typeof projected[number]) => {
    const town = NETWORK_DEPOT.exec(event.location ?? '')?.[1]?.toLocaleUpperCase('fr-FR');
    return Boolean(town && event.time && event.provider_code) && projected.some(({ event: own }) => own.time === event.time
      && own.provider_code === event.provider_code && own.description === event.description
      && own.location?.startsWith(`${town} `) && own.location.endsWith(' CHRONOPOST'));
  };
  const shown = projected.filter((scan, index) => {
    if (ownName(scan)) return false;
    const before = projected[index - 1];
    if (!before) return true;
    const [earlier, later] = [explicitOffsetTime(before.event.time), explicitOffsetTime(scan.event.time)];
    return !earlier || !later || later.timestamp - earlier.timestamp >= REPEAT_MS || later.timestamp < earlier.timestamp
      || scan.event.description !== before.event.description || scan.event.location !== before.event.location;
  });
  // A failed attempt can come twice at one second, bare and with its reason after " : ": the
  // reason's line stays.
  const comments = new Map(shown.map(scan => [scan.event, scan.comment]));
  const events = withoutShortenedScans(shown.reverse().map(scan => scan.event), ' : ').slice(0, 100).map((event) => {
    // Chronopost's comment or reason follows its label.
    const comment = comments.get(event);
    return comment ? { ...event, description: `${event.description} (${comment})` } : event;
  });
  const latest = events[0]!;
  // The point of the last wait, while the parcel waits there or once it was collected from it.
  // A label nothing reads may be the round that took it from there.
  const known = events.map((event) => event.stage === 'pending' && event.stage_source === 'none' ? { ...event, stage: undefined } : event);
  const atPoint = stage === 'ready_for_pickup' || (stage === 'delivered' && lastMovement(known) === 'ready_for_pickup');
  const letterbox = LETTERBOX.test(taker);
  // What the recipient last asked for counts until the parcel is there.
  const asked = returning || ['delivered', 'returned', 'ready_for_pickup'].includes(stage) ? ''
    : [...projected].reverse().find(scan => scan.instruction)?.instruction;
  const note = stage === 'delivered' && letterbox ? 'Boîte aux lettres' : asked;
  // The newest address that is no relay's.
  const relays = new Set(read.map(scan => scan.pickup));
  const address = [...read].reverse().map(scan => scan.address).find(value => value && !relays.has(value));
  const reference = references.size === 1 ? [...references][0] : undefined;
  const destination = destinations.size === 1 ? [...destinations][0] : undefined;
  // The typed Geopost reference and a destination whose DPD network delivers
  // Chronopost's parcels propose a national lookup. The downstream adapter
  // must still confirm ownership and activity.
  const partner = reference && geoReferences.has(reference) && destination ? GEOPOST_PARTNERS.get(destination) : undefined;
  return {
    status: languageStageStatus(stage),
    current_stage: stage,
    current_stage_source: stageSource,
    last_status_text: latest.description,
    last_update: latest.time ?? null,
    ...(!latest.time && latest.local_time ? { last_update_local: latest.local_time } : {}),
    ...(returning || ['delivered', 'returned', 'ready_for_pickup'].includes(stage) || !promised ? { expected_delivery: null } : promised),
    ...(stage === 'delivered' && deliveredAt ? { delivered_at: deliveredAt } : {}),
    ...(stage === 'delivered' && taker && !letterbox ? { signed_by: taker } : {}),
    ...(note ? { delivery_note: note } : {}),
    ...(atPoint && pickupPoint ? { pickup_point: pickupPoint } : {}),
    ...(address ? { receiver_address: address } : {}),
    ...(reference ? { delivery_tracking_number: reference } : {}),
    ...(partner ? { delivery_carrier: partner } : !reference && isAnotherPostItemAtChronopost(requested) ? { delivery_carrier: 'la-poste' } : {}),
    ...(destination ? { destination_country: destination } : {}),
    events,
    ...(writtenAhead.length ? { written_ahead: writtenAhead } : {}),
    ...(planned.length ? { planned_events: planned } : {}),
  };
}

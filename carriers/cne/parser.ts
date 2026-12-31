import { DateTime } from 'luxon';
import { namedPartner } from '../../core/catalog/partners.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { onReturnLeg } from '../../core/status/returnLeg.js';
import { normalizeStatusWording } from '../../core/status/statusMap.js';
import { calendarDay, explicitOffsetTime, isoTime } from '../../core/time/index.js';
import { clean, cleanScalar, repairMisreadUtf8 } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { cttExpressRelayZone } from '../ctt-express/clock.js';
import { imileRelayedStage } from '../imile/status.js';
import { yweRelayedStage } from '../ywe/status.js';

const PROVIDER = 'CNE Express';
const WORDING: Readonly<Record<string, Stage>> = {
  'Parcel Infomation Received': 'registered', 'Picked Up by Courier': 'accepted',
  'Shipment Loaded': 'in_transit', 'Departed CNE Facility': 'in_transit',
  'Arrived at CNE Facility': 'in_transit', 'Inbound scan': 'in_transit',
  'Shipment Processed': 'in_transit', 'Sorting failed []': 'exception', 'Sorting failed': 'exception',
  "It was returned to customer's address by CNE": 'returned',
  'Departure Scan': 'in_transit', 'Depart From Local Facility': 'in_transit',
  'Arrived Export Airport': 'in_transit', 'Released From Export Customs': 'in_transit',
  'Shipment Departed From Original Country': 'in_transit', 'Arrived At Transit Airport': 'in_transit',
  'Shipment Depart From Transit Airport': 'in_transit', 'Arrived at Import Airport': 'in_transit',
  // Its last-mile partner's arrival at the destination airport, as CNE relays Sengi's row.
  'Arrived at Destinated Airport': 'in_transit',
  'The shipment is picked up by customs broker': 'customs', 'Released From Import Customs': 'in_transit',
  'Pickup from airport': 'in_transit', 'Arrived At The Delivery Company': 'in_transit',
  // Last-mile labels the shared rules miss; the courier's van takes the parcel on board.
  'On Board with Courier': 'out_for_delivery', 'Parcel Unloaded From Container': 'in_transit',
  'Your shipment has arrived at sorting center': 'in_transit', 'Your shipment is in process at sorting center': 'in_transit',
  'Your shipment has been processed at sorting center and ready for shipping': 'in_transit',
  'Your shipment has departed from the transit origin': 'in_transit', 'Your shipment has arrived at the transit destination': 'in_transit',
  'Your shipment is out for delivery': 'out_for_delivery',
  // Royal Mail's scan at the delivery office on the day of the round, in its older words.
  'Due to be delivered today': 'out_for_delivery',
  // The French last mile's sentence in English, before its round.
  'Your parcel is transiting through our logistics platforms.': 'in_transit',
  // La Poste's next steps in the same English: its local sorting site, the delivery site getting the parcel ready for the
  // round, as La Poste's own map reads it, and the letter box.
  'Your Colissimo is being processed at the local sorting site.': 'in_transit',
  'Your parcel has arrived at its delivery hub. We are preparing its delivery.': 'out_for_delivery',
  'Your parcel has been delivered in your letter box.': 'delivered',
  // A delivery that found no one at home, under CNE's exception code: the delivery is tried again.
  'Your shipment delivery attempt failed [Recipient not at home]': 'failed_attempt',
  // Arrival in the destination country, before its sorting and customs, not at the delivery office.
  'Arrived at destination': 'in_transit',
  // CNE's hand-over to the destination network, before that network's own acceptance, and to InPost in Britain.
  'Handled by local carrier': 'in_transit', 'Despatched and en route to Inpost': 'in_transit',
  // DHL's sort in Germany as CNE relays it after the hand-over, under its shipping code, and its letter centre
  // ("Briefzentrum") processing a small parcel after the import release.
  'The shipment has been processed in the parcel center of origin.': 'in_transit',
  'The shipment has been processed in the parcel center.': 'in_transit', 'The shipment has been processed in the destination parcel center.': 'in_transit',
  'The shipment has been processed in the mail center.': 'in_transit',
  // DHL's round in Germany as CNE relays it, coded 2 (Shipping): the parcel loaded onto the delivery vehicle.
  'The shipment has been loaded onto the delivery vehicle.': 'out_for_delivery',
  // Its courier found no one by that name at the address: a failed round, as DHL's own map reads it. A round DHL put off
  // for its own reasons is a delay there, not an attempt at the door.
  'The recipient could not be found at the address on the shipment.': 'failed_attempt',
  'Your shipment could unfortunately not be delivered today due to unexpected circumstances such as illness, accident, or overtime. A new delivery attempt will be made on the next business day.': 'in_transit',
  // DHL sending the parcel back: its way back starts (`markReturnLeg`).
  'Unfortunately delivery of the shipment was not possible. The shipment is returned to the sender.': 'exception',
  // The return, once DHL's own rows end: CNE's centre abroad has the parcel.
  'This item has been returned to an overseas return processing center. For details, please check the issue ticket or contact customer service.': 'returned',
  // DHL's notice that the recipient redirected the parcel to a Packstation, as CNE relays it: the parcel travels on.
  'A Packstation was selected as the new delivery address.': 'in_transit',
  // YWE's depot sending the parcel on after receiving it, as CNE relays it under its shipping code and YWE's own map
  // reads it.
  'Parcel departed from Facility.': 'in_transit',
  // Poste Italiane's English rows at the destination airport, as CNE relays them under its shipping code: the airport
  // terminal's notice that the cargo arrived, the import clearance done, the parcel on its way to the last-mile
  // operator and its hand-over there.
  'Terminal Notification of Arrival': 'in_transit', 'Customs clearance completed': 'in_transit', 'In transit to last mile operator': 'in_transit',
  'Delivery to last mile operator': 'in_transit',
  // A US partner's hub after the import clearance, which it calls the origin of its own leg.
  'Arrived at Origin Hub': 'in_transit', 'Departed Origin Hub': 'in_transit',
  // That partner's hub near the recipient, before the delivering depot.
  'Arrived at Destination Hub': 'in_transit', 'Departed Destination Hub': 'in_transit',
  // Its warehouse there, half a day later.
  'Arrived At Warehouse': 'in_transit',
  // In the airline's hands, between the export release and the departure.
  'Under aircargo transportation': 'in_transit',
  // An airline's stopover that a part of the consignment has left.
  'Part Of Shipments Departed,The Rest Will be Arranged Soon': 'in_transit',
  // CNE's sorting centre in China weighing the parcel again, by hand or by machine.
  'DWS re-weighing (man)': 'in_transit', 'DWS re-weighing (auto)': 'in_transit',
  // CTT Express's statuses in Spain as CNE relays them, "label,explanation": its pre-advice, registered as
  // CTT Express and the other forwarders read it, the despatch, the delivery round and the delivery.
  'Pendiente de recepción en CTT Express': 'registered', Enviado: 'in_transit', 'En reparto': 'out_for_delivery',
  Entregado: 'delivered',
  // The French last mile's round and delivery, under CNE's shipping code.
  'Votre colis est en cours de distribution par le livreur': 'out_for_delivery', 'Votre colis a été livré': 'delivered',
  // Sagawa's steps in Japan, under CNE's shipping and delivery codes: its office by the airport taking the parcel over
  // after the import release, the round, and the parcel left in the building's or house's parcel box.
  '集荷': 'in_transit', '配達中': 'out_for_delivery', '配達完了【宅配BOX】': 'delivered',
  // InPost's steps in Britain: its depot, the sort onto a trailer, the round and the parcel left where the recipient allowed.
  // Its driver sets out at the second InPost's own history gives the round.
  'Driver enroute': 'out_for_delivery',
  'Arrived at depot': 'in_transit', 'In transit': 'in_transit', 'Sort - loaded to trailer': 'in_transit',
  'Out for delivery': 'out_for_delivery', 'Delivered - left as authorised': 'delivered',
  // CTT Express's incident on its round, read whole as its explanation says which: the recipient could not be reached.
  // Its label alone is left to the shared rules, as other explanations give other incidents.
  'Incidencia en el reparto,Lo sentimos.No hemos podido realizar la entrega de tu envío.No pudimos contactar contigo': 'failed_attempt',
  'Incidencia en el reparto. Lo sentimos. No hemos podido realizar la entrega de tu envío. No pudimos contactar contigo': 'failed_attempt',
};
// CNE capitalises the same labels differently ("Arrived At" and "Arrived at").
const WORDING_ANY_CASE: ReadonlyMap<string, Stage> = new Map(Object.entries(WORDING).map(([wording, stage]) => [normalizeStatusWording(wording), stage]));
// Status codes as CNE's tracking page labels them: 1 and 2 Shipping, 3 Delivered,
// 5 Customs inspection, 6 Invalid address, 7 Lost, 8 Returned, 9 Exception and
// 10 Destroyed. 0 (not sent), 4 (time out) and 99 (unknown) establish nothing.
const CODES: Readonly<Record<string, Stage>> = {
  1: 'in_transit', 2: 'in_transit', 3: 'delivered', 5: 'customs', 6: 'exception',
  7: 'exception', 8: 'returned', 9: 'exception', 10: 'exception',
};
// Last-mile suppliers, by CNE's code, that the catalog holds under a name or a site it cannot place, or whose numbers
// no rule claims.
const PARTNERS: Readonly<Record<string, string>> = {
  'DE DHL': 'dhl', 'Royal Mail': 'royal-mail', USPS: 'usps', Redpack: 'redpack', 'IE Fastway': 'fastway-ie',
};
// CNE's own labels for the destination network's arrival and hand-over, which it
// writes on Beijing time: read so, they fall in the minute of that network's own
// scans of the step. Its other rows abroad can keep the destination's clock.
const BEIJING_LABELS: ReadonlySet<string> = new Set(['arrived at destination', 'handled by local carrier']);
const BEIJING = 'Asia/Shanghai';
// CTT Express's statuses in Spain, which CNE relays as "label,explanation", keep CTT Express's relayed
// clock (`cttExpressRelayZone`).

// InPost's sites in Britain, "HATFIELD TERMINAL", "BIRMINGHAM SERVICE CENTRE" or "BIRMINGHAM HOME DELIVERY", whose rows
// come an hour after InPost's own instants of the same scans, to the second, in winter: on Britain's clock then, each came
// an hour late.
const INPOST_UK_SITE = /^[A-Z][A-Z .'-]{1,40} (?:TERMINAL|SERVICE CENTRE|HOME DELIVERY)$/;
const INPOST_UK_CLOCK = 'UTC+1';

// iMile's rows on the line to Germany open with its centre's name in 【】 and are on Beijing's clock: on Germany's, each
// came seven hours after iMile's own scan of it.
const IMILE_ROW = /^\s*【[^】]+】/;

// DHL's notice of a Packstation, a locker only Germany has. It comes without a place while CNE still has the parcel in
// China, and keeps Germany's clock as DHL's other rows do.
const PACKSTATION = /\bPackstation\b/;
const GERMANY = 'Europe/Berlin';

export function normalizeCneNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^[A-Z0-9]{6,40}$/.test(number)) throw new InvalidInputError(PROVIDER, 'CNE requires an alphanumeric parcel reference');
  return number;
}

function scanTime(value: string) {
  const match = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-](\d{2}):?(\d{2}))$/i.exec(value);
  if (!match || (match[1] !== undefined && (Number(match[1]) > 14 || Number(match[2]) > 59
    || (Number(match[1]) === 14 && Number(match[2]) !== 0)))) return null;
  return explicitOffsetTime(value);
}

// CNE's clocks name no zone, and its legs cross zones: a valid one stays a
// wall clock in `local_time`, never placed in a zone, unless its label is one
// CNE writes on Beijing time, a relayed CTT Express status or DHL's notice of a
// Packstation, its row iMile's, or its place an InPost site in Britain. Colis
// Privé gives CNE the day of its scans alone, which CNE writes at midnight.
function scanClock(value: string, description: string, location: string, portugal: boolean, imile: boolean): { time?: string; local_time?: string; provider_time_text?: string } {
  const instant = scanTime(value);
  if (instant) return { time: instant.iso };
  const wall = DateTime.fromFormat(value, 'yyyy-MM-dd HH:mm:ss', { zone: 'UTC' });
  // Luxon rolls 24:00:00 over to the next day; only a clock that reads back unchanged is kept.
  if (wall.isValid && wall.toFormat('yyyy-MM-dd HH:mm:ss') === value) {
    const local = wall.toISO({ includeOffset: false, suppressMilliseconds: true });
    // China keeps one offset all year: every valid wall clock is an instant there.
    if (BEIJING_LABELS.has(labelOf(description).toLowerCase()) || imile && IMILE_ROW.test(description)) return { time: isoTime(local, BEIJING)!.iso };
    const relayed = description.includes(',') ? cttExpressRelayZone(commaLabelOf(description), portugal) : null;
    if (relayed) return { time: isoTime(local, relayed)!.iso };
    if (INPOST_UK_SITE.test(location)) return { time: isoTime(local, INPOST_UK_CLOCK)!.iso };
    const packstation = PACKSTATION.test(description) ? isoTime(local, GERMANY) : null;
    if (packstation) return { time: packstation.iso };
    return { local_time: value.endsWith(' 00:00:00') ? local.slice(0, 10) : local };
  }
  return value ? { provider_time_text: value } : {};
}

// Last-mile partners write "label；explanation", and CTT Express "label,explanation", shown as "label. explanation".
const labelOf = (description: string) => description.split('；')[0]!.trim() || description;
const commaLabelOf = (description: string) => description.split(/,|\. (?=(?:Ya|Te|Tu|Lo) )/i)[0]!.trim();

export function cneScanStage(description: string, code: string): { stage: Stage; source: string } | undefined {
  // The explanation can announce a later step ("It will be out for delivery"), so only the label is read.
  const label = labelOf(description);
  const exact = WORDING_ANY_CASE.get(normalizeStatusWording(description)) ?? WORDING_ANY_CASE.get(normalizeStatusWording(label))
    ?? WORDING_ANY_CASE.get(normalizeStatusWording(commaLabelOf(description)));
  if (exact) return { stage: exact, source: 'carrier_map' };
  // iMile's scans in Germany, which open with the centre's name in 【】, as iMile's own map reads them.
  const imile = imileRelayedStage(description);
  if (imile) return { stage: imile, source: 'carrier_map' };
  // So are YWE's scans in the United States. Its order alone is a pre-advice, which CNE's code places below.
  const ywe = yweRelayedStage(description);
  if (ywe && ywe !== 'registered') return { stage: ywe, source: 'carrier_map' };
  const worded = classifyWording(label, 'pending');
  // CNE codes a partner's acceptance or pre-advice after the hand-off as
  // shipping: the parcel is in the middle of its journey, not starting it.
  if ((worded.stage === 'accepted' || worded.stage === 'registered') && CODES[code] === 'in_transit') {
    return { stage: 'in_transit', source: 'carrier_map' };
  }
  if (worded.source !== 'none') return worded;
  // A partner's own wording that no rule knows still carries CNE's code.
  return CODES[code] ? { stage: CODES[code], source: 'carrier_map' } : undefined;
}

function scan(raw: unknown, portugal: boolean, imile: boolean): CarrierEvent {
  if (!isRecord(raw) || !clean(raw.details, 1000)) throw new SchemaError(PROVIDER, 'CNE returned an invalid movement');
  const description = clean(raw.details, 1000), clock = clean(raw.date, 64);
  // CNE shows a partner's town with its letters misread ("KÃ¶ln").
  const location = clean(typeof raw.place === 'string' ? repairMisreadUtf8(raw.place) : '', 200), code = cleanScalar(raw.state);
  const mapped = cneScanStage(description, code);
  return { description, ...(location ? { location } : {}), ...scanClock(clock, description, location, portugal, imile),
    ...(mapped ? { stage: mapped.stage, stage_source: mapped.source } : {}),
    ...(code ? { provider_code: code } : {}) };
}

/** The summary's delivery date, "2026-06-19 18:03", which is Beijing's clock wherever the parcel went. */
function deliveredAt(raw: unknown): string | null {
  const [, day, clock] = /^(20\d{2}-\d{2}-\d{2}) (\d{2}:\d{2})$/.exec(clean(raw, 32)) ?? [];
  return day ? isoTime(`${day}T${clock}`, BEIJING)?.iso ?? null : null;
}

// CTT Express's transit scan in Spain can name the day of the delivery: "Enviado,Te entregaremos tu envío en el día lunes, 7 de diciembre de 2026."
const CTT_DAY = /\bte entregaremos tu envío en el día \p{L}+, (\d{1,2}) de (\p{L}+) de (\d{4})\.?$/iu;
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** The day the newest row that names one gives for the delivery, unless that day has passed or a round has missed the recipient since. */
function announcedDay(events: readonly CarrierEvent[]): string | null {
  for (const { description, stage } of events) {
    if (stage === 'failed_attempt') return null;
    const match = CTT_DAY.exec(description ?? '');
    if (!match) continue;
    const day = calendarDay(Number(match[3]), MONTHS.indexOf(match[2]!.toLowerCase()) + 1, Number(match[1]));
    const seen = (events[0]!.local_time ?? events[0]!.time ?? '').slice(0, 10);
    return day && day >= seen ? day : null;
  }
  return null;
}

// DHL's row that starts the way back: "Unfortunately delivery of the shipment was not possible. The shipment is returned to
// the sender." Its later rows carry the parcel to the return address, and "Delivery successful" there is the return's.
const RETURN_STARTS = /\bthe shipment is returned to the sender\.?$/i;

// CNE's code for a return. It comes with the row that starts the way back, before the sender has the parcel.
const RETURN_CODE = '8';

/** The rows after the return started, read as the way back. The rows come newest first. Returns whether the way back goes on. */
function markReturnLeg(events: CarrierEvent[]): boolean {
  const start = events.findIndex((event) => RETURN_STARTS.test(event.description ?? ''));
  if (start < 0) return false;
  Object.assign(events[start]!, { stage: 'exception', stage_source: 'carrier_map', return_state: 'under_way' });
  for (const event of events.slice(0, start)) {
    if (!event.stage) continue;
    // A row that only the code stages is on the way as well.
    const coded = event.stage === 'returned' && event.provider_code === RETURN_CODE && !(cneScanStage(event.description ?? '', '')?.stage === 'returned');
    Object.assign(event, coded ? { stage: 'exception', return_state: 'under_way' } : onReturnLeg(event.stage as Stage), { provider_leg: 'return' });
  }
  return events.find((event) => event.stage)?.stage !== 'returned';
}

// Where a partner's delivery says it left the parcel: "Delivered, Receiver Type:【Mail box】.", "… delivered.(Front door)", "Delivered - left as authorised",
// "Your parcel has been delivered in your letter box.".
const LEFT = /\bReceiver Type:\s*【([^】]*(?:box|door|porch|locker|neighbou?r|safe|garage|reception)[^】]*)】|\bdelivered\.?\s*\(([\p{L} ]*(?:box|door|porch|locker|neighbou?r|safe|garage|reception)[\p{L} ]*)\)|\bdelivered\s*-\s*(left as authorised)\b|\bdelivered in your (letter box)\b|^配達完了【(宅配BOX)】/iu;

export function parseCne(payload: unknown, raw: string): CarrierResult {
  const number = normalizeCneNumber(raw);
  if (!isRecord(payload) || typeof payload.ReturnValue !== 'number') throw new SchemaError(PROVIDER, 'CNE returned an invalid envelope');
  if (payload.ReturnValue !== 1) {
    // The website answers a number CNE does not hold with -5555 and the number itself, or with 0.
    if ((payload.ReturnValue === 0 && payload.cMess === '订单不存在' || payload.ReturnValue === -5555 && payload.cMess === `查询的号码不存在:【${number}】`)
      && payload.Response_Info === undefined && payload.trackingEventList === undefined) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'CNE did not complete the lookup');
  }
  const identity = payload.Response_Info;
  if (!isRecord(identity) || clean(identity.trackingNbr) !== number) throw new SchemaError(PROVIDER, 'CNE returned a different shipment');
  // Number_t echoes the source number or, once a last-mile supplier is named,
  // the transfer number that supplier tracks. Anything else is another shipment.
  const transfer = clean(identity.transNbr, 64);
  const echoed = identity.Number_t === undefined ? number : clean(identity.Number_t, 64);
  if (echoed !== number && (!transfer || echoed !== transfer)) throw new SchemaError(PROVIDER, 'CNE returned conflicting shipment identifiers');
  if (!Array.isArray(payload.trackingEventList) || payload.trackingEventList.length > 1000) throw new SchemaError(PROVIDER, 'CNE returned an invalid history');
  if (!payload.trackingEventList.length) throw new IndeterminateError(PROVIDER, 'CNE returned no shipment movements');
  // The official client reverses the oldest-first array. Preserve that order
  // even when its unqualified cross-border clocks cannot resolve to instants.
  const country = clean(identity.Destination, 64).toUpperCase();
  const imile = payload.trackingEventList.some((movement) => isRecord(movement) && imileRelayedStage(clean(movement.details, 1000)) !== undefined);
  const listed = payload.trackingEventList.map((movement) => scan(movement, country === 'PT', imile)).reverse();
  // CNE lists a partner's scan twice: the partner's copy under its own code with its offset, and CNE's under its
  // shipping code on the same wall clock, with a place of its own. The wall-clock copy is left out.
  const twin = (clock: string, description: string) => JSON.stringify([clock.slice(0, 19), description.toLowerCase()]);
  const placed = new Set(listed.flatMap((event) => (event.time ? [twin(event.time, event.description!)] : [])));
  const events = listed.filter((event) => !(event.local_time && placed.has(twin(event.local_time, event.description!))));
  const returning = markReturnLeg(events);
  const latest = events[0]!;
  // A terminal or blocking summary outranks the latest row, which can stop at
  // the hand-off to the last-mile partner. Shipping defers to the rows.
  const summaryCode = cleanScalar(identity.status);
  const summaryStage = summaryCode !== '1' && summaryCode !== '2' ? CODES[summaryCode] : undefined;
  // A delivery is the return's where the newest row is on the way back.
  const back = summaryStage === 'delivered' && latest.stage === 'returned';
  const stage = back ? 'returned' : returning && summaryCode === RETURN_CODE ? 'exception' : summaryStage ?? latest.stage;
  const source = summaryStage ? 'carrier_map' : latest.stage_source;
  // A named supplier declares the hand-off. Without one, transNbr can be a
  // merchant's reference, and referNbr always is: neither is followed.
  const named = isRecord(payload.lastMileSupplier) ? payload.lastMileSupplier : {};
  const supplier = clean(named.code, 64);
  const handoff = supplier && echoed === transfer && transfer !== number && /^[A-Z0-9]{4,40}$/.test(transfer) ? transfer : '';
  const partner = PARTNERS[supplier] ?? (handoff ? namedPartner('cne', clean(named.enName, 80) || supplier, clean(named.website, 200), handoff, country) : undefined);
  const expected = stage === 'in_transit' || stage === 'out_for_delivery' ? announcedDay(events) : null;
  const delivered = stage === 'delivered' ? (latest.stage === 'delivered' && latest.time) || deliveredAt(identity.deliveryDate) : null;
  const left = stage === 'delivered' ? LEFT.exec(events.find((event) => event.stage === 'delivered')?.description ?? '') : null;
  const note = left?.slice(1).find(Boolean)?.trim();
  // The supplier tracks its transfer number, not CNE's: without one, nobody is named to ask.
  return { status: stage ? languageStageStatus(stage as Stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null,
    ...(typeof latest.local_time === 'string' ? { last_update_local: latest.local_time } : {}),
    ...(expected ? { expected_delivery: expected } : {}),
    ...(delivered ? { delivered_at: delivered } : {}), ...(note ? { delivery_note: note } : {}),
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    ...(partner && handoff ? { delivery_carrier: partner } : {}), ...(handoff ? { delivery_tracking_number: handoff } : {}),
    events: events.slice(0, 100) };
}

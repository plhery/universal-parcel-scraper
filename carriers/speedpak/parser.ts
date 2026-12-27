import { carrierIdFromPartner } from '../../core/catalog/hints.js';
import { detectCarrierMatch, normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { sinceLastRound } from '../../core/result/courier.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { countryCode, countryTimeZone, epochMillisTime, zonedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { brandCarrierForNumber } from '../../providers/shared/hints.js';
import { hualeiLeftAt } from '../gzyl/usps-rows.js';
import { HANDOFF, shownHandoff, speedpakEnglish, speedpakNotice, speedpakScanStatus, withoutHandoffReference } from './status.js';
import { DESTINATION_ARRIVAL, speedpakPlace, withoutRoutingPrefix } from './wording.js';

const PROVIDER = 'SpeedPAK';
// A partner's departure for the destination country, which a scan with no city of its own places in that country.
const DEPARTURE_TO_DESTINATION = /^departure to (?:the )?country of destination\b/i;
// Last-mile carriers whose scans SpeedPAK relays under "0" at their UTC instant. Read on the place's clock,
// bpost's scans, and La Poste's after them, came an hour before La Poste's own times and bpost's own copy.
const UTC_RELAYS = new Set(['bpost']);
/** Where the last-mile carrier's fixed wording says it left the parcel: "Delivered, Door/Yard.", "Delivered. Position: Front door", Evri's "Secure delivery - Enclosed porch". */
const LEFT_AT = /\b(?:delivered(?:\. Position: |\. \(|, | | your parcel to )|secure delivery (?:- )?)((?:recipient's )?front door(?:\/porch)?|enclosed porch|door\/yard|mail ?room|(?:in\/at )?mailbox|parcel locker|a secure location)\b/i;

/**
 * When a scan happened: the instant SpeedPAK gives (`oprTimestamp`), which is the clock it shows (`oprTime`)
 * under the offset it states (`oprTimeZone`, in hours). A partner's scan it relays under "0" keeps the
 * partner's wall clock: PostNL's collection at the airport came at 10:39 "0" where PostNL's own feed, through
 * Spring GDS, has 10:39 +01:00, and the Czech post's scans agreed with Spring GDS's at their digits on Prague's
 * clock. Such a scan at a place in a country that keeps one clock is read on that clock. A last-mile
 * carrier of `UTC_RELAYS` has its scans relayed at their instant (`utc`).
 */
function scanTime(row: Record<string, unknown>, location: string, utc: boolean): Pick<CarrierEvent, 'time' | 'time_zone' | 'time_zone_basis'> | null {
  const stated = epochMillisTime(row.oprTimestamp);
  const shown = clean(row.oprTime);
  const relayed = !utc && (row.oprTimeZone === 0 || clean(row.oprTimeZone) === '0') && !!shown && !!stated?.iso.startsWith(shown.replace(' ', 'T'));
  const zone = relayed ? countryTimeZone(countryCode(location.split(',').at(-1)?.trim())) : null;
  const local = zone ? zonedTime(shown, 'yyyy-MM-dd HH:mm:ss', zone) : null;
  if (zone && local) return { time: local.iso, time_zone: zone, time_zone_basis: 'place' };
  return stated ? { time: stated.iso } : null;
}

/** The postcode and town the parcel is sent to, or the one the reply gives. The town is as the buyer wrote it: a text with a digit holds more of the address. */
function destinationTown(shipment: Record<string, unknown>): string {
  const postcode = clean(shipment.consigneeZipCode, 16);
  const town = typeof shipment.consigneeCityName === 'string' ? clean(shipment.consigneeCityName, 200) : '';
  return [/\d/.test(postcode) ? postcode : '', /^(?=.*\p{L}{2})[^\d@,;]{2,60}$/u.test(town) ? town : ''].filter(Boolean).join(' ');
}

export function normalizeSpeedpakNumber(raw: string): string {
  const number = normalizeTrackingNumber(raw);
  if (!/^E[EMSX]\d{13}[A-Z0-9]{13}$/.test(number)) {
    throw new InvalidInputError(PROVIDER, 'SpeedPAK requires an EE, EM, ES or EX tracking number with thirteen digits and thirteen letters or digits');
  }
  return number;
}

export function parseSpeedpak(payload: unknown, rawNumber: string): CarrierResult {
  const number = normalizeSpeedpakNumber(rawNumber);
  if (!isRecord(payload) || typeof payload.success !== 'boolean') throw new SchemaError(PROVIDER, 'SpeedPAK returned an invalid envelope');
  if (!payload.success) throw new IndeterminateError(PROVIDER, 'SpeedPAK did not complete the tracking lookup');
  const result = payload.result;
  if (!isRecord(result) || !Array.isArray(result.waybills) || !Array.isArray(result.notExistsTrackingNumbers)) {
    throw new SchemaError(PROVIDER, 'SpeedPAK returned an invalid shipment list');
  }
  if (result.waybills.length === 0) {
    if (result.notExistsTrackingNumbers.length === 1 && clean(result.notExistsTrackingNumbers[0]) === number) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'SpeedPAK returned no identity-bound shipment');
  }
  if (result.waybills.length !== 1 || result.notExistsTrackingNumbers.length) throw new SchemaError(PROVIDER, 'SpeedPAK returned ambiguous shipments');
  const shipment: unknown = result.waybills[0];
  if (!isRecord(shipment) || clean(shipment.trackingNumber) !== number) throw new SchemaError(PROVIDER, 'SpeedPAK returned a different shipment');
  // A waybill announced and not scanned yet comes without the field.
  const traces: unknown = shipment.traces ?? [];
  if (!Array.isArray(traces) || traces.length > 1000) throw new SchemaError(PROVIDER, 'SpeedPAK returned an invalid history');
  if (!traces.length) throw new NoHistoryError(PROVIDER, 'SpeedPAK lists the parcel without a scan', { reason: 'listed' });
  const events: CarrierEvent[] = [];
  const handoffs = new Map<string, string>();
  for (const row of traces) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'SpeedPAK returned an invalid history row');
    for (const text of [clean(row.eventDesc), clean(row.eventDescCn)].map(withoutRoutingPrefix)) {
      const handoff = HANDOFF.exec(text);
      if (handoff) handoffs.set(handoff[2]!, handoff[1]!.trim());
    }
  }
  const partners = new Set(handoffs.values());
  const utc = partners.size > 0 && [...partners].every(name => UTC_RELAYS.has(carrierIdFromPartner(name) ?? ''));
  const country = countryCode(shipment.consigneeCountryCode);
  for (const row of traces as Record<string, unknown>[]) {
    const description = withoutRoutingPrefix(clean(row.eventDesc));
    if (!description) throw new SchemaError(PROVIDER, 'SpeedPAK returned an empty scan description');
    const mapped = speedpakScanStatus(description, clean(row.eventDescCn));
    const place = speedpakPlace(clean(row.oprCity), clean(row.oprCountry));
    // That country is where the parcel goes, not where it was.
    const stated = DEPARTURE_TO_DESTINATION.test(description) && place === clean(row.oprCountry) ? '' : place;
    const time = scanTime(row, stated, utc);
    // PostNL's line places the arrival in the country of destination in the Netherlands, which the parcel left.
    const arrived = country && DESTINATION_ARRIVAL.test(description) && stated && stated !== country && stated === clean(row.oprCountry);
    // The reply can list that scan at both places.
    if (arrived && (traces as Record<string, unknown>[]).some(other => clean(other.oprCountry) === country
      && clean(other.eventDesc) === clean(row.eventDesc) && clean(other.oprTime) === clean(row.oprTime))) continue;
    const location = arrived ? country : stated;
    const shown = shownHandoff(description);
    const event: CarrierEvent = { description: speedpakEnglish(description) ?? shown,
      ...(shown !== description ? { original_description: withoutHandoffReference(description) } : {}), ...(time ?? { provider_time_text: clean(row.oprTime) || undefined }),
      ...(location ? { location } : {}), ...(mapped ? { stage: mapped.stage, stage_source: 'carrier_map' } : {}) };
    if (!events.some(previous => JSON.stringify(previous) === JSON.stringify(event))) events.push(event);
  }
  // SpeedPAK's record of the last-mile carrier moves nothing: it keeps the stage of the scan before it.
  let before: Stage | undefined;
  for (const event of [...events].reverse()) {
    if (speedpakNotice(event.description!)) Object.assign(event, before ? { stage: before, stage_source: 'none' } : { stage_source: 'none' });
    else if (event.stage) before = event.stage as Stage;
  }
  // The website's trace array is already newest first. Keep undated scans in
  // that order rather than borrowing an older timestamp for the summary.
  const summary = withoutRoutingPrefix(clean(shipment.lastStatus));
  const wording = (summary && (speedpakEnglish(summary) ?? summary)) || events[0]!.description!;
  // A summary that is the record of the last-mile carrier leaves the parcel where the newest scan put it.
  const staged = events.find(event => event.stage && event.stage_source !== 'none');
  const mapped = speedpakNotice(wording, clean(shipment.lastStatusCn))
    ? (staged ? { status: languageStageStatus(staged.stage as Stage), stage: staged.stage as Stage } : null)
    : speedpakScanStatus(wording, clean(shipment.lastStatusCn));
  const latest = events[0]!;
  const output: CarrierResult = { status: mapped?.status ?? 'unknown', last_status_text: shownHandoff(wording), last_update: latest.time ?? null,
    ...(mapped ? { current_stage: mapped.stage, current_stage_source: 'carrier_map' } : {}),
    ...(mapped?.stage === 'delivered' && latest.stage === 'delivered' && latest.time ? { delivered_at: latest.time } : {}),
    events: events.slice(0, 100) };
  if (country) output.destination_country = country;
  const destination = destinationTown(shipment);
  if (destination) output.receiver_address = destination;
  const spots = mapped?.stage === 'delivered' ? sinceLastRound(events).filter(event => event.stage === 'delivered') : [];
  const leftAt = spots.map(({ description }) => LEFT_AT.exec(description!)?.[1] ?? hualeiLeftAt(description)).find(Boolean);
  if (leftAt) output.delivery_note = leftAt;
  if (handoffs.size === 1) {
    const [reference, name] = [...handoffs][0]!;
    // Named only when the catalog knows the carrier and its detection offers the reference. A bare
    // brand, such as DHL for the parcels DHL Express carries, names the network the reference fits.
    const partner = carrierIdFromPartner(name) ?? brandCarrierForNumber(name, reference);
    if (partner && partner !== 'speedpak' && (detectCarrierMatch(reference).candidates as string[]).includes(partner)) {
      output.delivery_carrier = partner;
    }
    output.delivery_tracking_number = reference;
  }
  return output;
}

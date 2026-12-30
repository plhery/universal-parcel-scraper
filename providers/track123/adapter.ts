import { DateTime } from 'luxon';
import type { AdapterFactory } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, NoHistoryError, SchemaError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import { CLOCK_SKEW_MS } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { chinaPostOfficeAbroadZone } from '../../carriers/china-post/clock.js';
import { chinaPostAcceptedAbroad, chinaPostCountry, chinaPostDestinationRows, chinaPostExportCustomsRows, chinaPostLabelPlace, chinaPostRelayedRow, chinaPostRelayedStage } from '../../carriers/china-post/status.js';
import { CORREOS_HOME_ZONE, correosOriginZone } from '../../carriers/correos-spain/clock.js';
import { japanPostRegionZone } from '../../carriers/japan-post/clock.js';
import { posteItalianeRelayedStage } from '../../carriers/poste-italiane/status.js';
import { isValidS10TrackingNumber } from '../../core/detection/s10.js';
import { countryTimeZone, firstOccurrence } from '../../core/time/index.js';
import { isRecord } from '../../core/types.js';
import { locatePlace, placeTimeZone } from '../../places/index.js';
import { mainZone } from '../../places/zones.js';
import { undatedDpdStep } from '../shared/dated.js';
import { localEvent, numberOf, place, result, text } from '../shared/result.js';
import { track123Carrier, track123CourierCode } from './couriers.js';

const SOURCE = 'Track123';
const ORIGIN = 'https://www.track123.com';
export const TRACK123_QUERY = `${ORIGIN}/tk/api/v2/anonymous/track/query-track-nos`;
export const TRACK123_POLL = `${ORIGIN}/tk/api/v2/anonymous/track/polling-waybill`;

const pageOf = (code: string) => `${ORIGIN}/carriers/${code}`;
const OFFSET = /^[+-](?:0\d|1[0-4]):[0-5]\d$/;

/**
 * Couriers whose scans at home Track123 labels with another offset than their own: it gives Japan
 * Post's +08:00, where the post's own tracker shows the same wall clocks on Tokyo time. A scan whose
 * place ends in the country's postcode is on that country's clock. Japan Post's other rows are
 * placed by its own tracker's Prefecture/Country cell first (`japanPostTrack123Zone`).
 */
const HOME_CLOCKS: Readonly<Record<string, { place: RegExp; zone: string }>> = {
  'japan-post': { place: /(?:^|[\s,])\d{3}-\d{4}$/, zone: 'Asia/Tokyo' },
};

/**
 * Cainiao's steps from the line-haul office on, at a transit hub or in the destination, whose clock varies by parcel
 * (carriers/aliexpress/clock.ts). Track123 labels them +08:00, as it does Cainiao's leg in China, and names no
 * destination, so they keep their wall clock alone: on a parcel to New Zealand, the line-haul office, the customs
 * release and the local carrier's receipt came five hours after AliExpress's own rows, which state New Zealand's offset.
 * Track123 joins two wordings of a step, or a place and the step, with a comma ("Arrived at linehaul office,Arrived at
 * linehual office"): any part names the step.
 */
const CAINIAO_ABROAD = new RegExp(`^(?:${[
  'arrived at linehau?l office', 'import (?:customs )?clearance (?:start(?:ed)?|complete)', 'arrived at customs', '(?:leaving|departed from) customs',
  'received by local\\s+delivery company', '(?:arrived at |at |left |departed from )?destination country(?:/region)?(?: sorting center)?',
  'arrive at transit country or facility', 'parcel outbound from transit facility', 'depart from transit country or district',
  '(?:arrived in|leaving|departed from) transit country/region', 'handed over from linehaul office', 'awaiting for transit to final delivery office',
  'arrived at local delivery center',
].join('|')})$`, 'i');

/** A step's wording once where Track123 joins it to itself: "Received by warehouse,Received by warehouse". */
const once = (wording: string): string => wording.replace(/^([^,]{4,}),\s?\1$/, '$1');

function cainiaoAbroad(wording: string): boolean {
  return wording.split(',').some((part) => CAINIAO_ABROAD.test(part.trim()));
}

/**
 * Couriers whose tracker writes each scan on the clock of its place, and whose whole history Track123 labels with one
 * offset: Central Time's for UPS's scans in Washington, Utah and Idaho, Eastern Time's for Purolator's in Alberta, an
 * hour before Purolator's own rows. Once a scan's town is on another clock than that label, the label is not the
 * scans', those that name no town included. UPS's scans then take their town's clock, whose offset UPS's own feed
 * states beside each scan (carriers/ups), and the others keep their wall clock alone.
 */
const ONE_LABEL: ReadonlySet<string> = new Set(['ups', 'purolator']);

/** The clock of the town a row names, or null for a row with no town or one of several clocks. */
function townZone(raw: unknown): string | null {
  const town = isRecord(raw) ? locatePlace(text(raw.address)) : null;
  return town?.precision === 'city' ? placeTimeZone(town) : null;
}

function mislabelled(code: string, details: readonly unknown[]): boolean {
  return ONE_LABEL.has(code) && details.some((raw) => {
    const zone = townZone(raw);
    return zone !== null && isRecord(raw) && !labelledAs(raw, zone);
  });
}

/** Whether Track123's label is the offset `zone` keeps at the row's wall clock. */
function labelledAs(raw: Readonly<Record<string, unknown>>, zone: string): boolean {
  return firstOccurrence(DateTime.fromISO(text(raw.eventTime).replace(' ', 'T'), { zone })).toFormat('ZZ') === raw.timezone;
}

/**
 * The clock of a courier's scan where Track123's label is not the courier's: a zone, or null to keep the wall clock
 * alone; undefined keeps the label. Track123 labels Correos Spain's scans +08:00 too, with no place, where 17TRACK
 * shows the same wall clocks on Madrid's: they are read as Correos's adapter reads them
 * (carriers/correos-spain/clock.ts), the origin post's on an item from abroad on that post's clock.
 */
function homeZone(code: string, number: string, raw: Readonly<Record<string, unknown>>): string | null | undefined {
  if (code === 'cainiao') return cainiaoAbroad(text(raw.eventDetail) || text(raw.desc)) ? null : undefined;
  // DHL's scans mostly come under Germany's offset. Another label is not their clock: +08:00 on scans in Spain, whose
  // delivery at noon it puts before dawn, or +00:00 on one in Frankfurt, an hour after DHL's own row of it.
  if (code === 'dhl-germany') return labelledAs(raw, 'Europe/Berlin') ? undefined : null;
  // DPD France's trace page writes every row on Paris's clock (carriers/dpd-fr), which Track123 labels +08:00: a round's
  // start at eight in the morning came at one, seven hours before DPD France's own row of it.
  if (code === 'dpdfr') return 'Europe/Paris';
  if (code === 'correos-spain') {
    const origin = correosOriginZone(number, { wording: text(raw.eventDetail) || text(raw.desc) });
    return origin === undefined ? CORREOS_HOME_ZONE : origin;
  }
  const home = Object.hasOwn(HOME_CLOCKS, code) ? HOME_CLOCKS[code]! : null;
  if (home && typeof raw.address === 'string' && home.place.test(raw.address.trim())) return home.zone;
  return code === 'japan-post' && typeof raw.address === 'string' ? japanPostTrack123Zone(raw.address) : undefined;
}

/**
 * A Japan Post row's clock by the place Track123 copies from the post's tracker, its Prefecture/Country cell, then
 * its office ("EXAMPLELAND,EXAMPLE CITY"). A scan abroad keeps the wall clock of the post that scanned, which Track123
 * labels +08:00 too: an inward office of exchange in Australia showed two hours after Japan Post's own row. It is read
 * as Japan Post's adapter reads that cell, its wall clock alone in a country of several clocks.
 */
function japanPostTrack123Zone(address: string): string | null | undefined {
  const [region = '', office = ''] = address.split(',').map((part) => part.trim());
  return japanPostRegionZone(region, office);
}

/**
 * What DPD France's trace page puts in a row's place cell beside the place, in English as Track123 copies it: the link to
 * the Pickup point's details, and on the delivery's row the words "Delivered to the recipient".
 */
const DPD_FRANCE_PLACE_WORDS = /\s*\bsee details\s*[>›]?$|^delivered to the recipient$/i;

/** The zone a row's wall clock is read on, and how it was chosen (`time_zone_basis`); null keeps the wall clock alone. */
type Abroad = { zone: string; basis: 'place' | 'neighbour' } | null;

/**
 * China Post's copies of the destination post's own scans (`chinaPostDestinationRows`) keep that post's wall clock,
 * and Track123 labels them +08:00, as 17TRACK does: a processing centre's arrival abroad came hours before 17TRACK's
 * copy, which reads it on the recipient country's clock. Track123 names no recipient country, so those rows take the
 * zone of the one country they name, where it keeps one clock, or Moscow's for Russia, as 17TRACK's copies do, and
 * otherwise keep their wall clock alone. A row the
 * destination post placed by its office in its own script, as Russian Post's "Москва 44", takes that town's clock
 * (`chinaPostOfficeAbroadZone`), as 17TRACK's copy of it does. The origin post's acceptance of an item from abroad
 * takes the clock of the country it names, and so do the customs there (`chinaPostExportCustomsRows`). Returns them by
 * their index in the reply.
 */
function chinaPostAbroad(details: readonly unknown[]): Map<number, Abroad> {
  const rows = details.map((raw) => isRecord(raw) ? {
    wording: text(raw.eventDetail) || text(raw.desc),
    wall: typeof raw.eventTime === 'string' ? Date.parse(`${raw.eventTime.replace(' ', 'T')}Z`) : Number.NaN,
    place: text(raw.address).trim(),
  } : { wording: '', wall: Number.NaN, place: '' });
  const found = [...chinaPostDestinationRows(rows)];
  const named = new Map(found.flatMap((index) => {
    const place = chinaPostLabelPlace(rows[index]!.wording);
    const country = place === undefined ? undefined : chinaPostCountry(place);
    return country ? [[index, country] as const] : [];
  }));
  const countries = new Set(named.values());
  const lent = countries.size === 1 ? [...countries][0]! : null;
  const offices = new Map(details.flatMap((raw, index) => {
    const zone = isRecord(raw) ? chinaPostOfficeAbroadZone(text(raw.address)) : undefined;
    return zone ? [[index, { zone, basis: 'place' } as const] as const] : [];
  }));
  const customs = chinaPostExportCustomsRows(rows);
  const accepted = rows.flatMap(({ wording }, index): [number, Abroad][] => {
    const country = chinaPostAcceptedAbroad(wording) ?? customs.get(index);
    const zone = country && countryTimeZone(country);
    return country ? [[index, zone ? { zone, basis: 'place' } : null]] : [];
  });
  return new Map([...accepted, ...found.map((index): [number, Abroad] => {
    const own = named.get(index);
    const country = own ?? lent;
    const zone = country === 'RU' ? mainZone(country) : countryTimeZone(country);
    return [index, zone ? { zone, basis: own ? 'place' : 'neighbour' } : null];
  }), ...offices]);
}

/**
 * Reads the courier page's final reply for `number`. The shipment must be the one asked of the
 * courier `code` (FedEx's when omitted) and every event must repeat the number. An offset that
 * dates a scan more than a few minutes after `readAt`, the time of the read, is not the scan's
 * clock, and the scan keeps its wall clock alone: Track123 labels DPD UK's partner abroad, on a
 * clock ahead of London's, with London's offset.
 */
export function parseTrack123Response(payload: unknown, number: string, code = 'fedex', readAt = Date.now()): CarrierResult {
  if (!isRecord(payload) || typeof payload.code !== 'string') throw new SchemaError(SOURCE, 'Unreadable tracking reply');
  // A rejected guest request says nothing about shipment existence. Its code, B0001 for an address that asked too
  // often, and Track123's words for it, without the number, name the refusal.
  if (payload.code !== '00000') {
    const compact = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const said = typeof payload.msg === 'string' ? payload.msg.trim().slice(0, 120) : '';
    const words = said && !/\d{5,}/.test(said) && !compact(said).includes(compact(number)) ? `: ${said}` : '';
    const refusal = /^[A-Z0-9_]{1,30}$/.test(payload.code) ? payload.code : 'unlisted code';
    throw new IndeterminateError(SOURCE, `The guest tracking request was refused (${refusal}${words})`, { reason: 'guest_refused' });
  }
  const records = isRecord(payload.data) ? payload.data.landWaybillLists : null;
  if (!Array.isArray(records) || records.length !== 1 || !isRecord(records[0])) throw new SchemaError(SOURCE, 'No unique shipment');
  const shipment = records[0];
  if (shipment.trackingNo !== number || shipment.localProviderCode !== code) {
    throw new SchemaError(SOURCE, 'The shipment does not match the requested number and courier');
  }
  if (shipment.querying !== false) throw new IndeterminateError(SOURCE, 'The provider is still retrieving history', { reason: 'lookup_pending' });
  if (!Array.isArray(shipment.localDetails) || shipment.localDetails.length > 1000) throw new SchemaError(SOURCE, 'Invalid tracking history');
  if (!shipment.localDetails.length) {
    // Track123 marks a courier site it could not read; that empty answer is about the courier, not the parcel.
    if (shipment.nodeStatus === 'UNSTABLE_OFFICIAL_WEBSITE') {
      throw new IndeterminateError(SOURCE, 'The provider could not reach the courier', { reason: 'carrier_unavailable' });
    }
    throw new NoHistoryError(SOURCE, 'No available tracking history');
  }
  const wallClocks = mislabelled(code, shipment.localDetails);
  const abroad = code === 'china-post' ? chinaPostAbroad(shipment.localDetails) : new Map<number, Abroad>();
  const abroadMail = isValidS10TrackingNumber(number) && !number.endsWith('IT');
  const events: CarrierEvent[] = [];
  // DPD's steps without a date have no place among its dated rows, so they are counted.
  const undatedSteps = new Set(shipment.localDetails.filter((raw) =>
    isRecord(raw) && typeof raw.eventTime === 'string' && undatedDpdStep(code, raw.eventTime.replace(' ', 'T'))));
  if (undatedSteps.size === shipment.localDetails.length) undatedSteps.clear();
  for (const [index, raw] of shipment.localDetails.entries()) {
    if (!isRecord(raw) || raw.trackingNo !== number || typeof raw.eventTime !== 'string'
      || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw.eventTime)) throw new SchemaError(SOURCE, 'Unbound or undated tracking event');
    const wall = raw.eventTime.replace(' ', 'T');
    const given = typeof raw.timezone === 'string' && OFFSET.test(raw.timezone) ? raw.timezone : null;
    const clock = DateTime.fromISO(given ? wall + given : wall, { setZone: true, zone: 'UTC' });
    if (!clock.isValid) throw new SchemaError(SOURCE, 'Invalid event clock');
    if (given && typeof raw.eventTimeUtc === 'string') {
      const utc = DateTime.fromISO(raw.eventTimeUtc.replace(' ', 'T'), { zone: 'UTC' });
      if (!utc.isValid || utc.toMillis() !== clock.toMillis()) throw new SchemaError(SOURCE, 'Conflicting event clocks');
    }
    if (undatedSteps.has(raw)) continue;
    const town = wallClocks && code === 'ups' ? townZone(raw) : null;
    const placed: Abroad | undefined = town ? { zone: town, basis: 'place' } : abroad.get(index);
    const home = wallClocks ? town : homeZone(code, number, raw);
    const zone = home === undefined ? placed?.zone : home;
    const chosen = zone ? firstOccurrence(DateTime.fromISO(wall, { zone })).toFormat('ZZ') : home === null || placed === null ? null : given;
    const offset = chosen && DateTime.fromISO(wall + chosen, { setZone: true }).toMillis() > readAt + CLOCK_SKEW_MS ? null : chosen;
    const event = localEvent(offset ? wall + offset : wall, once(text(raw.eventDetail) || text(raw.desc)));
    if (!event) continue;
    // Poste Italiane gives registered mail only the end of a sentence ("in data"), which Poste's own map reads where the
    // shared rules read nothing. Mail from abroad was accepted by its sending post: Poste's intake is a step on its way.
    const poste = code === 'poste-italiane' && event.stage_source === 'none' ? posteItalianeRelayedStage(event.description ?? '') : undefined;
    if (poste) Object.assign(event, { stage: poste === 'accepted' && abroadMail ? 'in_transit' : poste, stage_source: 'carrier_map' });
    // China Post words its labels in Chinese only: they show in English where it is known, staged as China Post's map
    // reads the Chinese, which the shared rules can read otherwise (the wait at the origin's customs), with the place left to the location, or taken from the label's 【】 where none is given or the location tells
    // a step, as 17TRACK's copies of them are.
    const label = event.description ?? '';
    const address = code === 'dpdfr' ? text(raw.address).replace(DPD_FRANCE_PLACE_WORDS, '') : raw.address;
    const english = code === 'china-post' && /\p{Script=Han}/u.test(label) ? chinaPostRelayedRow(label, place(address)) : undefined;
    const stage = english && (english.stage ?? chinaPostRelayedStage(label));
    const location = place(english ? english.place : address);
    events.push({ ...event, ...(english ? { description: english.description, ...(stage ? { stage } : {}) } : {}), local_time: wall,
      ...(placed && offset ? { time_zone: placed.zone, time_zone_basis: placed.basis } : {}), ...(location ? { location } : {}) });
  }
  const shown = text(shipment.localProviderEnName) || text(shipment.localProviderName);
  const carrier = track123Carrier(code);
  return { ...result(events, SOURCE), tracking_url: pageOf(code), ...(shown ? { reported_carriers: [shown] } : {}),
    ...(undatedSteps.size ? { undated_event_count: undatedSteps.size } : {}), ...(carrier ? { discovered_carrier: carrier } : {}) };
}

export const adapter: AdapterFactory = environment => ({
  id: SOURCE, recordsSteps: true, steps: ['trawl'],
  async track(input, context = {}) {
    const number = numberOf(input.number);
    const code = track123CourierCode(input.carrier);
    if (!code) {
      throw new IndeterminateError(SOURCE, 'This provider answers only for a named carrier it has a courier page for', { reason: 'unsupported_scope' });
    }
    return runSteps({ carrier: SOURCE, recorder: environment.recorder, signal: context.signal, budgetMs: context.budgetMs ?? 30_000 }, [{
      id: 'trawl', run: async ({ remainingMs, signal }) => {
        if (!environment.trawl) throw new TransportError(SOURCE, 'A browser service is required');
        const page = await environment.trawl.scrape({ url: `${pageOf(code)}#trawl-number=${number}`, skipHttp: true, maxTier: 3,
          maxTimeout: Math.max(1, Math.floor(remainingMs - 2000)), captureResponses: [TRACK123_QUERY, TRACK123_POLL] },
        { provider: SOURCE, timeoutMs: remainingMs, maxBytes: 5_000_000, fetcher: environment.fetcher, signal, captureWindow: 'last' });
        const entries = page.capturedResponses.filter(row => [TRACK123_QUERY, TRACK123_POLL].includes(row.url)
          && row.trackingNumberSubmitted === number);
        // The browser runs out of time while a poll is on its way: the reply before it said that Track123 was still reading.
        const last = entries.at(-1)?.error === 'track123-request-pending' ? entries.at(-2) ?? entries.at(-1) : entries.at(-1);
        if (!last) throw new ChallengeError(SOURCE, 'The public page did not complete guest tracking', { reason: 'guest_verification' });
        if ([401, 403].includes(last.status)) throw new ChallengeError(SOURCE, 'The guest tracking request was challenged');
        if (last.status >= 400) throw new UpstreamHttpError(SOURCE, last.status);
        if (last.status !== 200 || last.truncated || last.error || !last.body) throw new TransportError(SOURCE, 'Incomplete guest tracking response');
        let payload: unknown;
        try { payload = JSON.parse(last.body); } catch { throw new SchemaError(SOURCE, 'Unreadable guest tracking response'); }
        return parseTrack123Response(payload, number, code);
      },
    }]);
  },
});

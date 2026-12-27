import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { countryTimeZone } from '../../core/time/index.js';
import { dateDhlRows } from '../gzyl/dhl-rows.js';
import { parseHualeiPage, parseHualeiTrack, type HualeiRow, type HualeiTenant, type HualeiZoneClock } from '../gzyl/hualei.js';
import { dateWallClocks, writtenBeforeUsScan } from '../gzyl/gofo-rows.js';
import { dateJtMexicoRows, isJtMexicoRow } from '../gzyl/jt-mexico-rows.js';
import { hualeiUspsWallClock } from '../gzyl/usps-rows.js';
import { huayaAnnouncementZone, huayaStage, huayaUsStateZone, isHuayaCttExpressNotice, isHuayaDestinationRow, isHuayaDhlGermanRow, isHuayaDhlRow, isHuayaGofoRow,
  isHuayaItalianRow, isHuayaLastMileEnd, isHuayaNotice, isHuayaPostnlRow, isHuayaUkRow, isHuayaUsRow,
  isHuayaUsTownScan } from './status.js';

export const PROVIDER = 'Huaya Express';
export const HUAYA_ORIGIN = 'http://193.112.176.17:8082';

/** A row's clock: the platform's, or that of the delivering carrier the tracker copies the row from. USPS's rows keep the facility's, as its sentences state. */
function huayaClock(row: HualeiRow, rows: readonly HualeiRow[]): 'platform' | 'wall' | HualeiZoneClock {
  const { content, location } = row;
  if (isHuayaCttExpressNotice(content, location)) return { zone: 'Europe/Madrid', basis: 'carrier' };
  const announced = huayaAnnouncementZone(content, location);
  if (announced) return { zone: announced, basis: 'carrier' };
  if (isHuayaPostnlRow(content, location)) return { zone: 'Europe/Amsterdam', basis: 'carrier' };
  const usps = hualeiUspsWallClock(row, rows, () => true);
  if (usps) return usps;
  if (isHuayaUsTownScan(content, location)) return writtenBeforeUsScan(row.clock, row.written) ? 'platform' : 'wall';
  return isHuayaDhlRow(content) || isHuayaUsRow(location) || isJtMexicoRow(content)
    || isHuayaDestinationRow(content, location) || isHuayaItalianRow(content, location) || isHuayaUkRow(content, location)
    || isHuayaGofoRow(content, location) || isHuayaLastMileEnd(content, location) ? 'wall' : 'platform';
}

export const HUAYA: HualeiTenant = {
  carrier: 'huaya-express', provider: PROVIDER, origin: HUAYA_ORIGIN, stage: huayaStage, returnArrives: true,
  notice: (_code, wording) => isHuayaNotice(wording),
  // The delivering carrier's announcement or record is copied at the destination's code, where the parcel has not been yet.
  split: (content, location) => ({ content, location: huayaAnnouncementZone(content, location) ? '' : location }),
  clock: huayaClock,
};

// The Italian last mile writes its rows on Italy's clock: each was written at the platform's next 4-hourly
// poll after its Italian time, and read on Beijing's they would come seven hours early.
const ITALY_ZONE = 'Europe/Rome';
/** The result with the Italian last mile's rows on a parcel to Italy dated on Italy's clock. */
const dateItalianRows = (result: CarrierResult): CarrierResult => (result.destination_country !== 'IT' ? result
  : dateWallClocks(result, (event) => (isHuayaItalianRow(event.description ?? '', event.location ?? '') ? { zone: ITALY_ZONE, basis: 'place' } : null)));

// The British last mile writes its rows on the UK's clock: each was written at the platform's first or second
// 4-hourly poll after its British time, and read on Beijing's they would come eight hours early, a delivery
// office's "Due for delivery today" at eleven the night before.
const UK_ZONE = 'Europe/London';
/** The result with the British last mile's rows on a parcel to the United Kingdom dated on the UK's clock. */
const dateUkRows = (result: CarrierResult): CarrierResult => (result.destination_country !== 'GB' ? result
  : dateWallClocks(result, (event) => (isHuayaUkRow(event.description ?? '', event.location ?? '') ? { zone: UK_ZONE, basis: 'place' } : null)));

// GOFO writes its rows on the clock of the country it delivers in, as its own reply states their offset: each was
// written at the platform's next 4-hourly poll after its French time, and read on Beijing's they would come seven
// hours early, the regional depot's arrival before the sorting centre's departure that preceded it.
/** The result with GOFO's rows dated on the clock of the destination country, when it has one. */
const dateGofoRows = (result: CarrierResult): CarrierResult => {
  const zone = result.destination_country ? countryTimeZone(result.destination_country) : null;
  return !zone ? result
    : dateWallClocks(result, (event) => (isHuayaGofoRow(event.description ?? '', event.location ?? '') ? { zone, basis: 'place' } : null));
};

/** The result with a US partner's rows under a state alone dated on that state's clock, which the place's own reading takes for the country's. */
const dateUsStateRows = (result: CarrierResult): CarrierResult => dateWallClocks(result, (event) => {
  const zone = huayaUsStateZone(event.location ?? '');
  return zone ? { zone, basis: 'place' } : null;
});

// The delivering carrier's pickup and delivery keep that carrier's clock, the destination's, though they name no place.
const datePlacelessRows = (result: CarrierResult): CarrierResult => {
  const zone = result.destination_country ? countryTimeZone(result.destination_country) : null;
  return !zone ? result : dateWallClocks(result, ({ description = '', location = '' }) => (
    isHuayaLastMileEnd(description ?? '', location ?? '') ? { zone, basis: 'carrier' } : null));
};

/**
 * The result with the rows the tracker copies from DHL dated, each keeping its wall clock, J&T Express Mexico's on
 * J&T's clock in Mexico, the Italian last mile's on Italy's, the British last mile's on the UK's, and GOFO's and the
 * delivering carrier's pickup and delivery without a place on the destination's.
 */
const dateHuayaPartnerRows = (result: CarrierResult): CarrierResult =>
  datePlacelessRows(dateUsStateRows(dateGofoRows(dateUkRows(dateItalianRows(dateJtMexicoRows(dateDhlRows(result, { isRow: isHuayaDhlRow,
    isGermanRow: isHuayaDhlGermanRow })))))));

// The platform can add its own copy of a DHL row that names a country: without a place, on its Beijing clock to the minute.
/** The result without such a copy, told by a DHL row of the same words at the same minute of Beijing's clock. */
function withoutDhlCopies(result: CarrierResult): CarrierResult {
  const minute = (clock: string | undefined) => Math.floor(Date.parse(clock ?? '') / 60_000);
  const copied = (event: CarrierEvent, all: readonly CarrierEvent[]) => !event.location && !!event.local_time && isHuayaDhlRow(event.description ?? '')
    && all.some((other) => other.location && other.description === event.description && minute(other.time) === minute(`${event.local_time!.slice(0, 19)}+08:00`));
  const events = result.events?.filter((event, _index, all) => !copied(event, all));
  return events && events.length < result.events!.length ? { ...result, events } : result;
}

/** The result with its partners' rows on their clocks, each once. */
export const readHuayaRows = (result: CarrierResult): CarrierResult => withoutDhlCopies(dateHuayaPartnerRows(result));

/** The track interface's reply, or null when it holds no row for the number. */
export function parseHuayaTrack(payload: unknown, number: string, readAt?: number): CarrierResult | null {
  const result = parseHualeiTrack(payload, number, HUAYA, readAt);
  return result && readHuayaRows(result);
}
export const parseHuayaPage = (html: string, number: string, readAt?: number): CarrierResult =>
  readHuayaRows(parseHualeiPage(html, number, HUAYA, readAt));

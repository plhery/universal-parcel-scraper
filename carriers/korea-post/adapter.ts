
import { load, type Cheerio, type CheerioAPI } from '../../core/transport/html.js';
import type { Element } from 'domhandler';
import { DateTime } from 'luxon';
import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError, TransportError, UpstreamHttpError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { announcedReturn, returnLegStage } from '../../core/status/returnLeg.js';
import { paddedDate } from '../../core/time/fields.js';
import { countryCode, firstOccurrence } from '../../core/time/index.js';
import { clean, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { DEPARTURES, KOREA_ZONE, koreanLeg, koreanOffice, officeCountry, RETURN } from './clock.js';
import { isKoreaPostNotice, koreaPostStatus } from './status.js';

const ENDPOINT = 'https://trace.epost.go.kr/xtts/servlet/kpl.tts.common.svl.SttSVL';

const DOMESTIC_ENDPOINT = 'https://service.epost.go.kr/trace.RetrieveDomRigiTraceList.comm';
const DOMESTIC = /^\d{13}$/;
const DOMESTIC_BASIC = '등기번호|보내는 분/접수일자|받는 분|수령인/배달일자|취급구분|배달결과';
const DOMESTIC_HISTORY = '날짜|시간|발생국|처리현황';
const DOMESTIC_MISSING = '현재 고객님이 신청하신 접수번호에 대하여 배달정보를 찾지 못했습니다.';
// Who took an international parcel, as its delivery's details name them.
const RECIPIENT = /^Recipient\s*:\s*(.*)$/i;
// Where an international item goes, as the details of its posting name it.
const DESTINATION = /^Transit or Destination country\s*:\s*(.+)$/i;
// The names Korea Post writes its own way.
const COUNTRY_NAMES: Readonly<Record<string, string>> = { 'U.S.A': 'US', 'CHINA(PEOPLES REP)': 'CN' };
// The courier a domestic round names after its label, with a phone; "(집배원정보 보기)" is only the link to that name.
const COURIER = /\(집배원\s*:?\s*(\p{L}[\p{L}*]{1,20})[\s/]+(\d[\d-]{7,14}\d)\)/u;
// The result a delivery's details repeat beside its status.
const RESULT = /^Result\s*:/i;

export function normalizeKoreaPostNumber(raw: string): string {
  const number = raw.toUpperCase().replace(/[\s.-]/g, '');
  if (!/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(number) && !DOMESTIC.test(number)) {
    throw new InvalidInputError('Korea Post', 'Korea Post direct tracking supports international postal identifiers and 13-digit domestic numbers');
  }
  return number;
}

function eventTime(raw: string): string {
  const parsed = DateTime.fromFormat(paddedDate(raw), 'HH:mm dd-LLL-yyyy', { zone: 'UTC', locale: 'en-US' });
  if (!parsed.isValid) throw new SchemaError('Korea Post', 'Korea Post returned an invalid scan time');
  // The portal explicitly uses destination-local time after handover. Preserve
  // its sequence and wall clocks; a Korea-wide timezone would corrupt these.
  return parsed.toISO({ suppressMilliseconds: true, includeOffset: false });
}

// The inward office of exchange is the destination post's, named by its UPU code ("USJECS"), whose first two letters
// are its country.
const INWARD = new Set(['Arrival at inward office of exchange', 'Departure from inward office of exchange']);

// Since October 2026 Canada Post gives other posts its scans on Eastern time wherever it made them: its own tracker has
// the arrival at CAYVRA, the failed round in Alberta and the delivery at Korea Post's digits on Toronto's clock. Until
// then each came on its own town's clock, as the facade dates it.
const CANADA_POST_ZONE = 'America/Toronto';
const CANADA_POST_EASTERN_SINCE = '2026-10-01';
// The airline's scans on arrival abroad are on the airport's own clock.
const AIRLINE_ABROAD = new Set(['Arrival at Destination Airport', 'Delivered to Destination Post']);

/**
 * Dates an item's scans in Korea, given newest first, on Korea's one clock: those of an item posted
 * in Korea until it leaves, before any scan of the post that delivers it, and again once it is sent back
 * there, and those of an item posted abroad from its arrival in Korea on (clock.ts). Korean offices'
 * names can be a namesake's abroad, such as a township's that a district of Dhaka shares, so the place
 * does not date them. Canada Post's scans, from the arrival at its office of exchange on, are on Eastern time. An office in
 * Korea gets its place (`koreanOffice`).
 */
function dateKoreanLeg(events: CarrierEvent[], number: string): void {
  const korean = koreanLeg(events.map((event) => event.description!), number, events.map((event) => event.location ?? ''));
  const inCanada = events.map((event) => INWARD.has(event.description!) && officeCountry(event.location ?? '') === 'CA').lastIndexOf(true);
  events.forEach((event, index) => {
    const canadian = index <= inCanada && event.local_time! >= CANADA_POST_EASTERN_SINCE && !AIRLINE_ABROAD.has(event.description!);
    if (!korean[index] && !canadian) return;
    const zone = korean[index] ? KOREA_ZONE : CANADA_POST_ZONE;
    const clock = firstOccurrence(DateTime.fromISO(event.local_time!, { zone }));
    // The zone's own offset, as the facade would date the wall clock, so a scan it dated before keeps its time as written.
    Object.assign(event, { time: clock.toISO({ suppressMilliseconds: true })!, time_zone: zone, time_zone_basis: 'carrier' });
    if (korean[index] && event.location) event.location = koreanOffice(event.location);
  });
}

/**
 * Reads an item's scans, given newest first, from its return to the sender on as the way back. A delivery where the
 * return was announced is still the recipient's, and an item posted in Korea that leaves it again is sent out again.
 */
function readReturn(events: CarrierEvent[], number: string): void {
  const leg = announcedReturn(events, { starts: (event) => event.description === RETURN,
    toRecipient: (event) => number.endsWith('KR') && event.time_zone === KOREA_ZONE && DEPARTURES.has(event.description!) });
  for (const event of leg ? events.slice(0, leg.start + 1) : []) {
    Object.assign(event, { provider_leg: 'return', ...(event.stage ? { stage: returnLegStage(event.stage as Stage) } : {}) });
  }
}

/**
 * The destination country an inward office of exchange names, for the clock of the scans there: its scans abroad carry
 * the office's wall clock (USJECS keeps New York's, not Seoul's).
 */
function inwardCountry(events: readonly CarrierEvent[]): string | undefined {
  return events.map((event) => (INWARD.has(event.description!) ? officeCountry(event.location ?? '') : null))
    .find((code): code is string => Boolean(code));
}

/**
 * The destination: the country of the inward office of exchange the item reached, else the one its posting names. Korea
 * there settles nothing: it stands on items that left Korea too.
 */
function destinationOf(events: readonly CarrierEvent[], stated: string): Pick<CarrierResult, 'destination_country' | 'destination_country_name'> {
  const reached = inwardCountry(events);
  if (reached) return { destination_country: reached };
  if (!stated || /^(?:republic of )?korea\b/i.test(stated)) return {};
  const code = COUNTRY_NAMES[stated.toUpperCase()] ?? countryCode(stated);
  return code ? { destination_country: code } : { destination_country_name: stated };
}

/** A basic-information cell's first line: the name, above the date the page puts under it. */
function firstLine($: CheerioAPI, cell: Cheerio<Element>): string {
  const parts: string[] = [];
  for (const node of cell.contents().toArray()) {
    if ($(node).is('br')) break;
    parts.push($(node).text());
  }
  return clean(parts.join(' '), 120);
}

export function parse(html: string, trackingNumber: string): CarrierResult {
  const number = normalizeKoreaPostNumber(trackingNumber);
  if (DOMESTIC.test(number)) return parseDomestic(html, number);
  const $ = load(html);
  $('script, style, noscript').remove();
  const basic = $('table').filter((_, element) => $(element).attr('summary') === 'Basic Information');
  const basicRows = basic.find('tbody > tr');
  if (basic.length !== 1 || basicRows.length !== 1 || clean(basicRows.children('td').first().text()) !== number) throw new SchemaError('Korea Post', 'Korea Post returned a different or ambiguous shipment');
  const addressee = firstLine($, basicRows.children('td').eq(2));
  const service = clean(basicRows.children('td').eq(4).text(), 80);
  $('br').replaceWith(' ');
  const history = $('table').filter((_, element) => clean($(element).find('thead th').map((__, cell) => clean($(cell).text())).get().join('|')) === 'Date|Status|Post office/Airport|Details');
  if (history.length !== 1) throw new SchemaError('Korea Post', 'Korea Post returned an invalid tracking table');
  const rows = history.find('tbody > tr');
  if (rows.length === 1 && rows.children('td').length === 1 && rows.children('td').attr('colspan') === '4'
    && clean(rows.text()) === `Your item number ${number} is not found. Confirm your item number.`) throw new NotFoundError('Korea Post');
  if (!rows.length) throw new IndeterminateError('Korea Post', 'Korea Post returned no parcel scans');
  if (rows.length > 500) throw new SchemaError('Korea Post');
  const events: CarrierEvent[] = [];
  const recipients = new Map<CarrierEvent, string>();
  const classes = new Map<CarrierEvent, ReturnType<typeof koreaPostStatus>>();
  const seen = new Set<string>();
  let stated = '';
  for (const row of rows.toArray().reverse()) {
    const cells = $(row).children('td');
    if (cells.length !== 4 || cells.filter('[colspan]').length) throw new SchemaError('Korea Post');
    const time = eventTime(clean(cells.eq(0).text(), 64));
    const status = clean(cells.eq(1).text(), 500);
    if (!status) throw new SchemaError('Korea Post', 'Korea Post returned an empty scan');
    const location = clean(cells.eq(2).text(), 200);
    const classified = koreaPostStatus(status);
    // The details cell mixes routing notes with a delivery's result. Who took
    // the parcel is read from a delivery's, and a failed delivery keeps what
    // its details say after its words.
    const lines = cells.eq(3).children('p').toArray().map((line) => clean($(line).text(), 200));
    stated ||= clean(lines.map((line) => DESTINATION.exec(line)?.[1]).find(Boolean) ?? '', 80);
    const failure = classified?.stage !== 'failed_attempt' ? ''
      : (lines.length ? lines : [clean(cells.eq(3).text(), 300)]).filter((line) => line && !RESULT.test(line)).join('; ');
    const description = failure ? `${status} (${failure})` : status;
    const key = JSON.stringify([time, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const event: CarrierEvent = { local_time: time, description, location, ...(classified ? { stage: classified.stage } : {}) };
    const recipient = classified?.stage === 'delivered' ? lines.map((line) => RECIPIENT.exec(line)?.[1]).find((name) => name !== undefined) : undefined;
    const name = clean(recipient?.replace(/\(\s*\)/g, '') ?? '', 120);
    if (name) recipients.set(event, name);
    classes.set(event, classified);
    events.push(event);
  }
  dateKoreanLeg(events, number);
  readReturn(events, number);
  // A notice, newest first, takes the stage of the scan before it with no source of its own.
  events.forEach((event, index) => {
    if (!isKoreaPostNotice(event.description!)) return;
    const before = events.slice(index + 1).find((other) => other.stage && !isKoreaPostNotice(other.description!))?.stage;
    if (before) Object.assign(event, { stage: before, stage_source: 'none' });
  });
  const latest = events[0]!;
  const current = events.find((event) => !isKoreaPostNotice(event.description!)) ?? latest;
  const classified = classes.get(current);
  // On the way back the scan's own stage counts, not its label's.
  const stage = current.stage as Stage | undefined;
  const signedBy = stage === 'delivered' ? recipients.get(current) : undefined;
  return { status: stage && stage !== classified?.stage ? languageStageStatus(stage) : classified?.status ?? 'unknown', ...(stage ? { current_stage: stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null, ...destinationOf(events, stated),
    ...(addressee ? { receiver_name: addressee } : {}), ...(signedBy ? { signed_by: signedBy } : {}), ...(service ? { service_name: service } : {}),
    events: events.slice(0, 100) };
}

function domesticTable($: CheerioAPI, header: string) {
  return $('table').filter((_, element) => $(element).children('thead').find('th').map((__, cell) => clean($(cell).text())).get().join('|') === header);
}

function parseDomestic(html: string, number: string): CarrierResult {
  const $ = load(html);
  $('script, style, noscript').remove();
  const basic = domesticTable($, DOMESTIC_BASIC);
  const basicRows = basic.children('tbody').children('tr');
  const identity = basicRows.first().children('th[scope="row"]');
  if (basic.length !== 1 || identity.length !== 1 || clean(identity.text()) !== number) throw new SchemaError('Korea Post', 'Korea Post returned a different or ambiguous shipment');
  const history = domesticTable($, DOMESTIC_HISTORY);
  if (history.length !== 1) throw new SchemaError('Korea Post', 'Korea Post returned an invalid tracking table');
  const rows = history.children('tbody').children('tr');
  const notice = basicRows.slice(1);
  if (!rows.length && notice.length === 1 && notice.children('td').length === 1
    && clean(notice.text()).startsWith(DOMESTIC_MISSING)) throw new NotFoundError('Korea Post');
  if (basicRows.length !== 1) throw new SchemaError('Korea Post', 'Korea Post returned an invalid basic-information table');
  if (!rows.length) throw new IndeterminateError('Korea Post', 'Korea Post returned no parcel scans');
  if (rows.length > 500) throw new SchemaError('Korea Post');
  // The basic table names the addressee and who took the parcel, each above a date.
  const parties = basicRows.children('td');
  const addressee = firstLine($, parties.eq(1));
  const receiver = firstLine($, parties.eq(2));
  const service = clean(parties.eq(3).text(), 80);
  const events: CarrierEvent[] = [];
  const labels = new Map<CarrierEvent, string>();
  const seen = new Set<string>();
  for (const row of rows.toArray().reverse()) {
    const cells = $(row).children('td');
    if (cells.length !== 4 || cells.filter('[colspan], [rowspan]').length) throw new SchemaError('Korea Post');
    const clock = paddedDate(`${clean(cells.eq(0).text(), 32)} ${clean(cells.eq(1).text(), 32)}`);
    // Every domestic scan happens at a Korean office, and Korea keeps one
    // offset all year.
    const local = firstOccurrence(DateTime.fromFormat(clock, 'yyyy.MM.dd HH:mm', { zone: 'Asia/Seoul' }));
    if (!local.isValid || local.toFormat('yyyy.MM.dd HH:mm') !== clock) throw new SchemaError('Korea Post', 'Korea Post returned an invalid scan time');
    // The office cell goes on with its phone, which stays out. The status cell
    // goes on with the courier's name and phone before a delivery, and with who
    // took the parcel on it: its wording is kept whole.
    const status = cells.eq(3).children('span.evtnm');
    const label = status.length === 1 ? clean(status.text(), 100) : '';
    if (!label) throw new SchemaError('Korea Post', 'Korea Post returned an empty scan');
    const classified = koreaPostStatus(label);
    const cell = cells.eq(3).clone();
    cell.find('div, button').remove();
    cell.find('br').replaceWith(' ');
    const description = clean(cell.text(), 300);
    const office = cells.eq(2).children('a');
    const location = office.length === 1 ? clean(office.text(), 200) : '';
    const time = local.toUTC().toISO({ suppressMilliseconds: true });
    const key = JSON.stringify([time, description, location]);
    if (seen.has(key)) continue;
    seen.add(key);
    const event: CarrierEvent = { time, local_time: local.toFormat("yyyy-MM-dd'T'HH:mm:ss"), description,
      ...(location ? { location } : {}), ...(classified ? { stage: classified.stage } : {}) };
    labels.set(event, label);
    events.push(event);
  }
  const latest = events[0]!;
  const classified = koreaPostStatus(labels.get(latest)!);
  const delivered = classified?.stage === 'delivered';
  const courier = events.map((event) => COURIER.exec(event.description!)).find(Boolean);
  return { status: classified?.status ?? 'unknown', ...(classified ? { current_stage: classified.stage } : {}),
    last_status_text: latest.description, last_update: latest.time ?? null, last_update_local: latest.local_time,
    ...(delivered ? { delivered_at: latest.time } : {}), ...(addressee ? { receiver_name: addressee } : {}),
    ...(delivered && receiver ? { signed_by: receiver } : {}), ...(courier ? { courier_name: courier[1]!, courier_phone: courier[2]! } : {}),
    ...(service ? { service_name: service } : {}), events: events.slice(0, 100) };
}

export class KoreaPostTracker {
  constructor(private readonly options: { fetcher?: typeof fetch; userAgent?: string } = {}) {}

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const number = normalizeKoreaPostNumber(raw);
    const budgetMs = context.budgetMs ?? 15_000;
    if (!Number.isFinite(budgetMs) || budgetMs <= 0) throw new TypeError('Korea Post timeout must be positive');
    context.signal?.throwIfAborted();
    try {
      const accept = { Accept: 'text/html,*/*;q=0.8', 'User-Agent': userAgentOf(this.options.userAgent) };
      const domestic = DOMESTIC.test(number);
      const { bytes } = await fetchBounded(domestic ? `${DOMESTIC_ENDPOINT}?${new URLSearchParams({ sid1: number, displayHeader: 'N' })}` : ENDPOINT, domestic
        ? { method: 'GET', headers: accept }
        : { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...accept },
          body: new URLSearchParams({ target_command: 'kpl.tts.tt.epost.cmd.RetrieveEmsTraceEngCmd',
            JspURI: '/xtts/tt/epost/ems/EmsSearchResultEng.jsp', POST_CODE: number }).toString() },
      { provider: 'Korea Post', timeoutMs: Math.max(1, Math.floor(budgetMs)), maxBytes: 1_000_000,
        fetcher: (input, init) => (this.options.fetcher ?? fetch)(input, { ...init,
          signal: AbortSignal.any([...(context.signal ? [context.signal] : []), ...(init?.signal ? [init.signal] : [])]) }),
      });
      context.signal?.throwIfAborted();
      return parse(decodeText(bytes), number);
    } catch (error) {
      if (error instanceof UpstreamHttpError && [404, 410].includes(error.status)) throw new TransportError('Korea Post', 'Korea Post tracking endpoint is unavailable', { cause: error });
      throw error;
    }
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new KoreaPostTracker({ fetcher: environment.fetcher, userAgent: environment.userAgent });
  // Sea mail's schedule lists the ship's arrival at its date, ahead of it.
  return { id: 'korea-post', recordsSteps: true, plannedScans: true, steps: ['direct'], track: async (input, context = {}) => {
    // A number of another shape is refused before the lookup starts.
    normalizeKoreaPostNumber(input.number);
    return runSteps({ carrier: 'korea-post', budgetMs: context.budgetMs ?? 15_000, signal: context.signal, recorder: environment.recorder },
      [{ id: 'direct', run: ({ signal, remainingMs }) => tracker.fetch(input.number, { signal, budgetMs: remainingMs }) }]);
  },
  // The catalog asks only about domestic parcels, thirteen digits from 6, which the domestic route answers.
  recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context), () => accepted(() => normalizeKoreaPostNumber(number))) };
};

import { DateTime, FixedOffsetZone } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { paddedDate } from '../../core/time/fields.js';
import { firstOccurrence, isoTime } from '../../core/time/index.js';
import { clean, cleanScalar, textFromHtml } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { regionZone } from '../../places/zones.js';
import { anjunCodeKey, anjunStage } from './status.js';

export const PROVIDER = 'Anjun';
// A long history is under thirty kilobytes.
export const ANJUN_MAX_BYTES = 512 * 1024;
// Anjun's own numbers: AJ and fifteen digits.
const NUMBER = /^(?:AJ\d{15}|KW\d{13}BR)$/;
const WALL_CLOCK = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
// Anjun Express's lookup in Brazil writes the day first: `dd-MM-yyyy HH:mm:ss`.
const DAY_FIRST = /^(\d{2})-(\d{2})-(\d{4}) (\d{2}:\d{2}:\d{2})$/;
// A scan's place in Anjun Express's replies: the town and the state's two letters.
const TOWN_STATE = /^[^\d,;]{1,80} \/ [A-Z]{2}$/;
// Brazil's states by name, as some places spell them: "Town / Distrito Federal".
const STATES: ReadonlyMap<string, string> = new Map(Object.entries({
  Acre: 'AC', Alagoas: 'AL', Amapá: 'AP', Amazonas: 'AM', Bahia: 'BA', Ceará: 'CE', 'Distrito Federal': 'DF', 'Espírito Santo': 'ES',
  Goiás: 'GO', Maranhão: 'MA', 'Mato Grosso': 'MT', 'Mato Grosso do Sul': 'MS', 'Minas Gerais': 'MG', Pará: 'PA', Paraíba: 'PB',
  Paraná: 'PR', Pernambuco: 'PE', Piauí: 'PI', 'Rio de Janeiro': 'RJ', 'Rio Grande do Norte': 'RN', 'Rio Grande do Sul': 'RS',
  Rondônia: 'RO', Roraima: 'RR', 'Santa Catarina': 'SC', 'São Paulo': 'SP', Sergipe: 'SE', Tocantins: 'TO',
}).map(([name, code]) => [plainLetters(name), code]));
// The same after a street, as a collection names the sender's place: "Street 100, Town / UF".
const STREET_TOWN_STATE = /,\s*([^\d,;]{1,80} \/ ([A-Z]{2}))$/;
// A service's tag in upper case joined by underscores, as Anjun Express's `CROSS_BORDER`.
const LINE_TAG = /^[A-Z]+(?:_[A-Z]+)+$/;
// The tracker's message for a number it does not know: "tracking number not found".
const NOT_FOUND = '未找到单号';
// Its message for a number it knows with no scans yet: "no tracking information for this number".
const NO_SCANS = /^无此单号轨迹信息[!！]?$/;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
// A sentence for the company's customer service, not about the parcel: "Dúvidas: 0800 000 0000".
const CUSTOMER_SERVICE = /^d[úu]vidas\b|\bSAC\b|central de atendimento/iu;
// Who took the parcel, as a delivery's note names them: "Recebido por Name".
const TAKEN_BY = /(?:^|[.;,]\s*)recebid[oa] por:?\s+([^.;,]{2,120})/iu;
const MAX_ROWS = 500;
const MAX_EVENTS = 100;

/** An Anjun number, in capitals as the tracker echoes it; anything else is not one Anjun issues. */
export function normalizeAnjunNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'Anjun numbers are AJ and fifteen digits, or KW, thirteen digits and BR');
  return number;
}

function plainLetters(value: string): string {
  return value.normalize('NFD').replace(/\p{Mn}/gu, '').trim().toLowerCase();
}

/** A scan's place, with a state spelled out as its two letters. */
function placeOf(row: Record<string, unknown>): string {
  const place = text(row, 'address', 120);
  const [, town, state = ''] = /^(.+) \/ ([^/]+)$/.exec(place) ?? [];
  const code = STATES.get(plainLetters(state));
  return code ? `${town} / ${code}` : place;
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string, maxLength = 300): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `Anjun returned an invalid ${key}`);
  return clean(value, maxLength);
}

/** Free text without e-mail addresses. */
function scrubbed(value: string): string {
  return clean(value.replace(EMAIL, '').replace(/\s+([,;:.])/g, '$1')).replace(/^[\s,;:.\-–]+|[\s,;:\-–]+$/g, '');
}

/** A note without the sentences that give customer service's phone number or e-mail address, which are not news of the parcel. */
function withoutCustomerService(value: string): string {
  return scrubbed(value.split(/(?<=[.!?。])\s+/).filter((sentence) => sentence.search(EMAIL) < 0 && !CUSTOMER_SERVICE.test(sentence)).join(' '));
}

/**
 * A scan's wording: its line, the reason a delivery failed and the detail the
 * page shows beside the line when the reply gives them, then the note the page
 * shows under it, without its customer-service sentences.
 */
export function anjunWording(status: string, details: readonly string[], remark: string): string {
  const line = scrubbed(status);
  const why = [...new Set(details.map(scrubbed).filter(Boolean))].join(', ');
  const note = withoutCustomerService(textFromHtml(remark, 1000));
  const head = line && why ? `${line}: ${why}` : line || why;
  if (!note) return head;
  if (!head) return note;
  return /[.!?。]$/.test(head) ? `${head} ${note}` : `${head}. ${note}`;
}

/**
 * A scan's clock, to the second. One history goes from China's clocks to the
 * destination's, so the clock stays local; the scans in Brazil are dated
 * afterwards.
 */
function scanClock(row: Record<string, unknown>): string {
  return wallClock(text(row, 'date', 32));
}

/**
 * The instant of a scan whose details state the offset of its clock: `srcOffset`, in seconds, for a `date` that
 * `dateInSourceZone` 1 says is on it. Scans without them, or with anything but an offset clocks keep, state none.
 */
function statedTime(extra: Record<string, unknown> | null, local: string): string | undefined {
  const seconds = extra?.srcOffset;
  if (extra?.dateInSourceZone !== 1 || typeof seconds !== 'number' || seconds % 900 !== 0 || Math.abs(seconds) > 14 * 3600) return undefined;
  return firstOccurrence(DateTime.fromISO(local, { zone: FixedOffsetZone.instance(seconds / 60) })).toISO({ suppressMilliseconds: true }) ?? undefined;
}

/** Anjun Express's day-first clock, `dd-MM-yyyy HH:mm:ss`, as the tracker's `yyyy-MM-dd HH:mm:ss`. */
function nodeClock(row: Record<string, unknown>): string {
  const raw = text(row, 'dateTime', 32);
  const parts = DAY_FIRST.exec(paddedDate(raw));
  if (!parts) throw new SchemaError(PROVIDER, 'Anjun Express returned an invalid scan time');
  return wallClock(`${parts[3]}-${parts[2]}-${parts[1]} ${parts[4]}`);
}

/** A `yyyy-MM-dd HH:mm:ss` wall clock as an ISO local time. */
function wallClock(wall: string): string {
  const local = wall.replace(' ', 'T');
  // Parsing in UTC checks the calendar digits only; the wall clock keeps no offset.
  const parsed = DateTime.fromISO(local, { zone: 'UTC' });
  // Luxon rolls 24:00:00 over to the next day; only a clock that reads back unchanged is kept.
  if (!WALL_CLOCK.test(wall) || !parsed.isValid || parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss") !== local) {
    throw new SchemaError(PROVIDER, 'Anjun returned an invalid scan time');
  }
  return local;
}

/** What a reply tells of the recipient and of the courier on the round to them. */
type Details = Pick<CarrierResult, 'signed_by' | 'receiver_address' | 'courier_name'>;

/** A scan as either lookup gives it, before it is worded and staged. */
interface Scan { code: string; status: string; details: string[]; remark: string; local: string; location: string }

/**
 * The scans in Brazil are on Brasília's clock, São Paulo's, wherever the site is: in a state an hour behind, the tracker
 * states that offset on them, and Anjun Express's reply gives the same digits. They are the scans placed in a town and a
 * Brazilian state (`Town / UF`), and the Brazilian line's, from the flight's arrival and the courier terminal's receipt to
 * the release to the last mile, which are worded in Portuguese and placed nowhere: dated on Anjun's clock in China, the
 * terminal's receipt fell hours before the flight's arrival in Brazil.
 */
const BRAZIL_CLEARANCE: ReadonlySet<string> = new Set(['arrival_at_destination_airport', 'security_anomaly', 'custody_receipt',
  'tfk_has_been_scanned', 'customs_detention', 'in_customs_clearance', 'customs_clearance_completed_and_released',
  'clearance_successful', 'released_for_collection']);
const PORTUGUESE = /\b(?:recebimento|armaz[ée]m|alf[âa]ndeg|pacote|liberad|coleta|entrada|desembara[çc]|despacho|chegada|aeroporto|inspe[çc]|verifica[çc]|fiscaliza[çc])/i;
const STATE = / \/ ([A-Z]{2})$/;
const BRAZIL_CLOCK = 'America/Sao_Paulo';

function inBrazil({ event }: { event: CarrierEvent }): boolean {
  if (event.location) return TOWN_STATE.test(event.location) && regionZone('BR', STATE.exec(event.location)?.[1] ?? '') !== null;
  return BRAZIL_CLEARANCE.has(anjunCodeKey(event.provider_code ?? '')) && PORTUGUESE.test(event.description ?? '');
}

/** The scans in Brazil, dated on Brasília's clock. */
function brazilOnBrasiliaClock(scans: { key: string; event: CarrierEvent }[]): { key: string; event: CarrierEvent }[] {
  return scans.map((scan) => {
    const time = !scan.event.time && inBrazil(scan) ? isoTime(scan.event.local_time, BRAZIL_CLOCK)?.iso : undefined;
    return time ? { ...scan, event: { ...scan.event, time, time_zone: BRAZIL_CLOCK, time_zone_basis: 'carrier' } } : scan;
  });
}

/** The recipient's street, number and district, which the page shows beside some lines. */
function recipientAddress(row: Record<string, unknown>): string {
  const extra = row.extraData;
  if (!isRecord(extra)) return '';
  return ['logradouro', 'numero', 'bairro'].map((key) => cleanScalar(extra[key], 120)).filter(Boolean).join(', ');
}

/** What the tracker's rows tell of the recipient: who took the parcel, from the delivery's note, and their address. */
function recipient(rows: readonly Record<string, unknown>[]): Details {
  const delivery = rows.find((row) => anjunStage(cleanScalar(row.stateCode, 80), text(row, 'status', 500))?.stage === 'delivered');
  const signer = delivery ? clean(TAKEN_BY.exec(textFromHtml(text(delivery, 'remark', 1000), 1000))?.[1], 120) : '';
  const address = rows.map(recipientAddress).find(Boolean);
  return { ...(signer ? { signed_by: signer } : {}), ...(address ? { receiver_address: address } : {}) };
}

// The scans whose courier (`operateUserName`) is on the round to the recipient; a collection's is the one sent to the sender.
const ON_ROUND: ReadonlySet<string> = new Set<Stage>(['out_for_delivery', 'failed_attempt', 'delivered']);
const PERSON = /^\p{L}[\p{L}\p{M}'’. -]{1,79}$/u;

/** The courier of the newest round, which either lookup names on a scan's row. */
function roundCourier(rows: readonly Record<string, unknown>[], scans: readonly { event: CarrierEvent }[]): Details {
  const named = scans.flatMap(({ event }, index) => {
    const name = clean(rows[index]!.operateUserName, 120);
    return event.stage && ON_ROUND.has(event.stage) && PERSON.test(name) ? [{ at: event.local_time as string, name }] : [];
  });
  const newest = named.sort((left, right) => right.at.localeCompare(left.at))[0];
  return newest ? { courier_name: newest.name } : {};
}

function projectRow(row: Record<string, unknown>): { key: string; event: CarrierEvent } {
  const extra = row.extraData;
  if (extra !== null && extra !== undefined && !isRecord(extra)) throw new SchemaError(PROVIDER, 'Anjun returned invalid scan details');
  // The reason a delivery failed, and a detail the page shows beside the line.
  const details = extra ? [text(extra, 'problemType', 120), text(extra, 'statusDetail', 200)] : [];
  const local = scanClock(row);
  const scan = projectScan({ code: cleanScalar(row.stateCode, 80), status: text(row, 'status', 500), details,
    remark: text(row, 'remark', 1000), local, location: placeOf(row) });
  const time = statedTime(extra ?? null, local);
  if (!time) return scan;
  // The offset Brasília keeps then names its zone, as on the scans whose offset the tracker leaves out.
  const brasilia = isoTime(local, BRAZIL_CLOCK)?.iso === time;
  return { ...scan, event: { ...scan.event, time, ...(brasilia ? { time_zone: BRAZIL_CLOCK, time_zone_basis: 'carrier' } : {}) } };
}

/**
 * A scan of Anjun Express's lookup in Brazil. Its place is kept only as a town and a state; the
 * scan's text again (`content`), coordinates, the site, signatures and photos are never read.
 * Of a place after a street, the sender's at a collection, the town and state are kept, and it dates the scan as
 * another place in Brazil does.
 */
function projectNode(row: Record<string, unknown>): { key: string; event: CarrierEvent } {
  const place = placeOf(row);
  const local = nodeClock(row);
  // A parcel from abroad has every row tagged with its line, `CROSS_BORDER`, which the page does not show.
  const details = [text(row, 'problemType', 120), text(row, 'statusDetail', 200)].filter((detail) => !LINE_TAG.test(detail));
  const afterStreet = TOWN_STATE.test(place) ? null : STREET_TOWN_STATE.exec(place);
  const inBrazilTown = afterStreet !== null && regionZone('BR', afterStreet[2]!) !== null;
  const scan = projectScan({ code: cleanScalar(row.statusCode, 80), status: text(row, 'status', 500), details,
    remark: '', local, location: TOWN_STATE.test(place) ? place : inBrazilTown ? afterStreet[1]! : '' });
  const time = inBrazilTown ? isoTime(local, BRAZIL_CLOCK)?.iso : undefined;
  return time ? { ...scan, event: { ...scan.event, time, time_zone: BRAZIL_CLOCK, time_zone_basis: 'carrier' } } : scan;
}

function projectScan({ code, status, details, remark, local, location }: Scan): { key: string; event: CarrierEvent } {
  const description = anjunWording(status, details, remark);
  if (!description) throw new SchemaError(PROVIDER, 'Anjun returned a scan without wording');
  // A delivery is staged without its note, which can name who took the parcel.
  const delivered = anjunStage(code, status)?.stage === 'delivered';
  const staged = anjunStage(code, delivered ? anjunWording(status, details, '') : description);
  const event: CarrierEvent = {
    local_time: local,
    ...(location ? { location } : {}),
    description,
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  };
  return { key: JSON.stringify([local, code, description, location]), event };
}

/**
 * The reply of `GET /open/website/track` for one number. A number the tracker
 * does not know is `code` 500 with its not-found message; another failure
 * says nothing about the parcel. A history must echo the number asked in
 * `extra.trackNo`. Coordinates, facilities' addresses and delivery files in the
 * rows are never read.
 */
export function parseAnjun(payload: unknown, raw: string): CarrierResult {
  const number = normalizeAnjunNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(PROVIDER, 'Anjun returned an invalid envelope');
  if (payload.code !== 200) {
    if (payload.code === 500 && clean(payload.msg, 80) === NOT_FOUND) throw new NotFoundError(PROVIDER);
    if (payload.code === 500 && NO_SCANS.test(clean(payload.msg, 80))) {
      throw new NoHistoryError(PROVIDER, `${PROVIDER} knows the number without a scan yet`, { reason: 'listed' });
    }
    throw new IndeterminateError(PROVIDER, 'Anjun did not complete the lookup');
  }
  const extra = payload.extra;
  if (!isRecord(extra) || typeof extra.trackNo !== 'string') throw new SchemaError(PROVIDER, 'Anjun returned a history without its number');
  if (normalizeTrackingNumber(clean(extra.trackNo, 64)).toUpperCase() !== number) {
    throw new IndeterminateError(PROVIDER, 'Anjun answered for another shipment');
  }
  // The page shows the destination's country code beside the number when the reply has one.
  const country = typeof extra.countryCode === 'string' ? clean(extra.countryCode, 8).toUpperCase() : '';
  const rows = payload.data;
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'Anjun returned a history with invalid scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Anjun returned an oversized history');

  const records = rows.map((row) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Anjun returned an invalid scan');
    return row;
  });
  const scans = records.map(projectRow);
  return history(!country || country === 'BR' ? brazilOnBrasiliaClock(scans) : scans, country, { ...recipient(records), ...roundCourier(records, scans) });
}

/**
 * The reply of Anjun Express's `POST /track/open/website/query` for one number, which the
 * tracking page on anjunexpress.com makes. It knows parcels Anjun Express carries within Brazil
 * that the tracker on anjuntrack.com does not. A number it does not know comes back with no
 * scans, as one it knows before its first scan does, so either is no history. The record must
 * echo the number asked.
 */
export function parseAnjunExpress(payload: unknown, raw: string): CarrierResult {
  const number = normalizeAnjunNumber(raw);
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(PROVIDER, 'Anjun Express returned an invalid envelope');
  if (payload.code !== 200) throw new IndeterminateError(PROVIDER, 'Anjun Express did not complete the lookup');
  if (!Array.isArray(payload.data)) throw new SchemaError(PROVIDER, 'Anjun Express returned an invalid list');
  const record = payload.data.find((item): item is Record<string, unknown> => isRecord(item)
    && typeof item.trackNo === 'string' && normalizeTrackingNumber(clean(item.trackNo, 64)).toUpperCase() === number);
  if (!record) throw new IndeterminateError(PROVIDER, 'Anjun Express answered for another shipment');
  const rows = record.nodeDataList ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'Anjun Express returned a history with invalid scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Anjun Express returned an oversized history');
  // Anjun Express carries parcels within Brazil: a scan without a place is on one of Brazil's clocks, not Anjun's in China.
  const records = rows.map((row) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'Anjun Express returned an invalid scan');
    return row;
  });
  const scans = records.map(projectNode);
  // The town the parcel goes to, as the page shows it beside its origin.
  const town = cleanScalar(record.destination, 120);
  return history(brazilOnBrasiliaClock(scans), 'BR', { ...(TOWN_STATE.test(town) ? { receiver_address: town } : {}), ...roundCourier(records, scans) });
}

/** Whether the tracker's history has reached Brazil: a scan it places in a Brazilian town and state, or the Brazilian line's clearance. */
export function anjunReachedBrazil(result: CarrierResult): boolean {
  return (!result.destination_country || result.destination_country === 'BR') && (result.events ?? []).some((event) => inBrazil({ event }));
}

/**
 * The tracker's history with the scans Anjun Express's lists and the tracker leaves out, for a parcel from
 * abroad: the flight's arrival in Brazil and the customs clearance. A scan whose code the tracker has stays the
 * tracker's. An added scan is dated on Brasília's clock, as the tracker's are in Brazil. Each goes after the
 * tracker's scans at or after its clock; a clearance follows the entry in the customs warehouse, which often
 * has its very second.
 */
export function withAnjunExpressScans(tracker: CarrierResult, express: CarrierResult): CarrierResult {
  const events = tracker.events ?? [];
  const codes = new Set(events.map((event) => anjunCodeKey(event.provider_code ?? '')));
  const added = (express.events ?? []).filter((event) => event.provider_code && !codes.has(anjunCodeKey(event.provider_code)));
  const courier = tracker.courier_name ?? express.courier_name;
  const address = tracker.receiver_address ?? express.receiver_address;
  const named = { ...(courier ? { courier_name: courier } : {}), ...(address ? { receiver_address: address } : {}) };
  if (!added.length) return { ...tracker, ...named };
  const merged = [...events];
  for (const event of added) {
    const cleared = anjunCodeKey(event.provider_code!) === 'clearance_successful';
    const older = merged.findIndex((scan) => (scan.local_time as string) < (event.local_time as string)
      || (cleared && scan.local_time === event.local_time && anjunCodeKey(scan.provider_code ?? '') === 'tfk_has_been_scanned'));
    merged.splice(older < 0 ? merged.length : older, 0, event);
  }
  return history(merged.map((event) => ({ key: JSON.stringify([event.local_time, event.provider_code, event.description, event.location]), event })),
    tracker.destination_country ?? '', { ...(tracker.signed_by ? { signed_by: tracker.signed_by } : {}), ...named });
}

/** The result of either lookup's scans, without repeats, newest first. */
function history(scans: readonly { key: string; event: CarrierEvent }[], country: string, { signed_by: signer, ...details }: Details = {}): CarrierResult {
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const scan of scans) {
    if (seen.has(scan.key)) continue;
    seen.add(scan.key);
    events.push(scan.event);
  }
  if (!events.length) throw new NoHistoryError(PROVIDER);
  // Newest first, as the page lists them; an oldest-first reply is turned round.
  const newestFirst = (events[0]!.local_time as string) < (events.at(-1)!.local_time as string) ? events.reverse() : events;

  const newest = newestFirst[0]!;
  const scanned = newestFirst.find((event) => event.stage);
  const stage = scanned?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: scanned?.stage_source ?? 'carrier_map' } : {}),
    last_status_text: newest.description!,
    last_update: newest.time ?? null,
    ...(newest.time ? {} : { last_update_local: newest.local_time }),
    expected_delivery: null,
    ...(/^[A-Z]{2}$/.test(country) ? { destination_country: country } : {}),
    ...details,
    ...(signer && stage === 'delivered' ? { signed_by: signer } : {}),
    events: newestFirst.slice(0, MAX_EVENTS),
    ...(newestFirst.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}

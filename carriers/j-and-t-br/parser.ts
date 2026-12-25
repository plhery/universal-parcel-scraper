import { isJAndTBrReference } from '../../core/detection/jAndTBr.js';
import { ChallengeError, InvalidInputError, NoHistoryError, RateLimitedError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { onReturnLeg } from '../../core/status/returnLeg.js';
import { calendarDay, explicitOffsetTime, isoTime } from '../../core/time/index.js';
import { isRecord } from '../../core/types.js';
import { isJAndTBrFailedCollection, isJAndTBrReturnLeg, jAndTBrLineStage, jAndTBrStage, JT_BR_RETURN_CODE } from './status.js';
export const PROVIDER = 'J&T Express Brazil';
export const JT_BR_PAGE = 'https://www.jtexpress.com.br/trajectoryQuery';
export const JT_BR_API = 'https://official.jtjms-br.com/official/logisticsTracking/queryPodTracking';
export const JT_BR_MAX_BYTES = 1_000_000;
export function normalizeJAndTBrNumber(raw: string): string {
  if (!isJAndTBrReference(raw)) throw new InvalidInputError(PROVIDER, 'J&T Brazil needs its fifteen-digit domestic waybill');
  return raw.trim();
}
/**
 * J&T's scan clocks are Brasília time across Brazil, in its western states too: scans at its Mato Grosso and Rondônia
 * centres reach the tracker before their wall clock comes round on the local one, an hour behind.
 */
const CLOCK_ZONE = 'America/Sao_Paulo';
function clock(raw: unknown): Pick<CarrierEvent, 'time' | 'local_time' | 'time_zone' | 'time_zone_basis'> {
  const m = typeof raw === 'string' && /^(20\d{2})[-/](\d{2})[-/](\d{2})[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(Z|[+-]\d{2}:?\d{2})?$/.exec(raw);
  const day = m && calendarDay(Number(m[1]), Number(m[2]), Number(m[3]));
  if (!m || !day) throw new SchemaError(PROVIDER, 'J&T Brazil returned an invalid scan clock');
  const wall = `${day}T${m[4]}:${m[5]}:${m[6] ?? '00'}`;
  if (!m[7]) {
    const time = isoTime(wall, CLOCK_ZONE)?.iso;
    return time ? { time, local_time: wall, time_zone: CLOCK_ZONE, time_zone_basis: 'carrier' } : { local_time: wall };
  }
  const time = wall + m[7];
  if (!explicitOffsetTime(time)) throw new SchemaError(PROVIDER, 'J&T Brazil returned an invalid stated offset');
  return { time };
}
/** Who a delivery's line says took the parcel, before any contact note: "Pedido entregue para Jane Example". */
const TAKEN_BY = /\bentregue para ([^:]{2,120}?)\s*(?:\.\s+(?:se|em caso)\b.*)?\.?$/iu;
/** Who else a delivery's line says signed, by their part: "O signatário é [porteiro]". The recipient in person and "outros" name nobody. */
const SIGNED_BY = /\bsignatário é \[\s*(?!(?:assinar pelo )?próprio\b|outros?\b)(\p{L}[^\]\d*@<>]{1,60}?)\s*\]/iu;
/**
 * The courier's telephone in the note of a failed visit: "entre em contato com o entregador da J&T: (11) 4000-0000". An 0800
 * line there is J&T's own for everyone.
 */
const COURIER_PHONE = /\bcontato com o entregador(?: da J&T)?:\s*(?!\(?0800)(\+?\(?\d[\d ()-]{6,18}\d)(?!\d)/iu;
/**
 * The line the tracking page shows for a scan (`customerTracking`): the scan's city in brackets, then J&T's words with
 * its centres in brackets ("[City] Saída da encomenda expressa [CD A] enviada para [CD B]"). J&T's own status says
 * "Em transferencia" for every arrival and departure alike. A collection names the courier, masked, then adds a note
 * with the agency's phone number; a problem scan's line puts its city in full-width brackets and ends with the courier's
 * ("【City】Falha na entrega. Em caso de dúvidas, …"), or spells J&T's label with dots for spaces and its Chinese name
 * after ("Pedidos.problemáticos.na.transferência.运输问题件"), read in words without the name. The rest is kept as J&T
 * writes it, a round's city ("O entregador [City] [AG A], …") and the one after "Retorno-" included: they are the
 * scan's place too. Null without a line, or for one with a link or markup, and the status stands in.
 */
function scanLine(raw: unknown): (Pick<CarrierEvent, 'description' | 'location'> & { takenBy?: string }) | null {
  if (typeof raw !== 'string' || raw.length > 300) return null;
  const lead = /^\s*(?:\[([^\]]{1,60})\]|【([^】]{1,60})】)\s*/.exec(raw);
  const label = /^([\p{L}-]+(?:\.[\p{L}-]+)+)\.\p{Script=Han}+$/u.exec(raw.trim());
  // A bracket at the head that names the courier, masked, or holds a number is no city: it stays in the line.
  const city = (lead?.[1] ?? lead?.[2])?.replace(/\s+/g, ' ').trim();
  const place = city && !/[\d*@<>]/.test(city) ? city : '';
  const text = (label ? label[1]!.replaceAll('.', ' ') : place ? raw.slice(lead![0].length) : raw).replace(/\s+/g, ' ').trim();
  if (!/\p{L}/u.test(text) || /https?:|[<>@]/.test(text)) return null;
  const takenBy = (TAKEN_BY.exec(text) ?? SIGNED_BY.exec(text))?.[1];
  const inner = INNER_CITY.exec(text);
  const location = HEAD_OFFICE.test(text) ? '' : place || (inner?.[1] ?? inner?.[2])?.trim();
  return { description: text, ...(location ? { location } : {}), ...(takenBy ? { takenBy } : {}) };
}
/** The city a line names further in: before the agency whose courier leaves with the parcel, or on the way back to the sender. */
const INNER_CITY = /^(?:O entregador \[([^\]\d*@<>]{1,60})\] \[|Retorno-\[([^\]\d*@<>]{1,60})\] (?:Chegada|Saída) da encomenda)/u;
/** J&T's head office, no stop: it books a parcel on to a centre in the second that centre takes it in. */
const HEAD_OFFICE = /^Saída da encomenda expressa \[HQ\]/u;
/** A reply's code or flag as the message shows it: a short number, word or boolean, else its type. */
function replyScalar(value: unknown): string {
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isSafeInteger(value))) return String(value);
  return typeof value === 'string' && /^[A-Za-z0-9_.-]{1,20}$/.test(value) ? value : value === null ? 'null' : typeof value;
}
export function parseJAndTBr(data: unknown, raw: string): CarrierResult {
  const number = normalizeJAndTBrNumber(raw);
  if (isRecord(data) && data.failureKind === 'challenge') throw new ChallengeError(PROVIDER, 'J&T Brazil refused guest verification');
  if (isRecord(data) && data.failureKind === 'rate_limited') throw new RateLimitedError(PROVIDER);
  // A refusal the page's helper could not type keeps J&T's code in the message, the only trace of what it said.
  if (isRecord(data) && (data.code !== 1 || data.succ !== true)) {
    throw new SchemaError(PROVIDER, `J&T Brazil answered without success (code ${replyScalar(data.code)}, succ ${replyScalar(data.succ)})`);
  }
  if (isRecord(data) && data.identityMismatch) throw new SchemaError(PROVIDER, 'J&T Brazil answered for another waybill');
  // An empty success has no response identity or explicit absence claim. An invented waybill and one J&T has dropped get
  // an empty list; a new label no courier has scanned yet gets no data at all, so J&T lists that one.
  if (isRecord(data) && Array.isArray(data.data) && data.data.length === 0) {
    throw new NoHistoryError(PROVIDER, 'J&T Brazil returned no dated history');
  }
  if (isRecord(data) && data.data === null) throw new NoHistoryError(PROVIDER, 'J&T Brazil has no scan for the waybill yet', { reason: 'listed' });
  if (!isRecord(data) || !Array.isArray(data.data) || data.data.length > 1) throw new SchemaError(PROVIDER, 'J&T Brazil changed its guest tracking reply');
  const record: unknown = data.data[0];
  if (!isRecord(record) || record.keyword !== number || !Array.isArray(record.details) || record.details.length > 1000) {
    throw new SchemaError(PROVIDER, 'J&T Brazil returned another waybill or changed its history');
  }
  let signedBy = '';
  const bare = new Set<CarrierEvent>();
  const events: CarrierEvent[] = record.details.map((value: unknown) => {
    if (!isRecord(value) || typeof value.status !== 'string' || !value.status.trim() || value.status.length > 120
      || /[<>@\r\n]|https?:|\d{9,}/i.test(value.status)) throw new SchemaError(PROVIDER, 'J&T Brazil changed a milestone');
    const code = typeof value.code === 'number' && Number.isSafeInteger(value.code) ? String(value.code)
      : typeof value.code === 'string' && /^[A-Z0-9_-]{1,30}$/.test(value.code) ? value.code : null;
    if (!code) throw new SchemaError(PROVIDER, 'J&T Brazil returned an invalid milestone code');
    const line = scanLine(value.customerTracking);
    const stage = (line?.description ? jAndTBrLineStage(line.description) : undefined) ?? jAndTBrStage(code);
    if (stage === 'delivered' && line?.takenBy) signedBy ||= line.takenBy;
    const event: CarrierEvent = { ...clock(value.scanTime), provider_code: code, description: line?.description ?? value.status.trim(),
      ...(line?.location ? { location: line.location } : {}), ...(stage ? { stage, stage_source: 'carrier_map' } : {}) };
    if (!line) bare.add(event);
    return event;
  });
  if (!events.length) throw new NoHistoryError(PROVIDER, 'J&T Brazil returned a waybill without dated history', { reason: 'listed' });
  // A failed collection from the sender is a problem while the parcel waits for one. Once the courier collected it (10),
  // those before were the sender's wait, with the parcel not yet J&T's: a record of the shipment, registered.
  const collected = events.findIndex((event) => event.provider_code === '10');
  if (collected >= 0) {
    for (const event of events.slice(collected + 1)) if (event.description && isJAndTBrFailedCollection(event.description)) event.stage = 'registered';
  }
  // A scan J&T marks as one of the way back carries the parcel to its sender, and so does a delivery that follows one. A
  // scan without a page line has no mark: after the return scan it is on that way too.
  const returnScan = events.findIndex((event) => event.provider_code === JT_BR_RETURN_CODE);
  const back = events.map((event, index) => isJAndTBrReturnLeg(event.description ?? '') || (index < returnScan && bare.has(event)));
  events.forEach((event, index) => {
    if (event.stage && (back[index] || (event.stage === 'delivered' && back[index + 1]))) Object.assign(event, onReturnLeg(event.stage as Stage));
  });
  const newest = events[0]!, stage = newest.stage as Stage | undefined;
  // Of the last visit alone, while nothing has followed it: another courier may bring the parcel next, or none.
  const latest = events.find((event) => event.stage);
  if (latest?.stage !== 'delivered') signedBy = '';
  const courierPhone = latest?.stage === 'failed_attempt' || latest?.stage === 'out_for_delivery' ? COURIER_PHONE.exec(latest.description ?? '')?.[1] : undefined;
  return { status: stage ? languageStageStatus(stage) : 'unknown', ...(stage ? { current_stage: stage, current_stage_source: 'carrier_map' } : {}),
    provider_code: newest.provider_code, last_status_text: newest.description,
    last_update: newest.time ?? null, last_update_local: newest.local_time ?? null, expected_delivery: null,
    ...(signedBy ? { signed_by: signedBy } : {}),
    ...(courierPhone ? { courier_phone: courierPhone } : {}),
    ...(events.length > 100 ? { history_truncated: true } : {}), events: events.slice(0, 100) };
}

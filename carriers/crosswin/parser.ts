/**
 * Crosswin's tracker. The tracking page at crosswin.app/tracking/<number> asks
 * `api.crosswin.app/app/v2/public/shipment/<number>/history`, which answers the shipment's parcels
 * (`history.parcels`), each with its waybill (`waybill`) and its statuses (`history`): the time (`when`), the place
 * (`where`, `country`) and the status's name in Polish (`name`) and Romanian (`name_ro`). Staff fields (`user`,
 * `workstation`, `problematic_sector`) stay out. A number it does not hold gets HTTP 404 and the message
 * "Ta przesyłka nie istnieje!", "this parcel does not exist".
 *
 * The page opens on the first parcel and shows each status's time as it comes: a time without an offset is a
 * wall clock.
 */
import { InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Crosswin';
export const CROSSWIN_MAX_BYTES = 512 * 1024;
const MAX_PARCELS = 50;
const MAX_EVENTS = 300;
// Crosswin publishes no layout: 6 to 40 letters and digits, with a digit.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{6,40}$/;
// "2026-03-14 10:32:05", "2026-03-14T09:32:05.000000Z" or another ISO time.
const ISO_CLOCK = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d{1,9})?(Z|[+-]\d{2}:?\d{2})?$/;
// "14.03.2026 10:32:05", as a Polish page writes a date.
const DOTTED_CLOCK = /^(\d{2})\.(\d{2})\.(\d{4}),?\s+(\d{2}):(\d{2})(?::(\d{2}))?$/;
/** The API's message for a number it does not hold: "Ta przesyłka nie istnieje!". */
const NOT_FOUND = /nie istnieje|nu exist|does not exist/i;
// A delivery in Polish or Romanian: doręczona, livrat. Not a failed or announced one, one to a locker or point
// that waits for its recipient, or one back to the sender.
const DELIVERED = /doręczon|\blivrat/i;
const NOT_DELIVERED = new RegExp(['\\bnie\\b', 'nieudan', 'zostanie', '\\bnu\\b', 'nelivrat', 'va fi', 'încercare', 'incercare', 'eșuat', 'esuat',
  'refuz', 'paczkomat', 'punkt', 'automat', 'easybox', 'locker', 'odbi[oó]r', 'ridicare', 'nadawc', 'expeditor', 'zwrot', 'retur'].join('|'), 'i');

/** Crosswin's statuses are names its staff keep, in Polish and Romanian: the shared rules stage them. */
export const statusMap: CarrierStatusMap = { stage: () => undefined, gaps: [] };

const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');
const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');

/** A Crosswin number, upper case and without spaces, as the tracking page puts it in its address. */
export function normalizeCrosswinNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 6 to 40 letters and digits`);
  return number;
}

/** Whether a reply the API sent with HTTP 404 is its message for a number it does not hold. */
export function isCrosswinNotFound(body: string): boolean {
  try {
    const reply: unknown = JSON.parse(body);
    return isRecord(reply) && typeof reply.message === 'string' && NOT_FOUND.test(reply.message);
  } catch {
    return false;
  }
}

/** A status's time: an instant when it states its offset, else a wall clock, checked as a real date and time. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const written = text(value, 40);
  const iso = ISO_CLOCK.exec(written);
  const dotted = iso ? null : DOTTED_CLOCK.exec(written);
  const parts = iso ? [iso[1], iso[2], iso[3], iso[4], iso[5], iso[6]] : dotted ? [dotted[3], dotted[2], dotted[1], dotted[4], dotted[5], dotted[6]] : null;
  if (!parts) return null;
  const [year, month, day, hour, minute] = parts.slice(0, 5).map(Number) as [number, number, number, number, number];
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || minute > 59) return null;
  const wall = `${parts[0]}-${parts[1]}-${parts[2]}T${parts[3]}:${parts[4]}:${parts[5] ?? '00'}`;
  const offset = iso?.[7];
  if (offset) return { time: new Date(`${wall}${offset === 'Z' ? 'Z' : offset.replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2')}`).toISOString() };
  return { local_time: wall };
}

/** A status's stage: the shared rules on its Polish name, then its Romanian one, then a plain delivery. */
function stageOf(name: string, nameRo: string): ClassifiedWording | null {
  for (const wording of [name, nameRo].filter(Boolean)) {
    const worded = classifyWording(wording, 'in_transit');
    if (worded.source !== 'none') return worded;
  }
  const delivered = [name, nameRo].some((wording) => DELIVERED.test(wording) && !NOT_DELIVERED.test(wording));
  return delivered ? { stage: 'delivered', source: 'carrier_map' } : null;
}

/** The shipment's reply: the asked parcel's statuses, or the first parcel's, newest first. */
export function parseCrosswinReply(body: string, raw: string): CarrierResult {
  const number = normalizeCrosswinNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  const parcels = isRecord(reply) && isRecord(reply.history) ? reply.history.parcels : undefined;
  if (!Array.isArray(parcels) || parcels.length > MAX_PARCELS || !parcels.every(isRecord)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of parcels`);
  }
  // The number can be a parcel's own waybill; the shipment's number opens on its first parcel, as the page does.
  const parcel = parcels.find((candidate) => typeof candidate.waybill === 'string' && squeeze(candidate.waybill) === number) ?? parcels[0];
  if (!parcel) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  const rows = parcel.history ?? [];
  if (!Array.isArray(rows) || rows.length > MAX_EVENTS || !rows.every(isRecord)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid history`);
  }

  // The reply's order decides between statuses at the same time; it is read newest first.
  const shown = rows.filter((row) => row.hidden !== true && row.hidden !== 1);
  const clocks = shown.map((row) => readClock(row.when));
  if (clocks.some((clock) => !clock)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid status time`);
  const key = (clock: Pick<CarrierEvent, 'time' | 'local_time'>) => clock.time ?? clock.local_time!;
  const oldestFirst = clocks.length > 1 && key(clocks[0]!) < key(clocks[clocks.length - 1]!);
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  for (const [index, row] of (oldestFirst ? [...shown.entries()].reverse() : [...shown.entries()])) {
    const name = text(row.name, 300);
    const nameRo = text(row.name_ro, 300);
    const description = name || nameRo;
    if (!description) continue;
    const when = clocks[index]!;
    const country = text(row.country, 8).toUpperCase();
    const location = [text(row.where, 160), /^[A-Z]{2}$/.test(country) ? country : ''].filter(Boolean).join(', ');
    const id = JSON.stringify([when, description, location]);
    if (seen.has(id)) continue;
    seen.add(id);
    const staged = stageOf(name, nameRo);
    events.push({ ...when, description, ...(location ? { location } : {}), ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  events.sort((a, b) => (key(a) < key(b) ? 1 : key(a) > key(b) ? -1 : 0));
  const latest = events[0]!;
  const lead = leadingScan(events, statusMap);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}

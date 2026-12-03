/**
 * Ocolchonespack's tracker. Its guide page at ocolchonespack.com posts the guide as `guia` to
 * `server-side/get-data-guia.php`, which answers `status` 200 and a list in `data`: the shipments
 * under the guide (`guia`, the delivering company's `idPaqueteria`), the status rows (`statusEnvio`,
 * the place `ubicacion`, the time `fecha`), the comment rows (`comentario`, `fecha`), then the sale's
 * id and reference. A guide it holds nothing for gets `status` 204, "Ningún registro encontrado".
 *
 * The page merges both kinds of row, sorts them by time and shows each comment under the status and
 * place before it, a comment made while the parcel awaits pickup cut to its first 34 characters. It
 * shows a time as it comes, so a time without an offset is a wall clock.
 */
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { classifyWording, languageStageStatus, type ClassifiedWording, type Stage } from '../../core/status/index.js';
import { normalizeStatusWording, type CarrierStatusMap } from '../../core/status/statusMap.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import statuses from './statuses.json' with { type: 'json' };

export const PROVIDER = 'Ocolchonespack';
// A guide's reply is a few kilobytes.
export const OCOLCHONESPACK_MAX_BYTES = 256 * 1024;
const MAX_ROWS = 300;
// The tracker publishes no layout; its script's old guide check knew ten digits with -A, eleven or twelve digits,
// and prefixes such as NET and OUT. Taken as 6 to 40 letters, digits and hyphens, with a digit.
const NUMBER = /^(?=[A-Z-]*\d)[A-Z0-9-]{6,40}$/;
// "2026-03-02 10:15:00", an ISO time, or a day alone.
const CLOCK = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?)?$/;
export const CHALLENGE = /_cf_chl_opt|cf-turnstile|<title>\s*Just a moment|cf-error-details|captcha-delivery|awswaf/i;
// The page's status while the parcel waits to be collected, under which it cuts comments short.
const AWAITING_PICKUP = 'por recolectar';
const PICKUP_COMMENT_LENGTH = 34;

/** The tracker's status wordings, as its statuses.json records them. */
const STAGES: ReadonlyMap<string, Stage> = new Map(statuses.entries
  .filter((entry) => entry.stage)
  .map((entry) => [normalizeStatusWording(entry.wording), entry.stage as Stage]));

/** The tracker's status wordings; comments are notes, without a stage. */
export const statusMap: CarrierStatusMap = { stage: (_code, wording) => STAGES.get(normalizeStatusWording(wording)), gaps: [] };

/** A status row's stage: the tracker's own wording, else the shared rules, else none. */
function statusStage(wording: string): ClassifiedWording | null {
  const mapped = STAGES.get(normalizeStatusWording(wording));
  if (mapped) return { stage: mapped, source: 'carrier_map' };
  const worded = classifyWording(wording, 'in_transit');
  return worded.source === 'none' ? null : worded;
}

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** An Ocolchonespack guide, upper case and without spaces. */
export function normalizeOcolchonespackNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} guides are 6 to 40 letters, digits and hyphens`);
  return number;
}

/** A row's time: an instant when it states its offset, else a wall clock or a day, checked as a real date. */
function readClock(value: unknown): Pick<CarrierEvent, 'time' | 'local_time'> | null {
  const match = CLOCK.exec(text(value, 40));
  if (!match) return null;
  const [year, month, day] = match.slice(1, 4).map(Number) as [number, number, number];
  const hour = Number(match[4] ?? 0);
  const minute = Number(match[5] ?? 0);
  const check = new Date(Date.UTC(year, month - 1, day, hour, minute));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || check.getUTCHours() !== hour || minute > 59) return null;
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  if (match[4] === undefined) return { local_time: date };
  const wall = `${date}T${match[4]}:${match[5]}:${match[6] ?? '00'}`;
  if (match[7]) {
    const offset = match[7] === 'Z' ? 'Z' : match[7].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
    return { time: new Date(`${wall}${offset}`).toISOString() };
  }
  return { local_time: wall };
}

const rows = (value: unknown, what: string): Record<string, unknown>[] => {
  const list = value ?? [];
  if (!Array.isArray(list) || list.length > MAX_ROWS || !list.every(isRecord)) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid list of ${what}`);
  }
  return list;
};

interface Row { clock: Pick<CarrierEvent, 'time' | 'local_time'>; at: number; status: string; place: string; comment: string }

/** The reply for one guide: its status rows and comments newest first, and the parcel's stage from its latest status. */
export function parseOcolchonespackReply(body: string, raw: string): CarrierResult {
  const number = normalizeOcolchonespackNumber(raw);
  if (CHALLENGE.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, `${PROVIDER} answered with a browser check`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not JSON`);
  }
  if (!isRecord(reply) || typeof reply.status !== 'number') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  // The page's own reading of the status: 204 is "no record", any other but 200 a warning, an error or an expired session.
  if (reply.status === 204) throw new NotFoundError(PROVIDER);
  if (reply.status !== 200) throw new IndeterminateError(PROVIDER, `${PROVIDER} refused the lookup`);
  if (!Array.isArray(reply.data)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid guide`);
  const [shipments, statusRows, commentRows] = [rows(reply.data[0], 'shipments'), rows(reply.data[1], 'statuses'), rows(reply.data[2], 'comments')];
  // The guide the tracker found, when it says which.
  const echoed = shipments.map((shipment) => text(typeof shipment.guia === 'number' ? String(shipment.guia) : shipment.guia, 64)).find(Boolean);
  if (echoed && squeeze(echoed) !== number) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another guide`);

  // Both kinds of row by time, as the page sorts them: a status before a comment at the same time.
  const merged: Row[] = [];
  for (const row of [...statusRows, ...commentRows]) {
    const status = text(row.statusEnvio, 120);
    const comment = status ? '' : text(row.comentario, 300);
    if (!status && !comment) continue;
    const clock = readClock(row.fecha);
    if (!clock) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid row time`);
    const at = Date.parse(clock.time ?? `${clock.local_time!.length === 10 ? `${clock.local_time}T00:00:00` : clock.local_time}Z`);
    merged.push({ clock, at, status, place: status ? text(row.ubicacion, 160) : '', comment });
  }
  merged.sort((a, b) => a.at - b.at);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  let status = '';
  let place = '';
  // The parcel's stage is its latest status's; comments leave it.
  let current: ClassifiedWording | null = null;
  for (const row of merged) {
    let description: string;
    let staged: ClassifiedWording | null = null;
    if (row.status) {
      ({ status, place } = row);
      description = status;
      staged = statusStage(status);
      current = staged;
    } else {
      // A comment shows under the status and place before it, cut short while the parcel awaits pickup.
      description = normalizeStatusWording(status) === AWAITING_PICKUP && row.comment.length >= PICKUP_COMMENT_LENGTH
        ? `${row.comment.slice(0, PICKUP_COMMENT_LENGTH).trimEnd()}...` : row.comment;
    }
    const key = JSON.stringify([row.clock, description, place]);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push({ ...row.clock, description, ...(place ? { location: place } : {}),
      ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });

  // Newest first; rows at the same time keep the page's order, reversed.
  events.reverse();
  const latest = events[0]!;
  return {
    status: current ? languageStageStatus(current.stage) : 'unknown',
    ...(current ? { current_stage: current.stage, current_stage_source: current.source } : {}),
    last_status_text: latest.description!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}

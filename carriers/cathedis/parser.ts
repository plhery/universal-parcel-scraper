/**
 * Cathedis's tracking page at www.cathedis.ma/<language>/suivi/?code=<number>. The page asks
 * `www.cathedis.ma/api/tracking/<number>/`, which answers `{kind}`: `notFound` for a number Cathedis does not hold, and
 * `found` with the parcel's steps, oldest first (`steps`: `id`, `status`, `city`, `date`). The page lists the steps newest
 * first, names each by its status code in the page's language, "Mise à jour du colis" for a code it lacks, and shows the
 * step's city and its date, which it reads as an instant and writes on Casablanca's clock. The page shows any other
 * answer as an error.
 */
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';
import { epochMillisTime, explicitOffsetTime, EXPLICIT_OFFSET_PATTERN } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';

export const PROVIDER = 'Cathedis';
export const CATHEDIS_MAX_BYTES = 256 * 1024;
const MAX_STEPS = 200;
// The page's own check: LD and digits, or digits alone, up to 15 of them.
const NUMBER = /^(?:LD)?\d{1,15}$/;
// "2026-03-02T09:30:00", or with a space, without seconds or with a fraction.
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2})(?:\.\d{1,9})?)?$/;

// The page's French name for each status code, and the stage the name gives. The page shows the names in French,
// Arabic or English; the adapter writes the French ones, the site's own language.
const CODES: readonly (readonly [string, string, Stage | undefined])[] = [
  ['CREATED', 'Colis créé', 'registered'],
  ['COLLECTED', 'Colis ramassé', 'accepted'],
  ['IN_PROGRESS', "Colis en cours d'acheminement", 'in_transit'],
  ['IN_DELIVERING', 'Colis en cours de livraison', 'out_for_delivery'],
  ['DELIVERED', 'Colis livré', 'delivered'],
  // The cash collected on delivery paid back: no movement.
  ['REIMBURSED', 'Colis remboursé', undefined],
  ['RETURNED', 'Colis retourné', 'returned'],
  ['RETURN_CUSTOMER', "Colis retourné à l'expéditeur", 'returned'],
  ['CANCELED', 'Colis annulé', 'exception'],
  // A retrieval: the parcel is fetched from the person handing it back and taken to the shipper.
  ['CREATED_RECUP', 'Récupération créée', 'registered'],
  ['TO_RETRIEVED', 'Colis à récupérer', 'registered'],
  ['RECUPERATED', 'Colis récupéré', 'accepted'],
  ['DELIVERED_CUSTOMER', "Colis remis à l'expéditeur", 'returned'],
];

/** The page's French name and the stage for each status code. */
export const CATHEDIS_CODES: ReadonlyMap<string, { name: string; stage: Stage | undefined }> =
  new Map(CODES.map(([code, name, stage]) => [code, { name, stage }]));

const STATUS_MAP: CarrierStatusMap = {
  stage: (code) => (code === null ? undefined : CATHEDIS_CODES.get(code)?.stage),
  gaps: [{ code: 'REIMBURSED', note: 'The cash collected on delivery was paid back: a notice after the delivery that keeps the stage before it.' }],
};

const text = (value: unknown, max: number) => (typeof value === 'string' ? clean(value, max) : '');
const squeeze = (value: string) => value.toUpperCase().replace(/\s+/gu, '');

/** A Cathedis number as the page sends it: upper case and without spaces. */
export function normalizeCathedisNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? squeeze(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are LD and digits, or digits, up to 15 of them`);
  return number;
}

/** A step's date: an instant when it carries an offset or is a count of milliseconds, else its wall clock. */
function clockOf(value: unknown): { time: string } | { local_time: string } {
  if (typeof value === 'number') {
    const time = epochMillisTime(value);
    if (time) return { time: time.iso };
  }
  const raw = text(value, 40);
  if (EXPLICIT_OFFSET_PATTERN.test(raw)) {
    const time = explicitOffsetTime(raw);
    if (time) return { time: time.iso };
  }
  const match = WALL_CLOCK.exec(raw);
  const local = match ? `${match[1]}T${match[2]}:${match[3] ?? '00'}` : '';
  const at = Date.parse(`${local}Z`);
  if (!match || Number.isNaN(at) || new Date(at).toISOString().slice(0, 19) !== local) {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step date`);
  }
  return { local_time: local };
}

/** The page's answer for one number: the parcel's steps newest first. */
export function parseCathedisReply(body: string, raw: string): CarrierResult {
  const number = normalizeCathedisNumber(raw);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\s+/, ''));
  } catch {
    throw new SchemaError(PROVIDER, `${PROVIDER} returned a reply that is not its tracking JSON`);
  }
  if (!isRecord(reply) || typeof reply.kind !== 'string') throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid reply`);
  if (reply.kind === 'notFound') throw new NotFoundError(PROVIDER, `${PROVIDER} has no parcel under this number`);
  if (reply.kind !== 'found') throw new IndeterminateError(PROVIDER, `${PROVIDER} did not complete the lookup`);
  // The page shows the number it asked; a reply that names one must name the number asked.
  const named = ['code', 'number', 'trackingNumber'].map((key) => squeeze(text(reply[key], 64))).filter(Boolean);
  if (named.length && !named.includes(number)) throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another number`);
  if (!Array.isArray(reply.steps) || reply.steps.length > MAX_STEPS) throw new SchemaError(PROVIDER, `${PROVIDER} returned invalid steps`);

  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  // Newest first, as the page lists them.
  for (const step of [...(reply.steps as unknown[])].reverse()) {
    if (!isRecord(step)) throw new SchemaError(PROVIDER, `${PROVIDER} returned an invalid step`);
    const code = squeeze(text(step.status, 60));
    if (!code) continue;
    const clock = clockOf(step.date);
    const city = text(step.city, 120);
    const key = JSON.stringify([clock, code, city]);
    if (seen.has(key)) continue;
    seen.add(key);
    const mapped = CATHEDIS_CODES.get(code);
    // A code the page lacks keeps its own words, read by the shared rules.
    const worded = mapped ? undefined : classifyWording(code, 'in_transit');
    const staged = mapped ? mapped.stage && { stage: mapped.stage, stage_source: 'carrier_map' }
      : worded!.source === 'none' ? undefined : { stage: worded!.stage, stage_source: worded!.source };
    events.push({ ...clock, description: mapped?.name ?? code, ...(city ? { location: city } : {}), provider_code: code, ...staged });
  }
  if (!events.length) throw new NoHistoryError(PROVIDER, undefined, { reason: 'listed' });
  const latest = events[0]!;
  const lead = leadingScan(events, STATUS_MAP);
  const stage = lead?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: lead!.stage_source ?? 'carrier_map' } : {}),
    last_status_text: latest.description!,
    provider_code: latest.provider_code!,
    last_update: latest.time ?? null,
    ...(latest.local_time ? { last_update_local: latest.local_time } : {}),
    expected_delivery: null,
    events,
  };
}

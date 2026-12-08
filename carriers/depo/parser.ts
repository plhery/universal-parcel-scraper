import { DateTime } from 'luxon';
import { IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { firstOccurrence } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import { depoStage } from './status.js';

export const PROVIDER = 'depo';
export const MAX_BYTES = 128_000;
const MAX_EVENTS = 300;
// Depo works in Slovakia alone, and its tracker writes Slovak wall clocks.
const BRATISLAVA = 'Europe/Bratislava';
// "20.07.2017 14:51", as the tracker writes a state's time.
const CLOCK = /^(\d{2})\.(\d{2})\.(\d{4}) (\d{2}):(\d{2})$/;
// The tracker's message for a number it does not know: "we did not find the parcel with number …".
const UNKNOWN = 'sme nenašli';

/** A number as the tracker takes it: digits only. */
export function normalizeDepoNumber(raw: string): string {
  const number = raw.replace(/\s+/g, '');
  if (!/^\d{1,30}$/.test(number)) throw new InvalidInputError(PROVIDER, 'Enter a Depo parcel number: digits only');
  return number;
}

type State = CarrierEvent & { time: string; description: string };

/** A state's time read in Bratislava, or null when the digits are not a calendar time. */
function instantOf(value: string): DateTime | null {
  const clock = CLOCK.exec(value);
  if (!clock) return null;
  const [, day, month, year, hour, minute] = clock.map(Number) as [number, number, number, number, number, number];
  if (year < 2001 || year > 2100) return null;
  // Read in UTC first: Luxon would roll 24:00 or 30 February over.
  const wall = { year, month, day, hour, minute };
  const checked = DateTime.fromObject(wall, { zone: 'UTC' });
  if (!checked.isValid || checked.day !== day || checked.month !== month || checked.hour !== hour) return null;
  const instant = firstOccurrence(DateTime.fromObject(wall, { zone: BRATISLAVA }));
  return instant.isValid ? instant : null;
}

function state(value: unknown): { at: number; event: State } {
  if (!isRecord(value) || typeof value.name !== 'string' || typeof value.time !== 'string'
    || (value.place !== null && value.place !== undefined && typeof value.place !== 'string')) {
    throw new SchemaError(PROVIDER, 'Depo returned an unreadable state');
  }
  const description = clean(value.name, 200);
  const at = instantOf(clean(value.time, 40));
  if (!description || !at) throw new SchemaError(PROVIDER, 'Depo returned an unreadable state');
  const location = clean(value.place, 120);
  const stage = depoStage(description);
  return { at: at.toMillis(), event: { time: at.toISO({ suppressMilliseconds: true })!, description, ...(location ? { location } : {}),
    ...(stage ? { stage: stage.stage, stage_source: stage.source } : {}) } };
}

/** Reads the tracker's reply, as the browser service passes it on, for the number asked. */
export function parseDepo(body: unknown, number: string): CarrierResult {
  if (!isRecord(body) || typeof body.type !== 'string') throw new SchemaError(PROVIDER, 'Depo returned an invalid reply');
  if (body.type === 'error') {
    const named = typeof body.number === 'string' ? clean(body.number, 40) : '';
    if (named && named !== number) throw new IndeterminateError(PROVIDER, 'Depo answered for another number');
    if (named === number && typeof body.message === 'string' && body.message.includes(UNKNOWN)) throw new NotFoundError(PROVIDER);
    throw new IndeterminateError(PROVIDER, 'Depo did not confirm the number');
  }
  if (body.type !== 'success') throw new SchemaError(PROVIDER, 'Depo returned an invalid reply');
  if (!Array.isArray(body.states)) throw new SchemaError(PROVIDER, 'Depo returned no states');
  if (body.states.length > MAX_EVENTS) throw new SchemaError(PROVIDER, 'Depo returned too many states');

  const seen = new Set<string>();
  const events = body.states.map((value, index) => ({ ...state(value), index })).filter(({ event }) => {
    const key = JSON.stringify([event.time, event.description, event.location ?? '']);
    return !seen.has(key) && Boolean(seen.add(key));
  }).sort((a, b) => b.at - a.at || b.index - a.index).map(({ event }) => event);
  const newest = events[0];
  if (!newest) throw new NoHistoryError(PROVIDER, 'Depo lists the parcel without states', { reason: 'listed' });

  const current = events.find((event) => event.stage);
  const stage = current?.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(current && stage ? { current_stage: stage, current_stage_source: current.stage_source! } : {}),
    last_status_text: newest.description,
    last_update: newest.time,
    expected_delivery: null,
    events,
  };
}

import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { leadingScan } from '../../core/result/unstaged.js';
import { classifyWording, languageStageStatus, type Stage } from '../../core/status/index.js';
import { load } from '../../core/transport/html.js';
import { clean } from '../../core/transport/index.js';
import { piggyPlace } from './place.js';
import { piggyStage, statusMap } from './status.js';

export const PROVIDER = 'Piggy Express';
export const PIGGY_MAX_BYTES = 1_000_000;

// The tracker's own answer for a number it does not know.
const NOT_FOUND = 'No record found';
const MAX_ROWS = 500;
const MAX_EVENTS = 100;
const CLOCK = 'yyyy-MM-dd HH:mm:ss';

/** What the tracker can be asked: letters and digits, separators removed. */
export function normalizePiggyNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!/^[A-Z0-9]{8,30}$/.test(number)) throw new InvalidInputError(PROVIDER, 'Piggy Express looks parcels up by 8 to 30 letters and digits');
  return number;
}

/** The guest form's token, which goes back with the number under the page's session. */
export function readPiggyToken(html: string): string {
  const field = load(html)('input#token[type="hidden"][name="token"]');
  const token = field.attr('value') ?? '';
  if (field.length !== 1 || !/^[A-Za-z0-9]{20,128}$/.test(token)) throw new SchemaError(PROVIDER, 'Piggy Express changed its tracking page');
  return token;
}

/** A scan's wall clock at its facility; the reply states no zone. */
function wallClock(raw: string): string {
  // UTC only checks the calendar fields. No zone is assigned to the wall clock.
  const read = DateTime.fromFormat(raw, CLOCK, { zone: 'UTC' });
  if (!read.isValid || read.toFormat(CLOCK) !== raw) throw new SchemaError(PROVIDER, 'Piggy Express returned an invalid scan clock');
  return read.toFormat("yyyy-MM-dd'T'HH:mm:ss");
}

function stageOf(description: string): Pick<CarrierEvent, 'stage' | 'stage_source'> {
  const mapped = piggyStage(description);
  if (mapped) return { stage: mapped, stage_source: 'carrier_map' };
  const worded = classifyWording(description, 'in_transit');
  return worded && worded.source !== 'none' ? { stage: worded.stage, stage_source: worded.source } : {};
}

/**
 * The tracker's reply: a block of HTML with one card a scan, newest first, or the words of its error. The reply does not
 * repeat the number, so what binds it is the request: one number to one session's form. The delivery's photos, which it can
 * show beside the scans, are not read.
 */
export function parsePiggy(html: string): CarrierResult {
  const $ = load(html, null, false);
  const failure = clean($('.tracking-error').text());
  if (failure === NOT_FOUND) throw new NotFoundError(PROVIDER);
  if (failure || !html.trim()) throw new IndeterminateError(PROVIDER, 'Piggy Express gave no answer for this number');
  const list = $('.tracking-result ul.sessions');
  const rows = list.children('li');
  if (list.length !== 1 || rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'Piggy Express changed its tracking history');
  // An answer without a scan does not say that the number is unknown.
  if (!rows.length) throw new IndeterminateError(PROVIDER, 'Piggy Express returned a parcel without scans');

  const events = rows.toArray().map((node): CarrierEvent => {
    const row = $(node);
    const description = clean(row.find('.tracking-desp').text(), 300);
    if (!description) throw new SchemaError(PROVIDER, 'Piggy Express returned a scan without its wording');
    const location = piggyPlace([row.find('.tracking-state'), row.find('.tracking-city')].map((part) => clean(part.text(), 100)).filter(Boolean).join(','));
    return { local_time: wallClock(clean(row.find('.tracking-date').text(), 64)), description, ...(location ? { location } : {}), ...stageOf(description) };
  });
  const newest = events[0]!;
  const lead = leadingScan(events, statusMap);
  return {
    status: lead?.stage ? languageStageStatus(lead.stage as Stage) : 'unknown',
    ...(lead?.stage ? { current_stage: lead.stage, current_stage_source: lead.stage_source } : {}),
    last_status_text: newest.description!,
    last_update: null,
    last_update_local: newest.local_time!,
    expected_delivery: null,
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}

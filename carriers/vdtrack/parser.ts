import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/index.js';
import { vdtrackScanStage, vdtrackStateStage } from './status.js';

export const PROVIDER = 'VDtrack';
// A page with a long history is about ten kilobytes.
export const VDTRACK_MAX_BYTES = 512 * 1024;
export const VDTRACK_TRACKER = 'https://www.vdtrack.com/tracker/';

// VD and twelve digits, VDtrack's own numbers.
const NUMBER = /^VD\d{12}$/;
// "Oct 31 2026 12:19 pm", the scan place's wall clock.
const CLOCK = /^([A-Z][a-z]{2}) (\d{1,2}) (\d{4}) (\d{1,2}):(\d{2}) ([ap]m)$/i;
// "10/29/2026 9:41:07 AM", month first and to the second, as the page dates a label's scan.
const NUMERIC_CLOCK = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}):(\d{2}) ([ap]m)$/i;
// A firewall or bot check's page, which can come back with HTTP 200.
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access denied)|_cf_chl_opt|cf-turnstile|challenge-platform/i;
const NOT_FOUND = 'not-found';
const MAX_SCANS = 200;

/** A number for VDtrack's tracker: VD and twelve digits. */
export function normalizeVdtrackNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw).toUpperCase() : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'VDtrack numbers are VD and twelve digits');
  return number;
}

/** The tracker page's address for one number. */
export const vdtrackUrl = (number: string): string => VDTRACK_TRACKER + encodeURIComponent(number);

/**
 * A scan's wall clock, which the page gives in the scan place's time without a zone. The
 * shipper's hand-over comes at midnight and keeps its day alone.
 */
function clockOf(text: string): string {
  const named = CLOCK.exec(text), numeric = named ? null : NUMERIC_CLOCK.exec(text);
  // UTC only checks the calendar fields; no offset is assigned.
  const parsed = named ? DateTime.fromFormat(`${named[1]} ${named[2]} ${named[3]} ${named[4]}:${named[5]} ${named[6]!.toUpperCase()}`,
    'LLL d yyyy h:mm a', { locale: 'en-US', zone: 'UTC' })
    : numeric ? DateTime.fromFormat(`${numeric[1]}/${numeric[2]}/${numeric[3]} ${numeric[4]}:${numeric[5]}:${numeric[6]} ${numeric[7]!.toUpperCase()}`,
      'M/d/yyyy h:mm:ss a', { locale: 'en-US', zone: 'UTC' }) : null;
  if (!parsed?.isValid || parsed.year < 2000) throw new SchemaError(PROVIDER, 'VDtrack returned an invalid scan time');
  return parsed.hour === 0 && parsed.minute === 0 && parsed.second === 0 ? parsed.toFormat('yyyy-MM-dd') : parsed.toFormat("yyyy-MM-dd'T'HH:mm:ss");
}

/** A scan's place, a part given twice kept once. The delivery scan's is the recipient's address, with its street and postcode. */
function placeOf(location: string): string {
  const parts: string[] = [];
  for (const raw of location.split(',')) {
    const part = raw.trim();
    if (part && !parts.some((kept) => kept.toUpperCase() === part.toUpperCase())) parts.push(part);
  }
  return parts.join(', ');
}

/**
 * VDtrack's tracker page for one number: the number, the shipment's state, as a class of its
 * progress bar, and the scans, oldest first, each a wall clock, a wording and a place. A number
 * VDtrack does not know comes back as the same page in the state `not-found`, without scans.
 */
export function parseVdtrack(html: string, raw: string): CarrierResult {
  const number = normalizeVdtrackNumber(raw);
  const $ = load(html);
  const cards = $('.shipment-card');
  if (cards.length !== 1) {
    if (BLOCKED.test(html.slice(0, 64_000))) throw new ChallengeError(PROVIDER, 'VDtrack answered with a block page');
    throw new SchemaError(PROVIDER, 'VDtrack tracking page changed');
  }
  const shown = cards.find('.tracking-number');
  if (shown.length !== 1) throw new SchemaError(PROVIDER, 'VDtrack did not name the number');
  const named = clean(shown.text(), 80);
  if (named.length > 64 || normalizeTrackingNumber(named).toUpperCase() !== number) {
    throw new IndeterminateError(PROVIDER, 'VDtrack answered for another number');
  }
  const bars = cards.find('.progress-bar');
  if (bars.length !== 1) throw new SchemaError(PROVIDER, 'VDtrack tracking page changed');
  const states = (bars.attr('class') ?? '').split(/\s+/).filter((name) => name && name !== 'progress-bar');
  if (states.length !== 1) throw new SchemaError(PROVIDER, 'VDtrack returned an unreadable shipment state');
  const state = states[0]!;

  const rows = cards.find('.timeline .timeline-event');
  if (state === NOT_FOUND) {
    if (rows.length) throw new SchemaError(PROVIDER, 'VDtrack listed scans under a number it did not find');
    throw new NotFoundError(PROVIDER, 'VDtrack has nothing under this number');
  }
  if (rows.length > MAX_SCANS) throw new SchemaError(PROVIDER, 'VDtrack returned too many scans');
  const scans = rows.toArray().map((node, index) => {
    const row = $(node);
    const date = row.find('.event-date'), wording = row.find('.event-description'), place = row.find('.event-location');
    if (date.length !== 1 || wording.length !== 1 || place.length > 1) throw new SchemaError(PROVIDER, 'VDtrack scan layout changed');
    const description = clean(wording.text(), 300);
    if (!description) throw new SchemaError(PROVIDER, 'VDtrack returned a scan without wording');
    const location = placeOf(clean(place.text(), 300));
    const staged = vdtrackScanStage(description);
    const event: CarrierEvent = { local_time: clockOf(clean(date.text(), 40)), description,
      ...(location ? { location } : {}), ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}) };
    return { index, event };
  });
  // Newest first; a day alone counts as the day's start, and equal clocks keep the page's order turned round.
  const key = ({ local_time: clock }: CarrierEvent) => (clock!.length === 10 ? `${clock}T00:00:00` : clock!);
  const events = scans.sort((left, right) => key(right.event).localeCompare(key(left.event)) || right.index - left.index)
    .map(({ event }) => event);

  // The page's state lags its scans (In Transit over a scan out for delivery), so it leads only when it says
  // the journey ended or stopped and the newest staged scan does not.
  const shownStage = vdtrackStateStage(state);
  const ended = shownStage === 'delivered' || shownStage === 'exception' ? shownStage : undefined;
  const newest = events.find((event) => event.stage);
  const fromState = Boolean(ended && ended !== newest?.stage) || (!newest && shownStage !== undefined);
  const stage = (fromState ? shownStage : newest?.stage) as Stage | undefined;
  // The delivery scan's place is the recipient's address when it holds a street or a postcode.
  const address = events.find((event) => event.stage === 'delivered' && /\d/.test(event.location ?? ''))?.location;
  if (!events.length) {
    if (!stage) throw new SchemaError(PROVIDER, 'VDtrack returned an unknown shipment state');
    return { status: languageStageStatus(stage), current_stage: stage, current_stage_source: 'carrier_map',
      last_status_text: clean(cards.find('.tracking-status-small').first().text(), 120) || null, last_update: null,
      summary_only: true, events: [] };
  }
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: fromState ? 'carrier_map' : newest!.stage_source! } : {}),
    last_status_text: events[0]!.description!,
    last_update: null,
    last_update_local: events[0]!.local_time!,
    expected_delivery: null,
    ...(address ? { receiver_address: address } : {}),
    events,
  };
}

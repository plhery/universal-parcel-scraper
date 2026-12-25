import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { ChallengeError, IndeterminateError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierResult, PlannedEvent } from '../../core/result/index.js';
import { languageStageStatus } from '../../core/status/index.js';
import { isRecord } from '../../core/types.js';
import { scanStage } from './status.js';

export const provider = 'heung-a-line';

function checkChallenge(body: string): void {
  if (/cf-chl|_Incapsula_Resource|<title>\s*(?:Just a moment|Access Denied|Security Check)/i.test(body)) {
    throw new ChallengeError(provider, 'Heung-A requires verification');
  }
}

export function assertKnownBooking(body: string): void {
  checkChallenge(body);
  let reply: unknown;
  try {
    reply = JSON.parse(body.replace(/^\uFEFF/, ''));
  } catch {
    throw new SchemaError(provider, 'Heung-A did not return a booking check');
  }
  if (!isRecord(reply)) throw new SchemaError(provider, 'Heung-A changed its booking check');
  if (reply.STATUS === 'N' && reply.MSG === "Can't find Booking that you input.") throw new NotFoundError(provider);
  if (reply.STATUS !== 'Y' || reply.MSG !== '') throw new SchemaError(provider, 'Heung-A did not confirm the booking');
}

const bookingEvents = new Set(['Sea Way Bill', 'Surrendered', 'A/N Issued', 'D/O Issued']);

export function parseTracking(body: string, number: string): CarrierResult {
  checkChallenge(body);
  const $ = load(body);
  const booking = $('input#blno');
  if (booking.length !== 1) throw new SchemaError(provider, 'Heung-A omitted the booking field');
  if (booking.attr('value') !== number) throw new IndeterminateError(provider, 'Heung-A answered for a different booking');

  const table = $('table#tblResult');
  if (table.length !== 1) throw new IndeterminateError(provider, 'Heung-A listed the booking without a tracking table', { reason: 'listed' });
  const columns = table.find('thead th').map((_, node) => $(node).text().trim()).get();
  if (columns.join('|') !== 'Event|Container No. or Vessel/Voyage|Location|Date&Time') {
    throw new SchemaError(provider, 'Heung-A changed its tracking table');
  }
  const scheduled: PlannedEvent[] = [];
  const events = table.find('tbody > tr').toArray().flatMap(node => {
    const cells = $(node).children('td');
    const description = cells.eq(0).text().trim();
    const related = cells.eq(1).text().trim();
    const location = cells.eq(2).text().trim();
    const clock = cells.eq(3).text().trim();
    if (cells.length !== 4 || !description) throw new SchemaError(provider, 'Heung-A returned an invalid tracking row');
    if (bookingEvents.has(description) && related !== number) {
      throw new IndeterminateError(provider, 'Heung-A returned a movement table for a different bill');
    }
    if (!clock) return [];
    const isPlanned = description.endsWith(' (Scheduled)');
    const parts = /^(\d{4}-\d{2}-\d{2}) [A-Z]{3} (\d{2}:\d{2})$/.exec(clock);
    const local = parts && `${parts[1]}T${parts[2]}`;
    if (!local || !DateTime.fromISO(local, { zone: 'utc' }).isValid) {
      // A planned step that can't be read costs no history.
      if (isPlanned) return [];
      throw new SchemaError(provider, 'Heung-A returned an invalid event clock');
    }
    const row = { local_time: local, description, ...(location && { location }) };
    if (!isPlanned) return [row];
    scheduled.push(row);
    return [];
  }).reverse().sort((left, right) => right.local_time.localeCompare(left.local_time)).map((event, index, all) => {
    const stage = scanStage(event.description, all.slice(index + 1).map(earlier => earlier.description));
    return { ...event, ...(stage && { stage, stage_source: 'carrier_map' }) };
  });
  const latest = events[0];
  if (!latest) throw new IndeterminateError(provider, 'Heung-A listed the booking without actual movements', { reason: 'listed' });
  const stage = events.find(event => event.stage)?.stage;
  const planned = scheduled.filter(row => row.local_time! > latest.local_time);
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage && { current_stage: stage, current_stage_source: 'carrier_map' }),
    last_status_text: latest.description, last_update_local: latest.local_time, events,
    ...(planned.length ? { planned_events: planned } : {}),
  };
}

import { load } from '../../core/transport/html.js';
import { DateTime } from 'luxon';
import { ChallengeError, IndeterminateError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { plannedEvents } from '../../core/result/planned.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { voyageStage } from './status.js';

export const provider = 'salam-pacific-indonesia-lines';

const MAX_VOYAGES = 50;
const readableText = (value: string) => value.trim().replace(/\s+/g, ' ');

// The voyage table's three clocks. Each has a label of its own, which says whether the ship is still expected.
const PORT_CALLS = [
  { wording: 'Departure', label: 'tdetd', clock: 'departure', port: 'loadportname' },
  { wording: 'Arrival', label: 'taeta', clock: 'arrival', port: 'discportname' },
  { wording: 'Berthing', label: 'berthing', clock: 'berthingdate', port: 'discportname' },
] as const;
const ESTIMATED = /^ET[ADB]$/;
// The page's data names the labels `tdetd` and `taeta`: the estimate's, or the one without its E.
const HAPPENED = /^A?T[ADB]$/;

function field(row: JsonObject, key: string): string {
  const value = row[key] ?? '';
  if (typeof value !== 'string' || value.length > 200) throw new SchemaError(provider, `SPIL returned an invalid ${key}`);
  // The vessel's name can come as markup.
  return readableText(load(value, null, false).text());
}

/** The rows of the voyage table, as its copy button holds them: they name their containers, which the table does not. */
function voyages(script: string): JsonObject[] {
  const list = /^copyData\("[^"]*",\s*(\[[\s\S]*\])\)$/.exec(script.trim())?.[1];
  let rows: unknown;
  try { rows = JSON.parse(list ?? ''); } catch { throw new SchemaError(provider, 'SPIL returned an unreadable voyage table'); }
  if (!Array.isArray(rows) || !rows.length || rows.length > MAX_VOYAGES || !rows.every(isRecord)) {
    throw new SchemaError(provider, 'SPIL returned an unexpected voyage table');
  }
  return rows;
}

export function parseTracking(body: string, number: string): CarrierResult {
  if (/cf-chl|_Incapsula_Resource|<title>\s*(?:Just a moment|Access Denied|Request Rejected|Security Check)|The requested URL was rejected/i.test(body)) {
    throw new ChallengeError(provider, 'SPIL requires verification');
  }
  const $ = load(body);
  const search = $('input#searchkotak');
  const results = search.closest('.setup-content');
  if (search.length !== 1 || results.length !== 1) throw new SchemaError(provider, 'SPIL omitted the tracking search');
  if (search.attr('value') !== number) throw new IndeterminateError(provider, 'SPIL answered for a different search');

  const copy = results.find('#TbMyBooking [onclick^="copyData("]');
  const empty = results.find('#titlenoresultid');
  if (copy.length === 0 && empty.length === 1
      && readableText(empty.parent().text()) === `We could not find any results matching you search ${number}`) {
    throw new NotFoundError(provider);
  }
  if (copy.length !== 1) throw new SchemaError(provider, 'SPIL omitted the voyage table');

  const events: (CarrierEvent & { local_time: string; description: string })[] = [];
  const estimates: CarrierEvent[] = [];
  for (const row of voyages(copy.attr('onclick')!)) {
    if (!field(row, 'containerlist').split(/[\s,;]+/).includes(number)) {
      throw new IndeterminateError(provider, 'SPIL returned a voyage of a different container');
    }
    const vessel = field(row, 'vesselname');
    for (const call of PORT_CALLS) {
      const clock = field(row, call.clock);
      if (!clock || clock === '-') continue;
      const label = field(row, call.label);
      const date = DateTime.fromFormat(clock, 'dd/MM/yyyy HH:mm', { zone: 'utc' });
      if (!date.isValid || !ESTIMATED.test(label) && !HAPPENED.test(label)) throw new SchemaError(provider, 'SPIL returned an invalid port call');
      const port = field(row, call.port);
      const stage = voyageStage(call.wording);
      const event = {
        local_time: date.toFormat("yyyy-MM-dd'T'HH:mm"),
        description: vessel ? `${call.wording} (${vessel})` : call.wording,
        ...(port && { location: port }),
        ...(stage && { stage, stage_source: 'carrier_map' }),
      };
      (ESTIMATED.test(label) ? estimates : events).push(event);
    }
  }
  const planned = plannedEvents(estimates);
  // Of equal clocks, the later port call is the newer.
  events.reverse().sort((left, right) => right.local_time.localeCompare(left.local_time));
  const latest = events[0];
  if (!latest) {
    throw new NoHistoryError(provider, 'SPIL lists the container\'s voyage without a port call that happened', {
      reason: 'listed', ...(planned.length ? { plannedEvents: planned } : {}),
    });
  }
  const stage = latest.stage as Stage | undefined;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage && { current_stage: stage, current_stage_source: 'carrier_map' }),
    last_status_text: latest.description, last_update: null, last_update_local: latest.local_time,
    // The arrivals are the ship's at its port, not the container's at its consignee.
    expected_delivery: null,
    ...(planned.length ? { planned_events: planned } : {}),
    events,
  };
}

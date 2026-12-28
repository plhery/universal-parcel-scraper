/**
 * Hellmann Poland's tracker. A found order's page has a table with its two numbers, the carrier's and the customer's,
 * and one row for each event: clock, branch and name. The search page is the same page with that block hidden and empty,
 * and says nothing about a number it doesn't know.
 */
import { load } from '../../core/transport/html.js';
import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { zonedTime, type ParsedTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/index.js';
import { hellmannPlStage } from './status.js';

export const PROVIDER = 'Hellmann Poland';
const ZONE = 'Europe/Warsaw';
// The form asks for at least five characters. Order numbers have ten digits, and the form gives no layout.
const NUMBER = /^(?=[A-Z]*\d)[A-Z0-9]{5,30}$/;

export function normalizeHellmannPlNumber(raw: string): string {
  const number = typeof raw === 'string' && raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, `${PROVIDER} numbers are 5 to 30 letters and digits`);
  return number;
}

export function parseHellmannPl(html: string, number: string): CarrierResult {
  if (/<title>\s*(?:Just a moment|Access Denied|Attention Required)|cf-chl-|g-recaptcha|cf-turnstile/i.test(html)) {
    throw new ChallengeError(PROVIDER, `${PROVIDER} returned a verification page`);
  }
  const $ = load(html);
  const labels = $('#overviewDetails #orderheader dt').toArray();
  const label = labels.findIndex(node => clean($(node).text(), 60) === 'Order NR:');
  const table = $('#overviewDetails #tableTT');
  if (label < 0 || table.length !== 1) throw new SchemaError(PROVIDER, `${PROVIDER} returned another page than its tracker`);
  const order = clean($(labels[label + 1]).text(), 60);
  const rows = table.find('tr').toArray().map(row => $(row).children('td').toArray().map(cell => clean($(cell).text(), 300)))
    .filter(cells => cells.length > 0);
  if (!order && rows.length === 0) {
    // Also the answer for a customer's order number, which the tracker finds only with its delivery postcode.
    throw new IndeterminateError(PROVIDER, `${PROVIDER} shows no order under the number`, { reason: 'portal_not_found' });
  }
  if (!order || normalizeTrackingNumber(order) !== number) {
    throw new IndeterminateError(PROVIDER, `${PROVIDER} answered for another order`);
  }
  if (rows.length === 0) throw new NoHistoryError(PROVIDER, `${PROVIDER} lists the order without an event`, { reason: 'listed' });

  // Rows come oldest first, and two can share their second.
  const events: { clock: ParsedTime; event: CarrierEvent & { description: string; stage?: Stage } }[] = rows.map(cells => {
    const [written, branch, description] = cells;
    const clock = zonedTime(written, 'dd.MM.yyyy HH:mm:ss', ZONE);
    if (cells.length !== 3 || !clock || !description) throw new SchemaError(PROVIDER, `${PROVIDER} returned an incomplete event`);
    const read = hellmannPlStage(description);
    return { clock, event: { time: clock.iso, description, ...(branch ? { location: branch } : {}),
      ...(read ? { stage: read.stage, stage_source: read.source } : {}) } };
  }).reverse().sort((a, b) => b.clock.timestamp - a.clock.timestamp);

  const newest = events[0]!;
  const { stage, stage_source, description } = newest.event;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: stage_source } : {}),
    last_status_text: description, last_update: newest.clock.iso, events: events.map(({ event }) => event),
  };
}

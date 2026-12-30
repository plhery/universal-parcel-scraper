import { computedRows } from '../../carriers/anserx/plan.js';
import { TRACKING_BY_NOS_SCRIPTS } from '../../carriers/cttyex/script.js';
import { ONE_BATCH_SCRIPTS } from '../../carriers/gzyl/script.js';
import { shouwuTimerRow } from '../../carriers/shouwu/status.js';
import { plannedDeparture, templateRow as tipTopTemplateRow } from '../../carriers/tiptop/status.js';
import { timedDelivery } from '../../carriers/topyou/status.js';
import { templateRow as xylShipsTemplateRow } from '../../carriers/xyl-ships/status.js';
import { carrierIdFromName } from '../../core/catalog/hints.js';
import { NoHistoryError } from '../../core/errors/index.js';
import { withoutEvents } from '../../core/result/due.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { plannedDelivery } from '../../core/result/written.js';

/**
 * The carriers whose whole history but the order's registration is a script: the ones whose tracker writes it at once
 * (`ONE_BATCH_SCRIPTS`), the ones on CTTYEX's system (`TRACKING_BY_NOS_SCRIPTS`), and StarinTlship, whose steps stand two
 * days apart on every parcel, whatever its country, each in China's office hours and none at the time of another parcel's.
 */
const SCRIPTS: ReadonlySet<string> = new Set([...ONE_BATCH_SCRIPTS, ...TRACKING_BY_NOS_SCRIPTS, 'starintlship']);

/**
 * StarinTlship's other feed, whose steps come at any hour, hours or days apart: it opens with "Shipment accepted" and
 * holds no order registration, with which its script always opens.
 */
const scannedFeed = (carrier: string, rows: readonly CarrierEvent[]): boolean => carrier === 'starintlship'
  && !rows.some((event) => event.stage === 'registered') && rows.some((event) => /^\s*shipment accepted\s*$/i.test(event.description ?? ''));

/**
 * The carriers whose clocks alone tell the rows a program wrote from the others: AnserX's computed steps, the hand-over
 * and delivery of TopYou's timer, and the warehouse's departure in TipTop's plan. Each picks them from the carrier's rows of an answer.
 */
const CLOCKED_ROWS: ReadonlyMap<string, (events: readonly CarrierEvent[]) => readonly CarrierEvent[]> = new Map([
  ['anserx', computedRows], ['tiptop', plannedDeparture], ['topyou', timedDelivery]]);

/**
 * The carriers whose tracker writes the delivery round and the delivery from the route's plan, each at its planned time,
 * not from a scan: JETSPEED, Horche Global and Quick Fort, whose sites run the same tracker, and XYL-Ships. Neither row
 * names a last-mile carrier, both fall at any hour of the destination's night, and readers answered that parcels the
 * tracker showed delivered never came. Each adapter holds them back as written ahead.
 */
export const PLANNED_DELIVERIES: ReadonlySet<string> = new Set(['jetspeed', 'horche-global', 'quick-fort', 'xyl-ships', 'hywl']);

/**
 * The carriers whose tracker writes an order's rows from a route template, each from the template row's day offset and
 * time window, with the test that tells those rows from the ones entered for the parcel alone: XYL-Ships. Its adapter
 * holds every template row back as written ahead. So do Shouwu's with the rows of an agent's timer, which a copy
 * without write times shows only by the words no other line uses, and TipTop's with the plan of its lines to Europe.
 */
const TEMPLATE_ROWS: ReadonlyMap<string, (wording: string) => boolean> = new Map([
  ['shouwu', shouwuTimerRow], ['tiptop', tipTopTemplateRow], ['xyl-ships', xylShipsTemplateRow]]);

/**
 * A provider's answer without its copies of a script (`SCRIPTS`): every row it relays from
 * a carrier that writes a record's whole feed but the order's registration, as the carrier's
 * own answer holds them back. The copies carry no write times, so the carrier's own test cannot be
 * run on them: without it, a copy of the script's delivery row would read as a delivery. So are the
 * delivery round and the delivery of a carrier that writes those from its plan (`PLANNED_DELIVERIES`), and the
 * route template's rows of a carrier that writes them from one (`TEMPLATE_ROWS`), and the rows only their clocks give away
 * (`CLOCKED_ROWS`).
 * The carrier is the one a row names (`reporting_carrier`), else the parcel's (`discovered_carrier`)
 * when the provider names no other. An answer with nothing else relays only the script.
 */
export function withoutScriptCopies(result: CarrierResult, source: string): CarrierResult {
  const named = Array.isArray(result.reported_carriers) ? result.reported_carriers : [];
  const parcel = typeof result.discovered_carrier === 'string' && named.length <= 1 ? result.discovered_carrier : null;
  const carrierOf = (event: CarrierEvent) => typeof event.reporting_carrier === 'string' ? carrierIdFromName(event.reporting_carrier) ?? null : parcel;
  const rowsOf = (carrier: string) => (result.events ?? []).filter((event) => carrierOf(event) === carrier);
  const clocked = new Set([...CLOCKED_ROWS].flatMap(([carrier, pick]) => pick(rowsOf(carrier))));
  const scripts = new Set([...SCRIPTS].filter((carrier) => !scannedFeed(carrier, rowsOf(carrier))));
  const scripted = (event: CarrierEvent) => {
    const carrier = carrierOf(event);
    return carrier !== null && (scripts.has(carrier) && event.stage !== 'registered' || clocked.has(event)
      || PLANNED_DELIVERIES.has(carrier) && plannedDelivery(event)
      || TEMPLATE_ROWS.get(carrier)?.(event.description ?? '') === true);
  };
  const kept = withoutEvents(result, scripted);
  if (!kept) throw new NoHistoryError(source, `${source} relays only a timeline written ahead`, { reason: 'written_ahead' });
  return kept;
}

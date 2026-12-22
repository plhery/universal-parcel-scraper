import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { withTieOrder } from '../../core/result/order.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** One event of an air waybill, with the number that orders it, its stage and the pieces it moved. */
export interface WaybillMove {
  event: CarrierEvent & { local_time: string; description: string };
  sequence: number;
  stage?: Stage;
  kind?: 'booking' | 'departure';
  pieces?: { whole: boolean; count: number };
}

/** A station's wall clock from a match of its day, English month, year and "HH:MM", or nothing for a day that does not exist. */
export function stationClock(match: RegExpExecArray | null): string {
  const month = match ? MONTHS.indexOf(match[2]!) + 1 : 0;
  if (!match || !month) return '';
  const day = Number(match[1]), year = Number(match[3]), [hour, minute] = match[4]!.split(':').map(Number) as [number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (year < 2001 || year > 2100 || date.getUTCDate() !== day || hour > 23 || minute > 59) return '';
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${match[4]}:00`;
}

/** A milestone of goods in several flight parts or containers lists each of them: they are one scan of all their pieces. */
export function joinParts(moves: readonly WaybillMove[]): WaybillMove[] {
  const joined = new Map<string, WaybillMove>();
  for (const move of moves) {
    const key = JSON.stringify([move.event.provider_code, move.event.description, move.event.local_time, move.event.location]);
    const held = joined.get(key);
    if (held?.pieces && move.pieces) held.pieces = { whole: held.pieces.whole || move.pieces.whole, count: held.pieces.count + move.pieces.count };
    if (!held) joined.set(key, { ...move });
  }
  return [...joined.values()];
}

/** The waybill's history from its events and its total of pieces, 0 when the tracker gives none. */
export function waybillHistory(events: readonly WaybillMove[], total: number): CarrierResult {
  // The tracker writes events in the order its stations report them. Their clocks are each
  // station's own, so the order, not the clocks, says which came last.
  const moves = [...events].sort((a, b) => b.sequence - a.sequence || b.event.local_time.localeCompare(a.event.local_time));
  const seen = new Set<string>();
  const kept = moves.filter((item) => {
    const key = JSON.stringify([item.event.local_time, item.event.description, item.event.location ?? '']);
    return !seen.has(key) && Boolean(seen.add(key));
  });
  const first = (among: (item: WaybillMove) => boolean) => Math.min(...kept.filter(among).map((item) => item.sequence));
  const received = first((item) => item.kind !== 'booking'), departed = first((item) => item.kind === 'departure');
  for (const item of kept) {
    let stage = item.stage;
    // A booking after the shipment was received moves pieces onto a later flight.
    if (stage && item.kind === 'booking' && item.sequence > received) stage = item.sequence > departed ? 'in_transit' : 'accepted';
    if (stage) Object.assign(item.event, { stage, stage_source: 'carrier_map' as const });
  }

  // A waybill delivered in parts is delivered once its pieces are: until then its latest other stage leads.
  const deliveries = kept.filter((item) => item.event.stage === 'delivered');
  const whole = deliveries.some((item) => !item.pieces || item.pieces.whole)
    || (total > 0 && deliveries.reduce((sum, item) => sum + (item.pieces?.count ?? 0), 0) >= total);
  const staged = kept.filter((item) => item.event.stage);
  const current = (whole ? staged[0] : staged.find((item) => item.event.stage !== 'delivered') ?? staged[0])?.event.stage as Stage | undefined;
  const newest = kept[0]!;
  return {
    status: current ? languageStageStatus(current) : 'unknown',
    ...(current ? { current_stage: current, current_stage_source: 'carrier_map' } : {}),
    last_status_text: newest.event.description,
    last_update: null,
    last_update_local: newest.event.local_time,
    expected_delivery: null,
    events: kept.map((item) => item.event),
  };
}

/** An event of a tracker whose times carry their offset. */
export type DatedMove = Omit<WaybillMove, 'event'> & { event: CarrierEvent & { time: string; description: string } };

/** The history of a tracker whose times carry their offset: the instants order the events, then the tracker's own numbers. */
export function datedWaybillHistory(events: readonly DatedMove[], total: number): CarrierResult {
  const moves = joinParts(events.map((move) => ({ ...move, event: { ...move.event, local_time: move.event.time.slice(0, 19) } })));
  const instant = (move: WaybillMove) => Date.parse(move.event.time!);
  const ordered = moves.sort((a, b) => instant(a) - instant(b) || a.sequence - b.sequence).map((move, sequence) => ({ ...move, sequence }));
  const history = waybillHistory(ordered, total), kept = history.events!;
  for (const event of kept) delete event.local_time;
  delete history.last_update_local;
  withTieOrder(kept);
  return { ...history, last_update: kept[0]!.time! };
}

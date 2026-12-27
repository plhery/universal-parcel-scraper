import type { Stage } from './index.js';
import type { ReturnState } from './returnState.js';

const RETURN_MOVEMENT: ReadonlySet<Stage> = new Set<Stage>(['accepted', 'in_transit', 'customs', 'out_for_delivery', 'ready_for_pickup']);

/**
 * What a scan's stage says once the parcel is on its way back to its sender: a delivery is the parcel returned, and a
 * movement, a round or a wait at a pickup point, there for the sender, the return under way, an exception, not the
 * parcel still coming to its recipient.
 */
export function returnLegStage(stage: Stage): Stage {
  return stage === 'delivered' ? 'returned' : RETURN_MOVEMENT.has(stage) ? 'exception' : stage;
}

/** `returnLegStage` with what it says of the return: a movement or a missed round on the way back is the return under way. */
export function onReturnLeg(stage: Stage): { stage: Stage; return_state?: ReturnState } {
  const back = returnLegStage(stage);
  return { stage: back, ...(back === 'failed_attempt' || (back === 'exception' && stage !== back) ? { return_state: 'under_way' } : {}) };
}

interface LegScan { stage?: string; return_state?: ReturnState }

/** Reads one staged scan after the start of the way back as that way, in place. */
function readBack(scan: LegScan): void {
  if (scan.stage) Object.assign(scan, onReturnLeg(scan.stage as Stage));
}

/**
 * The index, in a list newest first, of the scan whose way back stands: the oldest that `starts` one, unless a later scan
 * `ends` it, by the scans since the start, that one first. -1 without one.
 */
export function standingReturn<Scan>(newestFirst: readonly Scan[], starts: (scan: Scan) => boolean,
  ends?: (scan: Scan, since: readonly Scan[]) => boolean): number {
  let start = -1;
  let since: Scan[] = [];
  for (let index = newestFirst.length - 1; index >= 0; index--) {
    const scan = newestFirst[index]!;
    if (start >= 0 && !ends?.(scan, since)) since.push(scan);
    else if (starts(scan)) [start, since] = [index, [scan]];
    else start = -1;
  }
  return start;
}

/**
 * Reads the staged scans after the one that starts the way back (`standingReturn`) as that way (`returnLegStage`), in
 * place, of a list newest first. Returns whether the way back stands.
 */
export function readReturnLeg<Scan extends LegScan>(newestFirst: readonly Scan[], starts: (scan: Scan) => boolean,
  ends?: (scan: Scan, since: readonly Scan[]) => boolean): boolean {
  const start = standingReturn(newestFirst, starts, ends);
  for (const scan of newestFirst.slice(0, Math.max(start, 0))) readBack(scan);
  return start >= 0;
}

const AT_RECIPIENT: ReadonlySet<string> = new Set<Stage>(['out_for_delivery', 'ready_for_pickup', 'delivered']);

interface AnnouncedReturn<Scan> {
  /** Whether a scan announces the way back: a refusal, a wait that expired, a line that says "return". */
  starts: (scan: Scan) => boolean;
  /** Where a scan is, to tell one place from another. The scan's location unless given. */
  place?: (scan: Scan) => string;
  /** Whether a scan, the announcement included, shows the parcel on its way to the sender. A scan at another place unless given. */
  shows?: (scan: Scan, start: Scan) => boolean;
  /** Whether a scan hands the parcel to its recipient wherever it is. `shown` says whether a scan before it showed the way back. */
  toRecipient?: (scan: Scan, shown: boolean) => boolean;
}

/**
 * Finds the way back in a history where a return can be announced and then given up. A round, a wait or a delivery
 * before any scan shows the parcel on its way to the sender ends it: the recipient gets the parcel after all. An
 * announcement without a place was made at the last place before it. Takes the staged scans newest first and returns the
 * index of the announcement whose return stands, and whether a scan showed it, or null.
 */
export function announcedReturn<Scan extends { stage?: string; location?: string }>(
  newestFirst: readonly Scan[],
  { starts, place = (scan) => scan.location ?? '', shows, toRecipient }: AnnouncedReturn<Scan>,
): { start: number; shown: boolean } | null {
  let last = '';
  const showsReturn = shows ?? ((scan: Scan) => Boolean(place(scan) && last && place(scan) !== last));
  let leg: { start: number; shown: boolean } | null = null;
  for (let index = newestFirst.length - 1; index >= 0; index--) {
    const scan = newestFirst[index]!;
    if (leg && !toRecipient?.(scan, leg.shown)) {
      leg.shown ||= showsReturn(scan, newestFirst[leg.start]!);
      if (leg.shown || !AT_RECIPIENT.has(scan.stage ?? '')) continue;
    }
    last = place(scan) || last;
    leg = starts(scan) ? { start: index, shown: showsReturn(scan, scan) } : null;
  }
  return leg;
}

/** Reads the scans after an announced return that stands (`announcedReturn`) as the way back, in place. Returns whether one stands. */
export function readAnnouncedReturn<Scan extends LegScan & { location?: string }>(newestFirst: readonly Scan[], rules: AnnouncedReturn<Scan>): boolean {
  const leg = announcedReturn(newestFirst, rules);
  if (!leg) return false;
  for (const scan of newestFirst.slice(0, leg.start)) readBack(scan);
  return true;
}

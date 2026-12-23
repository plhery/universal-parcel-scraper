import { load } from '../../core/transport/html.js';
import { SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import type { Stage } from '../../core/status/index.js';
import { clean } from '../../core/transport/text.js';
import { LOCKER, NOTICES, STAGES } from './status.js';

/** The status code, of two digits or a parcel locker's three, and the wording of a status cell ("05-Delivered"). */
const STATUS = /^(\d{2,3})-(.+)$/;
const DATE = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/;
// The depot's number before its town, or 0 before the country of a hub ("51 Svitavy", "0 Czech Republic").
const DEPOT = /^\d{1,4} (.+)$/;

/** The page's address for a national parcel number. */
export function glsOnlineUrl(host: string, number: string): string {
  return `https://${host}/tt_page.php?${new URLSearchParams({ tt_value: number })}`;
}

/**
 * The scans GLS Online lists for the parcel, newest first, or null when the page shows its search
 * form instead: GLS Online does not know the number, as for a parcel only the group's service
 * tracks. The heading must name the whole requested number, since the page also finds a parcel by
 * its sender's reference. Each scan keeps its wall clock as `local_time`, for the network's zone to
 * date. The info column is left out: beside the parcel data it holds the sender's MyGLS account.
 */
export function parseGLSOnlinePage(provider: string, html: string, number: string): CarrierEvent[] | null {
  const $ = load(html);
  const table = $('table.cbst-2');
  if (!table.length) {
    if ($('form[name="frmTT"]').length) return null;
    throw new SchemaError(provider, `${provider} returned an unexpected tracking page`);
  }
  // GLS Online heads an 11-digit number by its 10 digits after the leading zero.
  const heading = /^[^:]{1,40}:\s*(\d{6,14});/.exec(clean(table.find('th').first().text()))?.[1];
  if (heading !== number.replace(/^0(?=\d{10}$)/, '')) throw new SchemaError(provider, `${provider} returned a different parcel`);
  const scans = table.find('tr').toArray().flatMap((row) => {
    const cells = $(row).children('td').toArray().map((cell) => clean($(cell).text(), 200));
    if (cells.length !== 4) return [];
    const [date, status, depot] = cells as [string, string, string, string];
    const time = DATE.exec(date);
    const coded = STATUS.exec(status);
    if (!time || !coded) throw new SchemaError(provider, `${provider} returned an incomplete scan`);
    const place = DEPOT.exec(depot)?.[1] ?? depot;
    return [{ local_time: `${time[1]}T${time[2]}`, description: coded[2]!.trim(), provider_code: coded[1]!, ...(place ? { location: place } : {}) }];
  });
  if (scans.length > 200) throw new SchemaError(provider, `${provider} returned too many scans`);
  return stageScans(scans);
}

/** The scans staged by their codes, newest first. A notice keeps the stage of the scan before it. */
function stageScans(scans: CarrierEvent[]): CarrierEvent[] {
  let before: Stage | undefined;
  let moved = false;
  const staged = [...scans].reverse().map((scan): CarrierEvent => {
    const code = String(scan.provider_code);
    const stage = STAGES.get(code) ?? (code === LOCKER ? (moved ? 'ready_for_pickup' : 'accepted') : undefined);
    moved ||= STAGES.has(code) && STAGES.get(code) !== 'registered';
    if (stage) {
      before = stage;
      return { ...scan, stage, stage_source: 'carrier_map' };
    }
    return NOTICES.has(code) && before ? { ...scan, stage: before, stage_source: 'none' } : scan;
  });
  return staged.reverse();
}

/**
 * The overview's answer with GLS Online's scans: the overview keeps the parcel's status, as the
 * group's service gives it, and the scans give its history, places and last update. A collection
 * GLS called off after delivering the parcel leaves it delivered.
 */
export function withGLSOnlineScans(summary: CarrierResult, scans: readonly CarrierEvent[] | null): CarrierResult {
  if (!scans?.length) return summary;
  const result: CarrierResult = { ...summary, events: [...scans], ...(scans[0]!.local_time ? { last_update_local: scans[0]!.local_time } : {}) };
  delete result.summary_only;
  // The overview's heading reads CANCELED when GLS calls a collection off, its driver having found nothing to take
  // ("No parcel for pick-up"). After GLS Online's delivery scan that is a later collection order's, not the parcel's.
  const moved = scans.find((scan) => scan.stage_source === 'carrier_map');
  if (moved?.stage === 'delivered' && summary.current_stage === 'exception' && /\bcancell?ed\b/i.test(summary.last_status_text ?? '')) {
    return { ...result, status: 'delivered', current_stage: 'delivered', last_status_text: moved.description ?? 'Delivered' };
  }
  return result;
}

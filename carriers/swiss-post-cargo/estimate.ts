import { calendarDay } from '../../core/time/index.js';
import { cleanScalar } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';

const DAY = /^(\d{4})-(\d{2})-(\d{2})(?!\d)/;

/**
 * The day an eos shipment's delivery is planned for, in its `DriveAndArrive` block: the planned day,
 * else the arrival eos estimates. Shared with PostLogistics.
 */
export function eosDeliveryDay(shipments: readonly JsonObject[]): string | null {
  for (const { DriveAndArrive: drive } of shipments) {
    if (!isRecord(drive)) continue;
    for (const value of [drive.PlannedDeliveryDate, drive.EstimatedArrival]) {
      const [, year, month, day] = DAY.exec(cleanScalar(value, 40)) ?? [];
      const planned = day ? calendarDay(Number(year), Number(month), Number(day)) : null;
      if (planned) return planned;
    }
  }
  return null;
}

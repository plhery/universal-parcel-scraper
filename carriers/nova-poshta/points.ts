import { dayHours, pickupHours, type PickupHours } from '../../core/result/pickupHours.js';
import { clean } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

/** The kinds of points the movements name, as the directory files them. */
const CATEGORIES: Readonly<Record<string, string>> = { branch: 'Branch', 'parcel locker': 'Postomat', 'pickup point': 'Store' };
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/;
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** A point's key in Nova Poshta's directory: its town's id, its number there and its kind. */
export interface NovaPoshtaPoint { settlement: string; number: string; category: string }

/** The key of the point `name` ("branch 10"), whose town's id its movements give, or null when they leave it open. */
export function novaPoshtaPoint(history: unknown, name: string): NovaPoshtaPoint | null {
  const [, kind = '', number = ''] = /^(\D+) (\d{1,6})$/.exec(name) ?? [];
  const category = CATEGORIES[kind];
  const rows = isRecord(history) && Array.isArray(history.tracking) ? history.tracking.filter(isRecord) : [];
  const towns = new Set(rows.filter((row) => row.event_status !== 'future' && clean(row.division_name, 200) === name)
    .map((row) => clean(row.settlement_external_id, 64)));
  const [settlement = ''] = towns;
  return category && towns.size === 1 && UUID.test(settlement) ? { settlement, number, category } : null;
}

/** The directory's question for one point. It is answered without a key. */
export const novaPoshtaPointQuery = ({ settlement, number }: NovaPoshtaPoint) => ({ modelName: 'AddressGeneral', calledMethod: 'getWarehouses',
  methodProperties: { SettlementRef: settlement, WarehouseId: number, Limit: '5', Page: '1' } });

/**
 * When a point is open for visitors: `Schedule`, which holds the days to come with the hours of a public holiday
 * written into its weekday, a `-` for a closed one. `Reception` and `Delivery` are the ordinary hours by which a parcel
 * is taken in or ready, so they are not read.
 */
export function novaPoshtaPointHours(payload: unknown, { settlement, number, category }: NovaPoshtaPoint, now = Date.now()): PickupHours | null {
  const found = isRecord(payload) && payload.success === true && Array.isArray(payload.data) ? payload.data.filter(isRecord)
    .filter((point) => point.SettlementRef === settlement && point.Number === number && point.CategoryOfWarehouse === category) : [];
  const [point] = found;
  if (found.length !== 1 || point!.WarehouseStatus !== 'Working' || !isRecord(point!.Schedule)) return null;
  const { Schedule } = point as { Schedule: Record<string, unknown> };
  const week = WEEKDAYS.map((day) => {
    const text = clean(Schedule[day], 20);
    const [, from, until] = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(text) ?? [];
    return text === '-' ? [] : dayHours([[from, until]]);
  });
  return week.some((day) => day?.length) ? pickupHours({ time_zone: 'Europe/Kyiv', read_at: new Date(now).toISOString(), week }) : null;
}

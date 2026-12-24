import type { CarrierResult } from '../../core/result/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { itdidaNumber, parseItdida, type ItdidaPeople, type ItdidaTenant } from '../whwdt/itdida.js';
import { statusMap, uSpeedStage } from './status.js';

export const PROVIDER = 'U-Speed Express';
export const CARRIER = 'u-speed-express';
/** The forwarder's own domain, which serves its ITDIDA tenant's lookup. */
export const U_SPEED_HOST = 'www.u-speedex.com';
// The place of the text messages the Israeli delivery partner sends the recipient.
const MESSAGE = 'sms';
// "Hi <recipient>, today is the day - your order from <shop> is on its way to you at <address>. The parcel's number is
// <number> The driver's details: <driver> - <phone>, …", sent as the round starts.
const ROUND_MESSAGE = /^היי\s+(.{1,80}?)\s*,.{0,80}?ההזמנה שלך\s+מ(.{1,80}?)\s+בדרך אליך\s+ל(.{3,160}?)\.\s*מספר המשלוח/u;
const DRIVER = /פרטי הנהג\s*:\s*([^\d:,]{2,60}?)\s*-\s*(\+?\d[\d-]{7,14}\d)(?!\d)/u;
// "Hello <recipient>, the courier reported handing you the parcel, to <name>. …", sent after the delivery.
const HANDED_MESSAGE = /^שלום\s+(.{1,80}?)\s*,\s*השליח דיווח שמסר לך את המשלוח\s+ל\s*(.{1,60}?)\s*\./u;
// The Israeli partner's status names, which it puts where the place goes: "closed" and "new".
const STATUS_NAMES: ReadonlySet<string> = new Set(['סגור', 'חדש']);

const placeOf = (row: Record<string, unknown>) => (typeof row.localtion === 'string' ? row.localtion.trim() : '');

/** U-Speed's numbers: the lookup takes its system, transfer and customer numbers alike. */
export function normalizeUSpeedNumber(raw: string): string {
  return itdidaNumber(raw, PROVIDER);
}

/** The rows that are scans of the parcel, without the partner's text messages or its status names as places. */
export function uSpeedRows(rows: unknown[]): unknown[] {
  return rows.filter((row) => !isRecord(row) || placeOf(row).toLowerCase() !== MESSAGE)
    .map((row) => (isRecord(row) && STATUS_NAMES.has(placeOf(row)) ? { ...row, localtion: '' } : row));
}

/** What the partner's text messages say of the delivery: the recipient, their address, the shop, the driver with their phone and who took the parcel. */
export function uSpeedPeople(rows: unknown[]): ItdidaPeople {
  const messages = rows.map((row) => (isRecord(row) && placeOf(row).toLowerCase() === MESSAGE && typeof row.desc === 'string' ? clean(row.desc, 1000) : '')).filter(Boolean);
  const read = (pattern: RegExp) => messages.map((message) => pattern.exec(message)).find(Boolean);
  const [round, driver, handed] = [read(ROUND_MESSAGE), read(DRIVER), read(HANDED_MESSAGE)];
  const recipient = round?.[1] ?? handed?.[1];
  return { ...(recipient ? { receiver_name: recipient } : {}), ...(round ? { sender_name: round[2]!, receiver_address: round[3]! } : {}),
    ...(driver ? { courier_name: driver[1]!, courier_phone: driver[2]! } : {}), ...(handed ? { signed_by: handed[2]! } : {}) };
}

/**
 * U-Speed Express's (优时派) ITDIDA tenant, which its site serves on its own
 * domain. On its line to Israel the rows are the Israeli import partner's,
 * from the order's data through customs to the delivery, on Israel's clock.
 */
export const U_SPEED: ItdidaTenant = {
  carrier: CARRIER, provider: PROVIDER, host: U_SPEED_HOST, normalize: normalizeUSpeedNumber,
  stage: (wording) => uSpeedStage(wording), statusMap, rows: uSpeedRows, people: uSpeedPeople,
};

/** The reply of the tenant's `queryTracks` lookup. */
export function parseUSpeed(payload: unknown, raw: string): CarrierResult {
  return parseItdida(U_SPEED, payload, raw);
}

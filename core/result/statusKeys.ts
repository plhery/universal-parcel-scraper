/**
 * The words for the status keys some systems send where a scan's words belong, as the lines and providers that copy them
 * hand them on: Alibaba.com's platform, in the English a provider gives where it gives one, Budbee's webhook, whose
 * locker key Posti's copies also show, and Relay's, in the words of its own page. Alibaba.com's first leg ("head") brings
 * the supplier's packages to the line's warehouse. CENTER_DISPATCH comes hours after "Center dispatch", another step. The
 * keys of partners not known by name read as their own words, where these say the step.
 */
export const ALIBABA_KEYS: Readonly<Record<string, string>> = {
  HEAD_WAIT_PICKUP: 'Waiting for pickup from the supplier',
  HEAD_PICKUP: 'Picked up from the supplier',
  HEAD_SIGN: 'Received at the warehouse',
  ARRIVAL_WAREHOUSE: 'Arrival Warehouse',
  LEAVE_WAREHOUSE: 'Leave warehouse',
  CENTER_ARRIVED: 'Center has arrived',
  CENTER_CHECK_WEIGHT: 'Center check weight',
  CENTER_CHARGE_CONFIRM_SUCCESS: 'Shipping charge confirmed',
  CENTER_OUTBOUND_SUCCESS: 'Sent out from the center',
  CENTER_DISPATCH: 'Dispatched from the center',
  PAY_ONLINE: 'Shipping paid online',
  LINE_ORDER_CONFIRM_SUCCESS: 'Order confirmed by the shipping line',
  LINE_RECEIVE_SUCCESS: 'Received by the shipping line',
  LINE_DELIVER_MAINLINE_SUCCESS: 'Line delivery main line success',
  LINE_DELIVER_SUCCESS: 'Delivered',
  CARRIER_PICKUP: 'Handed to the carrier',
};
const BUDBEE_KEYS: Readonly<Record<string, string>> = {
  SORTED_AT_TERMINAL: 'Sorted at the terminal',
  DELIVERED_TO_LOCKER: 'Delivered to the parcel locker',
  LOCKER_CHANGED: 'Parcel locker changed',
};
const RELAY_KEYS: Readonly<Record<string, string>> = { PREPARING_CUSTOMER_COLLECTION: 'Preparing your parcel for collection' };
const PARTNER_KEYS: Readonly<Record<string, string>> = {
  ARRIVED_AT_CUSTOMS: 'Arrived at customs',
  'CUSTOMS.DECLARED': 'Customs declared',
  'CUSTOMS.CLEARED': 'Customs cleared',
  'FACILITY.ARRIVED': 'Arrived at the facility',
};
const KEYS: ReadonlyMap<string, string> = new Map([ALIBABA_KEYS, BUDBEE_KEYS, RELAY_KEYS, PARTNER_KEYS].flatMap((keys) => Object.entries(keys)));

/** A status key's words; undefined for anything else. */
export const statusKeyWords = (text: string): string | undefined => (/[_.]\S/.test(text) ? KEYS.get(text.trim().toUpperCase()) : undefined);

/**
 * The words for the status keys two systems send where a scan's words belong, as the lines and providers that copy them
 * hand them on: Alibaba.com's platform, in the English ParcelsApp gives where it gives one, and Budbee's webhook, whose
 * locker key Posti's copies also show. Alibaba.com's first leg ("head") brings the supplier's packages to the line's
 * warehouse. CENTER_DISPATCH comes hours after "Center dispatch", another step.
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
const KEYS: ReadonlyMap<string, string> = new Map([...Object.entries(ALIBABA_KEYS), ...Object.entries(BUDBEE_KEYS)]);

/** A status key's words; undefined for anything else. */
export const statusKeyWords = (text: string): string | undefined => (text.includes('_') ? KEYS.get(text.trim().toUpperCase()) : undefined);

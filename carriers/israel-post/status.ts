import type { Stage } from '../../core/status/index.js';
import type { CarrierStatusMap } from '../../core/status/statusMap.js';

/** Categories of the native tracking history, not the summary's default StatusCode. */
const CATEGORIES: Readonly<Record<string, Stage>> = {
  // The sender's details for the parcel, received before the post has it.
  '1': 'registered',
  // "On its way to the country" (בדרך לארץ).
  '2': 'in_transit',
  '3': 'in_transit',
  '4': 'ready_for_pickup',
  '5': 'delivered',
  '6': 'exception',
  // "Handed over for delivery" (הועבר לשליחות): the postmen's department the row names passing the parcel on to the
  // addressee, hours before the delivery.
  '8': 'out_for_delivery',
  // The business line's couriers, their centre before the step: the pickup (איסוף), then the sorting (מיון).
  '14': 'accepted',
  '15': 'in_transit',
  '23': 'accepted',
  // "Arrived in the destination country" (הגיע לארץ היעד): the delivering courier's sorting, customs and round.
  '33': 'in_transit',
  // "A delivery attempt was made" (בוצע ניסיון מסירה).
  '34': 'failed_attempt',
  // "Delivered" (נמסר), as the delivering courier reports it.
  '35': 'delivered',
  // "Held for inspection" (המשלוח מעוכב לבדיקה), among customs rows: the result will follow.
  '44': 'customs',
  // At a sorting centre the row names, which says it will sort the parcel now and send it on to the recipient.
  '45': 'in_transit',
  // "Released from customs supervision" (המשלוח שוחרר מפיקוח המכס) and passed on.
  '51': 'in_transit',
};

/**
 * Categories that cover several steps, read by the row's words first: the words after the office and town the
 * portal puts before them, without the closing full stop.
 */
const WORDINGS: Readonly<Record<string, Readonly<Record<string, Stage>>>> = {
  // "Intended to be sent to you" (מיועד להישלח אליך): taken in for shipping; at a sorting centre abroad.
  '9': {
    'הפריט התקבל למשלוח': 'accepted',
    'הפריט נמצא במרכז מיון. בחול': 'in_transit',
  },
  // "No information" (אין מידע): at a sorting centre; sent on.
  // Sent to a sorting centre; starting its export clearance, before it leaves the country.
  '31': {
    'הפריט נמצא במרכז מיון': 'in_transit',
    'הפריט הועבר למרכז מיון': 'in_transit',
    'הפריט נכנס לתהליך יצוא מכס': 'in_transit',
    // Back from the authorities' checks and passed on.
    'הפריט חזר מבדיקות הרשויות , מעובר להמשך טיפול': 'in_transit',
  },
  '32': { 'הפריט נשלח': 'in_transit' },
  '33': {
    // Received at a sorting centre; entered sorting; leaving the Modi'in sorting centre on its way.
    'פריט נקלט במרכז מיון': 'in_transit',
    'הפריט נכנס לתהליך מיון': 'in_transit',
    'הפריט יוצא ממרכז מיון במודעין ובשלבי העברה ליעדו': 'in_transit',
    // Back from the import inspection.
    'הפריט חזר מבדיקת היבוא': 'in_transit',
    // Received by the couriers; out for delivery.
    'הפריט התקבל על ידי השליחים': 'in_transit',
    'הפריט יצא לחלוקה': 'out_for_delivery',
  },
};

/**
 * In sorting (3) or with the delivering courier (33), a parcel waiting for its customs release, being released or
 * inspected by customs, or with the post's customs brokerage.
 */
const CUSTOMS_CATEGORIES = new Set(['3', '33']);
const CUSTOMS = /ממתין לשחרור מכס|בתהליך שחרור מהמכס|בדיקת מכס|עמילות המכס/;

function wordsOf(status: string): string {
  const words = status.replace(/\s+/g, ' ').trim();
  const dash = words.indexOf(' - ');
  return (dash < 0 ? words : words.slice(dash + 3)).replace(/\s*\.$/, '').trim();
}

/** The stage of a row's category, or of its words in a category that covers several steps. */
export function israelPostStage(code: string, status = ''): Stage | undefined {
  const words = wordsOf(status);
  if (CUSTOMS_CATEGORIES.has(code) && CUSTOMS.test(words)) return 'customs';
  const worded = Object.hasOwn(WORDINGS, code) ? WORDINGS[code]! : undefined;
  if (worded && Object.hasOwn(worded, words)) return worded[words];
  return Object.hasOwn(CATEGORIES, code) ? CATEGORIES[code] : undefined;
}

/**
 * Rows a universal provider relays in its own English, without the category: "The item has been shipped" is "הפריט נשלח" (2);
 * the arrival at the unit the parcel waits at and the message about it (4). "A delivery attempt was made" can be 4 or 34, so it
 * is left out. The notices of the inspection it holds a parcel for (44), and the release that leaves the taxes to the addressee
 * (3), which the provider can leave in Hebrew.
 */
const RELAYED: Readonly<Record<string, Stage>> = {
  'the item has been shipped': 'in_transit',
  'arrived at the unit for delivery to the recipient': 'ready_for_pickup',
  'arrival notification has been sent by sms': 'ready_for_pickup',
  'at the end of the inspection we will update you on the progress of your shipment': 'customs',
  'the shipment is being inspected as part of a routine procedure. we will update you with the progress of the test and its completion': 'customs',
  'פריט ההותר ע"י מכס נדרש תשלום מיסים, בדרכו לנקודת המסירה לנמען': 'in_transit',
};

export const statusMap: CarrierStatusMap = {
  wholeWording: true,
  stage: (code, wording) => code ? israelPostStage(code, wording) : Object.hasOwn(RELAYED, wording) ? RELAYED[wording] : undefined,
  gaps: [],
};

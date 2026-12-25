// The driver's name after "Your driver", as in "Your driver Sample won't be back today" or "Your DPD driver Sample has been delayed".
const DRIVER = /\b(your (?:dpd )?driver)\s+(?!(?:won['’]t|will|is|has|was|tried|couldn['’]t)\b)([^.,;!?]{1,60}?)(?=\s+(?:won['’]t|will|is|has|was|tried|couldn['’]t)\b)/gi;
// The summary while the parcel is on its round: "Your Sample Shop order will be delivered today by Sample, your DPD driver, between 10:14 and 11:14."
const ROUND_BY = /\b(will be delivered today by)\s+([^,;]{1,60}),\s+(your dpd driver)\b/i;

// Who a delivery was handed to or signed by, after "delivered". A return to the sender names no one.
const TAKER = /(\bdelivered)\s+(?:to\s+.+|and\s+signed\s+(?:for\s+)?by\s+.+|signed\s+(?:for\s+)?by\s+.+)$/i;
const TO_SENDER = /\bdelivered (?:back )?to (?:the )?(?:sender|shipper)\b/i;

/** A sentence without the driver or the person it names, as the map and the identity policy read it. */
export function withoutNames(sentence: string): string {
  const text = sentence.replace(DRIVER, '$1').replace(ROUND_BY, '$1 $3');
  return TO_SENDER.test(text) ? text : text.replace(TAKER, '$1');
}

/** The driver a sentence names, or an empty string. */
export function driverIn(sentence: string): string {
  const name = (ROUND_BY.exec(sentence)?.[2] ?? [...sentence.matchAll(DRIVER)][0]?.[2] ?? '').trim();
  return /^\p{Lu}/u.test(name) ? name : '';
}

// The account a return goes back to, by its name: "Your parcel is on its way back to Sample Shop". Back to DPD's depot,
// or to the recipient, is no return.
const BACK_TO_ACCOUNT = /^(your parcel is on its way back) to (?!(?:our|your|you)\b|the (?!sender\b)).+$/;

/** Who signed for a delivered parcel, as the sentence names them, without the time the summary appends. */
export function signerIn(sentence: string): string {
  return /\bsigned\s+(?:for\s+)?by\s+(\S.*?)(?:\s+at\s+\d{1,2}:\d{2}\s+on\s.+)?[.\s]*$/i.exec(sentence)?.[1] ?? '';
}

/**
 * A sentence as DPD UK's map reads it: in lower case with straight apostrophes and single
 * spaces, without its closing full stop, the time of its scan the summary appends, the hour the
 * round's notice gives for the delivery and later drops, the name of the sender a return goes back to, or the shop, the
 * hour and the advice in the summary of a round.
 */
export function dpdUkWording(sentence: string): string {
  return sentence.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim()
    .replace(/ at (?:[01]?\d|2[0-3]):[0-5]\d on [a-z]{3} \d{1,2} [a-z]+ \d{4}$/, '').replace(/[.!]+$/, '')
    .replace(/^(your parcel will be with you today) between (?:[01]?\d|2[0-3]):[0-5]\d and (?:[01]?\d|2[0-3]):[0-5]\d$/, '$1')
    .replace(/^your (?:.{1,120} )?order (will be delivered today by your dpd driver)(?:[,.] .*)?$/, 'your order $1')
    .replace(BACK_TO_ACCOUNT, '$1 to the sender');
}

// Delivery notices: the notification of a coming delivery, with or without the hour it gives ("between 11:15 and
// 12:15"), a delay to it, to its driver or to a sender's parcel, the sender named or left out, and the day and hour, the
// safe place or the Pickup shop the recipient chose, the day as a universal provider's copy can leave it out, or another
// day the recipient asked for without naming it.
const HOUR = '(?:[01]?\\d|2[0-3]):[0-5]\\d';
const NOTICE = new RegExp('^(?:a notification has been sent to advise you when the delivery will take place'
  + `(?: between ${HOUR} and ${HOUR})?`
  + '|there has been a delay with your delivery|there is a delay with your parcel from(?: .{1,80})?'
  + '|your dpd driver(?: [^.,;!?]{1,60}?)? has been delayed'
  + '|the parcel will now be delivered on an alternative date as requested'
  + '|as requested, your parcel will now be (?:left in your selected safe place'
  + '|delivered(?: to your dpd pickup shop| on [a-z]{3} \\d{1,2} [a-z]+ \\d{4}(?: at (?:[01]?\\d|2[0-3]):[0-5]\\d)?)?))$');

/** Whether a scan is one of DPD UK's delivery notices, which move nothing: the parcel keeps the stage it had. */
export const isDpdUkNotice = (description: string): boolean => NOTICE.test(dpdUkWording(description));

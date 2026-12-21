/** China's clock, on which YunExpress dates its rows without a place on China's leg. */
export const YUNEXPRESS_ORIGIN_ZONE = 'Asia/Shanghai';

// Places on China's leg and their clocks: mainland China's, and Hong Kong's, where some parcels leave from.
const ORIGIN_PLACES: readonly (readonly [RegExp, string])[] = [
  [/(?:^|[\s,])(?:CN|China)$/i, YUNEXPRESS_ORIGIN_ZONE], [/(?:^|[\s,])(?:HK|Hong Kong(?: SAR)?)$/i, 'Asia/Hong_Kong'],
];
const originZone = (location: string): string | null => ORIGIN_PLACES.find(([place]) => place.test(location))?.[1] ?? null;
const ARRIVAL = 'international flight has arrived';
// The flight out, in either of YunExpress's wordings.
const DEPARTURES = new Set(['international flight has departed', 'departed from airport']);
/**
 * The destination's import customs rows ("… - Import") and the start of its clearance, which come
 * on the clock of the airport the flight lands at, never China's: the start comes an hour before
 * the completion there, and a US clearance can start while the flight is in the air.
 */
export const YUNEXPRESS_IMPORT_CUSTOMS = /\s-\s?import$|^start customs clear[ae]nce$/;

/**
 * The clock of each of YunExpress's rows, newest first, that China's leg holds without a place, up
 * to the flight out: that of its nearest row with a place, the older one first, when that row is in
 * mainland China or Hong Kong; null for the others. A departure stated as the latest scan carries
 * +08:00, and read on the destination's clock the flight would land hours too soon. Its export
 * clearance and flight out from Hong Kong, unplaced, had the digits its own feed dates +08:00.
 * Import customs rows are not China's, and lend no place: a destination that clears the parcel
 * before it flies lists that clearance, at its own airport, among China's rows.
 */
export function yunExpressOriginLeg(rows: readonly { location: string; wording: string }[]): (string | null)[] {
  const words = rows.map(({ wording }) => wording.replace(/\s+/g, ' ').trim().toLowerCase());
  const arrival = words.lastIndexOf(ARRIVAL);
  const start = rows.findIndex((row, at) => at > arrival && (originZone(row.location) || DEPARTURES.has(words[at]!)));
  return rows.map((row, at) => {
    if (start < 0 || at < start || row.location || YUNEXPRESS_IMPORT_CUSTOMS.test(words[at]!)) return null;
    const placeOf = (other: number) => YUNEXPRESS_IMPORT_CUSTOMS.test(words[other]!) ? '' : rows[other]!.location;
    let place = '';
    for (let older = at + 1; !place && older < rows.length; older += 1) place = placeOf(older);
    for (let newer = at - 1; !place && newer >= start; newer -= 1) place = placeOf(newer);
    return originZone(place);
  });
}

/**
 * The clocks of the notices a last-mile carrier writes before it has the parcel, which the feed relays without a place
 * among China's rows, at that carrier's own digits: DPD's data record ("Sender goods issue") on Germany's clock, Canada
 * Post's on Ottawa's, as both state them, and CTT Express's on UTC, seconds past the full hour its own feed gives in UTC.
 */
const PARTNER_NOTICES = new Map([
  ['sender goods issue', 'Europe/Berlin'], ['electronic information submitted by shipper', 'America/Toronto'], ['en transito internacional', 'UTC'],
]);
// CTT Express's status with its number after it at times, which other partners word their rows with too.
const IN_TRANSIT = /^in transit(?: \([a-z0-9]+\))?$/;

/** The clock of a row that is a last-mile carrier's notice, given whether CTT Express is that carrier; null for any other row. */
export function yunExpressNoticeZone(wording: string, cttExpress: boolean): string | null {
  const words = wording.replace(/\s+/g, ' ').trim().toLowerCase();
  return PARTNER_NOTICES.get(words) ?? (cttExpress && IN_TRANSIT.test(words) ? 'UTC' : null);
}

/** China's clock, on which YunExpress dates its rows without a place on China's leg. */
export const YUNEXPRESS_ORIGIN_ZONE = 'Asia/Shanghai';

const THAILAND = 'Asia/Bangkok';
// Places on the origin's leg and their clocks: mainland China's, and Hong Kong's and Thailand's, where some parcels leave from.
const ORIGIN_PLACES: readonly (readonly [RegExp, string])[] = [
  [/(?:^|[\s,])(?:CN|China)$/i, YUNEXPRESS_ORIGIN_ZONE], [/(?:^|[\s,])(?:HK|Hong Kong(?: SAR)?)$/i, 'Asia/Hong_Kong'],
  [/(?:^|[\s,])(?:TH|Thailand)$/i, THAILAND],
];
const zoneOf = (location: string): string | null => ORIGIN_PLACES.find(([place]) => place.test(location))?.[1] ?? null;
const ARRIVAL = 'international flight has arrived';
// The flight out, in either of YunExpress's wordings.
const DEPARTURES = new Set(['international flight has departed', 'departed from airport']);
const EXPORT_CUSTOMS = /\s-\s?export$/;
// "Arrived at origin facility", "Arrived at the origin international airport", "The country of origin commences customs declaration."
const ORIGIN_STEP = /\borigin\b/;
/**
 * The destination's import customs rows ("… - Import") and the start of its clearance, which come
 * on the clock of the airport the flight lands at, never China's: the start comes an hour before
 * the completion there, and a US clearance can start while the flight is in the air.
 */
export const YUNEXPRESS_IMPORT_CUSTOMS = /\s-\s?import$|^start customs clear[ae]nce$/;

/**
 * The clock of each of YunExpress's rows, newest first, that China's leg holds without a place, up
 * to the flight out: that of its nearest row with a place, the older one first, when that row is in
 * mainland China, Hong Kong or Thailand; null for the others. A departure stated as the latest scan carries
 * +08:00, and read on the destination's clock the flight would land hours too soon. Its export
 * clearance and flight out from Hong Kong, unplaced, had the digits its own feed dates +08:00.
 * Import customs rows are not China's, and lend no place: a destination that clears the parcel
 * before it flies lists that clearance, at its own airport, among China's rows. The export
 * clearance and the flight out take the place of the origin's own steps first: a broker's or a
 * delivering carrier's notice abroad, written before the parcel flies, can come between them. Thailand is also a
 * destination, so a row there is on the origin's leg only while no older one is in China or a flight out.
 */
export function yunExpressOriginLeg(rows: readonly { location: string; wording: string }[]): (string | null)[] {
  const words = rows.map(({ wording }) => wording.replace(/\s+/g, ' ').trim().toLowerCase());
  const arrival = words.lastIndexOf(ARRIVAL);
  const leaves = (at: number) => DEPARTURES.has(words[at]!) || EXPORT_CUSTOMS.test(words[at]!);
  const originZone = (at: number) => {
    const zone = zoneOf(rows[at]!.location);
    const reached = zone === THAILAND && rows.some(({ location }, older) => older > at && (leaves(older) || ![null, THAILAND].includes(zoneOf(location))));
    return reached ? null : zone;
  };
  const start = rows.findIndex((_, at) => at > arrival && (originZone(at) || leaves(at)));
  return rows.map((row, at) => {
    if (start < 0 || at < start || row.location || YUNEXPRESS_IMPORT_CUSTOMS.test(words[at]!)) return null;
    const placed = (other: number) => Boolean(rows[other]!.location) && !YUNEXPRESS_IMPORT_CUSTOMS.test(words[other]!);
    let from = leaves(at) ? rows.findIndex((other, older) => older > at && other.location && ORIGIN_STEP.test(words[older]!)) : -1;
    for (let older = at + 1; from < 0 && older < rows.length; older += 1) if (placed(older)) from = older;
    for (let newer = at - 1; from < 0 && newer >= start; newer -= 1) if (placed(newer)) from = newer;
    return from < 0 ? null : originZone(from);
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

/** The clock of a row that is a last-mile carrier's notice; null for any other row. */
export function yunExpressNoticeZone(wording: string): string | null {
  return PARTNER_NOTICES.get(wording.replace(/\s+/g, ' ').trim().toLowerCase()) ?? null;
}

/**
 * CTT Express's rows, relayed for a parcel it delivers in Spain or Portugal: they come on UTC, wherever they are
 * listed. Its international leg, listed among China's rows, has the second CTT Express's own tracker dates it in UTC,
 * eight hours after China's clock, and its branches, its round and its delivery have theirs too.
 */
const CTT_BRANCHES = new Set(['recepción provisional', 'delegación de tránsito', 'delegación destino']);
const CTT_ABROAD = 'en transito internacional';
const CTT_SHARED = /^(?:en reparto|entregado|in transit(?: \([^()]{1,60}\))?)$/;

/**
 * Whether a row, in lower case, says CTT Express relays its rows here: its branches' wordings do, and its international
 * leg's where the reply declares no last-mile number, since another carrier's number means another carrier's rows.
 */
export const namesCttExpress = (words: string, declared: boolean): boolean => CTT_BRANCHES.has(words) || (!declared && words === CTT_ABROAD);

/** Whether a row, in lower case, is CTT Express's once it relays its rows: its own wordings, and those any carrier uses. */
export const isCttExpressRow = (words: string): boolean => CTT_BRANCHES.has(words) || words === CTT_ABROAD || CTT_SHARED.test(words);

/**
 * Evri's rows, relayed for a parcel it delivers in the United Kingdom: they come on UTC, at the second Evri's own
 * tracker gives, and the latest-scan record states that for the newest one in summer too. YunExpress's own rows there
 * are on London's clock, so in summer the hand-over of both came an hour apart.
 */
const EVRI_ROWS: readonly RegExp[] = [
  /^we have received the details for this parcel and expect it to reach the (?:evri|carrier) network shortly\.?$/,
  /^accepted by evri gateway$/, /^collected by evri$/,
  /^we['’]ve received this parcel at the hub and will be sorted to the [^.]{1,60} delivery depot\.?$/,
  /^this parcel is on its way to the courier$/,
  /^the item has been received by the courier and will be out for delivery soon\.?$/,
  /^the courier hasn['’]t received this parcel, please allow 24hrs for the courier to receive it\.?$/,
];
const EVRI_SHARED = /^(?:collected by carrier|parcel processed at the (?:hub|depot)|out for delivery|eta of delivery|delivered|(?:not delivered|safe place) - .{1,60})$/;

/** Whether a row, in lower case, says Evri relays its rows here. */
export const namesEvri = (words: string): boolean => EVRI_ROWS.some((row) => row.test(words));

/** Whether a row, in lower case, is Evri's once it relays its rows: its own wordings, and those another carrier uses. */
export const isEvriRow = (words: string): boolean => namesEvri(words) || EVRI_SHARED.test(words);

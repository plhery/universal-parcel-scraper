import { DateTime } from 'luxon';
import { dayHours, pickupHours, type DayHours, type PickupHours } from '../../core/result/pickupHours.js';
import { clean, cleanScalar } from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';

/** The post's own directory of its offices, partners and parcel boxes, beside its tracking service and as open as it. */
export const CESKA_POSTA_OFFICE_ENDPOINT = 'https://b2c.cpost.cz/services/PostOfficeInformation/getDataAsJson';

export const ceskaPostaOfficeUrl = (postcode: string): string => `${CESKA_POSTA_OFFICE_ENDPOINT}?postCode=${encodeURIComponent(postcode)}`;

/** The name and postcode of a pickup point as a row writes them: "Example Town 1, 99902". */
export function ceskaPostaPointKey(point: string | null | undefined): { name: string; postcode: string } | null {
  const [, name, postcode] = /^(.+), (\d{5})$/.exec(point ?? '') ?? [];
  return name && postcode ? { name, postcode } : null;
}

// What the directory writes where a place has no house number.
const NO_NUMBER = '9999';

function number(attributes: JsonObject, field: string): string {
  const value = cleanScalar(attributes[field], 8);
  return !value || value === '0' || value === NO_NUMBER ? '' : `${value}${clean(attributes[`${field}Letter`], 4)}`;
}

/** The one place the directory has under that postcode and name; another, two or none tell nothing about the point. */
function placeOf(payload: unknown, { name, postcode }: { name: string; postcode: string }): (JsonObject & { attributes: JsonObject }) | null {
  const [place, ...others] = Array.isArray(payload) ? payload.filter(isRecord) : [];
  const attributes = place && !others.length && isRecord(place.attributes) ? place.attributes : null;
  if (!attributes || cleanScalar(attributes.postCode, 8) !== postcode || clean(attributes.name, 160) !== name) return null;
  return { ...place, attributes };
}

/**
 * The point's name, street and town. The postcode of a partner or a parcel box is the point's own and no address, so
 * the town stands alone there: a post office's is also the one its area's mail is kept under.
 */
export function ceskaPostaOfficeAddress(payload: unknown, { name, postcode }: { name: string; postcode: string }): string | null {
  const place = placeOf(payload, { name, postcode });
  if (!place) return null;
  const { attributes } = place;
  const town = clean(attributes.commune, 80);
  const house = [number(attributes, 'houseNumber'), number(attributes, 'orientationNumber')].filter(Boolean).join('/');
  // A village without street names numbers its houses alone: "Example Village 207".
  const street = clean(attributes.street, 120) || (house ? clean(attributes.cityPart, 80) || town : '');
  if (!town || !street) return null;
  const detail = isRecord(place.addressDetail) ? place.addressDetail : {};
  const area = Array.isArray(detail.storingPost)
    && detail.storingPost.some((post) => isRecord(post) && post.type === 'postentries' && cleanScalar(post.postCode, 8) === postcode);
  return `${name}\n${[street, house].filter(Boolean).join(' ')}\n${area ? `${postcode} ` : ''}${town}`;
}

const ZONE = 'Europe/Prague';
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
// The openings a day has room for: since1 to to1, since2 to to2 and since3 to to3.
const OPENINGS = [1, 2, 3];
const MAX_CLOSED_DAYS = 31;

const dayOf = (value: unknown): string => /^\d{4}-\d{2}-\d{2}(?!\d)/.exec(clean(value, 40))?.[0] ?? '';

/**
 * When the point is open. The directory gives the running week, Monday to Sunday, with that week's holidays and closures
 * written into its days, so each is read as its date and none as an ordinary weekday. A closure it announces goes on
 * until the day the place opens again. A place with no opening all week gives no hours, unless it is closed until a day.
 */
export function ceskaPostaOfficeHours(payload: unknown, key: { name: string; postcode: string }, readAt: Date): PickupHours | null {
  const place = placeOf(payload, key);
  if (!place) return null;
  const today = DateTime.fromJSDate(readAt, { zone: ZONE }).startOf('day');
  const listed = isRecord(place.openingHours) && Array.isArray(place.openingHours.day) ? place.openingHours.day.filter(isRecord) : [];
  const week = WEEKDAYS.map((weekday): DayHours | null => {
    const [day, ...others] = listed.filter(({ name }) => name === weekday);
    if (!day || others.length) return null;
    return dayHours(OPENINGS.map(opening => [clean(day[`since${opening}`], 8), clean(day[`to${opening}`], 8)] as const)
      .filter(([since, to]) => since || to));
  });
  const days: Record<string, DayHours> = {};
  if (week.some(day => day?.length)) {
    week.forEach((hours, index) => {
      const date = today.startOf('week').plus({ days: index });
      if (hours && date >= today) days[date.toISODate()!] = hours;
    });
  }
  const [closing, reopening] = [dayOf(place.attributes.closingDate), dayOf(place.attributes.reopeningDate)];
  for (let ahead = 0; closing && ahead < MAX_CLOSED_DAYS; ahead += 1) {
    const date = today.plus({ days: ahead }).toISODate()!;
    if (date >= closing && date < reopening) days[date] = [];
  }
  return pickupHours({ time_zone: ZONE, read_at: readAt.toISOString(), days });
}

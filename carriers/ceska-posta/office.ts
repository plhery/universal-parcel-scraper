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

/**
 * The point's name, street and town. Only the one place the directory has under that postcode and name counts. The
 * postcode of a partner or a parcel box is the point's own and no address, so the town stands alone there: a post
 * office's is also the one its area's mail is kept under.
 */
export function ceskaPostaOfficeAddress(payload: unknown, { name, postcode }: { name: string; postcode: string }): string | null {
  const places = Array.isArray(payload) ? payload.filter(isRecord) : [];
  const attributes = places.length === 1 && isRecord(places[0]!.attributes) ? places[0]!.attributes : null;
  if (!attributes || cleanScalar(attributes.postCode, 8) !== postcode || clean(attributes.name, 160) !== name) return null;
  const town = clean(attributes.commune, 80);
  const house = [number(attributes, 'houseNumber'), number(attributes, 'orientationNumber')].filter(Boolean).join('/');
  // A village without street names numbers its houses alone: "Example Village 207".
  const street = clean(attributes.street, 120) || (house ? clean(attributes.cityPart, 80) || town : '');
  if (!town || !street) return null;
  const detail = isRecord(places[0]!.addressDetail) ? places[0]!.addressDetail : {};
  const area = Array.isArray(detail.storingPost)
    && detail.storingPost.some((post) => isRecord(post) && post.type === 'postentries' && cleanScalar(post.postCode, 8) === postcode);
  return `${name}\n${[street, house].filter(Boolean).join(' ')}\n${area ? `${postcode} ` : ''}${town}`;
}

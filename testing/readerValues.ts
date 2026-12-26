import type { CarrierId } from '../generated/catalog.js';

/** The values a parcel's reader gives beside its number, which the carrier checks before it shows the parcel. */
export type ReaderField = 'postcode' | 'phoneDigits' | 'houseNumber';

export interface ReaderValueCase {
  /** A public sample from the carrier's numbers.json, or from another carrier's when PostNL is asked as the deliverer. */
  number: string;
  /** Values that are not the parcel's, so nobody's delivery is opened. */
  postcode?: string;
  phoneDigits?: string;
  houseNumber?: string;
  /**
   * The answer: `unverified` for the parcel's status with the postcode named as not matching, else the failure's reason,
   * or its kind when it gives none.
   */
  answer: string;
  /** What the failure's message says, for an answer whose kind alone would also fit a changed form. */
  says?: RegExp;
  /** The answer once the carrier no longer shows the sample, which then no longer proves the form. */
  expired?: string;
}

/**
 * One public parcel per carrier, asked with a value that is not its own. A lookup that moved, or that refuses wrong values
 * in new words, answers otherwise: with an error, or as if the parcel did not exist.
 */
export const readerValueCases = {
  'a-tu-hora-express': { number: '0012983641', postcode: '28001', answer: 'not_found' },
  'arrow-xl': { number: '8CLG00927291A087', postcode: 'SW1A 1AA', answer: 'portal_not_found' },
  asendia: { number: 'AHOY1X39DP45', postcode: '10115', answer: 'not_found' },
  'colis-prive': { number: 'DG0013200753', postcode: '75001', answer: 'not_found' },
  'dhl-ecommerce-nl': { number: 'MDP511MPVNE', postcode: '1012AB', answer: 'unverified', expired: 'not_found' },
  dx: { number: 'G9819598', postcode: 'SW1A 1AA', answer: 'portal_not_found' },
  'gebrueder-weiss': { number: '579027961', postcode: '1010', answer: 'not_found' },
  'gls-at': { number: '95389069659', postcode: '1010', answer: 'not_found' },
  'gls-de': { number: '10141751403', postcode: '99999', answer: 'unverified', expired: 'not_found' },
  'gls-es': { number: '1363341326', postcode: '28001', answer: 'not_found' },
  'gls-nl': { number: '00905944512599', postcode: '1012AB', answer: 'portal_not_found' },
  'gls-pl': { number: '90591694671', postcode: '00-001', answer: 'unverified', expired: 'not_found' },
  'ids-logistik': { number: '8005400002848005', postcode: '10115', answer: 'not_found' },
  idexpress: { number: 'IDS7002643829641', phoneDigits: '0000', answer: 'portal_not_found' },
  'j-and-t-cn': { number: 'JT3008619576784', phoneDigits: '0000', answer: 'portal_not_found' },
  'j-and-t-mx': { number: 'JMX450691460754', phoneDigits: '0000', answer: 'phone_digits_mismatch', expired: 'not_found' },
  packs: { number: '54170619', postcode: '1012AB', answer: 'not_found' },
  relaytech: { number: 'RELRRKL7J17P', postcode: 'SW1A 1AA', answer: 'portal_not_found' },
  'rhenus-de': { number: '465294362', postcode: '10115', answer: 'portal_not_found' },
  // Another post's item is asked only of the domestic tracker, the one that takes the postcode.
  'spring-gds': { number: 'LW232463107CH', postcode: '1012AB', answer: 'portal_not_found' },
  'the-delivery-group': { number: 'JJD0002234751512367', postcode: 'SW1A 1AA', answer: 'indeterminate', says: /did not resolve/ },
  // The barcode carries its postcode, so only the house number is asked for.
  'trans-o-flex': { number: '124160361059200014949186', houseNumber: '9999', answer: 'portal_not_found' },
  transmission: { number: 'T39001898036421', postcode: '1012AB', answer: 'postcode_mismatch' },
  trunkrs: { number: '419108119', postcode: '1012AB', answer: 'portal_not_found' },
  xdp: { number: '9d174d196643', postcode: 'SW1A 1AA', answer: 'not_found' },
} as const satisfies Partial<Record<CarrierId, ReaderValueCase>>;

const OWN_TEST = 'its own live test asks with a value that is not the parcel\'s';
const BROWSER = 'its page needs the browser service, which the canary has not';
const NO_SAMPLE = 'no public parcel is known that takes the value';
const WAITING = 'the postcode is asked only while a parcel waits at a point, and no public one does';
const DPD_GUEST_API = 'Cloudflare blocks the canary\'s network from DPD\'s guest API';

/** The other carriers that take a reader's value, and why no case asks them. */
export const readerValuesUnasked = {
  'buffalo-ex': BROWSER,
  canpar: NO_SAMPLE,
  dhl: 'the postcode only tells apart shipments that share a number or names where one waits, and no public parcel of either kind is known',
  dpd: OWN_TEST,
  'dpd-be': DPD_GUEST_API,
  'dpd-de': 'its app\'s service answers the canary\'s network with a 404',
  'dpd-group': DPD_GUEST_API,
  'dpd-nl': DPD_GUEST_API,
  'evri-uk': WAITING,
  ghn: BROWSER,
  'gls-ch': NO_SAMPLE,
  heppner: OWN_TEST,
  'j-and-t-co': NO_SAMPLE,
  'j-and-t-de': WAITING,
  'j-and-t-eg': OWN_TEST,
  'j-and-t-pe': NO_SAMPLE,
  'jd-logistics': BROWSER,
  'jp-home': OWN_TEST,
  'maersk-ecommerce': OWN_TEST,
  'mondial-relay': BROWSER,
  paack: OWN_TEST,
  'postmedia-parcel-services': NO_SAMPLE,
  swiftx: BROWSER,
} as const satisfies Partial<Record<CarrierId, string>>;

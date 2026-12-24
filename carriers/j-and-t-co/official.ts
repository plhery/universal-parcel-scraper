/**
 * The lookup the tracking pages of J&T's Colombian and Peruvian networks make on official.jtexpress.co: J&T's "official"
 * platform, as `j-and-t-au` reads it, with a key of its own and the phone digits the page asks a visitor for. The
 * `country` header says which network is asked, and each takes its own waybills only; `j-and-t-pe` shares this module.
 */
import type { AdapterFactory, TrackingContext, TrackingInput } from '../../core/adapter/index.js';
import { IndeterminateError, InputRequiredError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { namedCourier } from '../../core/result/courier.js';
import type { CarrierResult } from '../../core/result/index.js';
import { clean, textFromHtml } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import {
  checkJAndTIdentity, J_AND_T_APP_ID, J_AND_T_ZONE, jAndTFailure, jAndTHistory, jAndTLookup, jAndTSignature, jAndTWording,
  normalizeJAndTNumber, type JAndTLookupRequest, type JAndTNetwork, type JAndTOptions, type JAndTScan,
} from '../j-and-t-au/official.js';
import { jAndTMxHubSentence, jAndTMxPlace, jAndTMxSentence, jAndTMxSigner } from '../j-and-t-mx/wording.js';
import type { JAndTPhoneStages } from './status.js';

/** The lookup the tracking pages make for a waybill and the phone digits a visitor types. */
export const J_AND_T_CO_API = 'https://official.jtexpress.co/official/logisticsTracking/v3/getDetailByWaybillNo';
/** The signing key the pages' scripts give every visitor; the page sends it along as a header too. */
export const J_AND_T_CO_SIGNING_KEY = 'xib2ilyii13ddlifcuk1va7lfajxf9h7'; // gitleaks:allow
// The pages speak Spanish, English and Chinese. One language keeps a parcel's scans in one wording.
const LANGUAGE = 'ES';
const ANSWERED = 1;
// The codes J&T Express Mexico's tracker gives, on the same platform, for an unknown waybill and for phone digits that are
// not the parcel's, and this lookup's for a number that is not one of the network's waybills.
const UNKNOWN_WAYBILL: ReadonlySet<unknown> = new Set([135020020, 1350200270]);
const DIGITS_REFUSED = 1350200268;
// The place set apart at the head of a scan's sentence, in 【】 or square brackets.
const LEADING_PLACE = /^\s*(?:【([^【】]{1,100})】|\[([^[\]]{1,100})\])/u;
// The customer service line a delivery's sentence closes with.
const HOTLINE = /\s*Si requieres mayor información\b.*$/isu;

export interface JAndTPhoneNetwork extends JAndTPhoneStages {
  readonly id: JAndTNetwork['id'];
  readonly provider: string;
  /** The network's country, as its page names it in the `country` header. */
  readonly country: string;
  readonly number: RegExp;
  readonly layout: string;
}

/**
 * One scan: its sentence without the place set apart at its head and the customer service line at its end, the label
 * the reply lists it under when that is in the language asked for, and who the sentence says took the parcel or brings it.
 */
function readScan(row: Record<string, unknown>): JAndTScan | null {
  const tracking = typeof row.customerTracking === 'string' ? row.customerTracking.replace(HOTLINE, '') : '';
  const status = typeof row.status === 'string' ? textFromHtml(row.status, 120) : '';
  const label = /\p{Script=Latin}/u.test(status) ? status : '';
  const sentence = jAndTMxHubSentence(tracking) ?? clean(jAndTMxSentence(tracking).replace(/\s*【([^【】]*)】/gu, ' $1'), 500);
  if (!sentence && !label) return null;
  const head = LEADING_PLACE.exec(tracking);
  const location = head ? jAndTMxPlace(head[1], head[2]) : '';
  const courier = namedCourier(tracking);
  return { description: sentence || label, wording: jAndTWording(jAndTMxSentence(tracking)).slice(0, 300),
    receiver: jAndTMxSigner(tracking), recipient: '', courier: { name: courier.name ?? '', phone: courier.phone ?? '' }, ...(location ? { location } : {}), ...(label ? { label } : {}) };
}

/** The network as the shared module reads its replies. */
const reading = (network: JAndTPhoneNetwork): JAndTNetwork => ({
  ...network, api: J_AND_T_CO_API, country: { country: network.country }, scan: readScan,
});

/** The last four digits of the recipient's or sender's phone. Without them the tracker shows nothing, so no request is made. */
export function jAndTPhoneDigits(network: Pick<JAndTPhoneNetwork, 'provider'>, input: Pick<TrackingInput, 'phoneDigits'>): string {
  const digits = typeof input.phoneDigits === 'string' ? input.phoneDigits.trim() : '';
  if (!/^\d{4}$/.test(digits)) {
    throw new InputRequiredError(network.provider, 'phoneDigits',
      `${network.provider} shows a parcel only with the last four digits of the recipient’s or sender’s phone`);
  }
  return digits;
}

/** The page's request for one waybill and its phone digits, signed over the empty body it sends. */
export function jAndTPhoneRequest(network: JAndTPhoneNetwork, number: string, digits: string): JAndTLookupRequest {
  const timestamp = String(Date.now());
  const nonce = String(Math.random());
  return {
    url: `${J_AND_T_CO_API}?${new URLSearchParams({ waybillNo: number, langType: LANGUAGE, phoneVerify: digits })}`,
    method: 'GET',
    headers: {
      langType: LANGUAGE, appId: J_AND_T_APP_ID, timestamp, nonce, country: network.country, key: J_AND_T_CO_SIGNING_KEY,
      sign: jAndTSignature(timestamp, nonce, '{}', J_AND_T_CO_SIGNING_KEY), timezone: J_AND_T_ZONE,
    },
  };
}

/**
 * The reply of `v3/getDetailByWaybillNo` for one waybill and its phone digits: code 1 with the answer in `data`, alone or
 * in a list, which lists the scans in `details`.
 */
export function parseJAndTPhone(network: JAndTPhoneNetwork, payload: unknown, raw: string): CarrierResult {
  const { provider } = network;
  const number = normalizeJAndTNumber(network, raw);
  if (!isRecord(payload) || typeof payload.code !== 'number') throw new SchemaError(provider, `${provider} returned an invalid envelope`);
  if (UNKNOWN_WAYBILL.has(payload.code)) throw new NotFoundError(provider);
  if (payload.code === DIGITS_REFUSED) {
    throw new InputRequiredError(provider, 'phoneDigits', `${provider} has the parcel, but not for these phone digits`, { reason: 'phone_digits_mismatch' });
  }
  if (payload.code !== ANSWERED) throw jAndTFailure(network, payload);
  const answers = Array.isArray(payload.data) ? payload.data as unknown[] : [payload.data];
  if (answers.length > 1) throw new SchemaError(provider, `${provider} returned more than one answer for the waybill`);
  const answer = answers[0];
  // The page shows an answer without a parcel as an empty history, whether the waybill or its digits are the reason.
  if (answer === null || answer === undefined) throw new IndeterminateError(provider, `${provider} returned no parcel for the waybill`);
  if (!isRecord(answer)) throw new SchemaError(provider, `${provider} returned an invalid answer`);
  checkJAndTIdentity(network, answer, number);
  return jAndTHistory(reading(network), answer, number);
}

export class JAndTPhoneTracker {
  constructor(private readonly network: JAndTPhoneNetwork, private readonly options: JAndTOptions = {}) {}

  async fetch(input: TrackingInput, context: TrackingContext = {}): Promise<CarrierResult> {
    const { network } = this;
    const number = normalizeJAndTNumber(network, input.number);
    const digits = jAndTPhoneDigits(network, input);
    return jAndTLookup(network, () => jAndTPhoneRequest(network, number, digits), (payload) => parseJAndTPhone(network, payload, number),
      this.options, context);
  }
}

/** The network's adapter: the lookup, once more after a request that fails to reach the site. */
export function jAndTPhoneAdapter(network: JAndTPhoneNetwork): AdapterFactory {
  return (environment) => {
    const tracker = new JAndTPhoneTracker(network, { fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
    return {
      id: network.id, recordsSteps: true, steps: ['direct', 'retry'],
      track: (input, context) => tracker.fetch(input, context),
    };
  };
}

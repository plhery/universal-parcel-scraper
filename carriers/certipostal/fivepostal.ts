/**
 * The guest tracker of FivePostal, Fivesoft Colombia's courier software, which gives each firm its
 * own tracker host (`<tenant>.fivesoftcolombia.com` or `<tenant>.fivesoft.com.co`) and its own API.
 * The tracker page, `tag_detail_v1.html?d=<guide>`, asks `modules/tag/ajax.class.php` on its host
 * for the firm's API, then reads `GET <api>/fivepostal/api/v1.0/public/tag/v3/<guide>` without a
 * session or token: the shipment in `data` and its movements in `data_track`, each repeating the
 * guide. A guide the firm holds nothing for gets HTTP 404 and a sentence that names it, "No existe la
 * guia <guide>" on the newer APIs and "No exist information for: <guide>" on the older ones.
 *
 * Every firm's page is the same and reads the same fields, so the reply's layout is the platform's.
 * Each firm names its own movements; the tenant brings the stages of the wordings seen on its
 * tracker, and the paperwork entries its history leaves out.
 */
import { DateTime } from 'luxon';
import type { AdapterFactory } from '../../core/adapter/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { holdsCollectionCode, languageStageStatus, type Stage } from '../../core/status/index.js';
import { clean, cleanScalar, decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

export interface FivePostalTenant {
  /** The catalog id, which errors carry as their provider. */
  readonly carrier: string;
  /** The firm's name, as error messages give it. */
  readonly provider: string;
  /** The firm's tracker host, which opens `tag_detail_v1.html?d=<guide>`. */
  readonly host: string;
  /** The firm's API host, as the tracker's `ajax.class.php` names it. */
  readonly api: string;
  /** Stages of wordings seen on this firm's tracker, keyed in capitals, beyond the platform's. */
  readonly stages?: ReadonlyMap<string, Stage>;
  /** Paperwork wordings in capitals that this firm's history leaves out, beyond the platform's. */
  readonly administrative?: ReadonlySet<string>;
}

/** The delivery FivePostal Mobile records without a photo, the same wording on every firm's tracker. */
const PLATFORM_STAGES: ReadonlyMap<string, Stage> = new Map([['ENTREGA SIN IMAGEN', 'delivered']]);
/** The scan of the paper guide, which every firm's tracker lists among the movements. */
const PLATFORM_ADMINISTRATIVE: ReadonlySet<string> = new Set(['GUIA DIGITALIZADA']);

// Who signed, after a scan's own words: "ENTREGADO, FIRMADO POR EJEMPLO". The stage is read without it.
const SIGNER = /[\s,;:-]*\bfirmad[oa] por\b.*$/i;
// The firm's guides: digits only, as the tracker's form takes them.
const GUIDE = /^\d{1,15}$/;
const BLOCKED = /<title>\s*(?:Just a moment|Access Denied|Security Check)|cf-chl|_Incapsula_Resource|verify (?:that )?you are human/i;
// The not-found sentences of the newer and the older APIs, each naming the guide asked.
const MISSING = /^(?:No existe la guia|No exist information for:) (\d{1,15})$/;

function guideId(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const text = String(value);
  return GUIDE.test(text) ? text.replace(/^0+(?=\d)/, '') : undefined;
}

/** The firm's tracker page for one guide, which the request names as its referrer. */
export function fivePostalPageUrl(number: string, tenant: FivePostalTenant): string {
  return `https://${tenant.host}/tag_detail_v1.html?${new URLSearchParams({ d: number })}`;
}

/** The firm's API request for one guide, as the tracker page makes it. */
export function fivePostalTagUrl(number: string, tenant: FivePostalTenant): string {
  return `https://${tenant.api}/fivepostal/api/v1.0/public/tag/v3/${number}`;
}

function stageOf(code: string, tenant: FivePostalTenant): Stage | undefined {
  return tenant.stages?.get(code) ?? PLATFORM_STAGES.get(code);
}

/**
 * The parties and the weight of `data`, which spells the recipient's fields `reseiver_`; `destiny_name`
 * is the town of the delivery with its department.
 */
function shipmentFields(data: Record<string, unknown>): Pick<CarrierResult, 'sender_name' | 'receiver_name' | 'receiver_address' | 'weight_kg'> {
  // The platform writes "-" for a name it does not hold.
  const [sender, receiver] = [data.sender_name, data.reseiver_name].map((value) => clean(value, 200)).map((name) => (/\p{L}/u.test(name) ? name : ''));
  const address = [clean(data.reseiver_address, 300), clean(data.destiny_name, 120)].filter(Boolean).join('\n');
  // The page counts the weight in kilos. A letter carries the tariff's lowest step, 0.5 or 1.0, without being weighed.
  const weight = Number(cleanScalar(data.weight, 20));
  return {
    ...(sender && { sender_name: sender }), ...(receiver && { receiver_name: receiver }),
    ...(address && { receiver_address: address }), ...(weight > 1 && { weight_kg: weight }),
  };
}

/**
 * The API's reply for one guide. Each movement keeps its local wall clock, its wording and its
 * branch city; the paperwork entries are left out and repeated records collapse. The coordinates,
 * images and observations beside them are never read.
 */
export function parseFivePostal(body: string, number: string, httpStatus: number, tenant: FivePostalTenant): CarrierResult {
  const { carrier, provider } = tenant;
  if (BLOCKED.test(body)) throw new ChallengeError(carrier, `${provider} requires verification`);
  let reply: unknown;
  try {
    reply = JSON.parse(body);
  } catch {
    throw new SchemaError(carrier, `${provider} did not return tracking JSON`);
  }
  const expected = guideId(number);
  if (httpStatus === 404 && expected && isRecord(reply) && guideId(clean(reply.message).match(MISSING)?.[1]) === expected) {
    throw new NotFoundError(carrier);
  }
  // The tracker page reads `data` and `data_track` only; a reply that says it failed is no history.
  if (httpStatus !== 200 || !isRecord(reply) || ('success' in reply && reply.success !== true)
    || !isRecord(reply.data) || !Array.isArray(reply.data_track)) {
    throw new SchemaError(carrier, `${provider} omitted the guide or its movement history`);
  }
  if (!expected || guideId(reply.data.tagid) !== expected) {
    throw new IndeterminateError(carrier, `${provider} returned a different guide`);
  }

  const events = new Map<string, CarrierEvent & { stage?: Stage }>();
  for (const row of reply.data_track as unknown[]) {
    if (!isRecord(row)) throw new SchemaError(carrier, `${provider} returned an invalid movement`);
    if (guideId(row.tagid) !== expected) {
      throw new IndeterminateError(carrier, `${provider} returned a movement for a different guide`);
    }
    const description = clean(row.type_state_name);
    const code = description.toUpperCase();
    if (tenant.administrative?.has(code) || PLATFORM_ADMINISTRATIVE.has(code) || holdsCollectionCode(description)) continue;
    const time = DateTime.fromFormat(clean(row.dete_time), 'yyyy-MM-dd HH:mm:ss', { zone: 'utc' });
    if (!description || !time.isValid) throw new SchemaError(carrier, `${provider} returned an invalid movement description or time`);
    const localTime = time.toFormat("yyyy-MM-dd'T'HH:mm:ss");
    const city = clean(row.city_name);
    const location = holdsCollectionCode(city) ? '' : city;
    const stage = stageOf(code.replace(SIGNER, ''), tenant);
    events.set(JSON.stringify([localTime, code, location]), {
      local_time: localTime, description,
      ...(location && { location }),
      ...(stage && { stage, stage_source: 'carrier_map' }),
    });
  }

  const history = [...events.values()].sort((a, b) => (b.local_time ?? '').localeCompare(a.local_time ?? ''));
  const latest = history[0];
  if (!latest) throw new IndeterminateError(carrier, `${provider} listed the guide without dated movements`, { reason: 'listed' });
  const stage = latest.stage;
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage && { current_stage: stage, current_stage_source: 'carrier_map' }),
    last_status_text: latest.description, last_update_local: latest.local_time, ...shipmentFields(reply.data), events: history,
  };
}

/**
 * The adapter of a firm that tracks its guides on its own FivePostal tenant. No recognition: no
 * detection rule offers these firms for their numeric guides, so preflight never asks them.
 */
export const fivePostalAdapter = (tenant: FivePostalTenant): AdapterFactory => (environment) => ({
  id: tenant.carrier,
  recordsSteps: true,
  steps: ['direct'],
  async track(input, context = {}) {
    const number = input.number.trim();
    if (!GUIDE.test(number)) throw new InvalidInputError(tenant.carrier, `Enter a numeric ${tenant.provider} guide`);
    return runSteps({
      carrier: tenant.carrier, recorder: environment.recorder, signal: context.signal, budgetMs: context.budgetMs ?? 15_000,
    }, [{
      id: 'direct',
      async run({ signal, remainingMs }) {
        const { bytes, response } = await fetchBounded(fivePostalTagUrl(number, tenant), {
          headers: {
            Accept: 'application/json', Origin: `https://${tenant.host}`, Referer: fivePostalPageUrl(number, tenant),
            'User-Agent': userAgentOf(environment.userAgent),
          },
          signal,
        }, {
          provider: tenant.carrier, fetcher: environment.fetcher, timeoutMs: remainingMs, maxBytes: 650_000, allowHttpStatuses: [403, 404],
        });
        if (response.status === 403) throw new ChallengeError(tenant.carrier, `${tenant.provider} refused the guest lookup`);
        return parseFivePostal(decodeText(bytes), number, response.status, tenant);
      },
    }]);
  },
});

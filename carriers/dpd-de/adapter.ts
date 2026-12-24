import { readerLanguage, type AdapterEnvironment, type AdapterFactory } from '../../core/adapter/index.js';
import { carrierErrorKind, IndeterminateError, NotFoundError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { fillPartialAnswer } from '../../core/result/partial.js';
import { NOOP_RECORDER } from '../../core/telemetry/index.js';
import { explicitOffsetTime } from '../../core/time/index.js';
import { dateLocalClocks } from '../../places/clocks.js';
import { BrtTracker } from '../brt/adapter.js';
import { ChronopostTracker } from '../chronopost/adapter.js';
import { DPDTracker, type DPDAbroad } from '../dpd/adapter.js';
import { adapter as dpdAt } from '../dpd-at/adapter.js';
import { DPDFranceTracker } from '../dpd-fr/adapter.js';
import { adapter as dpdIe, type DpdGroupLookup } from '../dpd-ie/adapter.js';
import { adapter as dpdPl } from '../dpd-pl/adapter.js';
import { DpdPtTracker } from '../dpd-pt/adapter.js';
import { sharedDpdPtPoints } from '../dpd-pt/points.js';
import { DpdUkTracker } from '../dpd-uk/adapter.js';
import { adapter as seur } from '../seur/adapter.js';
import { DpdDeAppClient } from './app.js';
import { DPD_DE_LANGUAGES, dpdDeWorded } from './language.js';
import { DpdOtherCountryError, sharedDpdAppService } from './service.js';

/** Left to the guest API when the app's session is still opening ahead of it. */
const GUEST_RESERVE_MS = 20_000;

/** A unit's lookup, made from the environment. None opens a browser, so a lookup here never does. */
type Unit = (environment: AdapterEnvironment) => DpdGroupLookup;

/**
 * Two sources of one country's leg, asked together: the second's history when it holds more scans
 * and is not behind the first's, else the first's. Either answers when the other fails; when both
 * fail, a failure other than not-found stands.
 */
const together = (first: DpdGroupLookup, second: DpdGroupLookup): DpdGroupLookup => async (number, context) => {
  const [one, other] = await Promise.allSettled([first(number, context), second(number, context)]);
  if (one.status === 'fulfilled') {
    return other.status === 'fulfilled' ? fillPartialAnswer('dpd-de', number, one.value, other.value) ?? one.value : one.value;
  }
  if (other.status === 'fulfilled') return other.value;
  throw [one.reason, other.reason].find((error: unknown) => !(error instanceof NotFoundError)) ?? one.reason;
};

// A unit's wall clocks are dated as its own lookup dates them, not on Germany's clock.
const adapterUnit = (factory: AdapterFactory): Unit => (environment) => {
  const unit = factory({ ...environment, recorder: NOOP_RECORDER });
  return async (number, context) => dateLocalClocks(unit.id, await unit.track({ number }, context), Date.now());
};

/**
 * DPD's other units with a source of their own that takes DPD parcel numbers, by the country code
 * DPD gives. Belgium's, the Netherlands' and Switzerland's read the group's guest service.
 */
const UNITS: Readonly<Record<string, Unit>> = {
  AT: adapterUnit(dpdAt), IE: adapterUnit(dpdIe), PL: adapterUnit(dpdPl),
  // DPD UK's API by direct requests, without the browser recovery its adapter can use.
  GB: ({ fetcher, userAgent }) => {
    const tracker = new DpdUkTracker({ fetcher, userAgent });
    return async (number, context) => dateLocalClocks('dpd-uk', await tracker.fetch(number, context), Date.now());
  },
  // Keep the foreign-unit handoff HTTP-only even when Portugal's adapter can recover in a browser.
  PT: ({ fetcher, userAgent }) => {
    const tracker = new DpdPtTracker({ fetcher, userAgent, points: sharedDpdPtPoints({ fetcher, userAgent }) });
    return async (number, context) => dateLocalClocks('dpd-pt', await tracker.fetch(number, context), Date.now());
  },
  // DPD France's page by a direct request, without the browser service its adapter can use, and
  // Chronopost, which delivers part of the group's parcels in France and answers their DPD number.
  // A direct request to the page usually meets a challenge.
  FR: ({ fetcher, userAgent }) => {
    const page = new DPDFranceTracker({ fetcher });
    const chronopost = new ChronopostTracker({ fetcher, userAgent });
    return together((number, context) => page.fetch(number, context), (number, context) => chronopost.fetch(number, context));
  },
  // SEUR, the group's network in Spain, whose lookup finds a parcel by its DPD number.
  ES: adapterUnit(seur),
  // BRT, the group's network in Italy, tracks a parcel DPD brings under the same fourteen digits. Its
  // tracker alone: the partner its adapter adds is the group's service, which this step asks already.
  IT: ({ fetcher, userAgent }) => {
    const tracker = new BrtTracker({ fetcher, userAgent });
    return async (number, context) => dateLocalClocks('brt', await tracker.fetch(number, context), Date.now());
  },
};

/**
 * The units asked above without the browser service their own adapters use. When DPD's milestones
 * alone place a parcel on the delivery side in one of these countries, the answer names that unit as
 * its delivery carrier, so a consumer can follow the parcel with the unit's adapter: DPD France's
 * page holds the depot scans, places and reasons the milestones leave out, which the universal
 * providers did not hold either.
 */
const BROWSER_UNITS: Readonly<Record<string, string>> = { FR: 'dpd-fr', PT: 'dpd-pt', GB: 'dpd-uk' };

/** A unit relays DPD's scan at its second; a provider can drop the seconds. */
const SAME_SCAN_MS = 60_000;
/** The group's current status, which its milestones after the unit's newest scan carry. */
const GROUP_STATE = ['status', 'current_stage', 'current_stage_source', 'last_status_text', 'last_update', 'last_update_local', 'provider_code'] as const;

/**
 * A unit's history with the group's milestones dated after its newest scan, under the group's
 * status, or null when the group has none later or a clock states no offset. A unit relays DPD's
 * scans after DPD's milestones show them: its history with DPD's newer milestones keeps the unit's
 * rows and words from one lookup to the next, where the milestones alone would replace them.
 */
function withNewerMilestones(unit: CarrierResult, group: CarrierResult): CarrierResult | null {
  const clocks = (unit.events ?? []).map((event) => explicitOffsetTime(event.time)?.timestamp);
  if (!clocks.length || clocks.includes(undefined)) return null;
  const newest = Math.max(...clocks as number[]);
  const later: CarrierEvent[] = [];
  for (const event of group.events ?? []) {
    const clock = explicitOffsetTime(event.time)?.timestamp;
    if (clock === undefined) return null;
    if (clock > newest + SAME_SCAN_MS) later.push(event);
  }
  if (!later.length) return null;
  const answer: CarrierResult = { ...unit, events: [...later, ...(unit.events ?? [])] };
  for (const field of GROUP_STATE) {
    if (group[field] === undefined) delete answer[field];
    else Object.assign(answer, { [field]: group[field] });
  }
  return answer;
}

/**
 * A parcel the German tiers place in another country, from DPD's group-wide
 * guest service and, when the country's unit has a source of its own, that
 * unit, asked together: the unit's history when it holds more scans and is not behind the
 * group's milestones, with those dated after its newest scan when it is behind, else the
 * milestones. Either answers when the other fails. The German tiers know the parcel, so when
 * neither holds it their own reply stands, and without one the lookup is inconclusive.
 */
export function trackAbroad(group: DpdGroupLookup, units: Readonly<Record<string, DpdGroupLookup>>): DPDAbroad {
  return async (number, country, context, reply) => {
    const unit = Object.hasOwn(units, country) ? units[country] : undefined;
    const [shared, own] = await Promise.allSettled([group(number, context), ...(unit ? [unit(number, context)] : [])]);
    if (shared.status === 'fulfilled') {
      const read = own?.status === 'fulfilled' ? own.value : undefined;
      const caughtUp = read && withNewerMilestones(read, shared.value);
      const filled = read && (fillPartialAnswer('dpd-de', number, shared.value, read)
        ?? (caughtUp ? fillPartialAnswer('dpd-de', number, shared.value, caughtUp) : null));
      if (!filled) return shared.value;
      // The unit read the parcel itself: the delivery carrier the group's milestones name is no one left to follow.
      if (filled.delivery_carrier === undefined || read.delivery_carrier !== undefined) return filled;
      const answer = { ...filled };
      delete answer.delivery_carrier;
      return answer;
    }
    if (own?.status === 'fulfilled') return own.value;
    if (reply && [shared.reason, own?.reason].every((error: unknown) => error === undefined || error instanceof NotFoundError)) return reply;
    throw [shared.reason, own?.reason].find((error: unknown) => error !== undefined && !(error instanceof NotFoundError))
      ?? new IndeterminateError('DPD Germany', 'DPD did not find the parcel it places in another country');
  };
}

/** Germany reads the German app's service, then the guest protocol with its own business-unit selector. */
export const adapter: AdapterFactory = (environment) => {
  // The process's session, which DPD Switzerland shares.
  const service = sharedDpdAppService(environment);
  const app = new DpdDeAppClient({ service });
  // DPD's guest service answers for the whole group; Belgium's unit asks it alone, as for DPD Ireland.
  const group = new DPDTracker({ country: 'BE', fetcher: environment.fetcher, userAgent: environment.userAgent, handsTo: BROWSER_UNITS });
  const units = Object.fromEntries(Object.entries(UNITS).map(([country, unit]) => [country, unit(environment)]));
  const tracker = new DPDTracker({
    country: 'DE',
    fetcher: environment.fetcher,
    recorder: environment.recorder,
    userAgent: environment.userAgent,
    app: {
      run: (number, { signal, stop, timeoutMs, leads, postcode, waiting }) => app.track(number, {
        signal, stop, timeoutMs, postcode, waiting, sessionWaitMs: leads ? Math.max(0, timeoutMs - GUEST_RESERVE_MS) : timeoutMs,
      }),
      // Each service has its own host, limits and outages, so either answers when
      // the other fails. Both read the same parcel: neither can place another
      // country's delivery in Germany, nor find a parcel the guest API does not know.
      recovers: error => carrierErrorKind(error) !== 'not_found' && !(error instanceof DpdOtherCountryError),
    },
    abroad: trackAbroad((number, context) => group.fetch(number, '', context), units),
    // The guest API, which a lookup with the postcode asks first, names the shop a parcel waits at without its address.
    shops: service,
  });
  return {
    id: 'dpd-de', recordsSteps: true, steps: ['app', 'direct', 'abroad'],
    // Both services asked in English, which the map reads, with the scans worded for the reader (`dpdDeWorded`).
    track: async (input, context) => dpdDeWorded(await tracker.fetch(input.number, input.postcode ?? '', context), readerLanguage(input, DPD_DE_LANGUAGES) ?? 'en'),
    // The guest API's current country, as for Switzerland: the app's session takes too long to open.
    recognize: async (number, context) => ({ known: await tracker.recognizes(number, context) }),
  };
};

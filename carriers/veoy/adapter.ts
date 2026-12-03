import { accepted, recognizeFromLookup, type AdapterFactory, type TrackingContext } from '../../core/adapter/index.js';
import { ChallengeError, RateLimitedError, SchemaError, TransportError } from '../../core/errors/index.js';
import type { CarrierResult } from '../../core/result/index.js';
import { runSteps } from '../../core/runner/index.js';
import { firstAttemptMs, networkRetryStep } from '../../core/runner/networkRetry.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { decodeText, fetchBounded, userAgentOf } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';
import {
  CARRIER, normalizeVeoyNumber, parseVeoyConsignment, parseVeoyEvents, parseVeoyTenant, PROVIDER, VEOY_MAX_BYTES,
} from './parser.js';

/** SmartSys Track and Trace, the OutSystems app that serves Veøy's public tracking page. */
const APP = 'https://login.smartsys.no/smartTrackAndTrace';
export const TENANT_GUID = 'ad936210-03b6-4ca7-9776-a491c03d4ba6';
export const PAGE = `${APP}/PublicTrackAndTrace?TenantGUID=${TENANT_GUID}`;
const SERVICES = `${APP}/screenservices/smartTrackAndTrace/MainFlow`;
export const TENANT_URL = `${SERVICES}/Block_PublicTrackAndTrace_Opt/ActionGetTenantFromGUID`;
export const SWITCH_URL = `${SERVICES}/Block_PublicTrackAndTrace_Opt/ActionDoSwitchTenant`;
export const SEARCH_URL = `${SERVICES}/Block_PublicTrackAndTrace_Opt/DataActionDataAction1`;
export const EVENTS_URL = `${SERVICES}/TrackAndTrackEvents_Opt/DataActionDataAction1`;
/**
 * The app's build and each action's API version, from the page's scripts. The app answers an older module version;
 * an action whose API version changed answers nothing and says so, which the parser reads as a changed app.
 */
const MODULE_VERSION = 'Jllt3OCMo3UfkBIztcHXHw';
const API_VERSIONS = {
  tenant: '_BZ37rRUqjNfysMSjusgPA',
  switch: '46WwmhL79D2aRJ7Js73_MQ',
  search: 'v4+J0rgoXMncitvBN9fPWg',
  events: 'SYOv0_ZP03L07u7pjWEOrg',
} as const;
const VIEW = 'MainFlow.PublicTrackAndTrace';
/**
 * The token OutSystems gives every anonymous visitor of a public app, in its runtime script and its nr2Users cookie;
 * the actions refuse a request without it.
 */
const ANONYMOUS_CSRF_TOKEN = 'T6C+9iB49TLra4jEsMeSckDMNhQ='; // gitleaks:allow
const REDIRECTS = [301, 302, 303, 307, 308];
const GONE = [404, 405, 410];
const DEFAULT_BUDGET_MS = 20_000;
// A firewall or bot check's page, which can come back with HTTP 200 or 403.
const BLOCKED = /<title>\s*(?:Just a moment|Attention Required|Access Denied|Request Rejected)|_cf_chl_opt|cf-turnstile|g-recaptcha|h-captcha|captcha/i;

/** A reply's JSON; a bot check's page in its place is a challenge, any other page a changed app. */
function jsonOf(bytes: Uint8Array): unknown {
  const body = decodeText(bytes, 'utf-8');
  try {
    return JSON.parse(body.replace(/^\uFEFF/, '')) as unknown;
  } catch (cause) {
    if (BLOCKED.test(body.slice(0, 64_000))) throw new ChallengeError(PROVIDER, "Veøy's tracker answered with a browser check", { cause });
    throw new SchemaError(PROVIDER, "Veøy's tracker answered with a page instead of JSON", { cause });
  }
}

/** The search block's screen variables, as the page sends them for a number in its link. */
const searchVariables = (number: string) => ({
  FoundConsignmentId: '0', SearchedPackageNo: '', PackageButtonGroupValue: 1, EventBlockHasOpenPopup: false, ShowNoMatchText: false,
  IsSearching: false, txt_Search: number, _txt_SearchInDataFetchStatus: 1, HideBackButton: true, _hideBackButtonInDataFetchStatus: 1,
  HideSearchFields: false, _hideSearchFieldsInDataFetchStatus: 1, IsPublicSearch: true, _isPublicSearchInDataFetchStatus: 1,
  TenantGUID: TENANT_GUID, _tenantGUIDInDataFetchStatus: 1,
});

class Tracker {
  constructor(private readonly options: { fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {}

  /** One action of the app, with the visitor's cookies; a missing route or a redirect is the app being unavailable. */
  private async call(url: string, apiVersion: string, body: Record<string, unknown>, cookies: string[], signal: AbortSignal,
    deadline: number): Promise<unknown> {
    const { response, bytes } = await fetchBounded(url, {
      method: 'POST',
      signal,
      headers: {
        Accept: 'application/json', 'Content-Type': 'application/json; charset=UTF-8', 'X-CSRFToken': ANONYMOUS_CSRF_TOKEN,
        'OutSystems-locale': 'no', Origin: 'https://login.smartsys.no', Referer: PAGE, 'User-Agent': userAgentOf(this.options.userAgent),
        ...(cookies.length ? { Cookie: cookies.join('; ') } : {}),
      },
      body: JSON.stringify({ versionInfo: { moduleVersion: MODULE_VERSION, apiVersion }, viewName: VIEW, ...body }),
    }, { provider: PROVIDER, fetcher: this.options.fetcher, maxBytes: VEOY_MAX_BYTES, redirect: 'manual',
      timeoutMs: Math.max(1, Math.floor(deadline - performance.now())), allowHttpStatuses: [...REDIRECTS, ...GONE, 403, 429] });
    if (response.status === 429) throw new RateLimitedError(PROVIDER);
    if (REDIRECTS.includes(response.status)) throw new TransportError(PROVIDER, "Veøy's tracker redirected a request", { status: response.status });
    if (GONE.includes(response.status)) throw new TransportError(PROVIDER, "Veøy's tracker is unavailable", { status: response.status });
    if (response.status === 403) {
      // OutSystems answers a token it does not take with its own error; anything else is a block in front of it.
      let payload: unknown;
      try {
        payload = JSON.parse(decodeText(bytes, 'utf-8'));
      } catch {
        payload = undefined;
      }
      if (isRecord(payload) && isRecord(payload.exception)) {
        throw new SchemaError(PROVIDER, "Veøy's tracker refused the anonymous visitor's token", { status: 403 });
      }
      throw new ChallengeError(PROVIDER, "Veøy's tracker refused the lookup", { status: 403 });
    }
    // The first action gives the visitor OutSystems' anonymous cookies, which the page sends with the next ones.
    for (const cookie of response.headers.getSetCookie?.() ?? []) {
      const pair = cookie.split(';', 1)[0]!.trim();
      const name = pair.split('=', 1)[0]!;
      if (/^[\w-]+=/.test(pair) && !cookies.some((kept) => kept.startsWith(`${name}=`))) cookies.push(pair);
    }
    return jsonOf(bytes);
  }

  /**
   * The page's steps for one number: Veøy's tenant from its GUID, the switch to that tenant, the search, and the
   * consignment's events.
   */
  private async read(number: string, signal: AbortSignal, timeoutMs: number): Promise<CarrierResult> {
    const deadline = performance.now() + timeoutMs;
    const cookies: string[] = [];
    const tenant = parseVeoyTenant(await this.call(TENANT_URL, API_VERSIONS.tenant, { inputParameters: { TenantGUID: TENANT_GUID } },
      cookies, signal, deadline));
    await this.call(SWITCH_URL, API_VERSIONS.switch, { inputParameters: { TenantId: tenant } }, cookies, signal, deadline);
    const found = parseVeoyConsignment(await this.call(SEARCH_URL, API_VERSIONS.search,
      { screenData: { variables: searchVariables(number) } }, cookies, signal, deadline), number);
    const events = await this.call(EVENTS_URL, API_VERSIONS.events, { screenData: { variables: {
      PackageButtonGroupValue: 1, FoundConsignmentId: found.consignmentId, _foundConsignmentIdInDataFetchStatus: 1,
      IsPackageSearch: found.isPackageSearch, _isPackageSearchInDataFetchStatus: 1, SearchedPackageNo: found.packageNo,
      _searchedPackageNoInDataFetchStatus: 1, IsPublicSearch: true, _isPublicSearchInDataFetchStatus: 1, ShowEventImages: false,
      _showEventImagesInDataFetchStatus: 1, FoundFreightOrderId: '0', _foundFreightOrderIdInDataFetchStatus: 1, FoundFreightLegId: '0',
      _foundFreightLegIdInDataFetchStatus: 1,
    } } }, cookies, signal, deadline);
    return parseVeoyEvents(events, found);
  }

  async fetch(raw: string, context: TrackingContext = {}): Promise<CarrierResult> {
    context.signal?.throwIfAborted();
    const number = normalizeVeoyNumber(raw);
    // A lookup that fails to reach the tracker, or hangs, gets one more try: the first gets half of the budget.
    return runSteps({ carrier: CARRIER, budgetMs: context.budgetMs ?? DEFAULT_BUDGET_MS, signal: context.signal,
      recorder: this.options.recorder ?? NOOP_RECORDER }, [
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(number, signal, firstAttemptMs(remainingMs)) },
      networkRetryStep(({ signal, remainingMs }) => this.read(number, signal, remainingMs)),
    ]);
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new Tracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: CARRIER, recordsSteps: true, steps: ['direct', 'retry'],
    track: (input, context) => tracker.fetch(input.number, context),
    // OutSystems' empty record is the tracker's answer for a number it does not hold: recognition reads it as unknown.
    recognize: (number, context) => recognizeFromLookup(() => tracker.fetch(number, context),
      () => accepted(() => normalizeVeoyNumber(number))),
  };
};

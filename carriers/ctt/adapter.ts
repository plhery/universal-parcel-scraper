
import { lookupBudget, type AdapterFactory, type LookupBudget, type TrackingContext } from '../../core/adapter/index.js';
import { IndeterminateError, InvalidInputError, MaintenanceError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import type { CarrierEvent, CarrierResult } from '../../core/result/index.js';
import { collectByDay } from '../../core/result/pickup.js';
import { runSteps } from '../../core/runner/index.js';
import { paused } from '../../core/runner/pause.js';
import { languageStageStatus, type ClassifiedStatus } from '../../core/status/index.js';
import { announcedReturn, onReturnLeg } from '../../core/status/returnLeg.js';
import { NOOP_RECORDER, type StepRecorder } from '../../core/telemetry/index.js';
import { isValidS10TrackingNumber } from '../../core/detection/index.js';
import { countryCode, countryTimeZone, explicitOffsetTime, isoTime } from '../../core/time/index.js';
import {
  clean,
  decodeText,
  escapeRegExp,
  fetchBounded,
  parseJsonBytes,
  userAgentOf,
} from '../../core/transport/index.js';
import { isRecord, type JsonObject } from '../../core/types.js';
import { agencyIntake, cttSiteZone, agencyZone, officeCountry, portugalZone } from './clock.js';
import { withoutSiteNumber } from './place.js';
import { readCttPoint } from './points.js';
import { classifyCttStatus } from './status.js';

// Protocol provenance:
// - Prior art (full session mechanics + vocabulary, verified step by step
//   below, MIT): https://github.com/ha-parcel-integrations/ha-ctt (api.py,
//   parcels.py, tests).
// - CTT's tracker is an OutSystems Reactive app, so there is ceremony: the
//   endpoint answers 403 Invalid Login to a cookie-less request while setting
//   the nr2Users session cookie on that same response (the 403 is the
//   bootstrap, not an error); every data action then needs the cookie plus an
//   X-CSRFToken derived from it, plus moduleVersion/apiVersion tokens that CTT
//   rotates on every frontend deploy (derived at runtime from keyless version
//   endpoints and the screen bundle — never pinned). A browser User-Agent is
//   mandatory (Cloudflare error 1010 otherwise).
// - Found:true carries ObjectEventsFromQuery; Found:false is
//   BOTH genuine unknown and backend outage, told apart only via the sibling
//   DataActionCheckIPLocked call (made solely on Found:false — a found parcel
//   already proves health).
// - StateId is the stable integer key (never the Portuguese State text); the
//   map lives in status.ts.
const BASE_URL = 'https://appserver.ctt.pt';
const SCREEN_PATH = '/CustomerArea/screenservices/CustomerArea/CustomerArea/PublicArea_Detail';
const VIEW_NAME = 'CustomerArea.PublicArea_Detail';
const TRACK_ACTION = 'DataActionGetObjectEventsByInputObjectCode';
const MAINTENANCE_ACTION = 'DataActionCheckIPLocked';
const MODULE_VERSION_URL = `${BASE_URL}/CustomerArea/moduleservices/moduleversioninfo`;
const SCREEN_SCRIPT_PATH = '/CustomerArea/scripts/CustomerArea.CustomerArea.PublicArea_Detail.mvc.js';
const BROWSER_USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36';
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 2_000_000;
const MAX_SCRIPT_BYTES = 2_000_000;
const MAX_EVENTS_TO_RETURN = 100;
/** The pauses before a shipment CTT answers not found is asked again. */
const RECHECK_PAUSES_MS = [1_000, 2_000];
/** What a recheck needs left of the budget once its pause is over. */
const RECHECK_MIN_MS = 2_000;
/** The most a waiting parcel's answer waits for its point's address. */
const POINT_TIMEOUT_MS = 3_000;
/** What is left of the budget to give the answer once that wait is over. */
const POINT_RESERVE_MS = 500;

interface CttSession {
  cookie: string;
  csrfToken: string;
}

/** A CTT maintenance window: the backend is up but refuses to answer lookups. */
export class CttMaintenanceError extends MaintenanceError {
  constructor() {
    super('CTT', 'CTT tracking is temporarily unavailable');
    this.name = 'CttMaintenanceError';
  }
}

/** The OutSystems ceremony broke down (session, version tokens, body shape). */
export class CttApiError extends IndeterminateError {
  constructor(detail: string) {
    super('CTT', `CTT tracking request failed: ${detail}`);
    this.name = 'CttApiError';
  }
}

export function normalizeCttTrackingNumber(raw: string): string {
  // A checksum-valid S10 number: CTT's own, ending in PT, or mail from abroad
  // under the number its origin post gave it, which CTT's tracker also looks up.
  const value = raw.toLocaleUpperCase('en-US').replace(/[\s.-]/g, '');
  if (!/^[A-Z]{2}\d{9}[A-Z]{2}$/.test(value) || !isValidS10TrackingNumber(value)) {
    throw new InvalidInputError('CTT', 'CTT tracking requires a valid 13-character S10 number');
  }
  return value;
}

export function cttTrackingUrl(rawTrackingNumber: string): string {
  // Legacy objectSearch page: the address users recognise, stable across
  // appserver host changes, and the one CTT itself links from its site.
  const url = new URL('https://www.ctt.pt/feapl_2/app/open/objectSearch/objectSearch.jspx');
  url.searchParams.set('objects', normalizeCttTrackingNumber(rawTrackingNumber));
  return url.toString();
}

function sessionFromSetCookie(response: Response): CttSession | null {
  const getSetCookie = typeof response.headers.getSetCookie === 'function'
    ? response.headers.getSetCookie.bind(response.headers)
    : null;
  const rawCookies = getSetCookie ? getSetCookie() : [];
  const header = rawCookies.find((value) => value.startsWith('nr2Users='))
    ?? response.headers.get('set-cookie') ?? '';
  const value = /^nr2Users=([^;]*)/.exec(header)?.[1] ?? '';
  if (!value) return null;
  // Decoded shape: crf=<TOKEN>;uid=0;unm= — the crf field is the CSRF token.
  const csrfToken = /crf=([^;]+)/.exec(decodeURIComponent(value))?.[1] ?? '';
  if (!csrfToken) return null;
  return { cookie: `nr2Users=${value}`, csrfToken };
}

/** UPU events a destination post records: from arrival at its office of exchange to delivery. */
const DESTINATION_EVENT = /^(?:EM[D-I]|ED[A-H])$/;
/** UPU events an origin post records: from posting to dispatch from its office of exchange. */
const ORIGIN_EVENT = /^(?:EM[A-C]|EX[A-DX])$/;
/** Stages a scan from the return's arrival back at the origin takes as part of the trip back. */
const RETURN_TRIP = new Set(['accepted', 'in_transit', 'out_for_delivery', 'ready_for_pickup', 'delivered']);
const RETURNED: ClassifiedStatus = { status: 'exception', stage: 'returned' };
const WALL_CLOCK = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,3})?(?:Z|\+00:?00)?$/i;

/** A scan's wall clock read as UTC, only to compare it with another's. */
function wallMillis(value: unknown): number {
  const wall = WALL_CLOCK.exec(typeof value === 'string' ? value.trim() : '')?.[1];
  return wall ? Date.parse(`${wall}Z`) : Number.NaN;
}

/**
 * A scan's clock. CTT's Z is no offset: the digits are the wall clock where
 * the scan happened (see clock.ts). That is the partner post's country
 * (`partner`) for its scans: the destination's on a parcel bound abroad, the
 * origin's on mail from abroad. A location naming an office of exchange in
 * Portugal or one of the parcel's `countries`, or a site of CTT's, overrides
 * it: a parcel returned to its origin arrives at the origin's office. Portugal's
 * clock applies otherwise. In a country with
 * several zones the scan keeps CTT's Z, the last guess: hours off, but the
 * reply keeps its instant. Only a wall clock sent with no Z stays a wall time
 * there. Any other offset is taken as sent.
 */
function scanClock(value: unknown, location: string, partner: string | null, countries: readonly (string | null)[], intakeZone: string | null):
  { time?: string; local_time?: string; timestamp: number } | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  const wall = WALL_CLOCK.exec(raw)?.[1];
  if (!wall) {
    const time = explicitOffsetTime(raw);
    return time ? { time: time.iso, timestamp: time.timestamp } : null;
  }
  const zone = cttSiteZone(location, countries) ?? intakeZone
    ?? (partner ? countryTimeZone(partner) : portugalZone(location));
  const placed = zone ? isoTime(wall, zone) : null;
  if (placed) return { time: placed.iso, timestamp: placed.timestamp };
  const labelled = explicitOffsetTime(raw);
  if (labelled) return { time: labelled.iso, timestamp: labelled.timestamp };
  const read = Date.parse(`${wall}Z`);
  return Number.isFinite(read) ? { local_time: wall, timestamp: read } : null;
}

/**
 * The recipient's address as the record writes it, "1 Example Street, 1000-001 Lisboa":
 * a Portuguese postcode and its town after the last comma go on a line of their own.
 */
function addressOf(value: unknown): string {
  const address = clean(value, 300);
  const comma = address.lastIndexOf(',');
  const town = comma < 0 ? '' : address.slice(comma + 1).trim();
  return /^\d{4}-\d{3}\s/.test(town) && address.slice(0, comma).trim() ? `${address.slice(0, comma).trim()}\n${town}` : address;
}

/** Why a scan went as it did, "O destinatário não atendeu.", which the tracker shows instead of the place. */
function reasonOf(rawEvent: JsonObject): string {
  return [rawEvent.Reason, rawEvent.Situation].map((part) => clean(part, 200)).filter(Boolean).join(' ');
}

/** The state "Cancelado", which the map reads by its wording alone. */
const CANCELLED = 3;

/** The state "Em devolução": CTT sends the parcel back to its sender. */
const SENT_BACK = 6;

/** The state "Em espera": the parcel waits where it is. */
const ON_HOLD = 8;

/** The states of a parcel left for its recipient to collect, and of one delivered. */
const TO_RECIPIENT: ReadonlySet<string> = new Set(['14', '12']);

/**
 * The record of a parcel's data, which the office that files it can send while the parcel is still abroad: CTT Express's
 * names its customs hall in Madrid days before the parcel lands there.
 */
const DATA_RECORD = /^a informação sobre o envio foi recebida\b/i;

/** The scans of state 14 whose place is the shop or the locker the parcel waits at. */
const AT_POINT = /disponível para levantamento|cacifo/i;

const HEADED_TO_POINT: ClassifiedStatus = { status: 'in_transit', stage: 'in_transit' };

/**
 * Whether a scan of state 14 is at one of CTT's operations centres: "Chegou ao ponto de entrega." there, after a missed
 * delivery, is the parcel leaving for the shop, which receives it up to a day later.
 */
function headedToPoint(stateId: number, description: string, location: string): boolean {
  return stateId === 14 && /^chegou ao ponto de entrega\b/i.test(description) && /\bcentro operacional\b|\(CO\)|\bC\.O\.(?!\S)/i.test(location);
}

/** The last day CTT keeps a parcel at its point, or nothing for the platform's empty date, 1900-01-01. */
const withdrawalDay = (value: unknown) => /^20\d{2}-/.test(clean(value, 32)) ? value : undefined;

export function parseCttTrackingResponse(payload: unknown, trackingNumber: string): CarrierResult {
  const requested = normalizeCttTrackingNumber(trackingNumber);
  if (!isRecord(payload)) throw new SchemaError('CTT', 'CTT returned an invalid tracking response');
  const data = isRecord(payload.data) ? payload.data : null;
  if (!data) throw new SchemaError('CTT', 'CTT returned an invalid tracking response');
  const record = data.ObjectEventsFromQuery;
  if (!isRecord(record)) throw new SchemaError('CTT', 'CTT returned an invalid tracking response');
  const returned = clean(record.ObjectCode, 64).toLocaleUpperCase('en-US').replace(/[\s.-]/g, '');
  if (!returned) throw new SchemaError('CTT', 'CTT did not return a shipment identifier');
  if (returned !== requested) throw new SchemaError('CTT', 'CTT returned a different shipment');
  const rawEvents = record.Events;
  const eventsList = isRecord(rawEvents) && Array.isArray(rawEvents.List) ? rawEvents.List : null;
  if (eventsList === null) throw new SchemaError('CTT', 'CTT returned invalid tracking history');
  // The parcel's countries are read: the recipient's, to tell a parcel bound
  // abroad, and the origin's on mail from abroad, the sender's country or else
  // the one whose post issued the number. The recipient's name and address, or
  // the town alone, and the sender's name are read as the record gives them; the
  // sender's contacts are not. Once CTT sends the parcel back, the recipient's
  // fields name the sender, so no name is read.
  const rows = eventsList.filter(isRecord).slice(0, 500);
  const sentBack = rows.some(row => row.StateId === SENT_BACK);
  const name = sentBack ? '' : clean(record.Recipient, 120);
  const address = sentBack ? '' : addressOf(record.RecipientAddress) || clean(record.RecipientPostalCodeAndTown, 120);
  const shop = sentBack ? '' : clean(record.Sender, 120);
  const recipient = sentBack ? null : countryCode(record.RecipientCountryCode);
  const destination = recipient && recipient !== 'ZZ' ? recipient : null;
  const abroad = destination !== 'PT' ? destination : null;
  const addressee = { ...(destination ? { destination_country: destination } : {}), ...(shop ? { sender_name: shop } : {}), ...(name ? { receiver_name: name } : {}),
    ...(address ? { receiver_address: address } : {}) };
  const sender = clean(record.SenderCountryCode, 8).toUpperCase();
  const origin = requested.endsWith('PT') ? null : /^[A-Z]{2}$/.test(sender) && sender !== 'PT' ? sender : requested.slice(-2);
  // A parcel CTT Express hands over in Spain: the scans at its agencies and
  // towns, and the acceptance CTT records with no place as the parcel reaches
  // one, are on Spain's clock (clock.ts).
  const agencyScans = rows.map(row => ({ at: wallMillis(row.DateTime), zone: agencyZone(clean(row.Local, 160), [abroad, origin]) }));
  // A site where the destination's post has a scan of its own is in that country: the site's other scans can carry codes of
  // CTT's own steps.
  const sitesAbroad = new Set(rows.filter(row => abroad && DESTINATION_EVENT.test(clean(row.EventCode, 8))).map(row => clean(row.Local, 160)).filter(Boolean));
  const parsed: Array<{ event: CarrierEvent; classified: ClassifiedStatus | undefined; timestamp: number; index: number; back: boolean; row: JsonObject }> = [];
  const seen = new Set<string>();
  rows.forEach((rawEvent, index) => {
    const stateId = typeof rawEvent.StateId === 'number' ? rawEvent.StateId : Number.NaN;
    const description = clean(rawEvent.Event, 500) || clean(rawEvent.State, 200);
    const location = clean(rawEvent.Local, 160);
    const code = clean(rawEvent.EventCode, 8);
    const partner = abroad && (DESTINATION_EVENT.test(code) || sitesAbroad.has(location)) ? abroad : origin && ORIGIN_EVENT.test(code) ? origin : null;
    const at = wallMillis(rawEvent.DateTime);
    const intakeZone = location ? null : agencyIntake(at, agencyScans);
    const clock = scanClock(rawEvent.DateTime, location, partner, [abroad, origin], intakeZone);
    if (!clock || !description) return;
    const identity = `${clock.time ?? clock.local_time}\u0000${description}\u0000${Number.isSafeInteger(stateId) ? stateId : ''}`;
    if (seen.has(identity)) return;
    seen.add(identity);
    const classified = headedToPoint(stateId, description, location) ? HEADED_TO_POINT : classifyCttStatus(stateId, description);
    const reason = classified && stateId !== CANCELLED ? reasonOf(rawEvent) : '';
    parsed.push({
      // Local mixes depot codes and point names (operational locations, kept
      // coarse), a site's number and kind before its name left out. Bare
      // numbers, such as the Spanish post office code on the acceptance CTT
      // relays from Correos, name no place, and the data record's is the office
      // that filed it.
      // An unmapped state keeps no stage: the sync classifies the wording and
      // records where the stage came from instead of assuming movement here.
      event: {
        ...(clock.time ? { time: clock.time } : { local_time: clock.local_time }),
        location: /^\d[\d ]*$/.test(location) || DATA_RECORD.test(description) ? '' : withoutSiteNumber(location),
        description: [description, reason].filter(Boolean).join(' '),
        ...(classified ? { stage: classified.stage } : {}),
        ...(Number.isSafeInteger(stateId) ? { provider_code: String(stateId) } : {}),
      },
      classified: classified ?? undefined,
      timestamp: clock.timestamp,
      index,
      row: rawEvent,
      // Mail from abroad arriving at an office of exchange of the country it
      // came from is a return back at its origin.
      back: Boolean(origin && !abroad && DESTINATION_EVENT.test(code) && officeCountry(location) === origin),
    });
  });
  parsed.sort((left, right) => right.timestamp - left.timestamp || left.index - right.index);
  // Put on hold right after a failed visit, the parcel has not moved: the visit stands until it does.
  const staged = parsed.filter((item) => item.classified);
  for (let index = staged.length - 2; index >= 0; index -= 1) {
    const item = staged[index]!;
    const before = staged[index + 1]!.classified!;
    if (item.row.StateId !== ON_HOLD || before.stage !== 'failed_attempt') continue;
    item.classified = before;
    item.event = { ...item.event, stage: before.stage, stage_source: 'none' };
  }
  // From the arrival back at the origin on, the scans are the trip back to the sender: a movement
  // or a delivery among them is the return, not a delivery to the recipient.
  const arrivedBack = parsed.map((item) => item.back).lastIndexOf(true);
  for (const item of parsed.slice(0, arrivedBack + 1)) {
    const trip = RETURN_TRIP.has(item.classified?.stage ?? '');
    if (trip) item.classified = RETURNED;
    item.event = { ...item.event, ...(trip ? { stage: 'returned' } : {}), provider_leg: 'return' };
  }
  // From state 6 on, the scans are the way back too, until the parcel waits for
  // its recipient or is delivered: CTT can still hand over one it was sending back.
  const wayBack = announcedReturn(staged.map(({ event }) => event), {
    starts: (event) => event.provider_code === String(SENT_BACK), toRecipient: (event) => TO_RECIPIENT.has(event.provider_code ?? '') });
  for (const item of staged.slice(0, wayBack?.start ?? 0)) {
    // The carrier that takes the parcel back registers it again: it is no new parcel.
    const back = onReturnLeg(item.classified!.stage === 'registered' ? 'in_transit' : item.classified!.stage);
    item.classified = { stage: back.stage, status: languageStageStatus(back.stage) };
    item.event = { ...item.event, ...back };
  }
  const events = parsed.slice(0, MAX_EVENTS_TO_RETURN).map(({ event }) => event);
  const latest = parsed.find((item) => item.classified);
  if (!latest) {
    return {
      status: 'unknown',
      last_status_text: events[0]?.description ?? 'Tracking information received',
      last_update: events[0]?.time ?? null,
      ...(events[0]?.local_time ? { last_update_local: events[0].local_time } : {}),
      expected_delivery: null,
      ...addressee,
      events,
    };
  }
  // Who received a delivered parcel, on its delivery scan. "RECETOR COM PIN" is whoever gave the PIN CTT sent the recipient.
  const receptor = latest.classified!.status === 'delivered' ? clean(latest.row.ReceptorName, 120).replace(/^recetor com pin$/i, 'Recipient') : '';
  // Where a parcel waits and until when, on the scan that says so: the tracker reads "Local até 5 Janeiro".
  const stage = latest.classified!.stage;
  const point = stage === 'ready_for_pickup' && AT_POINT.test(clean(latest.row.Event, 500)) ? latest.event.location : '';
  return {
    status: latest.classified!.status,
    current_stage: latest.classified!.stage,
    last_status_text: latest.event.description,
    last_update: latest.event.time ?? null,
    ...(latest.event.local_time ? { last_update_local: latest.event.local_time } : {}),
    expected_delivery: null,
    ...addressee,
    ...(receptor ? { signed_by: receptor } : {}),
    ...(point ? { pickup_point: point } : {}),
    ...collectByDay(stage, withdrawalDay(latest.row.WithdrawalDate)),
    events,
  };
}

export class CttTracker {
  readonly timeoutMs: number;
  readonly fetcher: typeof fetch | undefined;
  private readonly userAgent: string;
  private readonly recorder: StepRecorder;
  private moduleVersion: string | null = null;
  private apiVersions = new Map<string, string>();
  private screenScript: string | null = null;

  constructor(options: { timeoutMs?: number; fetcher?: typeof fetch; recorder?: StepRecorder; userAgent?: string } = {}) {
    this.userAgent = userAgentOf(options.userAgent);
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetcher = options.fetcher;
    this.recorder = options.recorder ?? NOOP_RECORDER;
    if (!Number.isFinite(this.timeoutMs) || this.timeoutMs <= 0) {
      throw new TypeError('CTT timeout must be positive');
    }
  }

  async fetch(rawTrackingNumber: string, context: TrackingContext = {}): Promise<CarrierResult> {
    const trackingNumber = normalizeCttTrackingNumber(rawTrackingNumber);
    return runSteps({ carrier: 'ctt', budgetMs: context.budgetMs ?? this.timeoutMs, signal: context.signal, recorder: this.recorder }, [
      // The session bootstrap and the version-token refresh are part of the direct call: they never change the transport.
      { id: 'direct', run: ({ signal, remainingMs }) => this.read(trackingNumber, lookupBudget({ signal, budgetMs: remainingMs }, remainingMs), true) },
      // CTT answers Found:false at random for a shipment it holds, and finds it a second or a few later. Only a
      // shipment found replaces the not-found; the recheck's other failures leave it.
      { id: 'recheck', recovers: (error) => error instanceof NotFoundError, run: async ({ signal, remainingMs, previousError }) => {
        const budget = lookupBudget({ signal, budgetMs: remainingMs }, remainingMs);
        for (const pause of RECHECK_PAUSES_MS) {
          if (budget.remainingMs() < pause + RECHECK_MIN_MS || !await paused(pause, signal)) break;
          try {
            return await this.read(trackingNumber, budget, false);
          } catch (error) {
            context.signal?.throwIfAborted();
            if (!(error instanceof NotFoundError)) break;
          }
        }
        throw previousError;
      } },
    ]);
  }

  /** One reading of the shipment; a negative one checks for CTT's maintenance when `verified` asks it to. */
  private async read(trackingNumber: string, budget: LookupBudget, verified: boolean): Promise<CarrierResult> {
    const payload = await this.callAction(TRACK_ACTION, {
      ObjectCodeInput: trackingNumber,
      SearchInput: trackingNumber,
      IsFromPublicArea: true,
      IPClient: '',
    }, null, true, true, budget);
    const record = isRecord(payload.data) ? payload.data.ObjectEventsFromQuery : undefined;
    if (!isRecord(record) || typeof record.Found !== 'boolean') {
      throw new CttApiError('missing shipment Found flag');
    }
    if (!record.Found) {
      // Found:false is both genuine unknown and backend outage: a found parcel
      // already proves health, so the sibling check runs solely on negatives.
      if (verified && await this.isMaintenance(budget)) throw new CttMaintenanceError();
      throw new NotFoundError('CTT');
    }
    return this.withAddress(parseCttTrackingResponse(payload, trackingNumber), budget);
  }

  /** The answer with the address of the point it waits at, which the tracker only names; without one the name stands. */
  private async withAddress(result: CarrierResult, budget: LookupBudget): Promise<CarrierResult> {
    if (!result.pickup_point) return result;
    const named = await readCttPoint(result.pickup_point, { signal: budget.signal, userAgent: this.userAgent, fetcher: this.fetcher,
      timeoutMs: Math.min(POINT_TIMEOUT_MS, budget.remainingMs() - POINT_RESERVE_MS) }).catch(() => undefined);
    return named ? { ...result, pickup_point: named } : result;
  }

  private async isMaintenance(budget: LookupBudget): Promise<boolean> {
    const payload = await this.callAction(MAINTENANCE_ACTION, {}, null, true, true, budget);
    const data = isRecord(payload.data) ? payload.data : {};
    if (typeof data.IsMaintenance !== 'boolean') throw new CttApiError('missing maintenance flag');
    return data.IsMaintenance === true;
  }

  private async callAction(
    action: string,
    variables: Record<string, unknown>,
    session: CttSession | null,
    retrySession: boolean,
    retryVersion: boolean,
    budget: LookupBudget,
  ): Promise<{ data?: unknown; versionInfo?: unknown } & Record<string, unknown>> {
    const apiVersion = await this.ensureApiVersion(action, budget);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json; charset=UTF-8',
      'User-Agent': BROWSER_USER_AGENT,
    };
    if (session) {
      headers.Cookie = session.cookie;
      headers['X-CSRFToken'] = session.csrfToken;
    }
    const { response, bytes } = await fetchBounded(`${BASE_URL}${SCREEN_PATH}/${action}`, {
      method: 'POST',
      signal: budget.signal,
      headers,
      body: JSON.stringify({
        versionInfo: { moduleVersion: this.moduleVersion, apiVersion },
        viewName: VIEW_NAME,
        screenData: { variables },
      }),
    }, {
      provider: 'CTT tracking',
      timeoutMs: Math.min(this.timeoutMs, budget.remainingMs()),
      maxBytes: MAX_RESPONSE_BYTES,
      retryTransient: true,
      deadline: budget.deadline,
      allowHttpStatuses: [403],
      fetcher: this.fetcher,
    });
    if (response.status === 403) {
      const bootstrapped = sessionFromSetCookie(response);
      if (retrySession && bootstrapped) {
        return this.callAction(action, variables, bootstrapped, false, retryVersion, budget);
      }
      throw new CttApiError('anonymous session bootstrap failed');
    }
    const payload = parseJsonBytes(bytes, 'CTT tracking');
    if (!isRecord(payload)) throw new CttApiError('unexpected body (not a JSON object)');
    const versionInfo = isRecord(payload.versionInfo) ? payload.versionInfo : {};
    if ((versionInfo.hasModuleVersionChanged === true || versionInfo.hasApiVersionChanged === true) && retryVersion) {
      this.moduleVersion = null;
      this.screenScript = null;
      this.apiVersions.delete(action);
      return this.callAction(action, variables, session, retrySession, false, budget);
    }
    return payload;
  }

  private async ensureApiVersion(action: string, budget: LookupBudget): Promise<string> {
    const cached = this.apiVersions.get(action);
    if (cached !== undefined) return cached;
    await this.ensureModuleVersion(budget);
    const script = await this.ensureScreenScript(budget);
    const version = new RegExp(
      `callDataAction\\("${escapeRegExp(action)}",\\s*"[^"]*",\\s*"([^"]+)"`,
    ).exec(script)?.[1];
    if (!version) throw new CttApiError(`could not derive apiVersion for ${action}`);
    this.apiVersions.set(action, version);
    return version;
  }

  private async ensureModuleVersion(budget: LookupBudget): Promise<void> {
    if (this.moduleVersion !== null) return;
    const { bytes } = await fetchBounded(MODULE_VERSION_URL, {
      signal: budget.signal,
      headers: { Accept: 'application/json', 'User-Agent': BROWSER_USER_AGENT },
    }, {
      provider: 'CTT tracking',
      timeoutMs: Math.min(this.timeoutMs, budget.remainingMs()),
      maxBytes: MAX_RESPONSE_BYTES,
      retryTransient: true,
      deadline: budget.deadline,
      fetcher: this.fetcher,
    });
    const payload = parseJsonBytes(bytes, 'CTT tracking');
    const token = isRecord(payload) && typeof payload.versionToken === 'string' ? payload.versionToken : '';
    if (!token) throw new CttApiError('moduleversioninfo returned no versionToken');
    this.moduleVersion = token;
  }

  private async ensureScreenScript(budget: LookupBudget): Promise<string> {
    if (this.screenScript !== null) return this.screenScript;
    // The version token carries +/= characters: it must travel percent-encoded
    // or the manifest endpoint answers an unrelated shape.
    const manifestUrl = `${BASE_URL}/CustomerArea/moduleservices/moduleinfo?${encodeURIComponent(this.moduleVersion ?? '')}`;
    const manifest = await this.fetchJson(manifestUrl, budget);
    const versions = isRecord(manifest) && isRecord(manifest.manifest) && isRecord(manifest.manifest.urlVersions)
      ? manifest.manifest.urlVersions as Record<string, unknown>
      : {};
    const scriptToken = versions[SCREEN_SCRIPT_PATH];
    if (typeof scriptToken !== 'string' || !scriptToken) {
      throw new CttApiError("module manifest missing the screen script's version token");
    }
    const script = decodeText((await this.fetchBytes(`${BASE_URL}${SCREEN_SCRIPT_PATH}?${scriptToken}`, budget)).bytes);
    this.screenScript = script;
    return script;
  }

  private async fetchJson(url: string, budget: LookupBudget): Promise<unknown> {
    return parseJsonBytes((await this.fetchBytes(url, budget)).bytes, 'CTT tracking');
  }

  private async fetchBytes(url: string, budget: LookupBudget): Promise<{ bytes: Uint8Array }> {
    const { bytes } = await fetchBounded(url, {
      signal: budget.signal,
      headers: { Accept: 'application/json, text/plain, */*', 'User-Agent': BROWSER_USER_AGENT },
    }, {
      provider: 'CTT tracking',
      timeoutMs: Math.min(this.timeoutMs, budget.remainingMs()),
      maxBytes: MAX_SCRIPT_BYTES,
      retryTransient: true,
      deadline: budget.deadline,
      fetcher: this.fetcher,
    });
    return { bytes };
  }
}

export const adapter: AdapterFactory = (environment) => {
  const tracker = new CttTracker({ fetcher: environment.fetcher, recorder: environment.recorder, userAgent: environment.userAgent });
  return {
    id: 'ctt', recordsSteps: true, steps: ['direct', 'recheck'],
    track: (input, context) => tracker.fetch(input.number, context),
  };
};

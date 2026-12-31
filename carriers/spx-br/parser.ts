import { normalizeTrackingNumber } from '../../core/detection/index.js';
import { ChallengeError, IndeterminateError, InvalidInputError, NoHistoryError, NotFoundError, SchemaError } from '../../core/errors/index.js';
import { sinceLastMove } from '../../core/result/courier.js';
import { eventPoint, type CarrierEvent, type CarrierResult } from '../../core/result/index.js';
import { languageStageStatus, type Stage } from '../../core/status/index.js';
import { epochSecondsTime } from '../../core/time/index.js';
import { clean } from '../../core/transport/text.js';
import { isRecord } from '../../core/types.js';
import { isSpxHiddenMilestone, markSpxReturn } from '../spx-id/codes.js';
import { isSpxBrReturn, spxBrStage } from './status.js';

export const PROVIDER = 'SPX Express Brazil';
// A long cross-border history in Portuguese is under fifty kilobytes.
export const SPX_BR_MAX_BYTES = 1_000_000;
// BR, twelve digits and a final digit or letter: the numbers the tracker's links carry. A
// marketplace label follows one with SPXLM and eight digits, and the orders answer it whole.
const NUMBER = /^BR\d{12}[0-9A-Z](?:SPXLM\d{8})?$/;
// The label's SPXLM part typed alone, which neither lookup holds without the shipment number before it.
const LABEL_TAIL = /^SPXLM\d{8}$/;
// The order index's own count of parcels under the number: none.
const UNKNOWN = /GetLogisticOrderIndexMap[\s\S]*\bfind \[0\]/;
// The orders' answer for a number they do not hold, the parcel only the fleet feed may know, or none yet.
const NOT_HELD = /^not found spx order$/i;
const CODE = /^[A-Z0-9_]{1,16}$/;
const MAX_ROWS = 1000;
const MAX_EVENTS = 100;
// Scans at SPX's warehouses, forwarders, ports, hubs and sorting centres, on
// the way out and back, whose coordinates are the facility's. Those of a pickup,
// a delivery or the return to the seller are a person's, and are not read.
const FACILITY = /^F(?:[2-5]\d\d|67\d|680)$/;
// Wordings that name the centre, origin or port of their scan after a colon:
// "Seu pedido saiu do centro logístico: Cidade Exemplo - SP", and the arrival
// "O pedido chegou ao centro de : Cidade Exemplo - SP e segue para a próxima etapa.".
// A parcel waiting at an agency for its recipient names that agency's town the same way:
// "Pedido deve ser retirado na agência: Cidade Exemplo - SP".
const PLACED = [
  /^(.*\b(?:centro log[ií]stico|origem|porto de tr[âa]nsito))\s*:\s*([^:]*\S)$/i,
  /^(O pedido chegou ao centro) de\s*:\s*(\S.*?)( e segue para a próxima etapa\.?)$/i,
  /^(.*\bretirad[oa] na ag[êe]ncia)\s*:\s*([^:]*\S)$/i,
];
// The agency pickup, the one scan away from SPX's facilities whose wording names its place.
const AT_AGENCY = 'F601';
// The checks of Brazilian customs, whose finding the reply gives in the scan's reason.
const AT_CUSTOMS = new Set(['F366', 'F370', 'F380']);

// A posting names the town of the point where the seller dropped the parcel off after its
// wording: "Pedido postado Cidade Exemplo - SP".
const POSTED = /^(Pedido postado)\s+(\S.*\s-\s[A-Z]{2})$/i;

/** A posting's wording without the town of its drop-off point, and that town. */
export function spxBrPostedText(wording: string): { description: string; location: string } {
  const match = POSTED.exec(wording);
  return match ? { description: match[1]!, location: match[2]! } : { description: wording, location: '' };
}

// A parcel waiting at a centre for its vehicle names the centre's town in the middle of its wording, which keeps it:
// "… na área de transporte em Cidade Exemplo - SP aguardando veículo, …". The town of "a caminho do … em …" is the next one's.
const WAITS_IN = /\bna [áa]rea de transporte em\s+(\S.*?\s-\s[A-Z]{2})\s+aguardando ve[íi]culo\b/i;

/** A number for SPX Brazil's tracker; anything else is not one it issues. */
export function normalizeSpxBrNumber(raw: string): string {
  const number = raw.length <= 64 ? normalizeTrackingNumber(raw) : '';
  if (LABEL_TAIL.test(number)) {
    throw new InvalidInputError(PROVIDER, 'SPX Express Brazil tracks the shipment number printed before SPXLM on the label: BR, twelve digits and a final digit or letter');
  }
  if (!NUMBER.test(number)) throw new InvalidInputError(PROVIDER, 'SPX Express Brazil numbers are BR, twelve digits and a final digit or letter');
  return number;
}

/** The shipment number a number names: a label's first fifteen characters, which the replies give. */
export const spxBrShipment = (number: string): string => number.slice(0, 15);

// Who took the parcel: "Recebido por: …" after a delivery, or the bracketed
// name the tracker's pt-BR wording puts after "entregue a", which a partner
// carrier's delivery leaves empty. The wording keeps the name; its stage is
// read without it.
const RECEIVER = /\s*[.,;]?\s*\b(?:recebid[oa]|retirad[oa]|assinad[oa]) por\s*:[\s\S]*$/i;
const NAMED = /\b(entregue)\s+(?:a|ao|à|para)(?:\s+\[[^\]]*\][\s\S]*|\s*)$/i;
const UNNAMED = /\b(entregue)\s+(?:a|ao|à|para)\s*$/i;
const TAKEN_BY = /\b(?:(?:recebid[oa]|retirad[oa]|assinad[oa]) por\s*:\s*([^[\]]+)|entregue\s+(?:a|ao|à|para)\s+\[([^\]]*)\])/i;
// The bracketed name the fleet feed's lines put last after a delivery, in English as well.
const LAST_NAMED = /\s*\[([^\]]*)\]\s*$/;

function tidy(text: string): string {
  // A line whose template left its place empty ("está a caminho .") ends on a spaced stop or on "em" ("liberado para
  // separação em"), or has "de" before nothing ("seguirá de para o entregador").
  return clean(text, 500).replace(/[\s,;:]+$/, '').replace(/\s+\.$/, '.').replace(/\bseguirá de para o\b/i, 'seguirá para o')
    .replace(/\s+em$/i, '');
}

/** A scan's wording; a partner carrier's delivery that names no one loses its dangling "a". */
export function spxBrWording(text: string): string {
  return tidy(clean(text, 1000).replace(UNNAMED, '$1'));
}

/** A scan's wording without the name of whoever took the parcel, for its stage. */
export function spxBrStageWording(text: string): string {
  return tidy(clean(text, 1000).replace(RECEIVER, '').replace(NAMED, '$1')) || text;
}

/** Who took the parcel, as a delivery's wording names them, or an empty string. */
export function spxBrSigner(text: string): string {
  const match = TAKEN_BY.exec(text);
  const name = clean(match?.[1] ?? match?.[2] ?? '', 100).replace(/[\s.,;:]+$/, '');
  // A courier who types "entregue" ("delivered") as the receiver names nobody.
  return /\p{L}/u.test(name) && !/^entregue$/i.test(name) ? name : '';
}

/**
 * A facility scan's wording without the centre, origin or port it names, and
 * that place, so the wording reads the same from town to town.
 */
export function spxBrPlacedText(wording: string): { description: string; location: string } {
  for (const pattern of PLACED) {
    const match = pattern.exec(wording);
    if (match) return { description: match[1]!.trim() + (match[3] ?? ''), location: match[2]!.trim() };
  }
  return { description: wording, location: '' };
}

// Codes that carry no reason fill the reason too: "R00".
const NO_REASON = /^R\d+$/;

/** A failed delivery's wording with the courier's reason, which SPX gives beside it, as its fleet lines word one. */
function withReason(description: string, reason: string): string {
  return /\p{L}/u.test(reason) && !NO_REASON.test(reason) && !description.toLowerCase().includes(reason.toLowerCase())
    ? `${description.replace(/\.$/, '')}. Motivo: ${reason}` : description;
}

/** A customs scan's wording with what customs found, after a colon as SPX words some of them itself. */
function withFinding(description: string, finding: string): string {
  return /\p{L}/u.test(finding) && !NO_REASON.test(finding) && !description.toLowerCase().includes(finding.toLowerCase())
    ? `${description}: ${finding}` : description;
}

/** Whether a customs scan's wording is another one of the same scan with what customs found. */
export function isSpxBrFindingOf(code: string, wording: string, bare: string): boolean {
  return AT_CUSTOMS.has(code) && bare !== '' && wording.startsWith(`${bare}: `);
}

/** A failed delivery's wording without the reason `withReason` adds. */
export function spxBrUnreasoned(description: string): string {
  return description.replace(/\. Motivo: [^:]{1,120}$/, '');
}

/** An optional text field; anything but a string is a changed reply. */
function text(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') throw new SchemaError(PROVIDER, `SPX Express Brazil returned an invalid ${key}`);
  return value;
}

/** A scan and who took the parcel, when it is a delivery that names them. */
interface Scan { event: CarrierEvent; signer: string }

function projectRow(row: Record<string, unknown>): Scan | null {
  // The page leaves out the rows SPX flags hidden; its milestones among them stay.
  if (row.display_flag === 0 && !isSpxHiddenMilestone(row)) return null;
  const code = text(row, 'tracking_code').trim().toUpperCase();
  if (code && !CODE.test(code)) throw new SchemaError(PROVIDER, 'SPX Express Brazil returned an invalid tracking code');
  // A few scans have no line of their own; their English tracking name stands in.
  const line = spxBrWording(text(row, 'description')) || clean(text(row, 'tracking_name'), 200);
  if (!line) throw new SchemaError(PROVIDER, 'SPX Express Brazil returned a scan without wording');
  const description = AT_CUSTOMS.has(code) ? withFinding(line, clean(text(row, 'reason_desc'), 120)) : line;
  const clock = row.actual_time;
  const time = typeof clock === 'number' && Number.isSafeInteger(clock) && clock >= 1_000_000_000 && clock < 10_000_000_000
    ? epochSecondsTime(clock)?.iso : undefined;
  if (!time) throw new SchemaError(PROVIDER, 'SPX Express Brazil returned an invalid scan time');
  const facility = FACILITY.test(code);
  // The reply's place stands; a place named only in the wording stands in for it.
  const named = facility || code === AT_AGENCY ? spxBrPlacedText(description) : spxBrPostedText(description);
  const place = code !== AT_AGENCY && isRecord(row.current_location) ? row.current_location : null;
  const location = (place ? clean(text(place, 'location_name'), 120) : '') || clean(named.location || WAITS_IN.exec(description)?.[1], 120);
  const point = facility && place && location ? eventPoint(place.lat, place.lng) : null;
  const staged = spxBrStage(code, spxBrStageWording(named.description));
  const lineSigner = staged?.stage === 'delivered' ? spxBrSigner(named.description) : '';
  // The buyer's line adds who received the parcel, which the page's own line leaves out.
  const buyerLine = staged?.stage === 'delivered' && !lineSigner ? clean(text(row, 'buyer_description'), 500) : '';
  const buyerSigner = spxBrSigner(buyerLine);
  // The page words every failed delivery alike; the reply gives the courier's reason in its own field.
  const worded = staged?.stage === 'failed_attempt' ? withReason(named.description, clean(text(row, 'reason_desc'), 120)) : named.description;
  return { signer: lineSigner || buyerSigner, event: {
    time, ...(location ? { location } : {}), ...(point ? { point } : {}), description: worded,
    ...(buyerSigner ? { original_description: buyerLine } : {}),
    ...(code ? { provider_code: code } : {}),
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  } };
}

/** The recipient's name a reply gives, masked or not. */
function recipient(record: Record<string, unknown>, key: string): Pick<CarrierResult, 'receiver_name'> {
  const value = record[key];
  const name = typeof value === 'string' ? clean(value, 100) : '';
  return /\p{L}/u.test(name) ? { receiver_name: name } : {};
}

/** The refusal's codes, failing step and count, for the logs; none of the reply's own text. */
function refusal(retcode: number, message: unknown): string {
  const text = typeof message === 'string' ? message.slice(0, 2000) : '';
  const inner = /\bretcode:(-?\d{1,12})/.exec(text)?.[1];
  const step = /\bFuncName\[([A-Za-z]{1,80})\]/.exec(text)?.[1];
  const found = /\bfind \[(\d{1,6})\]/.exec(text)?.[1];
  return [`retcode ${retcode}${inner ? ` ${inner}` : ''}`, ...(step ? [`in ${step}`] : []), ...(found ? [`${found} found`] : [])].join(', ');
}

/**
 * The reply of the tracker's `get_order_info` for one number. A number SPX
 * does not know fails with the order index's count of none, which the page
 * reports as no result; any other failure is inconclusive. The tracking
 * object must name the number asked.
 */
export function parseSpxBr(payload: unknown, raw: string): CarrierResult {
  const number = normalizeSpxBrNumber(raw);
  if (!isRecord(payload) || typeof payload.retcode !== 'number') throw new SchemaError(PROVIDER, 'SPX Express Brazil returned an invalid envelope');
  if (payload.retcode !== 0) {
    if (typeof payload.message === 'string' && UNKNOWN.test(payload.message)) throw new NotFoundError(PROVIDER);
    if (typeof payload.message === 'string' && NOT_HELD.test(payload.message.trim())) {
      throw new IndeterminateError(PROVIDER, 'SPX Express Brazil\'s orders do not hold the number', { reason: 'portal_not_found' });
    }
    throw new IndeterminateError(PROVIDER, `SPX Express Brazil did not complete the lookup (${refusal(payload.retcode, payload.message)})`);
  }
  if (!isRecord(payload.data)) throw new SchemaError(PROVIDER, 'SPX Express Brazil returned no tracking data');
  const tracking = payload.data.sls_tracking_info;
  if (tracking === undefined || tracking === null) throw new NoHistoryError(PROVIDER);
  if (!isRecord(tracking) || typeof tracking.sls_tn !== 'string') throw new SchemaError(PROVIDER, 'SPX Express Brazil returned a shipment without its number');
  if (normalizeTrackingNumber(clean(tracking.sls_tn, 64)) !== spxBrShipment(number)) throw new IndeterminateError(PROVIDER, 'SPX Express Brazil answered for another shipment');
  const rows = tracking.records ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'SPX Express Brazil returned a shipment with invalid scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'SPX Express Brazil returned an oversized history');

  const scans: Scan[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'SPX Express Brazil returned an invalid scan');
    const scan = projectRow(row);
    if (scan) scans.push(scan);
  }
  const result = summarize(scans);
  return { ...result, ...agency(rows, result), ...recipient(tracking, 'receiver_name') };
}

/** The agency that holds the parcel for its recipient, or handed it over: its name and address, while it has not left it since. */
function agency(rows: readonly unknown[], { events = [], current_stage: stage }: CarrierResult): Pick<CarrierResult, 'pickup_point'> {
  if (stage !== 'ready_for_pickup' && stage !== 'delivered') return {};
  const last = sinceLastMove(events).find((event) => event.provider_code === AT_AGENCY || event.stage === 'out_for_delivery');
  if (last?.provider_code !== AT_AGENCY) return {};
  const row = rows.filter(isRecord).filter((scan) => scan.tracking_code === AT_AGENCY)
    .sort((a, b) => Number(b.actual_time) - Number(a.actual_time))[0];
  const place = isRecord(row?.current_location) ? row.current_location : {};
  const point = [clean(text(place, 'location_name'), 120), agencyAddress(clean(text(place, 'full_address'), 300))].filter(Boolean).join('\n');
  return point ? { pickup_point: point } : {};
}

/**
 * An agency's address without what the reply sets before and into it: the country, state, town and postcode it ends with,
 * and its empty fields, "BR Rio de Janeiro Exemplo 20000000 Rua Exemplo, 1, N/A, , Exemplo, Rio de Janeiro, 20000000".
 */
function agencyAddress(text: string): string {
  const parts = text.split(',').map((part) => part.trim()).filter((part) => part && !/^n\/a$/i.test(part));
  const postcode = parts.at(-1) ?? '';
  if (/^\d{8}$/.test(postcode)) parts[0] = parts[0]!.replace(new RegExp(`^BR .{1,120}? ${postcode} (?=\\S)`), '');
  return parts.join(', ');
}

/** The result for a history's scans, each once and newest first, with who took a delivered parcel. */
function summarize(scans: readonly Scan[]): CarrierResult {
  const seen = new Set<string>();
  const events: CarrierEvent[] = [];
  const signers = new Map(scans.map((scan) => [scan.event, scan.signer]));
  for (const { event } of scans) {
    const key = JSON.stringify(event);
    if (seen.has(key)) continue;
    seen.add(key);
    events.push(event);
  }
  if (!events.length) throw new NoHistoryError(PROVIDER);
  // Every scan is an instant. The reply lists a customs check filed late
  // among later scans; newest first by the clock, the order stays stable.
  events.sort((a, b) => Date.parse(b.time!) - Date.parse(a.time!));
  // A pickup that collected nothing after the parcel was posted at a drop-off point leaves it
  // there: accepted, not a registration after a movement. So does a first-mile hub's or a sorting
  // centre's pickup on hold (FMHub_Pickup_Onhold, SOC_Pickup_Onhold) in the fleet feed. Its reason
  // does not undo the posting: after one saying the sender had not prepared the parcel, SPX collects
  // it from the point without a new posting. The stage is the posting's, not the map's: a stored scan
  // read again by its code alone keeps it.
  events.forEach((event, index) => {
    if (!['F001', 'FMHub_Pickup_Onhold', 'SOC_Pickup_Onhold'].includes(event.provider_code ?? '')) return;
    if (events.slice(index + 1).some((scan) => scan.stage === 'accepted')) Object.assign(event, { stage: 'accepted', stage_source: 'none' });
  });

  // A round can end in A106 and then F650 for that round: the attempt is F650's, and A106 before it is a notice that
  // keeps the round's stage. Alone, A106 is the round's failed end.
  events.forEach((event, index) => {
    if (event.provider_code !== 'A106') return;
    const next = events.slice(0, index).reverse().find((scan) => scan.stage);
    if (next?.provider_code !== 'F650') return;
    const before = events.slice(index + 1).find((scan) => scan.stage);
    Object.assign(event, { stage: before?.stage ?? 'out_for_delivery', stage_source: 'none' });
  });

  // A return to the seller starts the way back: the sorting scans since then carry the parcel back, unless a round
  // takes it to the buyer again.
  markSpxReturn(events, (event) => isSpxBrReturn(event.provider_code ?? ''));

  const newest = events[0]!;
  const staged = events.find((event) => event.stage);
  const stage = staged?.stage as Stage | undefined;
  // A notice that keeps the stage before it leaves the headline to the scan that gave it.
  const source = events.find((event) => event.stage === stage && event.stage_source !== 'none')?.stage_source ?? staged?.stage_source;
  const delivered = stage === 'delivered' ? staged!.time : undefined;
  const signer = delivered ? signers.get(staged!) : '';
  return {
    status: stage ? languageStageStatus(stage) : 'unknown',
    ...(stage ? { current_stage: stage, current_stage_source: source } : {}),
    last_status_text: newest.description!,
    last_update: newest.time!,
    ...(delivered ? { delivered_at: delivered } : {}),
    ...(signer ? { signed_by: signer } : {}),
    events: events.slice(0, MAX_EVENTS),
    ...(events.length > MAX_EVENTS ? { history_truncated: true } : {}),
  };
}

// The fleet feed's answer for a number it holds no scans for.
const FLEET_NO_HISTORY = -1217;
const FLEET_STATUS = /^[A-Za-z0-9_]{1,64}$/;
// The hub a fleet line opens with: "[LM Hub_RJ_Exemplo] Seu pacote foi recebido pelo centro de distribuição".
const HUB = /^\[((?:FM|LM) ?Hub_[^\]]{1,100}|SoC_[^\]]{1,100})\]\s*/i;
// A partner carrier's delivery opens with the partner's code: "[00000] Pacote foi entregue a".
const PARTNER_CODE = /^\[[^\]]{1,200}\]\s*/;
// A line haul's transfer and trip, in English in every language: "[TO…] unloading at [SoC_SP_Exemplo] via Linehaul Trip [LT…]".
const LINE_HAUL = /^\[[^\]]{1,64}\]\s*(unload(?:ing|ed)) at \[([^\]]{1,100})\]\s*via linehaul trip\s*\[[^\]]{1,64}\]$/i;
// A line haul leaving for a hub: "Pacote [TO…] está sendo transportado para [SoC_SP_Exemplo]".
const TRANSFER_ID = /^(pacote) \[[^\]]{1,64}\]\s*/i;
const NEXT_HUB = /\[((?:FM|LM) ?Hub_[^\]]{1,100}|SoC_[^\]]{1,100})\]$/i;
// An SPX hub's code: its kind, a third party's mark at times, its state and its name, whose parts
// underscores join, with a site number at times: "SoC_SP_Exemplo", "LM Hub_RJ_Porto Modelo_ Centro_02",
// "FM Hub_3PL_PR_Exemplo_01", "SoC_SP_Exemplo_A1", "XPT_MA_Exemplo".
const HUB_CODE = /^(?:(?:FM|LM|OF) ?Hub|SoC|XPT)_(?:3PL_)?([A-Z]{2})_(.{1,100})$/i;
const STATES = new Set(['AC', 'AL', 'AM', 'AP', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MG', 'MS', 'MT', 'PA', 'PB', 'PE', 'PI', 'PR',
  'RJ', 'RN', 'RO', 'RR', 'RS', 'SC', 'SE', 'SP', 'TO']);
const SITE = /^(?:\d{1,3}|[A-Z]\d{1,3})$/;
// A line naming a hub: a round opens with it, a line haul leaving ends with the hub it goes to.
const ROUND_HUB = /^\[([^\]]{1,100})\]/;
const NAMED_HUB = /(\bpara) \[?((?:(?:FM|LM|OF) ?Hub|SoC|XPT)_[^\]]{1,100}?)\]?$/i;

/**
 * The place an SPX hub's code names, "Cidade Exemplo, SP" for "SoC_SP_Cidade Exemplo": the hub's
 * name, its parts joined by dashes and without a site number, then its state. Read as it stands,
 * a code puts a hub's town in another country or none. Any other text stays as it is.
 */
export function spxBrHubPlace(code: string): string {
  const match = HUB_CODE.exec(code.trim());
  if (!match || !STATES.has(match[1]!)) return code;
  const parts = match[2]!.replace(/-\d{1,3}$/, '').split('_').map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean);
  while (parts.length > 1 && SITE.test(parts.at(-1)!)) parts.pop();
  const name = parts.join(' - ').replace(/[\s,-]+$/, '');
  return /\p{L}/u.test(name) ? `${name}, ${match[1]}` : code;
}

/** A fleet line with the hub it names read as a place, as `spxBrHubPlace` reads it. */
export function spxBrHubWording(line: string): string {
  return line.replace(ROUND_HUB, (_, code: string) => `[${spxBrHubPlace(code)}]`)
    .replace(NAMED_HUB, (_, to: string, code: string) => `${to} ${spxBrHubPlace(code)}`);
}

// The longest a hub's unloading runs before the hub's own scan takes the parcel in.
const UNLOADING_MS = 24 * 60 * 60 * 1000;

// Statuses the feed sends with an empty message in Portuguese, in SPX's own English as a provider relays them.
const UNWORDED: ReadonlyMap<string, string> = new Map([
  ['START_CONFISCATION', 'Parcel has entered confiscation process'],
]);

function projectFleetRow(row: Record<string, unknown>): Scan {
  if (typeof row.status !== 'string' || !FLEET_STATUS.test(row.status.trim())) throw new SchemaError(PROVIDER, 'SPX Express Brazil returned an invalid fleet status');
  const code = row.status.trim();
  if (typeof row.message !== 'string') throw new SchemaError(PROVIDER, 'SPX Express Brazil returned a scan without wording');
  const worded = spxBrWording(row.message) || (UNWORDED.get(code.toUpperCase()) ?? '');
  const line = worded;
  // The hub leaves the wording, so it reads the same from hub to hub, and is the place of
  // the hub taking the parcel in. A pickup or a delivery names the hub that made it, not
  // where it happened. A delivery round leaves from its hub and keeps it in the wording,
  // which tells it from the bare "Delivering" of the order's creation, as stored rows are
  // read again.
  const round = /^delivering$/i.test(code) ? clean(ROUND_HUB.exec(line)?.[1], 120) : null;
  const hub = round === null ? HUB.exec(line) : null;
  // A line haul's unloading keeps its verb, at the hub it names; the transfer and trip ids
  // leave, as does the transfer id of a line haul leaving for a hub.
  const haul = LINE_HAUL.exec(line);
  // Hubs read as places, in the wording as in the place.
  const description = spxBrHubWording(haul ? haul[1]!.charAt(0).toUpperCase() + haul[1]!.slice(1).toLowerCase()
    : hub ? line.slice(hub[0].length)
      : /^3PL_/i.test(code) ? line.replace(PARTNER_CODE, '')
        : /_LHTransporting$/i.test(code) ? line.replace(TRANSFER_ID, '$1 ').replace(NEXT_HUB, '$1') : line);
  if (!description) throw new SchemaError(PROVIDER, 'SPX Express Brazil returned a scan without wording');
  const location = spxBrHubPlace(haul ? clean(haul[2], 120) : hub && /_Received$/i.test(code) ? clean(hub[1], 120) : round && HUB_CODE.test(round) ? round : '');
  const clock = row.timestamp;
  const time = typeof clock === 'number' && Number.isSafeInteger(clock) && clock >= 1_000_000_000 && clock < 10_000_000_000
    ? epochSecondsTime(clock)?.iso : undefined;
  if (!time) throw new SchemaError(PROVIDER, 'SPX Express Brazil returned an invalid scan time');
  const staged = spxBrStage(code, spxBrStageWording(code === 'Delivered' ? description.replace(LAST_NAMED, '') : description));
  const signer = staged?.stage === 'delivered'
    ? spxBrSigner(description) || (code === 'Delivered' ? clean(LAST_NAMED.exec(description)?.[1] ?? '', 100) : '') : '';
  return { signer: /\p{L}/u.test(signer) ? signer : '', event: {
    time, ...(location ? { location } : {}), description, provider_code: code,
    ...(staged ? { stage: staged.stage, stage_source: staged.source } : {}),
  } };
}

/**
 * The reply of the tracker's fleet feed for one number, which it reads when the order
 * lookup does not hold the number. The feed names no missing parcel: an unknown number
 * fails like any other lookup, so only a reply naming the number asked counts. Shopee's
 * gateway answers a refused request with an action instead of a reply, and a checksum it
 * rejects with empty data. The recipient's phone is not read.
 */
export function parseSpxBrFleet(payload: unknown, raw: string): CarrierResult {
  const number = normalizeSpxBrNumber(raw);
  if (!isRecord(payload)) throw new SchemaError(PROVIDER, 'SPX Express Brazil returned an invalid fleet envelope');
  if (payload.retcode === undefined && (payload.action_type !== undefined || payload.redirect_to_error_page !== undefined)) {
    throw new ChallengeError(PROVIDER, "SPX Express Brazil's gateway refused the fleet lookup");
  }
  if (typeof payload.retcode !== 'number') throw new SchemaError(PROVIDER, 'SPX Express Brazil returned an invalid fleet envelope');
  if (payload.retcode === FLEET_NO_HISTORY) throw new NoHistoryError(PROVIDER);
  if (payload.retcode !== 0) throw new IndeterminateError(PROVIDER, `SPX Express Brazil's fleet feed did not complete the lookup (retcode ${payload.retcode})`);
  if (!isRecord(payload.data)) throw new SchemaError(PROVIDER, 'SPX Express Brazil returned no fleet data');
  const data = payload.data;
  if (!Object.keys(data).length) throw new IndeterminateError(PROVIDER, "SPX Express Brazil's fleet feed returned an empty reply");
  if (typeof data.sls_tracking_number !== 'string') throw new SchemaError(PROVIDER, 'SPX Express Brazil returned a shipment without its number');
  if (normalizeTrackingNumber(clean(data.sls_tracking_number, 64)) !== spxBrShipment(number)) throw new IndeterminateError(PROVIDER, 'SPX Express Brazil answered for another shipment');
  const rows = data.tracking_list ?? [];
  if (!Array.isArray(rows)) throw new SchemaError(PROVIDER, 'SPX Express Brazil returned a shipment with invalid scans');
  if (rows.length > MAX_ROWS) throw new SchemaError(PROVIDER, 'SPX Express Brazil returned an oversized history');
  return { ...summarize(withoutUnloading(rows.map((row) => {
    if (!isRecord(row)) throw new SchemaError(PROVIDER, 'SPX Express Brazil returned an invalid scan');
    return projectFleetRow(row);
  }))), ...recipient(data, 'recipient_name') };
}

/**
 * A line haul's unloading at a hub, where the hub's own scan takes the parcel in at or after
 * it, within a day: that scan stands for the arrival. An unloading the hub has not yet
 * followed with its scan stays.
 */
function withoutUnloading(scans: readonly Scan[]): Scan[] {
  const events = scans.map((scan) => scan.event);
  return scans.filter(({ event }) => !/_LHUnload(?:ing|ed)$/i.test(event.provider_code ?? '') || !event.location
    || !events.some((taken) => /_Received$/i.test(taken.provider_code ?? '') && taken.location === event.location
      && Date.parse(taken.time!) >= Date.parse(event.time!) && Date.parse(taken.time!) - Date.parse(event.time!) <= UNLOADING_MS));
}

/**
 * Scan templates: common scans told in words every reader's language has. An entry of a carrier's
 * `statuses.json` can name a template of data/scan-templates.json, which holds each template's text in every
 * language the app shows. `scanTemplate()` names the template of one scan, by its provider code or its
 * wording, with the language of that wording, so an app can show the template's text to a reader of another
 * language and keep the carrier's own words for a reader of that one.
 */
import type { CarrierId } from '../../generated/catalog.js';
import { CARRIER_BOUND_WORDINGS, SCAN_TEMPLATE_KEYS, SCAN_TEMPLATE_STAGES, SHARED_SCAN_TEMPLATES, SITE_SCAN_TEMPLATES, STAGED_SCAN_TEMPLATES, type ScanTemplateKey } from '../../generated/scanTemplates.js';
import { CARRIER_DEFINITIONS } from '../catalog/definitions.js';
import { handoverTemplate } from './deliveredTo.js';
import { normalizeStatusWording } from './statusMap.js';

export interface ScanTemplate {
  /** The template's id in data/scan-templates.json. */
  readonly id: string;
  /** The language of the carrier's wording the template stands for, such as `en` or `pt-br`. */
  readonly language: string;
}

export interface TemplatedScan {
  readonly providerCode?: string | null;
  readonly description: string;
  /** The stage the scan is shown in, which its template then says too. Without one its code and words decide alone. */
  readonly stage?: string | null;
}

function templateKeys(carrier: string) {
  const adapter = Object.hasOwn(CARRIER_DEFINITIONS, carrier)
    ? CARRIER_DEFINITIONS[carrier as CarrierId].tracking.adapter
    : null;
  return [...new Set([carrier, adapter])].flatMap((id) => id && Object.hasOwn(SCAN_TEMPLATE_KEYS, id) ? [SCAN_TEMPLATE_KEYS[id]!] : []);
}

/** A wording as `SHARED_SCAN_TEMPLATES` keys it: apart from case, spacing and the stop that ends it. */
export function sharedWording(wording: string): string {
  return normalizeStatusWording(wording).replace(/[\s.!。]+$/u, '');
}

/**
 * A Chinese wording without the offices it names in 【】, which the lines that copy China Post's scans fill in: "邮件到达处理中心【义乌】"
 * is that scan at any of them, also after the same name and a comma. Undefined for a wording that names none, or says too little
 * without them: fewer than four characters, or three of a step that is done ("已妥投", delivered). A name cut off within its own 【】
 * is one name: "已妥投【US EXAMPLE TOWN【DELIVERED】".
 */
export function wordingWithoutNames(wording: string): string | undefined {
  const bare = sharedWording(wording.replace(/^([^,，【】]+)[,，]\s*(?=.*【\1】)/u, '').replace(/【(?:[^【】]*【[^【】]*】?|[^【】]*)】/gu, ''));
  return bare !== sharedWording(wording) && (bare.match(/\p{Script=Han}/gu)?.length ?? 0) >= (bare.startsWith('已') ? 3 : 4) ? bare : undefined;
}

/**
 * A sentence with the sites it names in 【】 left empty, which the lines that copy iMile's and J&T's scans fill in: "【Example Hub】Arrived."
 * is that scan at any of them. First with the site it opens with alone, so a "Receiver Type:【Mail box】" after it still counts, then with
 * all of them. Empty for a wording that names none, and for a Chinese one, which `wordingWithoutNames` reads.
 */
export function wordingsAtSites(wording: string): string[] {
  if (!wording.includes('【') || /\p{Script=Han}/u.test(wording)) return [];
  const emptied = (sites: RegExp) => sharedWording(wording.replace(sites, '【】').replace(/\s*(【[^【】]*】)\s*/gu, '$1'));
  return [...new Set([emptied(/^(?:\s*【[^【】]*】)+/u), emptied(/【[^【】]*】(?:\s*【[^【】]*】)*/gu)])];
}

const patterns = new Map<string, RegExp>();

function matches(source: string, wording: string): boolean {
  let pattern = patterns.get(source);
  if (!pattern) patterns.set(source, pattern = new RegExp(`^${source}$`, 'u'));
  return pattern.test(wording);
}

// A site's name where only the words around it tell where it ends: none that opens with a word for a kind of place, which can say
// another step ("the pickup point", "customs"), and nothing the sentence goes on with ("NB hub warehouse and is waiting to be …").
const SITE = String.raw`(?!(?:the|an?|any|its|our|this|their|your|customs|destination|local|origin|pick-?\s?up|post office)\b)`
  + String.raw`(?:(?!\s(?:and|has|is|was|which)\b|\.\s)[^【】(),;:!?。，；：]){1,60}`;
let atSites: ReadonlyArray<readonly [pattern: string, words: string]> | undefined;

/** The key in `SITE_SCAN_TEMPLATES` of a sentence that names a site, as results show it: without the 【】 `wordingsAtSites` finds the name by. */
function sentenceAtSite(wording: string): string | undefined {
  atSites ??= Object.keys(SITE_SCAN_TEMPLATES)
    .map((words) => [words.split('…').map((part) => part.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')).join(SITE), words] as const);
  return atSites.find(([pattern]) => matches(pattern, wording))?.[1];
}

const keyed = <T>(keys: Readonly<Record<string, T>> | undefined, key: string): T | undefined => (key && keys && Object.hasOwn(keys, key) ? keys[key] : undefined);

/** What a carrier's own entries say of a scan: a template, null where they keep one apart from every template, or undefined. */
function ownTemplate(keys: ReturnType<typeof templateKeys>[number], code: string, wording: string) {
  // An entry can leave out the stop that ends the scan's sentence, or have one the scan leaves out.
  const bare = sharedWording(wording);
  const forms = [wording, bare, `${bare}.`];
  const named = code ? forms.map((form) => keyed(keys.both, `${code} ${form}`)).find((key) => key !== undefined) : undefined;
  if (named !== undefined) return named;
  const byCode = keyed(keys.codes, code);
  if (byCode !== undefined) return byCode;
  const byWording = forms.map((form) => keyed(keys.wordings, form)).find((key) => key !== undefined);
  return byWording !== undefined ? byWording : Object.entries(keys.patterns ?? {}).find(([source]) => matches(source, wording))?.[1];
}

/**
 * What a template that has the recipient wait for the parcel says of one on its way back to its sender. A scan with one of
 * these texts is an exception or a return only on that way (`returnLegStage`).
 */
const ON_WAY_BACK: Readonly<Record<string, string>> = {
  arrived_delivery_region: 'returning_to_sender', arrived_delivery_depot: 'returning_to_sender', to_pickup_point: 'returning_to_sender',
  delivery_in_preparation: 'returning_to_sender', preparing_delivery: 'returning_to_sender',
  to_destination_country: 'returning_to_sender', arrived_destination_country: 'returning_to_sender',
  out_for_delivery: 'out_for_delivery_to_sender', out_for_delivery_today: 'out_for_delivery_to_sender',
  out_for_delivery_by_8pm: 'out_for_delivery_to_sender', next_stop: 'out_for_delivery_to_sender',
  ready_for_pickup: 'pickup_on_way_back', ready_at_shop: 'pickup_on_way_back', ready_at_locker: 'pickup_on_way_back',
  pickup_reminder: 'pickup_on_way_back', pickup_ending: 'pickup_on_way_back',
};

/**
 * The template a scan's words have at its stage. Carriers word a parcel they only heard of as one they have, and one on
 * its way back to its sender as any other. So a scan that registers the parcel takes no template that says it was
 * received, moved or arrived, and on the way back a round, a wait at a pickup point and a delivery are the sender's.
 */
function atStage([template, , at]: ScanTemplateKey, stage: string): string | undefined {
  const said = keyed(at, stage);
  if (said) return said;
  const own = SCAN_TEMPLATE_STAGES[template];
  if (stage === 'registered') return own === null || own === stage ? template : undefined;
  if (stage !== 'exception' && stage !== 'returned') return template;
  if (own === 'delivered') return stage === 'returned' ? 'returned_to_sender' : undefined;
  // An exception is a parcel its sender doesn't have yet: USPS's and BRT's "Returned to Sender" starts the way back.
  if (stage === 'exception' && template === 'returned_to_sender') return 'returning_to_sender';
  return keyed(ON_WAY_BACK, template) ?? template;
}

/**
 * The template of a carrier's scan, by its provider code and then its wording, or undefined when no
 * `statuses.json` names one or none fits its stage. A carrier that another folder's adapter serves reads that folder's entries
 * after its own. A wording none of them templates takes the template another carrier's entry gives the same
 * words, unless carriers mean different things by them: then the one they agree on at the scan's stage, if any ("Shipment arrived
 * at facility", accepted or in transit). Null is a carrier nobody knows yet: its scan takes the template of a
 * wording every carrier means alike, whatever its code, and none where one means another step by it, as LEX does by "Out for
 * delivery" to a collection point.
 */
export function scanTemplate(carrier: string | null, scan: TemplatedScan): ScanTemplate | undefined {
  const keys = carrier === null ? [] : templateKeys(carrier);
  const code = scan.providerCode ? String(scan.providerCode) : '';
  const wording = normalizeStatusWording(scan.description);
  const own = keys.map((entries) => ownTemplate(entries, code, wording)).find((key) => key !== undefined);
  if (own === null) return undefined;
  const shared = sharedWording(scan.description);
  const forms = own ? [] : [shared, wordingWithoutNames(scan.description), ...wordingsAtSites(scan.description)];
  const words = own ? '' : forms.find((key) => key && Object.hasOwn(SHARED_SCAN_TEMPLATES, key)) ?? sentenceAtSite(shared) ?? '';
  if (carrier === null && CARRIER_BOUND_WORDINGS.has(words)) return undefined;
  const found = own ?? keyed(SHARED_SCAN_TEMPLATES, words) ?? keyed(SITE_SCAN_TEMPLATES, words)
    ?? (carrier === null ? undefined : forms.map((key) => keyed(keyed(STAGED_SCAN_TEMPLATES, key ?? ''), scan.stage ?? '')).find(Boolean));
  const id = found && atStage(found, scan.stage ?? '');
  return handoverTemplate(scan, id ? { id, language: found[1] } : undefined);
}

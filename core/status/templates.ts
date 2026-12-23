/**
 * Scan templates: common scans told in words every reader's language has. An entry of a carrier's
 * `statuses.json` can name a template of data/scan-templates.json, which holds each template's text in every
 * language the app shows. `scanTemplate()` names the template of one scan, by its provider code or its
 * wording, with the language of that wording, so an app can show the template's text to a reader of another
 * language and keep the carrier's own words for a reader of that one.
 */
import type { CarrierId } from '../../generated/catalog.js';
import { SCAN_TEMPLATE_KEYS, SHARED_SCAN_TEMPLATES } from '../../generated/scanTemplates.js';
import { CARRIER_DEFINITIONS } from '../catalog/definitions.js';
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
}

function templateKeys(carrier: string) {
  if (Object.hasOwn(SCAN_TEMPLATE_KEYS, carrier)) return SCAN_TEMPLATE_KEYS[carrier];
  const adapter = Object.hasOwn(CARRIER_DEFINITIONS, carrier)
    ? CARRIER_DEFINITIONS[carrier as CarrierId].tracking.adapter
    : null;
  return adapter && Object.hasOwn(SCAN_TEMPLATE_KEYS, adapter) ? SCAN_TEMPLATE_KEYS[adapter] : undefined;
}

/** A wording as `SHARED_SCAN_TEMPLATES` keys it: apart from case, spacing and the stop that ends it. */
export function sharedWording(wording: string): string {
  return normalizeStatusWording(wording).replace(/[\s.!。]+$/u, '');
}

/**
 * A Chinese wording without the offices it names in 【】, which the lines that copy China Post's scans fill in: "邮件到达处理中心【义乌】"
 * is that scan at any of them, also after the same name and a comma. Undefined for a wording that names none, or says too little
 * without them.
 */
export function wordingWithoutNames(wording: string): string | undefined {
  const bare = sharedWording(wording.replace(/^([^,，【】]+)[,，]\s*(?=.*【\1】)/u, '').replace(/【[^【】]*】/gu, ''));
  return bare !== sharedWording(wording) && (bare.match(/\p{Script=Han}/gu)?.length ?? 0) >= 4 ? bare : undefined;
}

const patterns = new Map<string, RegExp>();

function matches(source: string, wording: string): boolean {
  let pattern = patterns.get(source);
  if (!pattern) patterns.set(source, pattern = new RegExp(`^${source}$`, 'u'));
  return pattern.test(wording);
}

/**
 * The template of a carrier's scan, by its provider code and then its wording, or undefined when no
 * `statuses.json` names one. A carrier that another folder's adapter serves reads that folder's entries. A
 * wording the carrier's own entries do not template takes the template another carrier's entry gives the same
 * words, unless carriers mean different things by them.
 */
export function scanTemplate(carrier: string, scan: TemplatedScan): ScanTemplate | undefined {
  const keys = templateKeys(carrier);
  const code = scan.providerCode ? String(scan.providerCode) : '';
  const wording = normalizeStatusWording(scan.description);
  const shared = sharedWording(scan.description);
  const unnamed = wordingWithoutNames(scan.description);
  const found = (code && keys?.codes && Object.hasOwn(keys.codes, code) ? keys.codes[code] : undefined)
    ?? (wording && keys?.wordings && Object.hasOwn(keys.wordings, wording) ? keys.wordings[wording] : undefined)
    ?? Object.entries(keys?.patterns ?? {}).find(([source]) => matches(source, wording))?.[1]
    ?? (shared && Object.hasOwn(SHARED_SCAN_TEMPLATES, shared) ? SHARED_SCAN_TEMPLATES[shared] : undefined)
    ?? (unnamed && Object.hasOwn(SHARED_SCAN_TEMPLATES, unnamed) ? SHARED_SCAN_TEMPLATES[unnamed] : undefined);
  return found ? { id: found[0], language: found[1] } : undefined;
}

/**
 * Compiled tracking-link rules.
 *
 * What it is: every carrier's `linkRules` with their regexes compiled once, when
 * a link is first read, so a pasted URL can be matched against the whole catalog.
 * What it is not: no fetching, no URL following, no provider I/O. Matching a
 * URL against these rules lives in `core/detection`.
 */
import type { CarrierId } from '../../generated/catalog.js';
import { CARRIER_DEFINITIONS } from './definitions.js';

export interface TrackingLinkRule {
  carrier: CarrierId;
  domains: string[];
  params?: string[];
  query?: RegExp;
  path?: RegExp;
  pathPattern?: RegExp;
  fragment?: RegExp;
  detectFromNumber?: boolean;
  ownNumbersOnly?: boolean;
  keepsCapabilityUrl?: boolean;
  capabilityParams?: string[];
  lettersOnlyIds?: boolean;
  postcodeParams?: string[];
  postcodePath?: RegExp;
}

let compiledRules: TrackingLinkRule[] | undefined;

/** Every carrier's link rules, compiled when they are first read: most pages open without a link to read. */
export function trackingLinkRules(): TrackingLinkRule[] {
  return compiledRules ??= Object.entries(CARRIER_DEFINITIONS).flatMap(([carrier, definition]) => definition.linkRules.map((rule) => ({
    carrier: carrier as CarrierId,
    domains: [...rule.domains],
    params: rule.params ? [...rule.params] : undefined,
    query: rule.query ? new RegExp(rule.query, 'i') : undefined,
    path: rule.path ? new RegExp(rule.path, 'i') : undefined,
    pathPattern: rule.pathPattern ? new RegExp(rule.pathPattern, 'i') : undefined,
    fragment: rule.fragment ? new RegExp(rule.fragment, 'i') : undefined,
    detectFromNumber: rule.detectFromNumber,
    ownNumbersOnly: rule.ownNumbersOnly,
    keepsCapabilityUrl: rule.keepsCapabilityUrl,
    capabilityParams: rule.capabilityParams ? [...rule.capabilityParams] : undefined,
    lettersOnlyIds: rule.lettersOnlyIds,
    postcodeParams: rule.postcodeParams ? [...rule.postcodeParams] : undefined,
    postcodePath: rule.postcodePath ? new RegExp(rule.postcodePath, 'i') : undefined,
  })));
}

/** `trackingLinkRules` as a table, for consumers: the package's own readers call the function. */
export const TRACKING_LINK_RULES: TrackingLinkRule[] = /* @__PURE__ */ trackingLinkRules();

/** The compiled link rules declared by one carrier. */
export function carrierLinkRules(carrierId: CarrierId): TrackingLinkRule[] {
  return trackingLinkRules().filter((rule) => rule.carrier === carrierId);
}

/** A hostname matches a rule domain exactly or as one of its subdomains. */
export function matchesDomain(hostname: string, domain: string): boolean {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

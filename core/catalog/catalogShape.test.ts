import { describe, expect, it } from 'vitest';
import { CARRIER_CATALOG } from '../../generated/catalog.js';
import type { CarrierDefinition } from './types.js';

// The generated catalog is JSON text the module parses, so the compiler no longer checks its entries against
// CarrierDefinition. These key lists are checked against the type instead: a key the type adds, drops or makes
// optional fails the typecheck here, and every entry is held to the lists below.
type Presence<T> = { [K in keyof T]-?: object extends Pick<T, K> ? 'optional' : 'required' };

const DEFINITION_KEYS = {
  displayName: 'required', displayNames: 'optional', aliases: 'optional', countries: 'optional', trackingSiteName: 'optional',
  color: 'required', selectable: 'required', timezone: 'required', canaryUrl: 'optional', noOfficialPage: 'optional', tracking: 'required',
  trackingUrlTemplate: 'optional', postcodeTrackingUrlTemplate: 'optional', trackingUrlForms: 'optional', trackingSearchUrl: 'optional', helpUrl: 'optional', pageLanguages: 'optional', hidesDestinationLeg: 'optional',
  linkRules: 'required', detectionRules: 'required', namedOnlyRules: 'optional',
} as const satisfies Presence<CarrierDefinition>;

const TRACKING_KEYS = {
  mode: 'required', adapter: 'required', upstreamName: 'optional', requirements: 'optional', pickupInput: 'optional', recognitionRank: 'optional',
  recognitionPattern: 'optional', recognitionServedCountriesOnly: 'optional', browserRecognitionRank: 'optional',
  browserRecognitionPattern: 'optional', refresh: 'optional', localClocks: 'optional', pageClock: 'optional',
  dateOnlyScans: 'optional', linkToken: 'optional', browser: 'optional',
} as const satisfies Presence<CarrierDefinition['tracking']>;

const unexpected = (value: object, keys: Record<string, 'required' | 'optional'>): string[] => [
  ...Object.keys(value).filter(key => !(key in keys)),
  ...Object.entries(keys).filter(([key, presence]) => presence === 'required' && !(key in value)).map(([key]) => `missing ${key}`),
];

describe('the generated catalog', () => {
  it('holds every entry to the fields CarrierDefinition declares', () => {
    const entries = Object.entries(CARRIER_CATALOG as Record<string, CarrierDefinition>);
    expect(entries.length).toBeGreaterThan(0);
    const wrong = entries.flatMap(([id, definition]) => [
      ...unexpected(definition, DEFINITION_KEYS),
      ...unexpected(definition.tracking, TRACKING_KEYS).map(key => `tracking ${key}`),
      ...(['automatic', 'link-only'].includes(definition.tracking.mode) ? [] : ['tracking mode']),
      ...(definition.tracking.adapter === null || typeof definition.tracking.adapter === 'string' ? [] : ['tracking adapter']),
      ...(['displayName', 'color', 'timezone'] as const).filter(key => typeof definition[key] !== 'string'),
      ...(typeof definition.selectable === 'boolean' ? [] : ['selectable']),
      ...(Array.isArray(definition.linkRules) && Array.isArray(definition.detectionRules) ? [] : ['rules']),
      // A carrier with no live official page gives no page for the canary or the apps to open.
      ...(definition.noOfficialPage === undefined || (['down', 'unknown'].includes(definition.noOfficialPage)
        && definition.tracking.mode === 'automatic'
        && (['canaryUrl', 'trackingUrlTemplate', 'postcodeTrackingUrlTemplate', 'trackingUrlForms', 'trackingSearchUrl', 'helpUrl'] as const).every(key => definition[key] === undefined))
        ? [] : ['noOfficialPage']),
    ].map(problem => `${id}: ${problem}`));
    expect(wrong).toEqual([]);
  });
});

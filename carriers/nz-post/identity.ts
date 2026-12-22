import type { SameInstantIdentityPolicy, SameInstantScan } from '../../core/catalog/eventIdentity.js';

const normalized = (value: string) => value.replace(/\s+/g, ' ').trim().toLocaleLowerCase('en-US');

/** NZ Post's depot placeholder for a scan with no place. */
export function isNzPostPlaceholderLocation(location: string): boolean {
  return normalized(location) === '(location not available)';
}

/** A delivery's description without the support link NZ Post ends it with, in HTML: "Any questions? Please <a …>contact us</a>". */
export function withoutContactLink(description: string): string {
  return description.replace(/\s*Any questions\? Please <a\b[^<>]*>contact us<\/a>\.?/i, '');
}

// International scans stored with the shared classifier's stage, or none, take
// the stage of their EDIFACT code in place, and a stored placeholder depot is
// dropped. The code and wording must agree; conflicting places stay separate.
// A scan stored under its short status alone keeps its row once the longer
// description follows it in brackets.
function matches(incoming: SameInstantScan, stored: SameInstantScan): boolean {
  const wording = normalized(incoming.description);
  const saved = normalized(withoutContactLink(stored.description));
  const location = normalized(incoming.location);
  const savedLocation = normalized(stored.location);
  return Boolean(wording) && Boolean(incoming.providerCode) && incoming.providerCode === stored.providerCode
    && (wording === saved || wording.replace(/ \(.*\)$/, '') === saved)
    && (location === savedLocation || (!location && isNzPostPlaceholderLocation(savedLocation)));
}

// Scans abroad were read on Auckland's clock until October 2026 and now show
// the offset of the country they happened in, unless nothing places them. A
// scan placed in another country than an earlier release guessed keeps its
// wall clock under another offset, and takes over the row stored so.
export const sameInstantIdentityPolicy: SameInstantIdentityPolicy = {
  sourceCarrierId: 'nz-post', storedSources: ['nz-post'], requireProviderCode: true,
  matchEachScan: true, matches, relabelledFrom: 'Pacific/Auckland', matchWallClock: true,
};

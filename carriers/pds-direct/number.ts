/** A GUID without its hyphens, the way a consumer that drops hyphens stores a PDS tracking link's reference. */
export const PDS_DIRECT_BARE_GUID = /^([0-9A-F]{8})([0-9A-F]{4})([0-9A-F]{4})([0-9A-F]{4})([0-9A-F]{12})$/;

/**
 * A reference as PDS's tracking links carry it: a bare GUID gets its hyphens back, anything else stays as it is.
 * Shared by the adapter's requests and the tracking links.
 */
export function pdsDirectReference(reference: string): string {
  const parts = PDS_DIRECT_BARE_GUID.exec(reference);
  return parts ? parts.slice(1).join('-') : reference;
}

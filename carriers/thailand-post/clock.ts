/**
 * The office of a scan another country's post made and Thailand Post relays, by its country alone:
 * "International (France)". Its digits are that post's wall clock, stored as if they were Bangkok's.
 */
const FOREIGN_OFFICE = /^International \((.+)\)$/;

/** The country such an office names, in words; null for any other office. */
export function thailandPostForeignOffice(office: string | null | undefined): string | null {
  return FOREIGN_OFFICE.exec(office?.trim() ?? '')?.[1] ?? null;
}

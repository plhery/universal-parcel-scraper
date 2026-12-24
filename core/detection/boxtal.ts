/**
 * A Boxtal reference, the one identifier its tracker takes: ten digits that start with the booking's
 * date, the collecting carrier's four letters, four letters or digits and a country's two letters,
 * such as FR within France or NO for a parcel sent to Norway.
 */
export function isBoxtalReference(value: string): boolean {
  return /^\d{10}[A-Z]{4}[A-Z0-9]{4}[A-Z]{2}$/.test(value);
}

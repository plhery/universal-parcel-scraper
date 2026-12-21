// What a carrier's system writes where a scan has no place, in the wording four-px, Shouwu and Takesend relay.
const PLACEHOLDER = /^(?:null|undefined|unknown|n\/a|待补充)$/i;

/** Whether a scan's place is a placeholder for none: a word such as "null", or only dashes or dots. */
export function namesNoPlace(location: string): boolean {
  const text = location.trim();
  return PLACEHOLDER.test(text) || !/[\p{L}\p{N}]/u.test(text);
}

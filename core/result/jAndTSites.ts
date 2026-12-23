// J&T Express Germany's code for one of its sites, a C, the state in three letters and the site's number, which the lines
// that copy its scans put where the town belongs: "C.BAW000". Bavaria's also comes without the C, "BAY000".
const SITE = '(?:C\\.[A-Z]{3}|BAY)\\d{3}';
const SITE_PLACE = new RegExp(`^${SITE}$`);
// J&T's German rows name the site's district beside the code: "【Sampletown, Stadt】Die Sendung ist bei【C.BAW000】 angekommen.",
// "【Sampletown, Stadt】[C.BAW000] [Recipient not found]", "Die Rücksendung wurde bei 【Sampletown】【C.BAW000】 erfasst." and
// "Die Sendung von 【C.BAW000】 in 【Sampletown, Stadt】 ist unterwegs".
const DISTRICT_AHEAD = new RegExp(`^(?:Die Rücksendung wurde bei )?【([^】]+)】(?:Die Sendung [^【\\[]*)?\\s*[【\\[]\\s*(${SITE})\\s*[】\\]]`, 'u');
const DISTRICT_AFTER = new RegExp(`^Die Sendung von 【\\s*(${SITE})\\s*】 in 【([^】]+)】`, 'u');
// What the district's official name adds to its town's: "Kiel, Landeshauptstadt", "Region Hannover", "Regionalverband Saarbrücken".
const RANK = /\s*,.*$/u;
const UNION = /^(?:Regionalverband|Region|Städteregion|Landkreis|Kreis)\s+/u;

/** Whether a place is J&T Express Germany's code for one of its sites. */
export const isJAndTGermanySite = (location: string): boolean => SITE_PLACE.test(location.trim());

/**
 * The towns of the sites a reply's J&T Express Germany rows name beside their codes, by code: "Sampletown, DE". A code is
 * read from the reply that holds it, since J&T publishes no list of them. The rows that give the code alone, as those in
 * English and the delivery's, take the town from the others.
 */
export function jAndTGermanyTowns(rows: readonly { readonly description?: unknown }[]): ReadonlyMap<string, string> {
  const towns = new Map<string, string>();
  for (const { description } of rows) {
    if (typeof description !== 'string' || !description.includes('【')) continue;
    const ahead = DISTRICT_AHEAD.exec(description), after = ahead ? null : DISTRICT_AFTER.exec(description);
    const [code, district] = ahead ? [ahead[2]!, ahead[1]!] : [after?.[1], after?.[2] ?? ''];
    const town = district.replace(RANK, '').replace(UNION, '').trim();
    if (code && !towns.has(code) && /\p{L}/u.test(town) && !isJAndTGermanySite(town)) towns.set(code, `${town}, DE`);
  }
  return towns;
}

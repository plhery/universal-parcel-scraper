/**
 * The address of the post office an item waits in. A scan names the office alone; anpost.com's public Post Office
 * Locator lists every office with its address, under the same name.
 */
import { cleanScalar } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

const LOCATOR = 'https://apim-anpost-apwebapis.anpost.com/apweb-intservicesapi/v1/StoreLocator/Search';
// The locator takes no name, so it is asked for every post office around the middle of Ireland, in kilometres.
export const AN_POST_OFFICES_URL = `${LOCATOR}?${new URLSearchParams({ radius: '500', userLat: '53.4', userLon: '-7.9', type: 'Post Office' })}`;
/** The key anpost.com's page gives every visitor for its locator. */
export const AN_POST_LOCATOR_KEY = '40d54cd8306f42e890831ef7b46bb4f5'; // gitleaks:allow

const POST_OFFICE = /[\s,]*post office$/i;
const nameOf = (value: unknown): string => cleanScalar(value, 160).replace(POST_OFFICE, '').replace(/[^\p{L}\d]+/gu, ' ').trim().toUpperCase();

/**
 * The office with its address: the scan's name for it, its street and town, then its Eircode. The locator adds a town
 * to some names ("Newport Limerick") whose address keeps the short one ("Newport Post Office"), so an office goes by
 * either. No office of that name, or two, leaves the name alone.
 */
export function officeWithAddress(office: string, offices: unknown): string {
  const wanted = nameOf(office);
  if (!wanted || !Array.isArray(offices)) return office;
  const found = offices.filter(row => isRecord(row) && row.Type === 'Post Office' && [row.Name, row.Address1].some(name => nameOf(name) === wanted));
  if (found.length !== 1) return office;
  const row = found[0] as Record<string, unknown>;
  const lines = [1, 2, 3, 4, 5, 6].map(line => cleanScalar(row[`Address${line}`], 120)).filter(Boolean);
  // The first line repeats the office's name.
  if (lines[0] && (POST_OFFICE.test(lines[0]) || nameOf(lines[0]) === nameOf(row.Name))) lines.shift();
  return lines.length ? [office, lines.join(', '), cleanScalar(row.EirCode, 16)].filter(Boolean).join('\n') : office;
}

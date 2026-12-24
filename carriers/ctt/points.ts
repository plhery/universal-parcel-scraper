import { clean, fetchBounded, parseJsonBytes } from '../../core/transport/index.js';
import { isRecord } from '../../core/types.js';

/** The directory behind CTT's network locator, https://locations.ctt.pt/widget/ctt-network-locator.js, asked without a key. */
export const CTT_POINTS = 'https://locations.ctt.pt/points/search';
/** The most points a reply gives, and that the directory lets one ask for. */
const PAGE = 100;
const MAX_BYTES = 2_000_000;

export interface CttPointSearch {
  /** The directory's own name for the kind of point. */
  type: string;
  /** What to look for among its addresses, towns and postcodes, one request each until the point is found. */
  terms: string[];
  /** The point a reply lists under the scan's name, in lines, or '' for none or several. */
  read(reply: unknown, total: number): string;
}

/** A name for comparison: the directory writes it in capitals, and spaces its brackets as it likes. */
const key = (name: string): string => name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * How to find a CTT office ("Loja CTT Exemplo (Lisboa)") or partner shop ("Ponto CTT Exemplo (Lisboa) 1000") a scan
 * names in the directory, or null for another place. The directory searches its addresses, towns and postcodes and
 * not its names: the postcode the scan ends with finds it, else the town in brackets or the whole name, else a word of it.
 */
export function cttPointSearch(place: string): CttPointSearch | null {
  const [, kind, name, postcode = ''] = /^((?:Loja|Ponto) CTT)\s+(\S.*?)(?:\s+(\d{4}))?$/i.exec(place) ?? [];
  if (!kind || !name) return null;
  const town = /\(([^()]+)\)$/.exec(name)?.[1]?.trim();
  const bare = town ? name.slice(0, name.lastIndexOf('(')).trim() : name;
  const word = [...bare.matchAll(/\p{L}{4,}/gu)].map(([letters]) => letters).sort((left, right) => right.length - left.length)[0];
  const type = /^loja/i.test(kind) ? 'Loja CTT' : 'Ponto CTT';
  return {
    type,
    terms: postcode ? [postcode] : [...new Set([town || name, word].filter((term): term is string => Boolean(term)))],
    read(reply, total) {
      const listed: unknown[] = isRecord(reply) && Array.isArray(reply.data) ? reply.data : [];
      // A page of a longer list can hold one of two points of the same name.
      if (total > listed.length) return '';
      const named = listed.filter(isRecord).filter((point) => point.active !== false && point.pointTypeDescription === type
        && key(clean(point.pointName, 200)) === key(name) && clean(point.postalCode, 20).startsWith(postcode));
      const [address, ...others] = new Set(named.map((point) => {
        const street = clean(point.address, 200), town = clean(`${clean(point.postalCode, 20)} ${clean(point.locality, 80)}`);
        return street && `${street}\n${town}`.trim();
      }));
      return address && !others.length ? `${kind} ${name}\n${address}` : '';
    },
  };
}

/** The waiting place a scan names with its address, or undefined when the directory does not list it once. */
export async function readCttPoint(place: string, { signal, timeoutMs, userAgent, fetcher }: {
  signal?: AbortSignal | undefined; timeoutMs: number; userAgent: string; fetcher?: typeof fetch | undefined;
}): Promise<string | undefined> {
  const search = cttPointSearch(place);
  const deadline = Date.now() + timeoutMs;
  for (const address of search?.terms ?? []) {
    const left = deadline - Date.now();
    if (left <= 0) break;
    const { response, bytes } = await fetchBounded(`${CTT_POINTS}?perPage=${PAGE}&offset=0`, { method: 'POST', signal, headers: {
      Accept: 'application/json', 'Content-Type': 'application/json', 'x-language-code': 'pt-PT', 'User-Agent': userAgent,
    }, body: JSON.stringify({ address, pointTypesDescription: [search!.type] }) }, { provider: 'CTT', timeoutMs: left, maxBytes: MAX_BYTES, fetcher });
    const total = response.headers.get('x-total-count');
    const found = search!.read(parseJsonBytes(bytes, 'CTT'), total ? Number(total) : PAGE + 1);
    if (found) return found;
  }
  return undefined;
}

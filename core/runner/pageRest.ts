import { carrierErrorKind, ChallengeError, NoHistoryError, type CarrierErrorKind } from '../errors/index.js';
import { trawlOutOfTime, type TrawlClient } from '../transport/trawl.js';
import { HoldKind, serviceTag } from './holds.js';

/** How many reads in a row a carrier's page has to refuse before lookups leave it. */
export const PAGE_REST_AFTER = 3;
/** How long lookups leave the page then. The first one after it reads the page again. */
export const PAGE_REST_MS = 30 * 60_000;

/** The reads each page refused since it last answered, and when lookups may read it again, by carrier and browser service. */
const spells = new Map<string, { refusals: number; until: number }>();
const rests = new HoldKind('page-rest', (key, until) => {
  // A saved rest had its refusals: one more after it starts the next.
  spells.set(key, { refusals: PAGE_REST_AFTER, until: Math.max(spells.get(key)?.until ?? 0, Math.min(until, Date.now() + PAGE_REST_MS)) });
});

/** What a carrier says about the number, which its page shows only once its check has passed. */
const ANSWERS: ReadonlySet<CarrierErrorKind> = new Set(['not_found', 'input_required', 'invalid_input']);

/**
 * A carrier's page that a bot check can close to the browser service, or to a local browser, for hours, whoever is
 * looked up. Each lookup then spends the browser's time on the same refusal. After `PAGE_REST_AFTER` refusals in a row the
 * carrier's lookups leave the page for `PAGE_REST_MS` and end at once with the check's failure, so a later
 * step or a provider has the time. The next lookup reads the page: an answer ends the spell, a refusal
 * starts another rest. Every tracker in the process that uses the browser shares the count. A restart
 * forgets it unless the host keeps adapters' holds (`keepAdapterHolds`), which keep a running rest.
 */
export class PageRest {
  readonly #key: string | null;

  /** `browser` is the browser service, or the local browser's path or address for an adapter that reads the page with it. */
  constructor(carrier: string, browser: TrawlClient | string | null | undefined) {
    const service = typeof browser === 'string' ? browser : browser?.endpoint?.href;
    this.#key = service ? `${carrier} ${serviceTag(service)}` : null;
  }

  /** Whether lookups leave the page now. */
  get resting(): boolean {
    return (this.#spell?.until ?? 0) > Date.now();
  }

  /** Whether the page refused the last read that reached its check: the next needs only the time an open page takes. */
  get refusing(): boolean {
    return this.#spell !== undefined;
  }

  get #spell() {
    return this.#key === null ? undefined : spells.get(this.#key);
  }

  /** One read of the page, unless lookups leave it now; what it says of the check is kept. */
  async read<T>(provider: string, read: () => Promise<T>): Promise<T> {
    if (this.resting) throw new ChallengeError(provider, `${provider} refused the browser's last reads; its page is read again later`);
    try {
      const answer = await read();
      this.#answered();
      return answer;
    } catch (error) {
      const kind = carrierErrorKind(error);
      // A read the service had no time to finish says nothing by itself; after a refusal it is most likely the same check.
      const unfinished = trawlOutOfTime(error) || (error instanceof Error && trawlOutOfTime(error.cause));
      if (kind === 'challenge' || (unfinished && this.refusing)) this.#refused();
      else if ((kind !== null && ANSWERS.has(kind)) || error instanceof NoHistoryError) this.#answered();
      throw error;
    }
  }

  #answered(): void {
    if (this.#key !== null) spells.delete(this.#key);
  }

  #refused(): void {
    if (this.#key === null) return;
    const refusals = (this.#spell?.refusals ?? 0) + 1;
    const until = refusals >= PAGE_REST_AFTER ? Date.now() + PAGE_REST_MS : 0;
    spells.set(this.#key, { refusals, until });
    if (until) rests.save(this.#key, until);
  }
}

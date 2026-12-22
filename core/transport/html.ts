/**
 * Parses a carrier's markup. Adapters take `load` from here, never from cheerio: this one refuses a page
 * whose size or depth no real page has, before it can hold the process.
 *
 * Selectors, and the parser itself when formatting tags stay open, take time or memory with the square of
 * the depth: 128 KB of nothing but open tags can fill the heap. Browsers stop nesting at 512 levels, so a
 * page a person can read is never deeper.
 */
import { load as parse, type Cheerio, type CheerioAPI, type CheerioOptions } from 'cheerio';
import { adapter } from 'parse5-htmlparser2-tree-adapter';
import { SchemaError } from '../errors/index.js';

export type { Cheerio, CheerioAPI };
export { contains } from 'cheerio';

export const MAX_MARKUP_DEPTH = 512;
/** The largest reply an adapter reads is smaller. */
export const MAX_MARKUP_CHARS = 20_000_000;

interface Linked { parent: Linked | null }
type Pushed = Parameters<NonNullable<typeof adapter.onItemPush>>[0];

const tooDeep = () => new SchemaError('Markup', `The page nests its elements more than ${MAX_MARKUP_DEPTH} levels deep`);

/** cheerio's own tree adapter, which stops the parser at the first element that is too deep. */
function boundedAdapter(): typeof adapter {
  const depths = new WeakMap<Linked, number>();
  return {
    ...adapter,
    onItemPush(item: Pushed) {
      let depth = 1;
      // The parser moves elements when formatting tags cross, so a parent may not have been counted.
      for (let node = (item as Linked).parent; node; node = node.parent) {
        const known = depths.get(node);
        if (known !== undefined) { depth += known; break; }
        // The document itself is not a level.
        if (node.parent) depth += 1;
      }
      if (depth > MAX_MARKUP_DEPTH) throw tooDeep();
      depths.set(item, depth);
    },
  };
}

/** XML nests only as it is written, in time that follows its length, so its tree is measured once built. */
function checkDepth($: CheerioAPI): void {
  let level = $.root().contents().toArray();
  for (let depth = 1; level.length; depth += 1) {
    if (depth > MAX_MARKUP_DEPTH + 1) throw tooDeep();
    level = level.flatMap((node) => ('children' in node ? node.children : []));
  }
}

/** cheerio's `load` for text, with bounds on its size and depth. */
export function load(markup: string, options?: CheerioOptions | null, isDocument?: boolean): CheerioAPI {
  if (markup.length > MAX_MARKUP_CHARS) throw new SchemaError('Markup', `The page is longer than ${MAX_MARKUP_CHARS} characters`);
  const xml = Boolean(options?.xml ?? options?.xmlMode);
  if (!xml) return parse(markup, { ...options, treeAdapter: boundedAdapter() }, isDocument);
  const $ = parse(markup, options, isDocument);
  checkDepth($);
  return $;
}

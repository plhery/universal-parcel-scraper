/**
 * The id of the server action NETCO POST's tracking page calls for a waybill,
 * read from the page's client chunks. Next builds the page's reference with
 * `createServerReference("<id>", …, "trackLading")`: only an id bound to that
 * name counts, since the same chunk registers the page's lookup by DO code
 * (`trackLadingByDO`) next to it.
 */

/** Chunks read per discovery, the last ones the page loads first. */
export const MAX_CHUNKS = 8;

const SCRIPT = /<script\b([^>]*)>/gi;
const SOURCE = /\bsrc\s*=\s*["']([^"'<>]+)["']/i;
const LOOKUP = /createServerReference\)\(\s*"([0-9a-f]{40,42})"\s*,[\w$.\s,]{0,200}?,\s*"trackLading"\s*\)/;

/** Fetches a chunk's text within the bytes it may have. */
export type ChunkReader = (url: string) => Promise<string>;

/** The chunks the page's scripts load, in its order, except the polyfills older browsers take instead. */
export function pageChunks(html: string, page: string): string[] {
  const origin = new URL(page).origin;
  const chunks: string[] = [];
  for (const [, attributes = ''] of html.matchAll(SCRIPT)) {
    if (/\bnomodule\b/i.test(attributes)) continue;
    const path = SOURCE.exec(attributes)?.[1];
    if (path === undefined) continue;
    let url: URL;
    try {
      url = new URL(path.replace(/&amp;/g, '&'), page);
    } catch {
      continue;
    }
    if (url.origin !== origin || !/^\/_next\/static\/chunks\/[\w.-]+\.js$/.test(url.pathname)) continue;
    if (!chunks.includes(url.href)) chunks.push(url.href);
  }
  return chunks;
}

/** The id a chunk binds to the waybill lookup, if it builds that reference. */
export function lookupActionId(source: string): string | undefined {
  return LOOKUP.exec(source)?.[1];
}

/**
 * The action id the page's chunks bind to the waybill lookup. The tracking
 * view's code comes after the shared chunks it loads, so the chunks are read
 * from the last one back, one at a time, and never more than `MAX_CHUNKS`.
 */
export async function discoverActionId(html: string, page: string, read: ChunkReader): Promise<string | undefined> {
  for (const chunk of pageChunks(html, page).reverse().slice(0, MAX_CHUNKS)) {
    const found = lookupActionId(await read(chunk));
    if (found !== undefined) return found;
  }
  return undefined;
}

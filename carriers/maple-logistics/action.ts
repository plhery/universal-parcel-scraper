/**
 * The id of the server action Maple Logistics's tracking page calls for a parcel's history, read from the page's
 * client chunks. Next builds the page's reference with `createServerReference("<id>", …, "checkHistory")`: only an
 * id bound to that name counts, since a chunk can register other actions next to it.
 */

/** Chunks read per discovery, the last ones the page loads first. */
export const MAX_CHUNKS = 8;

const SCRIPT = /<script\b[^>]*?\bsrc\s*=\s*["']([^"'<>]+)["']/gi;
// Turbopack's runtime holds no page code.
const RUNTIME = /\/turbopack-[\w-]+\.js$/;
const LOOKUP = /createServerReference\)\(\s*"([0-9a-f]{40,42})"\s*,[\w$.\s,]{0,200}?,\s*"checkHistory"\s*\)/;

/** Fetches a chunk's text within the bytes it may have. */
export type ChunkReader = (url: string) => Promise<string>;

/** The page's own client chunks, in the order its script tags load them. */
export function pageChunks(html: string, page: string): string[] {
  const origin = new URL(page).origin;
  const chunks: string[] = [];
  for (const [, path = ''] of html.matchAll(SCRIPT)) {
    let url: URL;
    try {
      url = new URL(path.replace(/&amp;/g, '&'), page);
    } catch {
      continue;
    }
    if (url.origin !== origin || !/^\/_next\/static\/chunks\/[\w.-]+\.js$/.test(url.pathname) || RUNTIME.test(url.pathname)) continue;
    if (!chunks.includes(url.href)) chunks.push(url.href);
  }
  return chunks;
}

/** The id a chunk binds to the history lookup, if it builds that reference. */
export function lookupActionId(source: string): string | undefined {
  return LOOKUP.exec(source)?.[1];
}

/**
 * The action id the page's chunks bind to the history lookup. The page's own code comes after the shared chunks it
 * loads, so the chunks are read from the last one back, one at a time, and never more than `MAX_CHUNKS`.
 */
export async function discoverActionId(html: string, page: string, read: ChunkReader): Promise<string | undefined> {
  for (const chunk of pageChunks(html, page).reverse().slice(0, MAX_CHUNKS)) {
    const found = lookupActionId(await read(chunk));
    if (found !== undefined) return found;
  }
  return undefined;
}

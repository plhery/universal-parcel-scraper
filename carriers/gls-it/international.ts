import { IndeterminateError } from '../../core/errors/index.js';
import { decodeText, fetchBounded, textFromHtml, userAgentOf } from '../../core/transport/index.js';
import { PROVIDER } from './parser.js';

// The shipment search of GLS Italy's own site. Its form also takes the GLS group's parcel number of
// eleven digits, and the page it answers with prints the national number of the same shipment.
const SEARCH = 'https://www.gls-italy.com/index.php';
// The page is some thirty kilobytes.
const MAX_BYTES = 1024 * 1024;

export function glsItalyInternationalUrl(number: string): string {
  return `${SEARCH}?${new URLSearchParams({ option: 'com_gls', view: 'track_e_trace', mode: 'search',
    numero_spedizione: number, tipo_codice: 'internazionale' })}`;
}

/** The national number on a page whose shipment repeats the international number asked, else null. */
export function parseGLSItalyInternationalPage(html: string, international: string): string | null {
  const shipments = html.match(/<table\b[^>]*\bid="dettaglioSpedizioneRS"[^>]*>[\s\S]*?<\/table>/g) ?? [];
  if (shipments.length !== 1) return null;
  const sheet = textFromHtml(shipments[0], 4_000);
  if (/Rif\. Internazionale:\s*(\d+)(?!\S)/.exec(sheet)?.[1] !== international) return null;
  const [, depot, digits] = /N\. Spedizione:\s*([A-Z][A-Z0-9])\s?(\d{1,9})(?!\S)/.exec(sheet) ?? [];
  return depot && digits ? `${depot}${digits}` : null;
}

/** GLS Italy's national number for a parcel of the GLS group, by its eleven-digit parcel number. */
export async function glsItalyNationalNumber(international: string,
  options: { signal: AbortSignal; timeoutMs: number; fetcher?: typeof fetch; userAgent?: string }): Promise<string | null> {
  const { response, bytes } = await fetchBounded(glsItalyInternationalUrl(international), {
    signal: options.signal, headers: { Accept: 'text/html', 'User-Agent': userAgentOf(options.userAgent) },
  }, { provider: PROVIDER, timeoutMs: Math.max(1, Math.floor(options.timeoutMs)), maxBytes: MAX_BYTES, fetcher: options.fetcher });
  if (!response.ok) throw new IndeterminateError(PROVIDER, 'GLS Italy did not answer its shipment search', { status: response.status });
  return parseGLSItalyInternationalPage(decodeText(bytes), international);
}

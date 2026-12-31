/** The browser service's releases, by how a reply carries the page's own bytes. */
export const TRAWL_RELEASES = ['2.0', '2.1'] as const;

/**
 * The browser service's reply to a native request a browser tier read. TRAWL 2.0 always sends
 * the page's bytes as `body`; from 2.1 a reply that has `html` leaves them out unless the request
 * asks for `responseBody: 'raw'`.
 */
export function trawlReply(release: typeof TRAWL_RELEASES[number], init: RequestInit | undefined,
  page: { url: string; html: string; body: string }): Response {
  const request = JSON.parse(init!.body as string) as { responseBody?: string };
  const { body, ...rest } = page;
  const sent = release === '2.0' || request.responseBody === 'raw' || !page.html;
  return new Response(JSON.stringify({ statusCode: 200, tier: 3, ...rest,
    ...(sent ? { body: { type: 'Buffer', data: [...new TextEncoder().encode(body)] } } : {}) }),
  { headers: { 'Content-Type': 'application/json' } });
}

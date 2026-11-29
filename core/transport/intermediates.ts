import { rootCertificates } from 'node:tls';
import { Agent } from 'undici';
import { fetchTrusting } from './https.js';
import { transportOf } from './transportOf.js';

/**
 * The fetch an adapter reads a server through when the server sends its
 * certificate without the intermediate, which Node does not fetch itself. Over
 * the global fetch it is {@link fetchTrusting}. A host's own fetcher keeps its
 * handling: each request hands it a dispatcher that trusts Node's root
 * certificates and the intermediates, which a fetcher built on fetch uses for a
 * host it does not route through a dispatcher of its own, such as a proxy. The
 * intermediates apply to these requests only, never to the process.
 */
export function trustingIntermediates(intermediates: readonly string[]): (fetcher: typeof fetch | undefined) => typeof fetch {
  let native: typeof fetch | undefined;
  let dispatcher: Agent | undefined;
  return (fetcher) => {
    if (fetcher === undefined || transportOf(fetcher) === undefined) return native ??= fetchTrusting(intermediates);
    return (input, init) => fetcher(input, { ...init,
      dispatcher: dispatcher ??= new Agent({ connect: { ca: [...rootCertificates, ...intermediates] } }) } as RequestInit);
  };
}

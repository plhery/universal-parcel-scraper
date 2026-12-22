import { Agent as HttpsAgent } from 'node:https';
import { Agent } from 'undici';
import { fetchThrough } from './https.js';
import { transportOf } from './transportOf.js';

let native: typeof fetch | undefined;
let dispatcher: Agent | undefined;

/**
 * The fetch an adapter reads a server through when the server offers HTTP/2 and then refuses its
 * requests with `HTTP_1_1_REQUIRED`, as some IIS hosts do. A browser resends such a request over HTTP/1.1;
 * Node's fetch fails it. Over the global fetch it reads through Node's HTTPS client, which speaks HTTP/1.1
 * alone; a host's own fetcher gets a dispatcher that offers no HTTP/2 on each request, which one that routes
 * the host through a dispatcher of its own, such as a proxy, replaces with that one.
 */
export function overHttp1(fetcher: typeof fetch | undefined): typeof fetch {
  if (fetcher === undefined || transportOf(fetcher) === undefined) return native ??= fetchThrough(new HttpsAgent());
  return (input, init) => fetcher(input, { ...init, dispatcher: dispatcher ??= new Agent({ allowH2: false }) } as RequestInit);
}

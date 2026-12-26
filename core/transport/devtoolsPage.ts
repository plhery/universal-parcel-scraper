import { carrierErrorKind, TransportError } from '../errors/index.js';
import { DevToolsConnection, devToolsEndpoint, type DevToolsCapture } from './devtoolsBrowser.js';
import { DevToolsHand, type Box } from './devtoolsHand.js';

/** A request the page sent; `body` is null for one without, or one too large for the browser to report. */
export interface DevToolsRequest { url: string; method: string; body: string | null }

export interface DevToolsPageOptions {
  provider: string;
  /** The browser's DevTools WebSocket, as the DevTools browser service serves it. */
  endpoint: string;
  timeoutMs: number;
  /** The largest reply `DevToolsPage.reply` keeps the body of. */
  maxBytes: number;
  signal?: AbortSignal;
}

/** Time kept back from the visit to dispose of its context. */
const CLEANUP_MS = 1_500;

type Params = Record<string, unknown>;
interface Watch { matches: (request: DevToolsRequest) => boolean; settle: (capture: DevToolsCapture) => void; fail: (error: unknown) => void }

const record = (value: unknown): Params => (value && typeof value === 'object' ? value as Params : {});
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/**
 * Opens a blank page in a new private context of a Chrome reached over the DevTools protocol and hands it to
 * `visit`, which loads a site and uses it. No script is evaluated in the page: it is read through the DOM and
 * Network domains and driven by trusted input. The context is disposed after the visit, and by the browser if the
 * connection drops.
 */
export async function onDevToolsPage<T>(options: DevToolsPageOptions, visit: (page: DevToolsPage) => Promise<T>): Promise<T> {
  const { provider } = options;
  const endpoint = devToolsEndpoint(options.endpoint);
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= CLEANUP_MS || options.timeoutMs > 60_000) {
    throw new TypeError('DevTools page timeout must be between 1500 and 60000 ms');
  }
  options.signal?.throwIfAborted();
  const connection = new DevToolsConnection(endpoint, provider);
  const hardStop = setTimeout(() => connection.close(), options.timeoutMs);
  const abort = () => connection.close();
  options.signal?.addEventListener('abort', abort, { once: true });
  const until = performance.now() + options.timeoutMs - CLEANUP_MS;
  try {
    await connection.opened;
    const context = text((await connection.send('Target.createBrowserContext', { disposeOnDetach: true })).browserContextId);
    if (!context) throw new TransportError(provider, `${provider} browser service gave no browser context`);
    try {
      const target = text((await connection.send('Target.createTarget', { url: 'about:blank', browserContextId: context })).targetId);
      const session = target && text((await connection.send('Target.attachToTarget', { targetId: target, flatten: true })).sessionId);
      if (!session) throw new TransportError(provider, `${provider} browser service gave no page`);
      return await visit(new DevToolsPage(connection, session, options, until));
    } finally {
      await connection.send('Target.disposeBrowserContext', { browserContextId: context }).catch(() => {});
    }
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    if (carrierErrorKind(error)) throw error;
    // Connection diagnostics can contain the endpoint's capability path.
    throw new TransportError(provider, `${provider} browser service is unavailable`);
  } finally {
    clearTimeout(hardStop);
    options.signal?.removeEventListener('abort', abort);
    connection.close();
  }
}

/** A page of a private browser context, for the length of its visit. */
export class DevToolsPage {
  readonly hand = new DevToolsHand((method, params) => this.#send(method, params), (ms) => this.pause(ms));
  /** The status the page itself was answered with, once it loaded. */
  documentStatus: number | null = null;
  readonly #watches = new Set<Watch>();
  readonly #kept = new Map<string, { watch: Watch; status?: number; headers?: Record<string, string> }>();

  constructor(private readonly connection: DevToolsConnection, private readonly session: string,
    private readonly options: DevToolsPageOptions, private readonly until: number) {
    connection.listen(session, (method, params) => this.#observe(method, params));
  }

  /** The visit's time left, less its clean-up. */
  get leftMs(): number { return Math.max(0, this.until - performance.now()); }

  async open(url: string): Promise<void> {
    await this.#send('Network.enable');
    const navigation = await this.#send('Page.navigate', { url });
    if (text(navigation.errorText)) throw new TransportError(this.options.provider, `${this.options.provider}'s tracker page did not load`);
  }

  /**
   * The reply to the first request from now on that `matches`. The returned function waits for it, `ms` at most, and
   * gives null when none came: ask before the page is made to send the request.
   */
  reply(matches: Watch['matches']): (ms: number) => Promise<DevToolsCapture | null> {
    const { provider } = this.options;
    let watch!: Watch;
    const answered = new Promise<DevToolsCapture>((settle, fail) => { watch = { matches, settle, fail }; });
    void answered.catch(() => {});
    this.#watches.add(watch);
    return async (ms) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([answered,
          new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), Math.min(ms, this.leftMs)); }),
          this.connection.closed.then(() => { throw new TransportError(provider, `${provider} browser service closed the page`); })]);
      } finally {
        clearTimeout(timer);
        this.#watches.delete(watch);
      }
    };
  }

  /** Where the last element an XPath finds on show is, scrolled into view; null when none is. */
  async find(xpath: string): Promise<Box | null> {
    await this.#send('DOM.getDocument', { depth: 0 });
    const search = await this.#send('DOM.performSearch', { query: xpath });
    const searchId = text(search.searchId), count = typeof search.resultCount === 'number' ? search.resultCount : 0;
    if (!searchId) return null;
    try {
      if (!count) return null;
      const { nodeIds } = await this.#send('DOM.getSearchResults', { searchId, fromIndex: 0, toIndex: count });
      for (const nodeId of Array.isArray(nodeIds) ? nodeIds.reverse() : []) {
        if (!await this.#box(nodeId)) continue;
        await this.#send('DOM.scrollIntoViewIfNeeded', { nodeId }).catch(() => {});
        return await this.#box(nodeId);
      }
      return null;
    } finally {
      await this.#send('DOM.discardSearchResults', { searchId }).catch(() => {});
    }
  }

  async pause(ms: number): Promise<void> {
    await new Promise<void>((resolve) => { setTimeout(resolve, Math.min(ms, this.leftMs)); });
    this.options.signal?.throwIfAborted();
  }

  #send(method: string, params: Params = {}): Promise<Params> {
    return this.connection.send(method, params, this.session);
  }

  /** An element's place in the window; null for one that is not laid out. */
  async #box(nodeId: unknown): Promise<Box | null> {
    const model = record((await this.#send('DOM.getBoxModel', { nodeId }).catch((): Params => ({}))).model);
    const content = Array.isArray(model.content) ? model.content.map(Number) : [];
    return content.length >= 2 && typeof model.width === 'number' && typeof model.height === 'number' && model.width > 0 && model.height > 0
      ? { x: content[0]!, y: content[1]!, width: model.width, height: model.height } : null;
  }

  #observe(method: string, params: Params): void {
    const id = text(params.requestId);
    if (!id) return;
    const { provider, maxBytes } = this.options;
    const kept = this.#kept.get(id);
    if (method === 'Network.requestWillBeSent') {
      const { url, method: verb, postData } = record(params.request);
      if (typeof url !== 'string' || typeof verb !== 'string') return;
      const watch = [...this.#watches].find(({ matches }) => matches({ url, method: verb, body: text(postData) }));
      if (!watch) return;
      this.#watches.delete(watch);
      this.#kept.set(id, { watch });
    } else if (method === 'Network.responseReceived') {
      const response = record(params.response);
      const status = typeof response.status === 'number' ? response.status : 0;
      if (params.type === 'Document' && this.documentStatus === null) this.documentStatus = status;
      if (kept) Object.assign(kept, { status, headers: Object.fromEntries(Object.entries(record(response.headers))
        .flatMap(([name, value]) => (typeof value === 'string' ? [[name.toLowerCase(), value]] : []))) });
    } else if (method === 'Network.loadingFinished' && kept?.status !== undefined) {
      this.#kept.delete(id);
      const { watch, status, headers = {} } = kept;
      if (typeof params.encodedDataLength === 'number' && params.encodedDataLength > maxBytes) {
        watch.settle({ status, headers, body: null, truncated: true });
        return;
      }
      this.#send('Network.getResponseBody', { requestId: id }).then((reply) => {
        const body = text(reply.body);
        if (body === null) throw new TransportError(provider, `${provider} returned an unreadable tracking response`);
        const decoded = reply.base64Encoded === true ? new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0))) : body;
        const truncated = decoded.length > maxBytes;
        watch.settle({ status, headers, body: truncated ? null : decoded, truncated });
      }).catch(watch.fail);
    } else if (method === 'Network.loadingFailed' && kept) {
      this.#kept.delete(id);
      kept.watch.fail(new TransportError(provider, `${provider}'s tracking request failed in the browser`));
    }
  }
}

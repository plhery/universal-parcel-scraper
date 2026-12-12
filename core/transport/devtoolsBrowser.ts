import { carrierErrorKind, TransportError } from '../errors/index.js';

/** The reply a page's own request got, as the browser received it. */
export interface DevToolsCapture { status: number; headers: Record<string, string>; body: string | null; truncated: boolean }

/** What a page visit saw: its document's status and the reply to the request it was watched for, if one came. */
export interface DevToolsVisit { documentStatus: number | null; capture: DevToolsCapture | null }

export interface DevToolsVisitOptions {
  provider: string;
  /** The browser's DevTools WebSocket, as the DevTools browser service serves it. */
  endpoint: string;
  /** The page to open. */
  page: string;
  /** The exact address of the GET request the page sends, whose reply is kept. */
  request: string;
  timeoutMs: number;
  maxBytes: number;
  signal?: AbortSignal;
}

/** Statuses a check gives a request it turns away; the page may get a new token and ask again. */
const REFUSALS = new Set([401, 403, 406]);
/** Time kept back from the visit to dispose of its context. */
const CLEANUP_MS = 1_500;

type Params = Record<string, unknown>;
interface Message { id?: number; method?: string; sessionId?: string; params?: Params; result?: Params; error?: unknown }

const record = (value: unknown): Params => (value && typeof value === 'object' ? value as Params : {});
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/**
 * Open a page in a new private context of a Chrome reached over the DevTools protocol and keep the
 * reply to the page's own request for one exact address. Only the Network domain is enabled and no
 * script is evaluated in the page, so its checks see a browser that nothing instruments. A refusal
 * is kept while the page may still ask again; without a reply before the deadline the visit has no
 * capture. The context is disposed after the visit, and by the browser if the connection drops.
 */
export async function visitWithDevTools(options: DevToolsVisitOptions): Promise<DevToolsVisit> {
  const { provider } = options;
  const endpoint = devToolsEndpoint(options.endpoint);
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= CLEANUP_MS || options.timeoutMs > 60_000) {
    throw new TypeError('DevTools visit timeout must be between 1500 and 60000 ms');
  }
  options.signal?.throwIfAborted();
  const connection = new DevToolsConnection(endpoint, provider);
  const hardStop = setTimeout(() => connection.close(), options.timeoutMs);
  const abort = () => connection.close();
  options.signal?.addEventListener('abort', abort, { once: true });
  const watchUntil = performance.now() + options.timeoutMs - CLEANUP_MS;
  try {
    await connection.opened;
    const context = text(record(await connection.send('Target.createBrowserContext', { disposeOnDetach: true })).browserContextId);
    if (!context) throw new TransportError(provider, `${provider} browser service gave no browser context`);
    try {
      const target = text(record(await connection.send('Target.createTarget', { url: 'about:blank', browserContextId: context })).targetId);
      const session = target && text(record(await connection.send('Target.attachToTarget', { targetId: target, flatten: true })).sessionId);
      if (!session) throw new TransportError(provider, `${provider} browser service gave no page`);
      return await watch(connection, session, options, watchUntil);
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

function devToolsEndpoint(raw: string): string {
  let url: URL;
  try { url = new URL(raw); } catch { throw new TypeError('DevTools endpoint must be a WebSocket URL'); }
  if (!['ws:', 'wss:'].includes(url.protocol) || !url.hostname || url.username || url.password || url.hash) {
    throw new TypeError('DevTools endpoint must be a WebSocket URL');
  }
  return url.href;
}

async function watch(connection: DevToolsConnection, session: string, options: DevToolsVisitOptions, until: number): Promise<DevToolsVisit> {
  const { provider } = options;
  let documentStatus: number | null = null;
  let refused: DevToolsCapture | null = null;
  const watched = new Map<string, { status: number; headers: Record<string, string> } | null>();
  let settle!: (visit: DevToolsVisit) => void;
  let fail!: (error: unknown) => void;
  const visit = new Promise<DevToolsVisit>((resolve, reject) => { settle = resolve; fail = reject; });
  void visit.catch(() => {});
  const keep = (capture: DevToolsCapture) => {
    if (REFUSALS.has(capture.status)) refused = capture;
    else settle({ documentStatus, capture });
  };
  const read = async (id: string, length: number) => {
    const response = watched.get(id);
    watched.delete(id);
    if (!response) return;
    if (length > options.maxBytes) { keep({ ...response, body: null, truncated: true }); return; }
    const reply = record(await connection.send('Network.getResponseBody', { requestId: id }, session));
    const body = text(reply.body);
    if (body === null) throw new TransportError(provider, `${provider} returned an unreadable tracking response`);
    const decoded = reply.base64Encoded === true ? new TextDecoder().decode(Uint8Array.from(atob(body), (c) => c.charCodeAt(0))) : body;
    keep(decoded.length > options.maxBytes ? { ...response, body: null, truncated: true } : { ...response, body: decoded, truncated: false });
  };
  const stop = connection.listen(session, (method, params) => {
    const id = text(params.requestId);
    if (!id) return;
    if (method === 'Network.requestWillBeSent') {
      const request = record(params.request);
      if (request.url === options.request && request.method === 'GET') watched.set(id, null);
    } else if (method === 'Network.responseReceived') {
      const response = record(params.response);
      const status = typeof response.status === 'number' ? response.status : 0;
      if (params.type === 'Document' && response.url === options.page && documentStatus === null) documentStatus = status;
      if (watched.has(id)) {
        const headers = Object.fromEntries(Object.entries(record(response.headers))
          .flatMap(([name, value]) => (typeof value === 'string' ? [[name.toLowerCase(), value]] : [])));
        watched.set(id, { status, headers });
      }
    } else if (method === 'Network.loadingFinished' && watched.get(id)) {
      read(id, typeof params.encodedDataLength === 'number' ? params.encodedDataLength : 0).catch(fail);
    } else if (method === 'Network.loadingFailed' && watched.has(id)) {
      watched.delete(id);
      if (params.canceled !== true) fail(new TransportError(provider, `${provider}'s tracking request failed in the browser`));
    }
  });
  const deadline = setTimeout(() => settle({ documentStatus, capture: refused }), Math.max(0, until - performance.now()));
  try {
    await connection.send('Network.enable', {}, session);
    const navigation = record(await connection.send('Page.navigate', { url: options.page }, session));
    if (text(navigation.errorText)) throw new TransportError(provider, `${provider}'s tracker page did not load`);
    return await Promise.race([visit, connection.closed.then(() => { throw new TransportError(provider, `${provider} browser service closed the page`); })]);
  } finally {
    clearTimeout(deadline);
    stop();
  }
}

/** One DevTools WebSocket: commands answered by id, events by session. */
class DevToolsConnection {
  readonly opened: Promise<void>;
  readonly closed: Promise<void>;
  readonly #socket: WebSocket;
  readonly #pending = new Map<number, { resolve: (result: Params) => void; reject: (error: Error) => void }>();
  readonly #listeners = new Set<{ session: string; on: (method: string, params: Params) => void }>();
  #next = 0;

  constructor(endpoint: string, private readonly provider: string) {
    this.#socket = new WebSocket(endpoint);
    const unavailable = () => new TransportError(provider, `${provider} browser service is unavailable`);
    this.opened = new Promise((resolve, reject) => {
      this.#socket.addEventListener('open', () => resolve(), { once: true });
      this.#socket.addEventListener('close', () => reject(unavailable()), { once: true });
    });
    void this.opened.catch(() => {});
    this.closed = new Promise((resolve) => {
      this.#socket.addEventListener('close', () => {
        for (const waiting of this.#pending.values()) waiting.reject(unavailable());
        this.#pending.clear();
        resolve();
      }, { once: true });
    });
    this.#socket.addEventListener('message', (event) => {
      let message: Message;
      try { message = record(JSON.parse(String(event.data))); } catch { return; }
      if (typeof message.id === 'number') {
        const waiting = this.#pending.get(message.id);
        this.#pending.delete(message.id);
        if (message.error !== undefined) waiting?.reject(new TransportError(provider, `${provider} browser service refused a command`));
        else waiting?.resolve(record(message.result));
      } else if (typeof message.method === 'string' && typeof message.sessionId === 'string') {
        for (const listener of this.#listeners) {
          if (listener.session === message.sessionId) listener.on(message.method, record(message.params));
        }
      }
    });
  }

  send(method: string, params: Params, session?: string): Promise<Params> {
    if (this.#socket.readyState !== WebSocket.OPEN) return Promise.reject(new TransportError(this.provider, `${this.provider} browser service is unavailable`));
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#socket.send(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }));
    });
  }

  listen(session: string, on: (method: string, params: Params) => void): () => void {
    const listener = { session, on };
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  }

  close(): void {
    if (this.#socket.readyState === WebSocket.CONNECTING || this.#socket.readyState === WebSocket.OPEN) this.#socket.close();
  }
}

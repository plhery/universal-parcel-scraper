/** A request the fake page sends, with the reply it gets. */
export interface FakeExchange {
  url: string; method?: string; postData?: string; status?: number; body?: string; base64?: boolean;
  /** The reply's size on the wire, its body's when absent. */
  length?: number;
  failed?: boolean;
}

export interface FakePage {
  /** The page's own status, 200 when absent. */
  document?: number;
  /** The place and size of the elements each XPath finds, in the page's order; one of no size is not laid out. */
  elements?: Record<string, Array<[number, number, number, number]>>;
  /** What the page sends once it loaded, and after Enter, given what was typed. */
  loads?: FakeExchange[];
  sends?: (typed: string) => FakeExchange[];
  /** The browser service refuses the connection. */
  down?: boolean;
  /** The browser drops the connection once the page loaded. */
  drops?: boolean;
}

interface Command { id: number; method: string; params: Record<string, unknown>; sessionId?: string }

/** A Chrome reached over DevTools, as a `WebSocket` to stub, that shows `page` and answers what a visit of one page asks. */
export class FakeDevToolsPage extends EventTarget {
  static readonly CONNECTING = 0; static readonly OPEN = 1; static readonly CLOSING = 2; static readonly CLOSED = 3;
  static page: FakePage = {};
  static opened: FakeDevToolsPage[] = [];
  readyState = 0;
  typed = '';
  readonly sent: Command[] = [];
  /** Where the pointer was pressed. */
  readonly clicks: Array<[number, number]> = [];
  readonly #bodies = new Map<string, FakeExchange>();
  readonly #page = FakeDevToolsPage.page;
  #nodes: Array<[number, number, number, number]> = [];

  static reset(page: FakePage = {}): void { FakeDevToolsPage.page = page; FakeDevToolsPage.opened = []; }

  constructor(readonly url: string) {
    super();
    FakeDevToolsPage.opened.push(this);
    setTimeout(() => {
      if (this.#page.down) { this.close(); return; }
      this.readyState = 1;
      this.dispatchEvent(new Event('open'));
    }, 0);
  }

  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }

  send(data: string): void {
    const command = JSON.parse(data) as Command;
    const { method, params } = command;
    this.sent.push(command);
    if (method === 'DOM.performSearch') this.#nodes = this.#page.elements?.[String(params.query)] ?? [];
    const box = method === 'DOM.getBoxModel' ? this.#nodes[Number(params.nodeId) - 100] : undefined;
    const kept = this.#bodies.get(String(params.requestId));
    const result: Record<string, unknown> | undefined = {
      'Target.createBrowserContext': { browserContextId: 'context-1' }, 'Target.createTarget': { targetId: 'target-1' },
      'Target.attachToTarget': { sessionId: 'session-1' }, 'DOM.performSearch': { searchId: 'search-1', resultCount: this.#nodes.length },
      'DOM.getSearchResults': { nodeIds: this.#nodes.map((_, index) => 100 + index) },
      'DOM.getBoxModel': box && { model: { content: [box[0], box[1]], width: box[2], height: box[3] } },
      'Network.getResponseBody': { body: kept?.body ?? '', base64Encoded: kept?.base64 === true },
    }[method] ?? {};
    setTimeout(() => this.#emit({ id: command.id, result }), 0);
    if (method === 'Page.navigate') setTimeout(() => this.#load(String(params.url)), 0);
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mousePressed') this.clicks.push([Number(params.x), Number(params.y)]);
    if (method === 'Input.dispatchKeyEvent' && params.type === 'keyDown') {
      if (params.key !== 'Enter') this.typed += String(params.text);
      else setTimeout(() => this.#exchange(this.#page.sends?.(this.typed) ?? [], 'sent'), 0);
    }
  }

  #emit(message: Record<string, unknown>): void {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }));
  }

  #load(url: string): void {
    this.#emit({ sessionId: 'session-1', method: 'Network.responseReceived',
      params: { requestId: 'document', type: 'Document', response: { url, status: this.#page.document ?? 200, headers: {} } } });
    this.#exchange(this.#page.loads ?? [], 'loaded');
    if (this.#page.drops) this.close();
  }

  #exchange(exchanges: FakeExchange[], when: string): void {
    exchanges.forEach((exchange, index) => {
      const requestId = `${when}-${index}`, { url, method = 'GET', postData, status = 200, body = '' } = exchange;
      const event = (name: string, params: Record<string, unknown>) => this.#emit({ sessionId: 'session-1', method: `Network.${name}`, params: { requestId, ...params } });
      this.#bodies.set(requestId, exchange);
      event('requestWillBeSent', { request: { url, method, ...(postData === undefined ? {} : { postData }) } });
      if (exchange.failed) { event('loadingFailed', {}); return; }
      event('responseReceived', { type: 'XHR', response: { url, status, headers: { 'Content-Type': 'application/json' } } });
      event('loadingFinished', { encodedDataLength: exchange.length ?? body.length });
    });
  }
}

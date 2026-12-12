import { afterEach, describe, expect, it, vi } from 'vitest';
import { visitWithDevTools } from './devtoolsBrowser.js';

const PAGE = 'https://tracker.example/pub/tracking/69000000001?language=en';
const REQUEST = 'https://tracker.example/rest/public/track?id=69000000001&language=en&mobile=N';
const ENDPOINT = 'ws://10.0.0.1:3002/' + 's'.repeat(40);

interface Sent { id: number; method: string; params: Record<string, unknown>; sessionId?: string }
type Reply = { status: number; body?: string; base64?: boolean; length?: number; url?: string; method?: string; failed?: boolean };

/** A browser that answers DevTools commands and, once navigated, sends the scripted requests. */
class FakeSocket extends EventTarget {
  static readonly CONNECTING = 0; static readonly OPEN = 1; static readonly CLOSING = 2; static readonly CLOSED = 3;
  static last: FakeSocket | null = null;
  static script: { document?: number | null; replies?: Reply[]; refuseOpen?: boolean } = {};
  readyState = 0;
  readonly sent: Sent[] = [];
  readonly bodies = new Map<string, Reply>();
  constructor(readonly url: string) {
    super();
    FakeSocket.last = this;
    setTimeout(() => {
      if (FakeSocket.script.refuseOpen) { this.close(); return; }
      this.readyState = 1; this.dispatchEvent(new Event('open'));
    }, 0);
  }
  send(data: string) {
    const message = JSON.parse(data) as Sent;
    this.sent.push(message);
    const results: Record<string, Record<string, unknown>> = {
      'Target.createBrowserContext': { browserContextId: 'context-1' }, 'Target.createTarget': { targetId: 'target-1' },
      'Target.attachToTarget': { sessionId: 'session-1' }, 'Page.navigate': { frameId: 'frame-1' },
    };
    if (message.method === 'Network.getResponseBody') {
      const reply = this.bodies.get(String(message.params.requestId))!;
      this.answer(message.id, { body: reply.body, base64Encoded: reply.base64 === true });
      return;
    }
    this.answer(message.id, results[message.method] ?? {});
    if (message.method === 'Page.navigate') setTimeout(() => this.load(), 0);
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3; this.dispatchEvent(new Event('close'));
  }
  answer(id: number, result: Record<string, unknown>) {
    setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id, result }) })), 0);
  }
  emit(method: string, params: Record<string, unknown>, sessionId = 'session-1') {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ method, params, sessionId }) }));
  }
  load() {
    const { document = 200, replies = [] } = FakeSocket.script;
    if (document !== null) this.emit('Network.responseReceived', { requestId: 'doc', type: 'Document', response: { url: PAGE, status: document, headers: {} } });
    replies.forEach((reply, index) => {
      const requestId = `r${index}`;
      this.bodies.set(requestId, reply);
      this.emit('Network.requestWillBeSent', { requestId, request: { url: reply.url ?? REQUEST, method: reply.method ?? 'GET' } });
      if (reply.failed) { this.emit('Network.loadingFailed', { requestId, canceled: false }); return; }
      this.emit('Network.responseReceived', { requestId, type: 'XHR', response: { url: reply.url ?? REQUEST, status: reply.status, headers: { 'Retry-After': '60' } } });
      this.emit('Network.loadingFinished', { requestId, encodedDataLength: reply.length ?? (reply.body ?? '').length });
    });
  }
}

const visit = (overrides: Partial<Parameters<typeof visitWithDevTools>[0]> = {}) =>
  visitWithDevTools({ provider: 'Tracker', endpoint: ENDPOINT, page: PAGE, request: REQUEST, timeoutMs: 5_000, maxBytes: 1_000, ...overrides });

afterEach(() => { vi.unstubAllGlobals(); FakeSocket.script = {}; FakeSocket.last = null; });

describe('visitWithDevTools', () => {
  it('keeps the reply to the page\'s exact request, with nothing but Target, Network and Page, and disposes its context', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    FakeSocket.script = { replies: [{ status: 200, body: 'other', url: `${REQUEST}0` }, { status: 200, body: 'posted', method: 'POST' },
      { status: 200, body: '{"barcode":"69000000001"}' }] };
    await expect(visit()).resolves.toEqual({ documentStatus: 200,
      capture: { status: 200, headers: { 'retry-after': '60' }, body: '{"barcode":"69000000001"}', truncated: false } });
    const socket = FakeSocket.last!;
    expect(socket.url).toBe(ENDPOINT);
    expect(socket.sent.map(message => message.method)).toEqual(['Target.createBrowserContext', 'Target.createTarget', 'Target.attachToTarget',
      'Network.enable', 'Page.navigate', 'Network.getResponseBody', 'Target.disposeBrowserContext']);
    expect(socket.sent[0]!.params).toEqual({ disposeOnDetach: true });
    expect(socket.sent.find(message => message.method === 'Page.navigate')).toMatchObject({ params: { url: PAGE }, sessionId: 'session-1' });
    expect(socket.sent.at(-1)!.params).toEqual({ browserContextId: 'context-1' });
    expect(socket.readyState).toBe(FakeSocket.CLOSED);
  });

  it('waits past a refusal for the page\'s next request, and keeps the refusal when none comes', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    FakeSocket.script = { replies: [{ status: 406, body: '' }, { status: 404, body: 'gone' }] };
    await expect(visit()).resolves.toMatchObject({ capture: { status: 404, body: 'gone' } });
    FakeSocket.script = { replies: [{ status: 406, body: '' }] };
    await expect(visit({ timeoutMs: 2_000 })).resolves.toMatchObject({ documentStatus: 200, capture: { status: 406 } });
  });

  it('has no capture when the page sends no request before the deadline, and keeps the document\'s status', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    FakeSocket.script = { document: 403 };
    await expect(visit({ timeoutMs: 2_000 })).resolves.toEqual({ documentStatus: 403, capture: null });
    expect(FakeSocket.last!.sent.at(-1)!.method).toBe('Target.disposeBrowserContext');
  });

  it('decodes a base64 body and leaves out one over the limit', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    FakeSocket.script = { replies: [{ status: 200, body: Buffer.from('{"ok":"é"}').toString('base64'), base64: true }] };
    await expect(visit()).resolves.toMatchObject({ capture: { body: '{"ok":"é"}', truncated: false } });
    FakeSocket.script = { replies: [{ status: 200, body: 'x', length: 5_000 }] };
    await expect(visit()).resolves.toMatchObject({ capture: { status: 200, body: null, truncated: true } });
    expect(FakeSocket.last!.sent.map(message => message.method)).not.toContain('Network.getResponseBody');
  });

  it('fails a request the browser could not load as a transport error', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    FakeSocket.script = { replies: [{ status: 0, failed: true }] };
    await expect(visit()).rejects.toMatchObject({ kind: 'transport' });
  });

  it('refuses an endpoint that is not a WebSocket URL and names no capability path when the service is down', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    for (const endpoint of ['http://10.0.0.1:3002/x', 'ws://user:pass@10.0.0.1:3002/x', 'ws://10.0.0.1:3002/x#y', 'not a url']) {
      await expect(visit({ endpoint })).rejects.toBeInstanceOf(TypeError);
    }
    await expect(visit({ timeoutMs: 100 })).rejects.toBeInstanceOf(TypeError);
    FakeSocket.script = { refuseOpen: true };
    const error = await visit().catch((reason: unknown) => reason);
    expect(error).toMatchObject({ kind: 'transport' });
    expect(String((error as Error).message)).not.toContain('s'.repeat(40));
  });

  it('passes on the caller\'s abort as it is', async () => {
    vi.stubGlobal('WebSocket', FakeSocket);
    const controller = new AbortController();
    const reason = new Error('stopped');
    const pending = visit({ signal: controller.signal });
    setTimeout(() => controller.abort(reason), 5);
    await expect(pending).rejects.toBe(reason);
    controller.abort();
    await expect(visit({ signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
  });
});

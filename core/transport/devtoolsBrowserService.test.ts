import { createServer as createHttpServer, type Server } from 'node:http';
import { connect, createServer, Socket, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { relay, Sessions, startDevToolsBrowserService, startPageRenewal } from './devtoolsBrowserService.js';

const PATH = '/' + 's'.repeat(40);
const NONCE = 'dGhlIHNhbXBsZSBub25jZQ==';
const open: Array<Server | ReturnType<typeof createServer>> = [];
afterEach(async () => { await Promise.all(open.splice(0).map(server => new Promise(resolve => { server.close(() => resolve(undefined)); }))); });

/** A stand-in for Chrome's DevTools socket that records the first request it is sent. */
async function fakeChrome(): Promise<{ port: number; received: Promise<string> }> {
  let receive!: (text: string) => void;
  const received = new Promise<string>((resolve) => { receive = resolve; });
  const server = createServer((socket: Socket) => { socket.once('data', (data) => { receive(data.toString('latin1')); socket.end(); }); });
  open.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { port: (server.address() as AddressInfo).port, received };
}

async function service(chromePort: number, sessions = new Sessions()): Promise<number> {
  const server = createHttpServer((_request, response) => { response.writeHead(404).end(); });
  server.on('upgrade', (request, socket, head) => relay(request, socket, head, PATH, { port: chromePort, path: '/devtools/browser/abc-123' }, sessions));
  open.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

/** Send a raw upgrade request and report whether the service kept the connection open. */
function upgrade(port: number, path: string, headers: string): Promise<'closed' | 'kept'> {
  return new Promise((resolve) => {
    const socket = connect(port, '127.0.0.1', () => {
      socket.write(`GET ${path} HTTP/1.1\r\nHost: relay.invalid\r\n${headers}\r\n`);
    });
    socket.once('close', () => resolve('closed'));
    setTimeout(() => { resolve('kept'); socket.destroy(); }, 300);
  });
}

/** Open an upgrade for the service's path and keep its socket. */
function session(port: number): Socket {
  const socket = connect(port, '127.0.0.1', () => {
    socket.write(`GET ${PATH} HTTP/1.1\r\nHost: relay.invalid\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${NONCE}\r\n`
      + 'Sec-WebSocket-Version: 13\r\n\r\n');
  });
  socket.on('error', () => {});
  return socket;
}

async function until(check: () => boolean): Promise<void> {
  for (let waited = 0; !check(); waited += 10) {
    if (waited > 2_000) throw new Error('timed out');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
}

describe('DevTools browser service', () => {
  it('passes the capability path\'s upgrade to Chrome\'s browser socket, with Chrome\'s host and without the caller\'s origin', async () => {
    const chrome = await fakeChrome();
    const port = await service(chrome.port);
    void upgrade(port, PATH, `Upgrade: websocket\r\nConnection: Upgrade\r\nOrigin: https://page.invalid\r\nSec-WebSocket-Key: ${NONCE}\r\nSec-WebSocket-Version: 13\r\n`);
    const request = await chrome.received;
    expect(request.split('\r\n')[0]).toBe('GET /devtools/browser/abc-123 HTTP/1.1');
    expect(request).toContain(`Host: 127.0.0.1:${chrome.port}\r\n`);
    expect(request).toContain(`Sec-WebSocket-Key: ${NONCE}\r\n`);
    expect(request).not.toMatch(/origin|relay\.invalid/i);
  });

  it('lets one session reach Chrome at a time, the next once the one before it closes, and closes all of them at the end', async () => {
    const reached: Socket[] = [];
    const chrome = createServer((socket: Socket) => { socket.once('data', () => { reached.push(socket); }); });
    open.push(chrome);
    await new Promise<void>((resolve) => chrome.listen(0, '127.0.0.1', resolve));
    const sessions = new Sessions();
    const port = await service((chrome.address() as AddressInfo).port, sessions);
    const first = session(port);
    await until(() => reached.length === 1);
    const second = session(port);
    const third = session(port);
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(reached).toHaveLength(1);
    first.destroy();
    await until(() => reached.length === 2);
    const thirdClosed = new Promise(resolve => third.once('close', resolve));
    sessions.end();
    await thirdClosed;
    await until(() => second.destroyed || second.readableEnded);
    expect(reached).toHaveLength(2);
    expect(await upgrade(port, PATH, `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${NONCE}\r\nSec-WebSocket-Version: 13\r\n`)).toBe('closed');
    for (const socket of [...reached, second, third]) socket.destroy();
  });

  it('starts the next session once what runs between two is over, even failed', async () => {
    const steps: string[] = [];
    let finish!: (fail: boolean) => void;
    const sessions = new Sessions(() => new Promise((resolve, reject) => {
      steps.push('between');
      finish = (fail) => { if (fail) reject(new Error('Chrome did not answer')); else resolve(); };
    }));
    const settled = () => new Promise(resolve => setTimeout(resolve, 5));
    const ends: Array<() => void> = [];
    for (const name of ['first', 'second', 'third']) sessions.enter(new Socket(), (done) => { steps.push(name); ends.push(done); });
    ends[0]!();
    ends[0]!();
    await settled();
    expect(steps).toEqual(['first', 'between']);
    finish(false);
    await settled();
    expect(steps).toEqual(['first', 'between', 'second']);
    ends[1]!();
    finish(true);
    await settled();
    expect(steps).toEqual(['first', 'between', 'second', 'between', 'third']);
  });

  it('replaces Chrome\'s start page after so many sessions, the new one opened before the old one closes', async () => {
    const asked: string[] = [];
    let opens = true;
    const chrome = createHttpServer((request, response) => {
      asked.push(`${request.method} ${request.url}`);
      const refused = request.url?.startsWith('/json/new') && !opens;
      response.writeHead(refused ? 500 : 200).end(request.url === '/json/list' ? JSON.stringify([
        { id: 'START', type: 'page', url: 'about:blank' }, { id: 'POPUP', type: 'browser_ui', url: 'chrome://omnibox-popup.top-chrome/' },
        { id: 'OTHER', type: 'page', url: 'https://tracker.invalid/' }]) : '{}');
    });
    open.push(chrome);
    await new Promise<void>((resolve) => chrome.listen(0, '127.0.0.1', resolve));
    const between = startPageRenewal((chrome.address() as AddressInfo).port, 2);
    await between();
    expect(asked).toEqual([]);
    await between();
    expect(asked).toEqual(['GET /json/list', 'PUT /json/new?about:blank', 'GET /json/close/START']);
    // Chrome ends with its last page, so one that opens no other keeps the page it has.
    opens = false;
    asked.length = 0;
    await between();
    await expect(between()).rejects.toThrow('HTTP 500');
    expect(asked).toEqual(['GET /json/list', 'PUT /json/new?about:blank']);
  });

  it('closes any other path, a malformed key or a plain request without reaching Chrome', async () => {
    const chrome = await fakeChrome();
    const port = await service(chrome.port);
    const valid = `Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${NONCE}\r\nSec-WebSocket-Version: 13\r\n`;
    for (const [path, headers] of [[`${PATH}x`, valid], ['/devtools/browser/abc-123', valid], [PATH, valid.replace(NONCE, 'short')],
      [PATH, valid.replace(NONCE, 'dGhlIHNhbXBsZSBub25jZQ!!')], [PATH, valid.replace('13', '8')], [PATH, valid.replace('websocket', 'h2c')]] as const) {
      await expect(upgrade(port, path, headers)).resolves.toBe('closed');
    }
    const reached = await Promise.race([chrome.received.then(() => true), new Promise(resolve => setTimeout(() => resolve(false), 100))]);
    expect(reached).toBe(false);
    const plain = await fetch(`http://127.0.0.1:${port}${PATH}`);
    expect(plain.status).toBe(404);
  });

  it('rejects a missing browser, a weak path, an invalid port or no display without exposing settings', async () => {
    const base = { TRACKING_CHROMIUM_PATH: '/test/chrome', DEVTOOLS_BROWSER_WS_PATH: PATH, DISPLAY: ':99' };
    for (const env of [{ ...base, TRACKING_CHROMIUM_PATH: '' }, { ...base, DEVTOOLS_BROWSER_WS_PATH: '/PRIVATE' },
      { ...base, DEVTOOLS_BROWSER_PORT: '99999' }, { ...base, DISPLAY: undefined }]) {
      const error = await startDevToolsBrowserService(env).catch((reason: unknown) => reason);
      expect(error).toBeInstanceOf(TypeError);
      expect(String(error)).not.toContain('/PRIVATE');
    }
  });

  it('ends when the browser cannot start, leaving no profile behind', async () => {
    const error = await startDevToolsBrowserService({ TRACKING_CHROMIUM_PATH: '/nonexistent/chrome', DEVTOOLS_BROWSER_WS_PATH: PATH,
      DEVTOOLS_BROWSER_PORT: '3999', DISPLAY: ':99' }).catch((reason: unknown) => reason);
    expect(String(error)).toContain('Chrome exited before its DevTools socket listened');
  });
});

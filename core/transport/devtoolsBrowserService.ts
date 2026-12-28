import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';

export interface DevToolsBrowserService {
  /** Settles when Chrome exits, by itself or after close(). */
  readonly closed: Promise<void>;
  close(): Promise<void>;
}

/** Chrome's own DevTools socket, on loopback. */
interface DevTools { port: number; path: string }

const KEY = /^[A-Za-z0-9+/]{22}==$/;
// Lookups queued behind the session in progress; one more is turned away at once.
const MAX_WAITING = 8;
// How many sessions Chrome's start page serves before a new one takes its place.
const SESSIONS_A_START_PAGE = 100;

/**
 * The service's DevTools sessions, one at a time in arrival order: checks such as Turnstile turn
 * away a browser that solves several at once. A caller that leaves while queued loses its place.
 * `between` runs after each session, before the next one starts, which its failure does not stop.
 */
export class Sessions {
  readonly #sockets = new Set<Duplex>();
  readonly #waiting: Array<{ socket: Duplex; start: (done: () => void) => void }> = [];
  readonly #between: () => Promise<void>;
  #active = false;
  #ended = false;

  constructor(between: () => Promise<void> = async () => {}) {
    this.#between = between;
  }

  /** Keep the socket until it closes, so end() can close it. */
  track(socket: Duplex): void {
    if (this.#ended) { socket.destroy(); return; }
    this.#sockets.add(socket);
    socket.once('close', () => { this.#sockets.delete(socket); });
  }

  /** Start the caller's session when the one before it ends; `done` ends it. */
  enter(socket: Duplex, start: (done: () => void) => void): void {
    if (this.#ended || this.#waiting.length >= MAX_WAITING) { socket.destroy(); return; }
    this.#waiting.push({ socket, start });
    this.#next();
  }

  /** Close every session and queued caller; later ones are closed as they arrive. */
  end(): void {
    this.#ended = true;
    this.#waiting.length = 0;
    for (const socket of this.#sockets) socket.destroy();
  }

  #next(): void {
    while (!this.#active && this.#waiting.length) {
      const { socket, start } = this.#waiting.shift()!;
      if (socket.destroyed) continue;
      this.#active = true;
      let done = false;
      start(() => {
        if (done) return;
        done = true;
        const next = () => { this.#active = false; this.#next(); };
        this.#between().then(next, next);
      });
    }
  }
}

/**
 * What to run between sessions so that Chrome's start page is replaced once `every` of them have ended. Playwright
 * attaches to every open page of a browser it connects to, and what it leaves in one is freed when the page closes:
 * a lookup's own page closes with the lookup, the start page never did.
 */
export function startPageRenewal(port: number, every = SESSIONS_A_START_PAGE): () => Promise<void> {
  const ask = async (path: string, method = 'GET') => {
    const response = await fetch(`http://127.0.0.1:${port}/json/${path}`, { method, signal: AbortSignal.timeout(2_000) });
    if (!response.ok) throw new Error(`Chrome answered HTTP ${response.status}`);
    return response;
  };
  let ended = 0;
  return async () => {
    ended += 1;
    if (ended < every) return;
    ended = 0;
    const pages = await (await ask('list')).json() as Array<{ id: string; type: string; url: string }>;
    // The new one first: Chrome ends with its last page.
    await ask('new?about:blank', 'PUT');
    for (const page of pages) if (page.type === 'page' && page.url === 'about:blank') await ask(`close/${page.id}`);
  };
}

/**
 * A Chrome with a window, for trackers whose checks turn away a browser Playwright drives. Lookups
 * reach its DevTools protocol through an unguessable path on loopback; Chrome's own port, which
 * takes any path, is never served. Chrome runs on a temporary profile with only its operating
 * environment, and the service ends when Chrome does.
 */
export async function startDevToolsBrowserService(env: Readonly<Record<string, string | undefined>>): Promise<DevToolsBrowserService> {
  const executablePath = env.TRACKING_CHROMIUM_PATH?.trim();
  if (!executablePath) throw new TypeError('DevTools browser service requires TRACKING_CHROMIUM_PATH');
  const wsPath = env.DEVTOOLS_BROWSER_WS_PATH ?? '';
  if (!/^\/[A-Za-z0-9_-]{32,128}$/.test(wsPath)) {
    throw new TypeError('DEVTOOLS_BROWSER_WS_PATH must be an unguessable path of 32 to 128 URL-safe characters');
  }
  const rawPort = env.DEVTOOLS_BROWSER_PORT ?? '3002';
  const port = /^\d{1,5}$/.test(rawPort) ? Number(rawPort) : 0;
  if (port < 1 || port > 65535) throw new TypeError('Invalid DevTools browser service port');
  // The checks this browser is for pass a Chrome with a window; the display is the host's, a virtual one included.
  if (!env.DISPLAY && !env.WAYLAND_DISPLAY) throw new TypeError('DevTools browser service requires a display');
  const display = Object.fromEntries(['DISPLAY', 'XAUTHORITY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR']
    .flatMap(name => (env[name] ? [[name, env[name]]] : [])));
  const profile = await mkdtemp(join(tmpdir(), 'devtools-browser-'));
  const chrome = spawn(executablePath, [`--user-data-dir=${profile}`, '--remote-debugging-port=0', '--no-first-run',
    '--no-default-browser-check', '--window-size=1280,900', 'about:blank'], {
    stdio: 'ignore', env: { PATH: env.PATH ?? '', HOME: env.HOME ?? '/tmp', LANG: 'en_US.UTF-8', ...display } });
  const exited = new Promise<void>((resolve) => { chrome.once('exit', () => resolve()); chrome.once('error', () => resolve()); });
  const server = createServer((_request, response) => { response.writeHead(404).end(); });
  let renewStartPage = async () => {};
  const sessions = new Sessions(() => renewStartPage());
  const closed = exited.then(async () => {
    sessions.end();
    server.close();
    server.closeAllConnections();
    await rm(profile, { recursive: true, force: true });
  });
  const close = async () => {
    if (chrome.exitCode === null && chrome.signalCode === null) chrome.kill('SIGTERM');
    if (await Promise.race([closed.then(() => true), delay(5_000, false, { ref: false })]) === false) chrome.kill('SIGKILL');
    await closed;
  };
  try {
    const devtools = await activePort(profile, exited);
    renewStartPage = startPageRenewal(devtools.port);
    server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer) => relay(request, socket, head, wsPath, devtools, sessions));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(); });
    });
  } catch (error) {
    await close();
    throw error;
  }
  return { closed, close };
}

/** The port and browser path Chrome writes to its profile once its DevTools socket listens. */
async function activePort(profile: string, exited: Promise<void>): Promise<DevTools> {
  let done = false;
  void exited.then(() => { done = true; });
  for (let waited = 0; waited < 20_000 && !done; waited += 100) {
    const lines = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n');
    const port = /^\d{1,5}$/.test(lines[0] ?? '') ? Number(lines[0]) : 0;
    if (port > 0 && port < 65536 && /^\/devtools\/browser\/[A-Za-z0-9-]{1,80}$/.test(lines[1] ?? '')) return { port, path: lines[1]! };
    await delay(100);
  }
  throw new Error(done ? 'Chrome exited before its DevTools socket listened' : 'Chrome\'s DevTools socket did not listen in time');
}

/**
 * Pass a WebSocket upgrade for the service's path to Chrome's browser socket once the sessions
 * before it end; anything else is closed.
 */
export function relay(request: IncomingMessage, client: Duplex, head: Buffer, wsPath: string, devtools: DevTools,
  sessions: Sessions = new Sessions()): void {
  const key = request.headers['sec-websocket-key'];
  const version = request.headers['sec-websocket-version'];
  if (request.method !== 'GET' || request.url !== wsPath || request.headers.upgrade?.toLowerCase() !== 'websocket'
    || typeof key !== 'string' || !KEY.test(key) || version !== '13') {
    client.destroy();
    return;
  }
  sessions.track(client);
  client.on('error', () => { client.destroy(); });
  sessions.enter(client, (done) => {
    const upstream = connect(devtools.port, '127.0.0.1');
    sessions.track(upstream);
    const end = () => { client.destroy(); upstream.destroy(); done(); };
    upstream.once('error', end).once('close', end);
    client.once('close', end);
    if (client.destroyed) end();
    upstream.once('connect', () => {
      // Chrome checks the host and turns away an origin; the request carries neither of the caller's.
      upstream.write(`GET ${devtools.path} HTTP/1.1\r\nHost: 127.0.0.1:${devtools.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n`
        + `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
  });
}

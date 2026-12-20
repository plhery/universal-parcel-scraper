import { carrierErrorKind, ChallengeError, SchemaError, TransportError } from '../errors/index.js';
import { DevToolsConnection, devToolsEndpoint, type DevToolsCapture } from './devtoolsBrowser.js';
import { SPEECH_SAMPLE_RATE } from './speech.js';

/** How a reCAPTCHA v2 checkbox passed: at once, or once its audio challenge was answered. */
export type RecaptchaPass = 'checkbox' | 'audio';

/** The audio challenge's side of a lookup: what it may still ask Google for, and who hears the clips. */
export interface RecaptchaAudio {
  /** Whether one more clip may be asked for from this address now. */
  allow(): boolean;
  /** Counts a clip asked for. */
  asked(): void;
  /** Google answered the request for audio with its "Try again later" page. */
  blocked(): void;
  /** The words a clip of 16 kHz mono 16-bit little-endian samples says, or null. */
  transcribe(pcm: Uint8Array, signal: AbortSignal): Promise<string | null>;
}

export interface RecaptchaFormOptions {
  provider: string;
  /** The browser's DevTools WebSocket, as the DevTools browser service serves it. */
  endpoint: string;
  /**
   * The proxy the page's browser context goes out through, as Chrome takes it: `http://host:port`,
   * or `direct://` for the host's own address when the browser runs behind a proxy. Absent: the
   * browser's own route.
   */
  proxyServer?: string | null;
  /** The page whose form is sent, its number already in it. */
  page: string;
  /** Whether a request the page sends is the form's, whose reply is kept. */
  request: (url: string, method: string) => boolean;
  /** The form's submit button, as a CSS selector. */
  submit: string;
  timeoutMs: number;
  maxBytes: number;
  /** Without it, a checkbox that asks for a challenge is not passed. */
  audio?: RecaptchaAudio | null;
  signal?: AbortSignal;
}

export interface RecaptchaFormVisit {
  /** The page's own status. */
  documentStatus: number | null;
  /** How the checkbox passed; null when the page showed none, as a page refused with an HTTP error does. */
  passed: RecaptchaPass | null;
  /** The reply to the form's request, once the checkbox passed; null when none came in time. */
  capture: DevToolsCapture | null;
}

const ANCHOR = 'iframe[src*="recaptcha"][src*="anchor"]';
const CHALLENGE = 'iframe[src*="recaptcha"][src*="bframe"]';
const ANCHOR_URL = /^https:\/\/www\.(google\.com|recaptcha\.net)\/recaptcha\/(api2|enterprise)\/anchor/;
const CHALLENGE_URL = /^https:\/\/www\.(google\.com|recaptcha\.net)\/recaptcha\/(api2|enterprise)\/bframe/;
const BLOCKED = '.rc-doscaptcha-header-text, .rc-doscaptcha-body-text';
/** Time kept back from the visit to dispose of its contexts. */
const CLEANUP_MS = 2_500;
/** Four clips at most: Google often takes a right answer and still asks for more ("Multiple correct solutions required"). */
const MAX_ROUNDS = 4;
/** What another clip needs: its download, its hearing, the typing and Google's verdict. */
const ROUND_MS = 25_000;
const MAX_CLIP_BYTES = 1_000_000;

type Params = Record<string, unknown>;
interface Box { x: number; y: number; width: number; height: number }
interface Tab { context: string; session: string }

const record = (value: unknown): Params => (value && typeof value === 'object' ? value as Params : {});
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const sleep = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, Math.max(0, ms)); });

function fromBase64(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

/** Decodes a clip in a blank page to mono samples at the rate speech recognition takes, little-endian. */
const decodeClip = (clip: Uint8Array) => `(async () => {
  const binary = atob(${JSON.stringify(toBase64(clip))});
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const audio = await new OfflineAudioContext(1, 1, ${SPEECH_SAMPLE_RATE}).decodeAudioData(bytes.buffer);
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  const samples = new DataView(new ArrayBuffer(audio.length * 2));
  for (let i = 0; i < audio.length; i++) {
    let value = 0;
    for (const channel of channels) value += channel[i];
    samples.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(value / channels.length * 32767))), true);
  }
  const out = new Uint8Array(samples.buffer);
  let text = '';
  for (let i = 0; i < out.length; i += 0x8000) text += String.fromCharCode(...out.subarray(i, i + 0x8000));
  return btoa(text);
})()`;

/**
 * Opens a page in a new private context of a Chrome reached over the DevTools protocol, ticks its
 * reCAPTCHA v2 checkbox with a pointer that moves as a hand does, answers the audio challenge when
 * Google asks for one and `audio` allows it, sends the form and keeps the reply to its request. No
 * script runs in the page or in Google's frames: they are read through the DOM domain and driven by
 * trusted input. A clip is downloaded in the challenge's frame, so it leaves by the page's address,
 * and decoded in a blank page of a context of its own. The contexts are disposed after the visit,
 * and by the browser if the connection drops.
 *
 * A checkbox that does not pass is a `ChallengeError` naming why; a page that never loaded or showed
 * no checkbox, a `TransportError`, unless the page itself answered with an HTTP error.
 */
export async function submitRecaptchaForm(options: RecaptchaFormOptions): Promise<RecaptchaFormVisit> {
  const { provider } = options;
  const endpoint = devToolsEndpoint(options.endpoint);
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= CLEANUP_MS * 4 || options.timeoutMs > 120_000) {
    throw new TypeError('reCAPTCHA form timeout must be between 10000 and 120000 ms');
  }
  options.signal?.throwIfAborted();
  const connection = new DevToolsConnection(endpoint, provider);
  const hardStop = setTimeout(() => connection.close(), options.timeoutMs);
  const abort = () => connection.close();
  options.signal?.addEventListener('abort', abort, { once: true });
  const until = performance.now() + options.timeoutMs - CLEANUP_MS;
  const contexts: string[] = [];
  const open = async (proxyServer?: string | null): Promise<Tab> => {
    const context = text(record(await connection.send('Target.createBrowserContext', { disposeOnDetach: true,
      ...(proxyServer ? { proxyServer } : {}) })).browserContextId);
    if (!context) throw new TransportError(provider, `${provider} browser service gave no browser context`);
    contexts.push(context);
    const target = text(record(await connection.send('Target.createTarget', { url: 'about:blank', browserContextId: context })).targetId);
    const session = target && text(record(await connection.send('Target.attachToTarget', { targetId: target, flatten: true })).sessionId);
    if (!session) throw new TransportError(provider, `${provider} browser service gave no page`);
    return { context, session };
  };
  try {
    await connection.opened;
    return await new RecaptchaForm(connection, options, await open(options.proxyServer), () => open(), until).run();
  } catch (error) {
    if (options.signal?.aborted) throw options.signal.reason;
    if (carrierErrorKind(error)) throw error;
    // Connection diagnostics can contain the endpoint's capability path.
    throw new TransportError(provider, `${provider} browser service is unavailable`);
  } finally {
    for (const context of contexts) await connection.send('Target.disposeBrowserContext', { browserContextId: context }).catch(() => {});
    clearTimeout(hardStop);
    options.signal?.removeEventListener('abort', abort);
    connection.close();
  }
}

class RecaptchaForm {
  #pointer = { x: 200 + Math.random() * 500, y: 80 + Math.random() * 200 };
  readonly #frames = new Map<RegExp, string>();
  #scratch: Tab | null = null;
  #documentStatus: number | null = null;
  #form: { id: string; status?: number; headers?: Record<string, string> } | null = null;
  #settle!: (capture: DevToolsCapture) => void;
  #fail!: (error: unknown) => void;
  readonly #reply = new Promise<DevToolsCapture>((resolve, reject) => { this.#settle = resolve; this.#fail = reject; });

  constructor(private readonly connection: DevToolsConnection, private readonly options: RecaptchaFormOptions, private readonly tab: Tab,
    private readonly scratch: () => Promise<Tab>, private readonly until: number) {
    void this.#reply.catch(() => {});
  }

  async run(): Promise<RecaptchaFormVisit> {
    const { provider } = this.options;
    const stop = this.connection.listen(this.tab.session, (method, params) => this.#observe(method, params));
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      await this.#send('Page.enable');
      await this.#send('Network.enable');
      // Google's frames are other sites': the browser makes each a target of its own.
      await this.#send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
      const navigation = record(await this.#send('Page.navigate', { url: this.options.page }));
      if (text(navigation.errorText)) throw new TransportError(provider, `${provider}'s tracker page did not load`);
      const shown = await this.#waitFor(async () => {
        const anchor = await this.#box(ANCHOR).catch(() => null);
        return anchor && anchor.width > 100 && await this.#frame(ANCHOR_URL) ? anchor : null;
      }, 25_000);
      if (!shown) {
        if ((this.#documentStatus ?? 0) >= 400) return { documentStatus: this.#documentStatus, passed: null, capture: null };
        throw new TransportError(provider, `${provider}'s tracker page showed no checkbox`);
      }
      await this.#send('DOM.scrollIntoViewIfNeeded', { nodeId: shown.node }).catch(() => {});
      await this.#pause(600 + Math.random() * 600);
      const passed = await this.#tick();
      await this.#pause(300 + Math.random() * 400);
      const button = await this.#box(this.options.submit);
      if (!button || !button.width || !button.height) throw new SchemaError(provider, `${provider}'s tracking form has no button`);
      await this.#click(button, 0.4);
      const capture = await Promise.race([this.#reply, new Promise<null>((resolve) => { deadline = setTimeout(() => resolve(null), Math.max(0, this.#left())); }),
        this.connection.closed.then(() => { throw new TransportError(provider, `${provider} browser service closed the page`); })]);
      return { documentStatus: this.#documentStatus, passed, capture };
    } finally {
      clearTimeout(deadline);
      stop();
    }
  }

  /** The page's own status, and the form's request and its reply. */
  #observe(method: string, params: Params): void {
    const id = text(params.requestId);
    if (!id) return;
    if (method === 'Network.requestWillBeSent') {
      const request = record(params.request);
      if (!this.#form && typeof request.url === 'string' && typeof request.method === 'string' && this.options.request(request.url, request.method)) {
        this.#form = { id };
      }
    } else if (method === 'Network.responseReceived') {
      const response = record(params.response);
      const status = typeof response.status === 'number' ? response.status : 0;
      if (params.type === 'Document' && response.url === this.options.page && this.#documentStatus === null) this.#documentStatus = status;
      if (this.#form?.id === id) {
        this.#form.status = status;
        this.#form.headers = Object.fromEntries(Object.entries(record(response.headers))
          .flatMap(([name, value]) => (typeof value === 'string' ? [[name.toLowerCase(), value]] : [])));
      }
    } else if (method === 'Network.loadingFinished' && this.#form?.id === id && this.#form.status !== undefined) {
      const { status, headers = {} } = this.#form;
      const length = typeof params.encodedDataLength === 'number' ? params.encodedDataLength : 0;
      if (length > this.options.maxBytes) { this.#settle({ status, headers, body: null, truncated: true }); return; }
      this.#send('Network.getResponseBody', { requestId: id }).then((reply) => {
        const body = text(reply.body);
        if (body === null) throw new TransportError(this.options.provider, `${this.options.provider} returned an unreadable tracking response`);
        const decoded = reply.base64Encoded === true ? new TextDecoder().decode(fromBase64(body)) : body;
        this.#settle(decoded.length > this.options.maxBytes ? { status, headers, body: null, truncated: true } : { status, headers, body: decoded, truncated: false });
      }).catch(this.#fail);
    } else if (method === 'Network.loadingFailed' && this.#form?.id === id && params.canceled !== true) {
      this.#fail(new TransportError(this.options.provider, `${this.options.provider}'s tracking request failed in the browser`));
    }
  }

  /** Ticks the checkbox, and answers the challenge it asks for. */
  async #tick(): Promise<RecaptchaPass> {
    const { provider } = this.options;
    const anchor = (await this.#frame(ANCHOR_URL))!;
    const checkbox = await this.#inFrame(ANCHOR, '#recaptcha-anchor', anchor);
    const frame = await this.#box(ANCHOR);
    if (!checkbox && !frame) throw new TransportError(provider, `${provider}'s checkbox left the page`);
    await this.#click(checkbox ?? { x: frame!.x + 14, y: frame!.y + 26, width: 26, height: 26 }, 0.4);
    const verdict = await this.#waitFor(async () => {
      if (await this.#checked(anchor)) return 'checkbox' as const;
      const challenge = await this.#box(CHALLENGE).catch(() => null);
      // The challenge's frame waits far above the page until Google asks for one.
      return challenge && challenge.y >= 0 && challenge.height > 100 ? 'challenge' as const : null;
    }, 15_000);
    if (verdict === 'checkbox') return 'checkbox';
    if (!verdict) throw new ChallengeError(provider, `${provider}'s reCAPTCHA did not answer its checkbox`);
    return this.#listen(anchor);
  }

  /** Asks for the audio challenge and answers its clips, four at most, swapping one the speech service could not make out. */
  async #listen(anchor: string): Promise<RecaptchaPass> {
    const { provider, audio } = this.options;
    if (!audio || !audio.allow()) throw new ChallengeError(provider, `${provider}'s reCAPTCHA asked for pictures`);
    const challenge = await this.#waitFor(() => this.#frame(CHALLENGE_URL), 5_000);
    if (!challenge) throw new ChallengeError(provider, `${provider}'s reCAPTCHA showed no challenge`);
    await this.#send('Network.enable', {}, challenge).catch(() => {});
    const button = await this.#waitFor(() => this.#inFrame(CHALLENGE, '#recaptcha-audio-button', challenge), 8_000);
    if (!button) throw new ChallengeError(provider, `${provider}'s reCAPTCHA offered no audio`);
    await this.#pause(900 + Math.random() * 600);
    let previous: string | null = null;
    for (let round = 1; ; round += 1) {
      audio.asked();
      if (round === 1) await this.#click(button);
      const served = await this.#waitFor(async () => {
        const source = await this.#attribute('#audio-source', 'src', challenge).catch(() => null);
        if (source && source !== previous) return { source };
        return await this.#shows(BLOCKED, challenge) ? { blocked: true } as const : null;
      }, 10_000, 250);
      if (!served) throw new ChallengeError(provider, `${provider}'s reCAPTCHA served no audio`);
      if ('blocked' in served) {
        audio.blocked();
        throw new ChallengeError(provider, `Google refused ${provider}'s audio challenge from this address`);
      }
      previous = served.source;
      const words = await this.#hear(served.source, challenge);
      if (!words) {
        const reload = this.#another(audio, round) ? await this.#inFrame(CHALLENGE, '#recaptcha-reload-button', challenge) : null;
        if (!reload) throw new ChallengeError(provider, `${provider}'s audio challenge could not be heard`);
        await this.#click(reload, 0.4);
        continue;
      }
      const field = await this.#inFrame(CHALLENGE, '#audio-response', challenge);
      if (!field) throw new ChallengeError(provider, `${provider}'s audio challenge has no answer field`);
      await this.#click(field, 0.5);
      await this.#pause(300 + Math.random() * 300);
      await this.#type(words);
      await this.#pause(400 + Math.random() * 400);
      const verify = await this.#inFrame(CHALLENGE, '#recaptcha-verify-button', challenge);
      if (!verify) throw new ChallengeError(provider, `${provider}'s audio challenge has no button`);
      await this.#click(verify, 0.4);
      // A new clip in the answered one's place is Google's verdict too: it wants another answer.
      const verdict = await this.#waitFor(async () => (await this.#checked(anchor) ? 'passed'
        : await this.#shows(BLOCKED, challenge) ? 'blocked'
          : await this.#fresh(previous, challenge) ? 'again' : null), 7_000);
      if (verdict === 'passed') return 'audio';
      if (verdict === 'blocked') {
        audio.blocked();
        throw new ChallengeError(provider, `Google refused ${provider}'s audio challenge from this address`);
      }
      // Google puts another clip in the answered one's place, whether it took the answer and wants more or not.
      if (!this.#another(audio, round)) throw new ChallengeError(provider, `${provider}'s audio answer was refused`);
    }
  }

  /** Whether the challenge holds a clip other than `previous`. */
  async #fresh(previous: string | null, challenge: string): Promise<boolean> {
    const source = await this.#attribute('#audio-source', 'src', challenge).catch(() => null);
    return !!source && source !== previous;
  }

  /** Whether the visit may ask for one more clip: within the rounds, the time one needs, and the allowance. */
  #another(audio: RecaptchaAudio, round: number): boolean {
    return round < MAX_ROUNDS && this.#left() >= ROUND_MS && audio.allow();
  }

  /** The words of the clip at `source`, downloaded in the challenge's frame and decoded apart. */
  async #hear(source: string, challenge: string): Promise<string | null> {
    let url: URL;
    try { url = new URL(source, 'https://www.google.com/'); } catch { return null; }
    if (url.protocol !== 'https:' || !/^www\.(google\.com|recaptcha\.net)$/.test(url.hostname) || !url.pathname.startsWith('/recaptcha/')) return null;
    const clip = await this.#download(url.href, challenge).catch(() => null);
    if (!clip) return null;
    this.#scratch ??= await this.scratch();
    const decoded = record(await this.#send('Runtime.evaluate', { expression: decodeClip(clip), awaitPromise: true, returnByValue: true },
      this.#scratch.session).catch(() => ({})));
    const samples = decoded.exceptionDetails === undefined ? text(record(decoded.result).value) : null;
    if (!samples) return null;
    const timeout = AbortSignal.timeout(Math.max(1, Math.min(15_000, this.#left())));
    return this.options.audio!.transcribe(fromBase64(samples), this.options.signal ? AbortSignal.any([this.options.signal, timeout]) : timeout);
  }

  async #download(url: string, session: string): Promise<Uint8Array | null> {
    const frame = text(record(record(record(await this.#send('Page.getFrameTree', {}, session)).frameTree).frame).id);
    if (!frame) return null;
    const resource = record(record(await this.#send('Network.loadNetworkResource', { frameId: frame, url,
      options: { disableCache: false, includeCredentials: true } }, session)).resource);
    const stream = text(resource.stream);
    if (resource.success !== true || !stream) return null;
    const parts: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const part = record(await this.#send('IO.read', { handle: stream, size: 65_536 }, session));
        const data = text(part.data) ?? '';
        const bytes = part.base64Encoded === true ? fromBase64(data) : new TextEncoder().encode(data);
        size += bytes.byteLength;
        if (size > MAX_CLIP_BYTES) return null;
        parts.push(bytes);
        if (part.eof === true) break;
      }
    } finally {
      await this.#send('IO.close', { handle: stream }, session).catch(() => {});
    }
    const clip = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) { clip.set(part, offset); offset += part.byteLength; }
    return clip;
  }

  #left(): number { return this.until - performance.now(); }

  #send(method: string, params: Params = {}, session: string = this.tab.session): Promise<Params> {
    return this.connection.send(method, params, session);
  }

  async #pause(ms: number): Promise<void> {
    await sleep(Math.min(ms, Math.max(0, this.#left())));
    this.options.signal?.throwIfAborted();
  }

  /** The probe's first truthy answer within `ms` and the visit's time, or null. */
  async #waitFor<T>(probe: () => Promise<T | null | undefined | false>, ms: number, every = 300): Promise<T | null> {
    const end = performance.now() + Math.min(ms, this.#left());
    for (;;) {
      const value = await probe();
      if (value) return value;
      if (performance.now() + every > end) return null;
      await this.#pause(every);
    }
  }

  /** The session of the page's frame whose address matches, attached once. */
  async #frame(pattern: RegExp): Promise<string | null> {
    const known = this.#frames.get(pattern);
    if (known) return known;
    const infos = record(await this.connection.send('Target.getTargets', {})).targetInfos;
    const found = Array.isArray(infos)
      ? infos.map(record).find(info => info.browserContextId === this.tab.context && pattern.test(text(info.url) ?? '')) : undefined;
    const target = found && text(found.targetId);
    if (!target) return null;
    const session = text(record(await this.connection.send('Target.attachToTarget', { targetId: target, flatten: true })).sessionId);
    if (session) this.#frames.set(pattern, session);
    return session;
  }

  async #node(selector: string, session: string = this.tab.session): Promise<number> {
    const root = record(record(await this.#send('DOM.getDocument', { depth: 0 }, session)).root);
    if (typeof root.nodeId !== 'number') return 0;
    const node = record(await this.#send('DOM.querySelector', { nodeId: root.nodeId, selector }, session)).nodeId;
    return typeof node === 'number' ? node : 0;
  }

  /** Where an element is, in its frame's own coordinates. */
  async #box(selector: string, session: string = this.tab.session): Promise<(Box & { node: number }) | null> {
    const node = await this.#node(selector, session);
    if (!node) return null;
    const model = record(record(await this.#send('DOM.getBoxModel', { nodeId: node }, session).catch(() => ({}))).model);
    const content = Array.isArray(model.content) ? model.content.map(Number) : [];
    if (content.length < 2 || typeof model.width !== 'number' || typeof model.height !== 'number') return null;
    return { x: content[0]!, y: content[1]!, width: model.width, height: model.height, node };
  }

  /** Where an element of a frame is on the page, for the pointer. */
  async #inFrame(frame: string, selector: string, session: string): Promise<Box | null> {
    const outer = await this.#box(frame).catch(() => null);
    const inner = await this.#box(selector, session).catch(() => null);
    return outer && inner && inner.width > 0 && inner.height > 0
      ? { x: outer.x + inner.x, y: outer.y + inner.y, width: inner.width, height: inner.height } : null;
  }

  /** Whether an element is on show: the challenge's frame keeps some of its pages' parts hidden. */
  async #shows(selector: string, session: string): Promise<boolean> {
    const box = await this.#box(selector, session).catch(() => null);
    return !!box && box.width > 0 && box.height > 0;
  }

  async #attribute(selector: string, name: string, session: string): Promise<string | null> {
    const node = await this.#node(selector, session);
    if (!node) return null;
    const attributes = record(await this.#send('DOM.getAttributes', { nodeId: node }, session)).attributes;
    if (!Array.isArray(attributes)) return null;
    for (let index = 0; index + 1 < attributes.length; index += 2) if (attributes[index] === name) return text(attributes[index + 1]);
    return null;
  }

  async #checked(anchor: string): Promise<boolean> {
    return await this.#attribute('#recaptcha-anchor', 'aria-checked', anchor).catch(() => null) === 'true';
  }

  /** Moves the pointer along a bent path, slow at both ends, as a hand moves it. */
  async #move(to: { x: number; y: number }, ms: number): Promise<void> {
    const from = this.#pointer, steps = 18 + Math.floor(Math.random() * 10), bend = (Math.random() - 0.5) * 120;
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps, ease = t * t * (3 - 2 * t), arc = Math.sin(Math.PI * t) * bend;
      this.#pointer = { x: from.x + (to.x - from.x) * ease + arc * 0.3, y: from.y + (to.y - from.y) * ease + arc };
      await this.#send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: this.#pointer.x, y: this.#pointer.y, button: 'none', buttons: 0 });
      await this.#pause(ms / steps * (0.6 + Math.random() * 0.8));
    }
    this.#pointer = { ...to };
  }

  /** Moves to a point near the middle of `target`, presses and lets go. */
  async #click(target: Box, spread = 0.3): Promise<void> {
    const to = { x: target.x + target.width * (0.5 + (Math.random() - 0.5) * spread), y: target.y + target.height * (0.5 + (Math.random() - 0.5) * spread) };
    await this.#move(to, 500 + Math.random() * 500);
    await this.#pause(80 + Math.random() * 160);
    await this.#send('Input.dispatchMouseEvent', { type: 'mousePressed', x: to.x, y: to.y, button: 'left', buttons: 1, clickCount: 1 });
    await this.#pause(50 + Math.random() * 70);
    await this.#send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 });
  }

  async #type(words: string): Promise<void> {
    for (const letter of words) {
      await this.#send('Input.dispatchKeyEvent', { type: 'keyDown', text: letter, key: letter, unmodifiedText: letter });
      await this.#send('Input.dispatchKeyEvent', { type: 'keyUp', key: letter });
      await this.#pause(60 + Math.random() * 110);
    }
  }
}

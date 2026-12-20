import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChallengeError, TransportError } from '../errors/index.js';
import { submitRecaptchaForm, type RecaptchaAudio, type RecaptchaFormOptions } from './devtoolsRecaptcha.js';

const PAGE = 'https://tracker.example/?awb=EX000000001';
const FORM = 'https://tracker.example/tracking?awb=EX000000001&g-recaptcha-response=token';
const ENDPOINT = 'ws://10.0.0.1:3002/' + 's'.repeat(40);
const CLIP = 'https://www.google.com/recaptcha/api2/payload/audio.mp3?p=';
const ANCHOR = 'iframe[src*="recaptcha"][src*="anchor"]';
const CHALLENGE = 'iframe[src*="recaptcha"][src*="bframe"]';
const BLOCKED = '.rc-doscaptcha-header-text, .rc-doscaptcha-body-text';
const SUBMIT = 'form button[type="submit"]';

interface Sent { id: number; method: string; params: Record<string, unknown>; sessionId?: string }
interface Element { box: [number, number, number, number]; attributes?: Record<string, string>; hidden?: boolean }
interface Scenario {
  document?: number; checkbox?: boolean; passes?: boolean; audio?: 'served' | 'blocked' | 'elsewhere';
  hiddenBlock?: boolean; reload?: boolean; verdicts?: Array<'pass' | 'again' | 'blocked'>; form?: { status: number; body: string } | null; refuseOpen?: boolean;
}
const SESSIONS: Record<string, string> = { 'page-target': 'page', 'scratch-target': 'scratch', 'anchor-target': 'anchor', 'bframe-target': 'bframe' };

/** A Chrome with a tracker page, Google's two frames, and a form that answers once the checkbox is checked. */
class FakeBrowser extends EventTarget {
  static readonly CONNECTING = 0; static readonly OPEN = 1; static readonly CLOSING = 2; static readonly CLOSED = 3;
  static last: FakeBrowser | null = null;
  static scenario: Scenario = {};
  readyState = 0;
  readonly sent: Sent[] = [];
  readonly typed: string[] = [];
  reloads = 0;
  readonly dom: Record<string, Record<string, Element>>;
  #targets = 0;
  #contexts = 0;
  #clips = 0;
  #nodes: Array<[string, string]> = [];
  #verdicts: Array<'pass' | 'again' | 'blocked'>;

  constructor(readonly url: string) {
    super();
    FakeBrowser.last = this;
    const scenario = FakeBrowser.scenario;
    this.#verdicts = [...(scenario.verdicts ?? ['pass'])];
    this.dom = {
      page: {
        ...(scenario.checkbox === false ? {} : { [ANCHOR]: { box: [100, 300, 304, 78] } }),
        [CHALLENGE]: { box: [500, -9000, 400, 580] }, [SUBMIT]: { box: [100, 420, 80, 30] },
      },
      anchor: { '#recaptcha-anchor': { box: [14, 24, 28, 28], attributes: { 'aria-checked': 'false' } } },
      bframe: {
        '#recaptcha-audio-button': { box: [60, 520, 40, 40] }, '#audio-response': { box: [20, 300, 300, 30] },
        '#recaptcha-verify-button': { box: [300, 530, 90, 40] },
        ...(scenario.reload === false ? {} : { '#recaptcha-reload-button': { box: [120, 520, 40, 40] } }),
        ...(scenario.hiddenBlock ? { [BLOCKED]: { box: [0, 0, 0, 0], hidden: true } } : {}),
      },
    };
    setTimeout(() => {
      if (scenario.refuseOpen) { this.close(); return; }
      this.readyState = 1; this.dispatchEvent(new Event('open'));
    }, 0);
  }

  send(data: string) {
    const message = JSON.parse(data) as Sent;
    this.sent.push(message);
    const { method, params } = message;
    const session = message.sessionId ?? '';
    const scenario = FakeBrowser.scenario;
    if (method === 'DOM.getBoxModel') {
      const [where, selector] = this.#nodes[Number(params.nodeId) - 2] ?? [];
      const element = where ? this.dom[where]?.[selector!] : undefined;
      if (!element || element.hidden) { this.reply(message.id, undefined, { message: 'Could not compute box model.' }); return; }
      const [x, y, width, height] = element.box;
      this.reply(message.id, { model: { content: [x, y, x + width, y, x + width, y + height, x, y + height], width, height } });
      return;
    }
    const results: Record<string, () => Record<string, unknown>> = {
      'Target.createBrowserContext': () => ({ browserContextId: `context-${++this.#contexts}` }),
      'Target.createTarget': () => ({ targetId: ++this.#targets === 1 ? 'page-target' : 'scratch-target' }),
      'Target.attachToTarget': () => ({ sessionId: SESSIONS[String(params.targetId)] }),
      'Target.getTargets': () => ({ targetInfos: [
        { targetId: 'page-target', browserContextId: 'context-1', url: PAGE },
        { targetId: 'elsewhere', browserContextId: 'context-9', url: 'https://www.google.com/recaptcha/api2/anchor?k=other' },
        ...(this.dom.page![ANCHOR] ? [{ targetId: 'anchor-target', browserContextId: 'context-1', url: 'https://www.google.com/recaptcha/api2/anchor?k=site' }] : []),
        { targetId: 'bframe-target', browserContextId: 'context-1', url: 'https://www.google.com/recaptcha/api2/bframe?k=site' },
      ] }),
      'Page.navigate': () => ({ frameId: 'main' }),
      'DOM.getDocument': () => ({ root: { nodeId: 1 } }),
      'DOM.querySelector': () => {
        const element = this.dom[session]?.[String(params.selector)];
        if (!element) return { nodeId: 0 };
        this.#nodes.push([session, String(params.selector)]);
        return { nodeId: this.#nodes.length + 1 };
      },
      'DOM.getAttributes': () => {
        const [where, selector] = this.#nodes[Number(params.nodeId) - 2] ?? [];
        return { attributes: Object.entries(this.dom[where!]?.[selector!]?.attributes ?? {}).flat() };
      },
      'Page.getFrameTree': () => ({ frameTree: { frame: { id: `${session}-frame` } } }),
      'Network.loadNetworkResource': () => ({ resource: { success: true, stream: 'stream-1' } }),
      'IO.read': () => ({ data: btoa('clip'), base64Encoded: true, eof: true }),
      'Runtime.evaluate': () => ({ result: { type: 'string', value: btoa('pcm!') } }),
      'Network.getResponseBody': () => ({ body: scenario.form?.body ?? '', base64Encoded: false }),
    };
    this.reply(message.id, results[method]?.() ?? {});
    if (method === 'Page.navigate') {
      setTimeout(() => this.emit('Network.responseReceived', { requestId: 'doc', type: 'Document', response: { url: PAGE, status: scenario.document ?? 200, headers: {} } }), 0);
    }
    if (method === 'Input.dispatchKeyEvent' && params.type === 'keyDown') this.typed[this.typed.length - 1] += String(params.text);
    if (method === 'Input.dispatchMouseEvent' && params.type === 'mouseReleased') setTimeout(() => this.click(Number(params.x), Number(params.y)), 0);
  }

  /** What a press on the page does, found by where it landed. */
  click(x: number, y: number) {
    const scenario = FakeBrowser.scenario;
    const on = (frame: string | null, selector: string) => {
      const outer = frame ? this.dom.page![frame]!.box : [0, 0];
      const element = this.dom[frame === ANCHOR ? 'anchor' : frame === CHALLENGE ? 'bframe' : 'page']![selector];
      if (!element) return false;
      const [left, top, width, height] = element.box;
      return x >= outer[0]! + left && x <= outer[0]! + left + width && y >= outer[1]! + top && y <= outer[1]! + top + height;
    };
    const anchor = this.dom.anchor!['#recaptcha-anchor']!;
    if (on(ANCHOR, '#recaptcha-anchor')) {
      if (scenario.passes) anchor.attributes!['aria-checked'] = 'true';
      else this.dom.page![CHALLENGE]!.box = [500, 100, 400, 580];
    } else if (on(CHALLENGE, '#recaptcha-audio-button')) {
      if (scenario.audio === 'blocked') this.dom.bframe![BLOCKED] = { box: [20, 40, 300, 30] };
      else this.serve();
    } else if (on(CHALLENGE, '#recaptcha-reload-button')) {
      this.reloads += 1;
      this.serve();
    } else if (on(CHALLENGE, '#audio-response')) {
      this.typed.push('');
    } else if (on(CHALLENGE, '#recaptcha-verify-button')) {
      const verdict = this.#verdicts.shift();
      if (verdict === 'pass') { anchor.attributes!['aria-checked'] = 'true'; this.dom.page![CHALLENGE]!.box = [500, -9000, 400, 580]; }
      else if (verdict === 'again') this.serve();
      else this.dom.bframe![BLOCKED] = { box: [20, 40, 300, 30] };
    } else if (on(null, SUBMIT) && anchor.attributes!['aria-checked'] === 'true') {
      this.emit('Network.requestWillBeSent', { requestId: 'other', request: { url: 'https://tracker.example/metrics', method: 'POST' } });
      if (!scenario.form) return;
      this.emit('Network.requestWillBeSent', { requestId: 'form', request: { url: FORM, method: 'GET' } });
      this.emit('Network.responseReceived', { requestId: 'form', type: 'Document', response: { url: FORM, status: scenario.form.status, headers: { 'Retry-After': '60' } } });
      this.emit('Network.loadingFinished', { requestId: 'form', encodedDataLength: scenario.form.body.length });
    }
  }

  serve() {
    const clip = ++this.#clips;
    const source = FakeBrowser.scenario.audio === 'elsewhere' ? `https://elsewhere.example/recaptcha/audio.mp3?${clip}` : `${CLIP}${clip}`;
    this.dom.bframe!['#audio-source'] = { box: [0, 0, 0, 0], attributes: { src: source } };
  }

  close() {
    if (this.readyState === 3) return;
    this.readyState = 3; this.dispatchEvent(new Event('close'));
  }

  reply(id: number, result?: Record<string, unknown>, error?: Record<string, unknown>) {
    setTimeout(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(error ? { id, error } : { id, result }) })), 0);
  }

  emit(method: string, params: Record<string, unknown>, sessionId = 'page') {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ method, params, sessionId }) }));
  }
}

const allowance = ({ allow = vi.fn<RecaptchaAudio['allow']>(() => true),
  transcribe = vi.fn<RecaptchaAudio['transcribe']>(async () => 'Seven Two Nine') } = {}) =>
  ({ allow, asked: vi.fn<RecaptchaAudio['asked']>(), blocked: vi.fn<RecaptchaAudio['blocked']>(), transcribe });

/** Runs the visit to its end, moving the fake clock along. */
async function visit(overrides: Partial<RecaptchaFormOptions> = {}) {
  const promise = submitRecaptchaForm({ provider: 'Tracker', endpoint: ENDPOINT, proxyServer: 'direct://', page: PAGE,
    request: (url, method) => url === FORM && method === 'GET', submit: SUBMIT, timeoutMs: 75_000, maxBytes: 1_000, ...overrides });
  let done = false;
  promise.then(() => { done = true; }, () => { done = true; });
  for (let step = 0; step < 10_000 && !done; step += 1) await vi.advanceTimersByTimeAsync(50);
  return promise;
}

const methods = (session?: string) => FakeBrowser.last!.sent.filter(m => session === undefined || m.sessionId === session).map(m => m.method);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  vi.stubGlobal('WebSocket', FakeBrowser);
  FakeBrowser.scenario = { form: { status: 200, body: '<html>history</html>' } };
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); FakeBrowser.last = null; });

describe('submitRecaptchaForm', () => {
  it('ticks a checkbox that passes at once, sends the form and keeps its reply, then disposes the context', async () => {
    FakeBrowser.scenario.passes = true;
    const audio = allowance();
    await expect(visit({ audio })).resolves.toEqual({ documentStatus: 200, passed: 'checkbox',
      capture: { status: 200, headers: { 'retry-after': '60' }, body: '<html>history</html>', truncated: false } });
    expect(audio.asked).not.toHaveBeenCalled();
    const browser = FakeBrowser.last!;
    expect(browser.url).toBe(ENDPOINT);
    expect(browser.sent[0]).toMatchObject({ method: 'Target.createBrowserContext', params: { disposeOnDetach: true, proxyServer: 'direct://' } });
    expect(methods()).not.toContain('Runtime.evaluate');
    expect(browser.sent.filter(m => m.method === 'Target.disposeBrowserContext').map(m => m.params.browserContextId)).toEqual(['context-1']);
    expect(browser.readyState).toBe(3);
  });

  it('answers the audio challenge with what the clip says, downloaded in Google\'s frame and decoded in a blank context of its own', async () => {
    const audio = allowance();
    await expect(visit({ audio })).resolves.toMatchObject({ passed: 'audio', capture: { status: 200, body: '<html>history</html>' } });
    const browser = FakeBrowser.last!;
    expect(audio.asked).toHaveBeenCalledTimes(1);
    expect(audio.transcribe).toHaveBeenCalledTimes(1);
    expect(new TextDecoder().decode(audio.transcribe.mock.calls[0]![0])).toBe('pcm!');
    expect(browser.typed).toEqual(['Seven Two Nine']);
    expect(browser.sent.find(m => m.method === 'Network.loadNetworkResource')).toMatchObject({ sessionId: 'bframe', params: { frameId: 'bframe-frame', url: `${CLIP}1` } });
    // The clip is decoded where no page runs: the page's and Google's frames get no script.
    expect(browser.sent.filter(m => m.method === 'Runtime.evaluate').map(m => m.sessionId)).toEqual(['scratch']);
    expect(String(browser.sent.find(m => m.method === 'Runtime.evaluate')!.params.expression)).toContain(btoa('clip'));
    expect(browser.sent.filter(m => m.method === 'Target.createBrowserContext').map(m => m.params)).toEqual([
      { disposeOnDetach: true, proxyServer: 'direct://' }, { disposeOnDetach: true }]);
    expect(browser.sent.filter(m => m.method === 'Target.disposeBrowserContext').map(m => m.params.browserContextId)).toEqual(['context-1', 'context-2']);
  });

  it('answers more clips while Google wants them, and stops after four', async () => {
    FakeBrowser.scenario.verdicts = ['again', 'again', 'pass'];
    const audio = allowance();
    const started = performance.now();
    await expect(visit({ audio })).resolves.toMatchObject({ passed: 'audio' });
    // A refused answer's round ends once the next clip is in place, not after the whole wait for a verdict.
    expect(performance.now() - started).toBeLessThan(28_000);
    expect(audio.asked).toHaveBeenCalledTimes(3);
    expect(FakeBrowser.last!.typed).toEqual(['Seven Two Nine', 'Seven Two Nine', 'Seven Two Nine']);
    expect(FakeBrowser.last!.reloads).toBe(0);

    FakeBrowser.scenario.verdicts = ['again', 'again', 'again', 'again', 'pass'];
    const again = allowance();
    await expect(visit({ audio: again })).rejects.toThrow(new ChallengeError('Tracker', 'Tracker\'s audio answer was refused'));
    expect(again.asked).toHaveBeenCalledTimes(4);
  });

  it('asks no clip after a refused answer that the time left has no room for', async () => {
    FakeBrowser.scenario.verdicts = ['again', 'again', 'pass'];
    // The pauses between clicks are random, and the third clip falls either side of the time left with them: at their
    // middle the second clip is asked about 9 s in and the third would be about 13.6 s in, past the 12.5 s a 40 s visit
    // leaves for a 25 s round.
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      const audio = allowance();
      await expect(visit({ audio, timeoutMs: 40_000 })).rejects.toThrow('audio answer was refused');
      expect(audio.asked).toHaveBeenCalledTimes(2);
    } finally {
      random.mockRestore();
    }
  });

  it('swaps a clip it could not hear for another, while it may ask one', async () => {
    const audio = allowance({ transcribe: vi.fn<RecaptchaAudio['transcribe']>(async () => 'Seven Two Nine').mockResolvedValueOnce(null) });
    await expect(visit({ audio })).resolves.toMatchObject({ passed: 'audio' });
    expect(FakeBrowser.last!.reloads).toBe(1);
    expect(audio.asked).toHaveBeenCalledTimes(2);
    expect(FakeBrowser.last!.typed).toEqual(['Seven Two Nine']);

    FakeBrowser.scenario.reload = false;
    const plain = allowance({ transcribe: vi.fn<RecaptchaAudio['transcribe']>(async () => 'Seven Two Nine').mockResolvedValueOnce(null) });
    await expect(visit({ audio: plain })).rejects.toThrow('Tracker\'s audio challenge could not be heard');

    FakeBrowser.scenario.reload = true;
    const spent = allowance({ transcribe: vi.fn<RecaptchaAudio['transcribe']>(async () => 'Seven Two Nine').mockResolvedValueOnce(null) });
    spent.allow.mockReturnValueOnce(true).mockReturnValue(false);
    await expect(visit({ audio: spent })).rejects.toThrow('could not be heard');
    expect(FakeBrowser.last!.reloads).toBe(0);
  });

  it('asks no second clip the allowance has no room for', async () => {
    FakeBrowser.scenario.verdicts = ['again', 'pass'];
    const audio = allowance();
    audio.allow.mockReturnValueOnce(true).mockReturnValue(false);
    await expect(visit({ audio })).rejects.toThrow('audio answer was refused');
    expect(audio.asked).toHaveBeenCalledTimes(1);
  });

  it('stops at Google\'s "Try again later" page and tells the allowance, before or after an answer', async () => {
    FakeBrowser.scenario.audio = 'blocked';
    const audio = allowance();
    await expect(visit({ audio })).rejects.toThrow(new ChallengeError('Tracker', 'Google refused Tracker\'s audio challenge from this address'));
    expect(audio.blocked).toHaveBeenCalledTimes(1);
    expect(audio.transcribe).not.toHaveBeenCalled();

    FakeBrowser.scenario = { form: FakeBrowser.scenario.form, verdicts: ['blocked'] };
    const after = allowance();
    await expect(visit({ audio: after })).rejects.toThrow('Google refused');
    expect(after.blocked).toHaveBeenCalledTimes(1);
  });

  it('takes no hidden part of the block page for the page itself', async () => {
    FakeBrowser.scenario.hiddenBlock = true;
    const audio = allowance();
    await expect(visit({ audio })).resolves.toMatchObject({ passed: 'audio' });
    expect(audio.blocked).not.toHaveBeenCalled();
  });

  it('leaves a challenge alone without audio, or with no clip left in the allowance', async () => {
    await expect(visit()).rejects.toThrow(new ChallengeError('Tracker', 'Tracker\'s reCAPTCHA asked for pictures'));
    const audio = allowance({ allow: vi.fn<RecaptchaAudio['allow']>(() => false) });
    await expect(visit({ audio })).rejects.toThrow('asked for pictures');
    expect(audio.asked).not.toHaveBeenCalled();
    expect(methods()).not.toContain('Network.loadNetworkResource');
  });

  it('downloads no clip from outside Google, and passes nothing it could not hear', async () => {
    FakeBrowser.scenario.audio = 'elsewhere';
    await expect(visit({ audio: allowance() })).rejects.toThrow('Tracker\'s audio challenge could not be heard');
    expect(methods()).not.toContain('Network.loadNetworkResource');

    FakeBrowser.scenario.audio = 'served';
    const deaf = allowance({ transcribe: vi.fn<RecaptchaAudio['transcribe']>(async () => null) });
    await expect(visit({ audio: deaf })).rejects.toThrow('could not be heard');
    expect(deaf.transcribe).toHaveBeenCalledTimes(4);
    expect(FakeBrowser.last!.reloads).toBe(3);
    expect(FakeBrowser.last!.typed).toEqual([]);
  });

  it('returns a page refused with an HTTP error, and fails a page that shows no checkbox', async () => {
    FakeBrowser.scenario = { checkbox: false, document: 403 };
    await expect(visit()).resolves.toEqual({ documentStatus: 403, passed: null, capture: null });
    FakeBrowser.scenario = { checkbox: false };
    await expect(visit()).rejects.toThrow(new TransportError('Tracker', 'Tracker\'s tracker page showed no checkbox'));
  });

  it('returns no capture when the form does not answer in time, and keeps a long reply\'s status only', async () => {
    FakeBrowser.scenario = { passes: true, form: null };
    await expect(visit()).resolves.toEqual({ documentStatus: 200, passed: 'checkbox', capture: null });
    FakeBrowser.scenario = { passes: true, form: { status: 200, body: 'x'.repeat(2_000) } };
    await expect(visit()).resolves.toMatchObject({ capture: { status: 200, body: null, truncated: true } });
  });

  it('keeps the endpoint out of its errors and checks its timeout', async () => {
    FakeBrowser.scenario = { refuseOpen: true };
    const error = await visit().catch((thrown: unknown) => thrown);
    expect(error).toEqual(new TransportError('Tracker', 'Tracker browser service is unavailable'));
    expect(String((error as Error).message)).not.toContain('s'.repeat(40));
    await expect(visit({ timeoutMs: 5_000 })).rejects.toThrow(TypeError);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeDevToolsPage } from '../testing/devtoolsPage.js';
import { type DevToolsPage, type DevToolsPageOptions, onDevToolsPage } from './devtoolsPage.js';

const PAGE = 'https://tracker.example/parcel?number=EX000000001';
const DATA = 'https://tracker.example/data';
const ENDPOINT = 'ws://10.0.0.1:3002/' + 's'.repeat(40);

const visit = <T>(use: (page: DevToolsPage) => Promise<T>, overrides: Partial<DevToolsPageOptions> = {}) =>
  onDevToolsPage({ provider: 'Tracker', endpoint: ENDPOINT, timeoutMs: 20_000, maxBytes: 1_000, ...overrides }, use);
const methods = () => FakeDevToolsPage.opened[0]!.sent.map(({ method }) => method);

beforeEach(() => {
  FakeDevToolsPage.reset();
  vi.stubGlobal('WebSocket', FakeDevToolsPage);
});
afterEach(() => vi.unstubAllGlobals());

describe('onDevToolsPage', () => {
  it('uses a page of a private context as a hand does, runs no script in it and disposes the context', async () => {
    FakeDevToolsPage.reset({
      // The last field on show is the one found: the page can hold others that are not laid out.
      elements: { '//input': [[10, 20, 200, 40], [300, 400, 200, 40], [0, 0, 0, 0]] },
      sends: (typed) => [{ url: DATA, method: 'POST', postData: 'other' }, { url: DATA, method: 'POST', postData: typed, body: '{"ok":true}' }],
    });
    const answer = await visit(async (page) => {
      const answered = page.reply(({ method, body }) => method === 'POST' && body === 'A-1 é');
      await page.open(PAGE);
      const field = await page.find('//input');
      expect(field).toEqual({ x: 300, y: 400, width: 200, height: 40 });
      await page.hand.click(field!);
      await page.hand.type('A-1 é');
      await page.hand.enter();
      return answered(5_000);
    });
    expect(answer).toEqual({ status: 200, headers: { 'content-type': 'application/json' }, body: '{"ok":true}', truncated: false });
    const browser = FakeDevToolsPage.opened[0]!;
    const [x, y] = browser.clicks[0]!;
    expect(x > 300 && x < 500 && y > 400 && y < 440).toBe(true);
    const keys = browser.sent.filter(({ method, params }) => method === 'Input.dispatchKeyEvent' && params.type === 'keyDown').map(({ params }) => [params.key, params.code, params.windowsVirtualKeyCode]);
    expect(keys).toEqual([['A', 'KeyA', 65], ['-', 'Minus', 189], ['1', 'Digit1', 49], [' ', 'Space', 32], ['é', undefined, undefined], ['Enter', 'Enter', 13]]);
    expect(methods().some((method) => method.startsWith('Runtime.'))).toBe(false);
    expect(browser.sent[0]!.params).toEqual({ disposeOnDetach: true });
    expect(browser.sent.at(-1)).toMatchObject({ method: 'Target.disposeBrowserContext', params: { browserContextId: 'context-1' } });
    expect(browser.readyState).toBe(FakeDevToolsPage.CLOSED);
  });

  it('finds no element that is missing or not laid out, and gives no reply when none came', async () => {
    FakeDevToolsPage.reset({ document: 403, elements: { '//hidden': [[0, 0, 0, 0]] }, loads: [{ url: DATA }] });
    await visit(async (page) => {
      const other = page.reply(({ url }) => url === `${DATA}/other`);
      await page.open(PAGE);
      expect(await page.find('//hidden')).toBeNull();
      expect(await page.find('//none')).toBeNull();
      expect(await other(20)).toBeNull();
      expect(page.documentStatus).toBe(403);
    });
  });

  it('decodes a reply, leaves out a body over the limit and fails a request the browser could not load', async () => {
    const reply = (exchange: object) => {
      FakeDevToolsPage.reset({ loads: [{ url: DATA, ...exchange }] });
      return visit(async (page) => {
        const answered = page.reply(({ url }) => url === DATA);
        await page.open(PAGE);
        return answered(1_000);
      });
    };
    await expect(reply({ status: 406, body: Buffer.from('{"error":"é"}').toString('base64'), base64: true })).resolves.toMatchObject({ status: 406, body: '{"error":"é"}' });
    await expect(reply({ length: 5_000 })).resolves.toMatchObject({ body: null, truncated: true });
    await expect(reply({ body: 'x'.repeat(1_001), length: 10 })).resolves.toMatchObject({ body: null, truncated: true });
    await expect(reply({ failed: true })).rejects.toMatchObject({ kind: 'transport' });
  });

  it('names no capability path when the service is down, drops the page or is no WebSocket', async () => {
    const down = (page: object) => {
      FakeDevToolsPage.reset(page);
      return visit(async (opened) => {
        const answered = opened.reply(() => false);
        await opened.open(PAGE);
        return answered(5_000);
      }).catch((error: unknown) => error);
    };
    for (const page of [{ down: true }, { drops: true }]) {
      const error = await down(page);
      expect(error).toMatchObject({ kind: 'transport' });
      expect(String((error as Error).message)).not.toContain('sss');
    }
    await expect(visit(async () => null, { endpoint: 'http://10.0.0.1:3002/x' })).rejects.toBeInstanceOf(TypeError);
    await expect(visit(async () => null, { timeoutMs: 1_000 })).rejects.toBeInstanceOf(TypeError);
  });

  it('passes on the caller\'s abort as it is', async () => {
    const caller = new AbortController(), reason = new Error('stopped');
    await expect(visit(async (page) => { await page.open(PAGE); caller.abort(reason); await page.pause(10); }, { signal: caller.signal })).rejects.toBe(reason);
    await expect(visit(async () => null, { signal: caller.signal })).rejects.toBe(reason);
  });
});

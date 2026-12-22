import { beforeEach, describe, expect, it, vi } from 'vitest';
import { overHttp1 } from './http1.js';
import { fetchThrough } from './https.js';
import { sendsThrough } from './transportOf.js';

const state = vi.hoisted(() => ({ agents: [] as { options: unknown }[], native: vi.fn<typeof fetch>() }));
vi.mock('undici', () => ({ Agent: class { constructor(readonly options: unknown) { state.agents.push(this); } } }));
vi.mock('./https.js', () => ({ fetchThrough: vi.fn(() => state.native) }));

const URL = 'https://tracking.example.test/track?reference=0';
type Sent = RequestInit & { dispatcher?: unknown };

beforeEach(() => vi.mocked(fetchThrough).mockClear());

describe('reading over HTTP/1.1', () => {
  it('reads over the global fetch through Node’s HTTPS client', () => {
    expect(overHttp1(undefined)).toBe(state.native);
    // The tracker's wrapper over the global fetch only adds each lookup's signal, which the adapter passes itself.
    expect(overHttp1(sendsThrough(vi.fn<typeof fetch>(), undefined))).toBe(state.native);
    expect(fetchThrough).toHaveBeenCalledOnce();
    expect(state.agents).toEqual([]);
  });

  it('hands an injected fetcher each request as sent, with one dispatcher that offers no HTTP/2', async () => {
    const injected = vi.fn<typeof fetch>().mockImplementation(async () => new Response('ok'));
    const read = overHttp1(injected);
    expect(state.agents).toEqual([]);
    await expect((await read(URL, { headers: { Accept: 'text/html' }, redirect: 'manual' })).text()).resolves.toBe('ok');
    await overHttp1(injected)(URL);
    const calls = injected.mock.calls as [string, Sent][];
    expect(calls[0]).toEqual([URL, { headers: { Accept: 'text/html' }, redirect: 'manual', dispatcher: state.agents[0] }]);
    expect(calls[1]![1].dispatcher).toBe(state.agents[0]);
    expect(state.agents).toHaveLength(1);
    expect(state.agents[0]!.options).toEqual({ allowH2: false });
  });
});

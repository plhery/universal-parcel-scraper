import { rootCertificates } from 'node:tls';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchTrusting } from './https.js';
import { trustingIntermediates } from './intermediates.js';
import { sendsThrough } from './transportOf.js';

const state = vi.hoisted(() => ({ agents: [] as { options: unknown }[], native: vi.fn<typeof fetch>() }));
vi.mock('undici', () => ({ Agent: class { constructor(readonly options: unknown) { state.agents.push(this); } } }));
vi.mock('./https.js', () => ({ fetchTrusting: vi.fn(() => state.native) }));

const INTERMEDIATE = '-----BEGIN CERTIFICATE-----\nSYNTHETIC\n-----END CERTIFICATE-----\n';
const URL = 'https://tracking.example.test/track?reference=0';
type Sent = RequestInit & { dispatcher?: unknown };

beforeEach(() => {
  state.agents.length = 0;
  vi.mocked(fetchTrusting).mockClear();
});

describe('trusting intermediates', () => {
  it('reads over the global fetch through Node’s HTTPS client trusting the intermediates', () => {
    const trusted = trustingIntermediates([INTERMEDIATE]);
    expect(trusted(undefined)).toBe(state.native);
    // The tracker's wrapper over the global fetch only adds each lookup's signal, which the adapter passes itself.
    expect(trusted(sendsThrough(vi.fn<typeof fetch>(), undefined))).toBe(state.native);
    expect(fetchTrusting).toHaveBeenCalledOnce();
    expect(fetchTrusting).toHaveBeenCalledWith([INTERMEDIATE]);
    expect(state.agents).toEqual([]);
  });

  it('hands an injected fetcher each request as sent, with one dispatcher that trusts Node’s roots and the intermediates', async () => {
    const injected = vi.fn<typeof fetch>().mockImplementation(async () => new Response('<html>ok</html>'));
    const read = trustingIntermediates([INTERMEDIATE])(injected);
    expect(state.agents).toEqual([]);
    const signal = new AbortController().signal;
    await expect((await read(URL, { method: 'POST', headers: { Accept: 'text/html' }, body: 'reference=0', signal })).text())
      .resolves.toBe('<html>ok</html>');
    await read(URL);
    const calls = injected.mock.calls as [string, Sent][];
    const [url, sent] = calls[0]!;
    const again = calls[1]![1];
    expect(url).toBe(URL);
    expect(sent).toMatchObject({ method: 'POST', headers: { Accept: 'text/html' }, body: 'reference=0', signal });
    expect(state.agents).toHaveLength(1);
    expect(sent.dispatcher).toBe(state.agents[0]);
    expect(again.dispatcher).toBe(state.agents[0]);
    expect(state.agents[0]!.options).toEqual({ connect: { ca: [...rootCertificates, INTERMEDIATE] } });
    expect(fetchTrusting).not.toHaveBeenCalled();
  });

  it('reaches the host’s fetcher under the tracker’s wrapper with the dispatcher, and lets a failure through', async () => {
    const failure = Object.assign(new TypeError('fetch failed'), { cause: { code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' } });
    const own = vi.fn<typeof fetch>().mockRejectedValue(failure);
    const wrapper = sendsThrough((input, init) => own(input, init), own);
    await expect(trustingIntermediates([INTERMEDIATE])(wrapper)(URL)).rejects.toBe(failure);
    expect((own.mock.calls[0]![1] as Sent).dispatcher).toBe(state.agents[0]);
    expect(fetchTrusting).not.toHaveBeenCalled();
  });
});

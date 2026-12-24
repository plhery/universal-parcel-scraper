import { constants } from 'node:crypto';
import fs from 'node:fs';
import { request } from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  automaticCanaryTargets,
  canaryHealthy,
  carrierCanaryMain,
  noOfficialPageCarriers,
  pageFault,
  probeCanaryTarget,
  recheckUnanswered,
  requestCanaryReply,
  runCanaries,
  unreachableFrontDoors,
  type CanaryResult,
  type CanaryTarget,
} from './carrier-canary.js';
import { plainHttpFrontDoors } from './plain-http-front-doors.mjs';
import catalog from '../data/catalog.json' with { type: 'json' };

vi.mock('node:https', () => ({ request: vi.fn() }));

/** The loose read's reply: a status, and the certificate fault Node found, if any. */
function answerLooseRead(statusCode: number, authorizationError: string | null): void {
  vi.mocked(request).mockImplementation(((_url: string, _options: object, onResponse: (response: object) => void) => ({
    on: vi.fn(),
    end: () => { onResponse({ statusCode, socket: { authorizationError }, destroy: vi.fn() }); },
  })) as never);
}

function fetchFailure(cause: { code?: string; name?: string }): TypeError {
  return new TypeError('fetch failed', { cause: Object.assign(new Error('private-token'), cause) });
}

describe('carrier front-door canaries', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  const target: CanaryTarget = {
    carrierId: 'carrier',
    displayName: 'Carrier',
    url: 'https://carrier.example/public/',
  };

  it('selects only automatic carriers with privacy-safe public URLs', () => {
    expect(automaticCanaryTargets({
      automatic: {
        displayName: 'Automatic',
        tracking: { mode: 'automatic' },
        canaryUrl: 'https://carrier.example/public/',
      },
      manual: { displayName: 'Manual', tracking: { mode: 'link-only' } },
    })).toEqual([{
      carrierId: 'automatic',
      displayName: 'Automatic',
      url: 'https://carrier.example/public/',
    }]);
    for (const url of [
      'https://carrier.example/?tracking=secret',
      'https://user:password@carrier.example/',
      'http://carrier.example/',
    ]) {
      expect(() => automaticCanaryTargets({
        carrier: {
          displayName: 'Carrier',
          tracking: { mode: 'automatic' },
          canaryUrl: url,
        },
      })).toThrow('unsafe');
    }
  });

  it('retries server failures and accepts challenge responses as reachable', async () => {
    const onAttempt = vi.fn();
    const fetchReply = vi.fn()
      .mockResolvedValueOnce({ status: 503 })
      .mockResolvedValueOnce({ status: 403 });
    const result = await probeCanaryTarget(target, { attempts: 2, fetchReply, onAttempt });
    expect(canaryHealthy(result)).toBe(true);
    expect(result.status).toBe(403);
    expect(onAttempt.mock.calls.map(([, attempt]) => attempt.status)).toEqual([503, 403]);
  });

  it.each([404, 410])('treats a missing front door (HTTP %i) as a failure without retrying', async (status) => {
    const fetchReply = vi.fn().mockResolvedValue({ status });
    const result = await probeCanaryTarget(target, { attempts: 2, fetchReply });
    expect(canaryHealthy(result)).toBe(false);
    expect(fetchReply).toHaveBeenCalledOnce();
  });

  it('reports nested connection failures for every IP without copying private error content', async () => {
    const connectionError = (address: string, code: string) => Object.assign(new Error('private-token'), {
      code, syscall: 'connect', address, port: 443,
      url: 'https://user:private-token@carrier.example/?tracking=private-token',
      headers: { Authorization: 'private-token' },
    });
    const error = new TypeError('fetch failed: private-token', {
      cause: new AggregateError([
        connectionError('192.0.2.1', 'ETIMEDOUT'),
        connectionError('2001:db8::1', 'ENETUNREACH'),
      ], 'private-token'),
    });
    const onAttempt = vi.fn();
    vi.spyOn(performance, 'now').mockReturnValueOnce(100).mockReturnValueOnce(10_150);
    const result = await probeCanaryTarget(target, {
      attempts: 1,
      fetchReply: vi.fn().mockRejectedValue(error),
      onAttempt,
    });

    expect(canaryHealthy(result)).toBe(false);
    expect(result.error).toBe('TypeError');
    expect(onAttempt).toHaveBeenCalledExactlyOnceWith(target, {
      attempt: 1, maxAttempts: 1, timeoutMs: 15_000, durationMs: 10_050, status: null,
      error: {
        name: 'TypeError',
        cause: {
          name: 'AggregateError',
          errors: [
            { name: 'Error', code: 'ETIMEDOUT', syscall: 'connect', address: '192.0.2.1', port: 443 },
            { name: 'Error', code: 'ENETUNREACH', syscall: 'connect', address: '2001:db8::1', port: 443 },
          ],
        },
      },
    });
    expect(JSON.stringify(onAttempt.mock.calls)).not.toContain('private-token');
  });

  it.each([
    ['DNS', new TypeError('fetch failed', { cause: Object.assign(new Error(), { code: 'EAI_AGAIN' }) }), 'EAI_AGAIN'],
    ['TLS', new TypeError('fetch failed', { cause: Object.assign(new Error(), { code: 'CERT_HAS_EXPIRED' }) }), 'CERT_HAS_EXPIRED'],
    ['connect timeout', new TypeError('fetch failed', { cause: Object.assign(new Error(), { code: 'UND_ERR_CONNECT_TIMEOUT' }) }), 'UND_ERR_CONNECT_TIMEOUT'],
    ['request timeout', new DOMException('timed out', 'TimeoutError'), 'TimeoutError'],
  ])('preserves %s diagnostics when all attempts fail', async (_, error, expectedDetail) => {
    const onAttempt = vi.fn();
    const result = await probeCanaryTarget(target, {
      attempts: 2, fetchReply: vi.fn().mockRejectedValue(error), onAttempt,
    });
    expect(canaryHealthy(result)).toBe(false);
    expect(onAttempt).toHaveBeenCalledTimes(2);
    for (const [, attempt] of onAttempt.mock.calls) {
      expect(attempt.status).toBeNull();
      expect(JSON.stringify(attempt.error)).toContain(expectedDetail);
    }
  });

  it('bounds cyclic and oversized error trees and rejects invalid diagnostic fields', async () => {
    const error = Object.assign(new Error('private-token'), {
      name: 'private-token', code: 'private-token', syscall: 'private-token',
      address: 'private-token', port: 70_000,
      errors: Array.from({ length: 20 }, () => new Error()),
    });
    error.cause = error;
    const onAttempt = vi.fn();
    await probeCanaryTarget(target, {
      attempts: 1, fetchReply: vi.fn().mockRejectedValue(error), onAttempt,
    });
    const details = onAttempt.mock.calls[0]![1].error;
    expect(details.name).toBe('Error');
    expect(details.cause).toEqual({ name: 'Error', truncated: true });
    expect(details.errors).toHaveLength(8);
    expect(details.errors[7]).toEqual({ name: 'Error', truncated: true });
    expect(details.truncated).toBe(true);
    expect(details.port).toBeUndefined();
    expect(JSON.stringify(details)).not.toContain('private-token');
  });

  it('prints runtime settings and a failed attempt even when the CLI retry succeeds', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('private-token', {
        cause: Object.assign(new Error('private-token'), { code: 'ECONNRESET' }),
      }))
      .mockImplementation(async () => new Response(null, { status: 302 }));
    vi.stubGlobal('fetch', fetch);

    expect(await carrierCanaryMain(['--timeout', '3', '--attempts', '2'])).toBe(0);
    const lines = log.mock.calls.map(([line]) => String(line));
    expect(lines[0]).toContain('CANARY ');
    expect(lines[0]).toContain(process.version);
    expect(lines[0]).toContain('"timeoutMs":3000');
    const attempts = lines.filter((line) => line.startsWith('ATTEMPT swiss-post '))
      .map((line) => JSON.parse(line.slice(line.indexOf('{'))));
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toMatchObject({
      attempt: 1, maxAttempts: 2, timeoutMs: 3000, status: null,
      error: { name: 'TypeError', cause: { code: 'ECONNRESET' } },
    });
    expect(attempts[1]).toMatchObject({ attempt: 2, status: 302 });
    expect(attempts[1].error).toBeUndefined();
    expect(lines).toContainEqual(expect.stringMatching(/^PASS swiss-post(,[a-z-]+)* mys\.post\.ch HTTP 302$/));
    const targets = automaticCanaryTargets().filter((item) => !(item.carrierId in unreachableFrontDoors));
    const urls = new Set(targets.map((item) => item.url)).size;
    expect(urls).toBeLessThan(targets.length);
    expect(fetch).toHaveBeenCalledTimes(urls + 1);
    const unreachable = Object.keys(unreachableFrontDoors).length;
    const plainHttp = Object.keys(plainHttpFrontDoors).length;
    const noPage = noOfficialPageCarriers().length;
    expect(lines.at(-1)).toBe(`${urls}/${urls} canary URLs reachable for ${targets.length} automatic carriers; ${unreachable} not probed from this network; ${plainHttp} without HTTPS; ${noPage} with no live official page`);
    expect(lines.join('\n')).not.toContain('private-token');
  });

  it('lists failing front doors in the GitHub job summary and step output', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canary-'));
    const summary = path.join(directory, 'summary.md');
    const output = path.join(directory, 'output');
    vi.stubEnv('GITHUB_STEP_SUMMARY', summary);
    vi.stubEnv('GITHUB_OUTPUT', output);
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(null, {
      status: new URL(url).hostname === 'mys.post.ch' ? 404 : 200,
    })));

    expect(await carrierCanaryMain(['--attempts', '1'])).toBe(1);
    expect(fs.readFileSync(summary, 'utf8')).toMatch(/\| ❌ failed \| swiss-post[a-z,-]* \(mys\.post\.ch\) \| `HTTP 404` \|/);
    expect(fs.readFileSync(output, 'utf8')).toMatch(/^failures<<(EOF_[\w-]+)\n- `swiss-post[a-z,-]* \(mys\.post\.ch\)`: HTTP 404\n\1\n$/);
  });

  it('skips carriers with no live official page and still requires a canary URL of the others', () => {
    const definitions = {
      gone: { displayName: 'Gone', tracking: { mode: 'automatic' }, noOfficialPage: 'down' },
      unknown: { displayName: 'Unknown site', tracking: { mode: 'automatic' }, noOfficialPage: 'unknown' },
      live: { displayName: 'Live', tracking: { mode: 'automatic' }, canaryUrl: 'https://carrier.example/' },
    };
    expect(automaticCanaryTargets(definitions)).toEqual([
      { carrierId: 'live', displayName: 'Live', url: 'https://carrier.example/' },
    ]);
    expect(noOfficialPageCarriers(definitions)).toEqual(['gone', 'unknown']);
    expect(() => automaticCanaryTargets({ bare: { displayName: 'Bare', tracking: { mode: 'automatic' } } }))
      .toThrow('no canary metadata');
    const targets = new Set(automaticCanaryTargets().map((item) => item.carrierId));
    for (const carrier of noOfficialPageCarriers()) {
      expect(targets, carrier).not.toContain(carrier);
      expect(catalog[carrier as keyof typeof catalog], carrier).not.toHaveProperty('canaryUrl');
    }
  });

  it('lists carriers without HTTPS instead of probing a stand-in page for them', () => {
    const targets = new Set(automaticCanaryTargets().map((item) => item.carrierId));
    for (const carrier of Object.keys(plainHttpFrontDoors)) {
      expect(targets, carrier).not.toContain(carrier);
      expect(catalog[carrier as keyof typeof catalog], carrier).toMatchObject({ tracking: { mode: 'automatic' } });
      expect(catalog[carrier as keyof typeof catalog], carrier).not.toHaveProperty('canaryUrl');
    }
  });

  it('keeps unreachable front doors only for automatic carriers', () => {
    const automatic = new Set(automaticCanaryTargets().map((item) => item.carrierId));
    for (const carrier of Object.keys(unreachableFrontDoors)) expect(automatic, carrier).toContain(carrier);
  });

  it('lists front doors this network cannot reach in the job summary without probing them', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canary-'));
    const summary = path.join(directory, 'summary.md');
    const output = path.join(directory, 'output');
    vi.stubEnv('GITHUB_STEP_SUMMARY', summary);
    vi.stubEnv('GITHUB_OUTPUT', output);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const fetch = vi.fn(async () => new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetch);

    expect(await carrierCanaryMain(['--attempts', '1'])).toBe(0);
    const unreachable = automaticCanaryTargets().filter((item) => item.carrierId in unreachableFrontDoors);
    expect(unreachable).toHaveLength(Object.keys(unreachableFrontDoors).length);
    const probed = new Set(fetch.mock.calls.map((call: unknown[]) => String(call[0])));
    const lines = log.mock.calls.map(([line]) => String(line));
    const report = fs.readFileSync(summary, 'utf8');
    for (const { carrierId, url } of unreachable) {
      const hostname = new URL(url).hostname;
      expect(probed.has(url), carrierId).toBe(false);
      expect(lines).toContain(`SKIP ${carrierId} ${hostname} Not probed: ${unreachableFrontDoors[carrierId as keyof typeof unreachableFrontDoors]!}`);
      expect(report).toContain(`| ⚠️ unverified | ${carrierId} (${hostname}) | \`Not probed: `);
    }
    // Only failures reach the issue.
    expect(fs.existsSync(output)).toBe(false);
  });

  it.each([
    // The gateway before Envialia's app service, once the service was gone.
    ['<font size="7">500 Invalid Path</font><br />Cannot find message dispatcher.', 'an error page: 500 Invalid Path'],
    ['<!doctype html><html><head><title>HTTP Status 404 – Not Found</title></head></html>', 'an error page: 404 – Not Found'],
    ['<title>IIS 10.0 Detailed Error - 404.0 - Not Found</title>', 'an error page: 404.0 - Not Found'],
    ['<html><head><title>Example Carrier</title><script>var a = "<p>"</script></head><body><h1>503 Service Temporarily Unavailable</h1>', 'an error page: 503 Service Temporarily Unavailable'],
    ['<title>\n Page Not Found </title>', 'an error page: Page Not Found'],
    ['<title>51吃瓜网</title>', 'another site\'s page'],
    ['<title>carrier.example: domain for sale</title>', 'another site\'s page'],
    ['<!DOCTYPE html><html><head><script>window.onload=function(){window.location.href="/lander"}</script></head></html>', 'a parked domain\'s page'],
  ])('tells a page sent with HTTP 200 that is no front door: %s', (html, fault) => {
    expect(pageFault(html)).toBe(fault);
  });

  it.each([
    '', '{"success":0,"enmessage":"This method is not supported"}', '<title>AWB Not Found - Example</title>',
    '<title>Example 500</title><p>500 trucks, 404 depots</p>', '<title>Track</title><p>Shipment not found</p><footer>Error 404</footer>',
    '<title>Track</title><script>const page = "404 Not Found"</script>', '<title>Track</title><script>const page = "404 Not Found"',
    `<title>Track</title><p>${'Our network and services. '.repeat(20)}</p><p>404 Not Found</p>`,
  ])('takes no other page for one: %s', (html) => {
    expect(pageFault(html)).toBeUndefined();
  });

  it('fails a front door that sends its visitors to the host\'s notice of an expired site, and no other redirect', async () => {
    const redirect = (location: string) => vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 302, headers: { location } })));
    redirect('http://wanwang.aliyun.com/hosting/expire/');
    const result = await probeCanaryTarget(target, { attempts: 1 });
    expect(result).toEqual({ target, status: 302, fault: 'a parked domain\'s page' });
    expect(canaryHealthy(result)).toBe(false);
    redirect('https://carrier.example/en/');
    expect(await probeCanaryTarget(target, { attempts: 1 })).toEqual({ target, status: 302 });
  });

  it('fails a front door that answers HTTP 200 with an error page, tried again first, and reads only the start of a page', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    let pulled = 0;
    const endless = () => new Response(new ReadableStream({
      pull(controller) { pulled += 1; controller.enqueue(new TextEncoder().encode('<p>Track a parcel</p>'.repeat(500))); },
    }));
    const fetch = vi.fn(async () => new Response('<title>502 Bad Gateway</title>'));
    vi.stubGlobal('fetch', fetch);
    const result = await probeCanaryTarget(target, { attempts: 2 });
    expect(result).toEqual({ target, status: 200, fault: 'an error page: 502 Bad Gateway' });
    expect(canaryHealthy(result)).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(2);
    vi.stubGlobal('fetch', vi.fn(async () => endless()));
    expect(await probeCanaryTarget(target, { attempts: 2 })).toEqual({ target, status: 200 });
    expect(pulled).toBeLessThan(10);

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canary-'));
    const output = path.join(directory, 'output');
    vi.stubEnv('GITHUB_STEP_SUMMARY', path.join(directory, 'summary.md'));
    vi.stubEnv('GITHUB_OUTPUT', output);
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(new URL(url).hostname === 'mys.post.ch' ? '<h1>500 Invalid Path</h1>' : null)));
    expect(await carrierCanaryMain(['--attempts', '1'])).toBe(1);
    expect(fs.readFileSync(output, 'utf8')).toMatch(/\n- `swiss-post[a-z,-]* \(mys\.post\.ch\)`: HTTP 200, an error page: 500 Invalid Path\n/);
  });

  it('probes an unanswered front door again after a pause, keeping the original order', async () => {
    const targets = ['answered', 'rotating', 'gone', 'missing'].map((carrierId) => ({
      ...target, carrierId, url: `https://${carrierId}.example/`,
    }));
    const first: CanaryResult[] = [200, null, null, 404].map((status, index) => ({ target: targets[index]!, status }));
    const fetchReply = vi.fn(async (url: string) => {
      if (url.includes('rotating')) return { status: 301 };
      throw new TypeError('fetch failed');
    });
    vi.useFakeTimers();
    try {
      const pending = recheckUnanswered(first, { pauseMs: 70_000, fetchReply });
      await vi.advanceTimersByTimeAsync(69_999);
      expect(fetchReply).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchReply.mock.calls.map(([url]) => url)).toEqual(['https://rotating.example/', 'https://gone.example/']);
      await vi.advanceTimersByTimeAsync(70_000);
      const results = await pending;
      expect(results.map((result) => result.target)).toEqual(targets);
      expect(results.map((result) => result.status)).toEqual([200, 301, null, 404]);
      // An answer ends the rechecks for that target; silence uses every round.
      expect(fetchReply).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('passes a front door that only answers on a recheck', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    let unreachable = 2;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (new URL(url).hostname === 'mys.post.ch' && unreachable-- > 0) throw new TypeError('fetch failed');
      return new Response(null, { status: 200 });
    }));
    expect(await carrierCanaryMain(['--recheck-pause', '0.001'])).toBe(0);
    expect(unreachable).toBe(-1);
  });

  it('caps concurrency while preserving target order', async () => {
    const targets = Array.from({ length: 10 }, (_, index) => ({
      ...target,
      carrierId: `carrier-${index}`,
    }));
    let active = 0;
    let maximum = 0;
    const fetchReply = async () => {
      active += 1;
      maximum = Math.max(maximum, active);
      await Promise.resolve();
      active -= 1;
      return { status: 204 };
    };
    const results = await runCanaries(targets, { attempts: 1, fetchReply });
    expect(results.map((result) => result.target.carrierId))
      .toEqual(targets.map((item) => item.carrierId));
    expect(maximum).toBeLessThanOrEqual(6);
  });

  it('reads the status of a front door whose reply only Node refuses', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockRejectedValueOnce(fetchFailure({ code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }))
      .mockRejectedValueOnce(fetchFailure({ code: 'ERR_SSL_UNSAFE_LEGACY_RENEGOTIATION_DISABLED' }))
      .mockRejectedValueOnce(fetchFailure({ name: 'HTTPParserError' })));

    answerLooseRead(200, 'UNABLE_TO_VERIFY_LEAF_SIGNATURE');
    expect(await requestCanaryReply(target.url, 1000)).toEqual({ status: 200 });
    expect(request).toHaveBeenCalledWith(target.url, expect.objectContaining({
      rejectUnauthorized: false, secureOptions: constants.SSL_OP_LEGACY_SERVER_CONNECT, insecureHTTPParser: true,
    }), expect.any(Function));

    // A server without secure renegotiation answers the lenient read.
    answerLooseRead(200, null);
    expect(await requestCanaryReply(target.url, 1000)).toEqual({ status: 200 });

    // The status still decides: a missing page fails the probe.
    answerLooseRead(404, null);
    expect(await requestCanaryReply(target.url, 1000)).toEqual({ status: 404 });
  });

  it('keeps every other certificate fault and connection failure unanswered', async () => {
    vi.mocked(request).mockClear();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(fetchFailure({ code: 'CERT_HAS_EXPIRED' })));
    await expect(requestCanaryReply(target.url, 1000)).rejects.toThrow(TypeError);
    expect(request).not.toHaveBeenCalled();

    // An incomplete chain can sit in front of another fault.
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(fetchFailure({ code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' })));
    answerLooseRead(200, 'ERR_TLS_CERT_ALTNAME_INVALID');
    await expect(requestCanaryReply(target.url, 1000)).rejects.toMatchObject({ code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
    expect(await probeCanaryTarget(target, { attempts: 1 })).toEqual({ target, status: null, error: 'Error' });
  });
});

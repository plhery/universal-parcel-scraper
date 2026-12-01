import { X509Certificate } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { Agent as HttpsAgent } from 'node:https';
import { connect, rootCertificates, type DetailedPeerCertificate } from 'node:tls';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildConnector } from 'undici';
import { expiredCertificateRefusal, trustingExpiredCertificate, type ExpiredCertificatePin } from './expiredCertificate.js';
import { fetchThrough } from './https.js';
import { sendsThrough } from './transportOf.js';

type Connector = (options: object, callback: (error: Error | null, socket: unknown) => void) => void;
const state = vi.hoisted(() => ({ agents: [] as { options: { connect: Connector } }[], native: vi.fn<typeof fetch>(), base: vi.fn<Connector>() }));
vi.mock('undici', () => ({ Agent: class { constructor(readonly options: unknown) { state.agents.push(this as never); } },
  buildConnector: vi.fn(() => state.base) }));
vi.mock('./https.js', () => ({ fetchThrough: vi.fn(() => state.native) }));
vi.mock('node:tls', async (importOriginal) => ({ ...await importOriginal<typeof import('node:tls')>(), connect: vi.fn() }));

// LT Express's server certificate, which expired on 24 September 2026, and RapidSSL's intermediate that issued it,
// signed by DigiCert Global Root G2: public certificates its server sends.
const certificate = (name: string) => new X509Certificate(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const LEAF = certificate('expired-leaf.crt');
const ISSUER = certificate('expired-leaf-issuer.crt');
const ROOTS = rootCertificates.map((pem) => new X509Certificate(pem));
const ROOT = ROOTS.find(({ subject }) => subject.includes('CN=DigiCert Global Root G2'))!;
const OTHER_ROOT = ROOTS.find(({ subject }) => !subject.includes('DigiCert'))!;
const HOST = 'www.ltexp.com.cn';
const PIN: ExpiredCertificatePin = { host: HOST, fingerprint256: LEAF.fingerprint256 };
// After the certificate's expiry, before its issuer's.
const NOW = Date.parse('2026-12-01T00:00:00Z');
const expired = (chain: readonly X509Certificate[], overrides: { host?: string; authorizationError?: string | null } = {}) =>
  ({ host: HOST, authorizationError: 'CERT_HAS_EXPIRED', chain, ...overrides });

describe('expired certificate refusal', () => {
  it('accepts the pinned certificate’s expiry alone, the chain reaching Node’s roots, with or without the root sent', () => {
    expect(LEAF.validToDate.getTime()).toBeLessThan(NOW);
    expect(expiredCertificateRefusal(PIN, expired([LEAF, ISSUER]), NOW, ROOTS)).toBeUndefined();
    expect(expiredCertificateRefusal(PIN, expired([LEAF, ISSUER, ROOT]), NOW, ROOTS)).toBeUndefined();
    // The other name the certificate gives is pinned on its own.
    expect(expiredCertificateRefusal({ ...PIN, host: 'ltexp.com.cn' }, expired([LEAF, ISSUER], { host: 'ltexp.com.cn' }), NOW, ROOTS)).toBeUndefined();
  });

  it('uses a chain and host Node verified, as a renewed certificate gives them', () => {
    expect(expiredCertificateRefusal({ ...PIN, fingerprint256: '00' }, expired([LEAF, ISSUER], { authorizationError: null }), NOW, ROOTS)).toBeUndefined();
    expect(expiredCertificateRefusal(PIN, expired([LEAF, ISSUER], { authorizationError: null, host: 'tracking.example.test' }), NOW, ROOTS))
      .toBe('the certificate does not name the host');
  });

  it('refuses another certificate, another host or another error', () => {
    expect(expiredCertificateRefusal({ ...PIN, fingerprint256: ISSUER.fingerprint256 }, expired([LEAF, ISSUER]), NOW, ROOTS))
      .toBe('the expired certificate is not the pinned one');
    expect(expiredCertificateRefusal(PIN, expired([LEAF, ISSUER], { host: 'tracking.example.test' }), NOW, ROOTS))
      .toBe('the certificate does not name the host');
    expect(expiredCertificateRefusal(PIN, expired([LEAF, ISSUER], { host: 'ltexp.com.cn' }), NOW, ROOTS))
      .toBe('the expired certificate is pinned for another host');
    for (const error of ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_REVOKED']) {
      expect(expiredCertificateRefusal(PIN, expired([LEAF, ISSUER], { authorizationError: error }), NOW, ROOTS), error)
        .toBe(`the certificate does not verify (${error})`);
    }
    expect(expiredCertificateRefusal(PIN, expired([]), NOW, ROOTS)).toBe('the server sent no certificate');
  });

  it('refuses a chain that does not lead from the certificate to a current root', () => {
    // The intermediate left out, or another certificate in its place.
    expect(expiredCertificateRefusal(PIN, expired([LEAF]), NOW, ROOTS)).toBe('the chain does not reach a trusted root');
    expect(expiredCertificateRefusal(PIN, expired([LEAF, OTHER_ROOT]), NOW, ROOTS)).toBe('an issuer does not sign the certificate below it');
    expect(expiredCertificateRefusal(PIN, expired([LEAF, ROOT]), NOW, ROOTS)).toBe('an issuer does not sign the certificate below it');
    // A root Node does not trust.
    expect(expiredCertificateRefusal(PIN, expired([LEAF, ISSUER]), NOW, [OTHER_ROOT])).toBe('the chain does not reach a trusted root');
    expect(expiredCertificateRefusal(PIN, expired([LEAF, ISSUER, ROOT]), NOW, [OTHER_ROOT])).toBe('the chain does not reach a trusted root');
    // The intermediate expired too.
    expect(expiredCertificateRefusal(PIN, expired([LEAF, ISSUER]), Date.parse('2028-01-01T00:00:00Z'), ROOTS))
      .toBe('an issuer is not a current certificate authority');
  });

  it('refuses the expiry error while the pinned certificate is still current: another certificate expired', () => {
    expect(expiredCertificateRefusal(PIN, expired([LEAF, ISSUER]), Date.parse('2026-06-01T00:00:00Z'), ROOTS))
      .toBe('a certificate other than the pinned one has expired');
  });
});

/** A socket after its handshake, showing the chain as Node does, the root naming itself as its issuer. */
function handshake(chain: readonly X509Certificate[], authorizationError: string | null) {
  const shown = chain.map(({ raw }) => ({ raw }) as DetailedPeerCertificate);
  shown.forEach((entry, index) => { entry.issuerCertificate = shown[index + 1] ?? entry; });
  return Object.assign(new EventEmitter(), { authorized: authorizationError === null, authorizationError,
    getPeerCertificate: () => shown[0] ?? {}, setTimeout: vi.fn(), destroy: vi.fn() });
}

beforeEach(() => {
  state.agents.length = 0;
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.mocked(fetchThrough).mockClear();
  vi.mocked(connect).mockReset();
  state.base.mockReset();
});

describe('trusting an expired certificate', () => {
  it('reads over the global fetch through an HTTPS agent that hands a connection on only once its certificate passes', () => {
    const trusted = trustingExpiredCertificate(PIN);
    expect(trusted(undefined)).toBe(state.native);
    expect(trusted(sendsThrough(vi.fn<typeof fetch>(), undefined))).toBe(state.native);
    expect(fetchThrough).toHaveBeenCalledOnce();
    const agent = vi.mocked(fetchThrough).mock.calls[0]![0];
    expect(agent).toBeInstanceOf(HttpsAgent);
    expect(agent.options).toMatchObject({ maxCachedSessions: 0 });
    expect(state.agents).toEqual([]);

    const accepted = handshake([LEAF, ISSUER, ROOT], 'CERT_HAS_EXPIRED');
    vi.mocked(connect).mockReturnValueOnce(accepted as never);
    const callback = vi.fn();
    expect(agent.createConnection({ host: HOST, port: 443, servername: HOST }, callback)).toBeUndefined();
    expect(connect).toHaveBeenCalledWith(expect.objectContaining({ host: HOST, port: 443, servername: HOST, rejectUnauthorized: false }));
    // Nothing is handed on before the handshake.
    expect(callback).not.toHaveBeenCalled();
    accepted.emit('secureConnect');
    expect(callback).toHaveBeenCalledExactlyOnceWith(null, accepted);
    expect(accepted.destroy).not.toHaveBeenCalled();
    // An error after the hand-over is the request's.
    accepted.emit('error', new Error('reset'));
    expect(callback).toHaveBeenCalledOnce();

    const refused = handshake([LEAF, ISSUER], 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY');
    vi.mocked(connect).mockReturnValueOnce(refused as never);
    const failed = vi.fn();
    agent.createConnection({ host: HOST, port: 443, servername: HOST }, failed);
    refused.emit('secureConnect');
    expect(failed).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'ERR_TLS_CERT_REFUSED',
      message: `TLS connection to ${HOST} refused: the certificate does not verify (UNABLE_TO_GET_ISSUER_CERT_LOCALLY)` }), refused);
    expect(refused.destroy).toHaveBeenCalledOnce();

    const unreachable = handshake([], null);
    vi.mocked(connect).mockReturnValueOnce(unreachable as never);
    const lost = vi.fn();
    agent.createConnection({ host: HOST, port: 443, servername: HOST }, lost);
    const reset = new Error('connect ECONNREFUSED');
    unreachable.emit('error', reset);
    expect(lost).toHaveBeenCalledExactlyOnceWith(reset, unreachable);
  });

  it('hands a host’s fetcher one dispatcher whose connector passes the pin', async () => {
    const injected = vi.fn<typeof fetch>().mockImplementation(async () => new Response('{}'));
    const read = trustingExpiredCertificate(PIN)(injected);
    const signal = new AbortController().signal;
    await read(`https://${HOST}/PostalTrack.ashx`, { headers: { Accept: 'application/json' }, signal });
    await read(`https://${HOST}/PostalTrack.ashx`);
    const sent = injected.mock.calls.map(([, init]) => init as RequestInit & { dispatcher?: unknown });
    expect(sent[0]).toMatchObject({ headers: { Accept: 'application/json' }, signal });
    expect(state.agents).toHaveLength(1);
    expect(sent.map(({ dispatcher }) => dispatcher)).toEqual([state.agents[0], state.agents[0]]);
    expect(fetchThrough).not.toHaveBeenCalled();
    expect(buildConnector).toHaveBeenCalledWith(expect.objectContaining({ rejectUnauthorized: false, maxCachedSessions: 0 }));

    const connector = state.agents[0]!.options.connect;
    const options = { hostname: HOST, protocol: 'https:', port: '443', servername: HOST };
    const accepted = handshake([LEAF, ISSUER], 'CERT_HAS_EXPIRED');
    state.base.mockImplementationOnce((_options, callback) => callback(null, accepted));
    const callback = vi.fn();
    connector(options, callback);
    expect(callback).toHaveBeenCalledExactlyOnceWith(null, accepted);

    const other = handshake([LEAF, ISSUER], 'CERT_HAS_EXPIRED');
    state.base.mockImplementationOnce((_options, done) => done(null, other));
    const refused = vi.fn();
    connector({ ...options, hostname: 'ltexp.com.cn', servername: 'ltexp.com.cn' }, refused);
    expect(refused).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ code: 'ERR_TLS_CERT_REFUSED' }), null);
    expect(other.destroy).toHaveBeenCalledOnce();

    const failure = new Error('connect ETIMEDOUT');
    state.base.mockImplementationOnce((_options, done) => done(failure, null));
    const failed = vi.fn();
    connector(options, failed);
    expect(failed).toHaveBeenCalledExactlyOnceWith(failure, null);
  });
});

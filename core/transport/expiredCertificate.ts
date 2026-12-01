import { X509Certificate } from 'node:crypto';
import { Agent as HttpsAgent, type RequestOptions } from 'node:https';
import type { Duplex } from 'node:stream';
import { connect, rootCertificates, type ConnectionOptions, type DetailedPeerCertificate, type TLSSocket } from 'node:tls';
import { Agent, buildConnector } from 'undici';
import { fetchThrough } from './https.js';
import { transportOf } from './transportOf.js';

/** A server certificate that has expired, trusted past its expiry for one host by its fingerprint. */
export interface ExpiredCertificatePin {
  /** The host the requests go to, which the certificate names. */
  readonly host: string;
  /** The certificate's SHA-256 fingerprint, as `X509Certificate.fingerprint256` writes it. */
  readonly fingerprint256: string;
}

/** What a TLS handshake showed of the server. */
export interface PeerCertificates {
  /** The host the connection was opened for. */
  readonly host: string;
  /** The verification error Node reports, as its code, or null when Node verified the chain and the host. */
  readonly authorizationError: string | null;
  /** The chain, the server's certificate first, as Node completes what the server sent from its roots. */
  readonly chain: readonly X509Certificate[];
}

const SERVER_AUTH = '1.3.6.1.5.5.7.3.1';
const MAX_CHAIN = 6;
// As long as undici gives a connection to open, the TLS handshake included.
const HANDSHAKE_MS = 10_000;

let roots: readonly X509Certificate[] | undefined;
/** Node's root certificates, read once when first needed. */
const nodeRoots = (): readonly X509Certificate[] => roots ??= rootCertificates.map((pem) => new X509Certificate(pem));

const current = (certificate: X509Certificate, now: number): boolean =>
  certificate.validFromDate.getTime() <= now && now <= certificate.validToDate.getTime();
const signs = (issuer: X509Certificate, certificate: X509Certificate): boolean =>
  certificate.checkIssued(issuer) && certificate.verify(issuer.publicKey);

/**
 * Why a connection must be refused, or undefined to use it. A chain and host Node verified are used, so a
 * renewed certificate needs nothing more. Otherwise the one error allowed is the pinned certificate's expiry.
 * Node reports one error of several, so the rest is checked here: the certificate is the one pinned for this
 * host, names the host, serves a server and has expired, and each issuer up to one of `anchors`, Node's roots,
 * is a current certificate authority that signs the certificate below it.
 */
export function expiredCertificateRefusal(pin: ExpiredCertificatePin, peer: PeerCertificates, now = Date.now(),
  anchors: readonly X509Certificate[] = nodeRoots()): string | undefined {
  const [leaf, ...issuers] = peer.chain;
  if (!leaf) return 'the server sent no certificate';
  if (leaf.checkHost(peer.host) === undefined) return 'the certificate does not name the host';
  if (peer.authorizationError === null) return undefined;
  if (peer.authorizationError !== 'CERT_HAS_EXPIRED') return `the certificate does not verify (${peer.authorizationError})`;
  if (peer.host.toLowerCase() !== pin.host.toLowerCase()) return 'the expired certificate is pinned for another host';
  if (leaf.fingerprint256 !== pin.fingerprint256) return 'the expired certificate is not the pinned one';
  if (leaf.ca || !leaf.keyUsage?.includes(SERVER_AUTH)) return 'the pinned certificate does not serve a server';
  if (leaf.validFromDate.getTime() > now || leaf.validToDate.getTime() >= now) return 'a certificate other than the pinned one has expired';
  let certificate = leaf;
  for (const issuer of issuers.slice(0, MAX_CHAIN)) {
    if (!signs(issuer, certificate)) return 'an issuer does not sign the certificate below it';
    const root = anchors.some((anchor) => anchor.fingerprint256 === issuer.fingerprint256);
    if (!issuer.ca || !current(issuer, now)) return 'an issuer is not a current certificate authority';
    if (root) return undefined;
    certificate = issuer;
  }
  return anchors.some((anchor) => current(anchor, now) && signs(anchor, certificate)) ? undefined : 'the chain does not reach a trusted root';
}

/** The chain a socket shows, the server's certificate first. */
function peerChain(socket: TLSSocket): X509Certificate[] {
  const chain: X509Certificate[] = [];
  const seen = new Set<DetailedPeerCertificate>();
  // The last issuer Node found names itself as its issuer.
  for (let shown: DetailedPeerCertificate | undefined = socket.getPeerCertificate(true); shown?.raw && !seen.has(shown)
    && chain.length <= MAX_CHAIN; shown = shown.issuerCertificate) {
    seen.add(shown);
    chain.push(new X509Certificate(shown.raw));
  }
  return chain;
}

/** The error a connection fails with once its handshake is done, or null to use it. */
function verdict(pin: ExpiredCertificatePin, socket: TLSSocket, host: string): Error | null {
  let refusal: string | undefined;
  try {
    // Node gives the code of its verification error as a string, whatever its type says.
    const shown: unknown = socket.authorizationError;
    const code: unknown = typeof shown === 'object' && shown !== null ? (shown as { code?: unknown }).code : shown;
    const error = socket.authorized ? null : typeof code === 'string' && code ? code : 'UNAUTHORIZED';
    refusal = expiredCertificateRefusal(pin, { host, authorizationError: error, chain: peerChain(socket) });
  } catch {
    refusal = 'the certificate cannot be read';
  }
  return refusal === undefined ? null : Object.assign(new Error(`TLS connection to ${host} refused: ${refusal}`), { code: 'ERR_TLS_CERT_REFUSED' });
}

/** Node's HTTPS agent, handing a connection to a request only once its certificate passes the pin. */
class ExpiredCertificateAgent extends HttpsAgent {
  constructor(private readonly pin: ExpiredCertificatePin) {
    // A resumed session would skip the certificate.
    super({ maxCachedSessions: 0 });
  }

  override createConnection(options: RequestOptions, callback?: (error: Error | null, stream: Duplex) => void): Duplex | null | undefined {
    const host = options.servername || options.hostname || options.host || '';
    const socket = connect({ ...options as ConnectionOptions, rejectUnauthorized: false });
    let settled = false;
    const settle = (error: Error | null) => {
      if (settled) return;
      settled = true;
      socket.setTimeout(0, onTimeout);
      if (error) socket.destroy();
      callback?.(error, socket);
    };
    const onTimeout = () => settle(Object.assign(new Error(`TLS connection to ${host} timed out`), { code: 'ETIMEDOUT' }));
    socket.setTimeout(HANDSHAKE_MS, onTimeout);
    // Kept after the hand-over, when the request listens too, so that an error between the two is never unheard.
    socket.on('error', settle);
    socket.once('secureConnect', () => settle(verdict(this.pin, socket, host)));
    return undefined;
  }
}

/** undici's connector, handing a connection on only once its certificate passes the pin. */
function expiredCertificateConnector(pin: ExpiredCertificatePin): buildConnector.connector {
  const base = buildConnector({ rejectUnauthorized: false, maxCachedSessions: 0, allowH2: false, timeout: HANDSHAKE_MS });
  return (options, callback) => base(options, (error, socket) => {
    if (error || !socket) {
      callback(error ?? new Error(`No connection to ${options.hostname}`), null);
      return;
    }
    const refused = options.protocol === 'https:' ? verdict(pin, socket as TLSSocket, options.servername || options.hostname) : null;
    if (refused) {
      socket.destroy();
      callback(refused, null);
    } else {
      callback(null, socket);
    }
  });
}

/**
 * The fetch an adapter reads a server through when the server still sends a certificate that has expired,
 * which Node refuses. Only that certificate is trusted past its expiry, for its host and by its fingerprint
 * (`expiredCertificateRefusal`): a renewed certificate verifies as usual, and any other failure refuses the
 * connection before a request is sent on it. Over the global fetch it reads through Node's HTTPS client
 * (`fetchThrough`); a host's own fetcher gets a dispatcher on each request, as `trustingIntermediates` gives
 * one. A fetcher that routes the host through a dispatcher of its own, such as a proxy, uses that one instead.
 * How the process verifies any other connection never changes.
 */
export function trustingExpiredCertificate(pin: ExpiredCertificatePin): (fetcher: typeof fetch | undefined) => typeof fetch {
  let native: typeof fetch | undefined;
  let dispatcher: Agent | undefined;
  return (fetcher) => {
    if (fetcher === undefined || transportOf(fetcher) === undefined) return native ??= fetchThrough(new ExpiredCertificateAgent(pin));
    return (input, init) => fetcher(input, { ...init,
      dispatcher: dispatcher ??= new Agent({ connect: expiredCertificateConnector(pin) }) } as RequestInit);
  };
}

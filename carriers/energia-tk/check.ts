import { ChallengeError } from '../../core/errors/index.js';
import { PROVIDER } from './parser.js';

// The page of the site's guard: a script that works out one cookie from another, then loads the address again.
const CHECK = /\bfunction get_jhash\(/;
// The sum that script makes. Another one is a check the adapter has no answer to.
const SUM = 'function get_jhash(b) {var x = 123456789;var i = 0; var k = 0;for (i = 0; i < 1677696; i++)'
  + ' {x = ((x + b) ^ (x + (x % 3) + (x % 17) + b) ^ i) % 16776960;if (x % 117 == 0) { k = (k + 1) % 1111; }}return k;}';
const ROUNDS = 1_677_696;
const SEED = /^(\d{1,7})(?:,|$)/;
const COOKIE = /^(__js_p_|__hash_|__lhash_)=([\w,.-]{1,200})(?:;|$)/;

export function isEnergiaCheck(body: string): boolean {
  return CHECK.test(body);
}

/** The guard's own cookies of a reply, over the ones already held. The backend's session cookie is not needed. */
export function energiaCheckCookies(response: Response, held: ReadonlyMap<string, string> = new Map()): Map<string, string> {
  const cookies = new Map(held);
  for (const header of response.headers.getSetCookie()) {
    const match = COOKIE.exec(header);
    if (match) cookies.set(match[1]!, match[2]!);
  }
  return cookies;
}

/** The two cookies the page's script would set: the sum of the guard's seed, and the client's own name. */
export function answerEnergiaCheck(body: string, cookies: ReadonlyMap<string, string>, userAgent: string): Map<string, string> {
  const seed = SEED.exec(cookies.get('__js_p_') ?? '')?.[1];
  if (!seed || !body.includes(SUM)) throw new ChallengeError(PROVIDER, 'TK Energia answered with a browser check that has changed');
  const base = Number(seed);
  let x = 123_456_789;
  let sum = 0;
  for (let round = 0; round < ROUNDS; round++) {
    x = ((x + base) ^ (x + (x % 3) + (x % 17) + base) ^ round) % 16_776_960;
    if (x % 117 === 0) sum = (sum + 1) % 1111;
  }
  const name = encodeURIComponent(userAgent).replace(/[!'()*]/g, (letter) => `%${letter.charCodeAt(0).toString(16)}`);
  return new Map([...cookies, ['__jhash_', String(sum)], ['__jua_', name]]);
}

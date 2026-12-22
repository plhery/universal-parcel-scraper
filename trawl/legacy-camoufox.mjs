// TRAWL 2 launches Camoufox through the official `camoufox` package. On the same Camoufox build, Google's
// reCAPTCHA checkbox turns away the identity that launcher generates from a residential address where it passes
// the one camoufox-js 0.13, TRAWL 1's launcher, generates. So the helpers that tick that checkbox open their
// contexts in a browser of their own, launched through camoufox-js 0.13 on TRAWL's Camoufox build. The pool keeps
// TRAWL's launcher, which other carriers' checks pass more often.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';

export const LEGACY_CAMOUFOX_DIR = '/opt/legacy-camoufox';
const BROWSER_DIR = process.env.CAMOUFOX_INSTALL_DIR?.trim() || '/opt/camoufox';
const LAUNCHER = 'node_modules/camoufox-js/dist/index.js';
// camoufox-js reads the browser's install from CAMOUFOX_INSTALL_DIR, which names TRAWL's build. The build
// points its own copy at a directory of its own instead.
const INSTALL_DIR_SOURCE = 'export const INSTALL_DIR = process.env.CAMOUFOX_INSTALL_DIR\n'
  + '    ? path.resolve(process.env.CAMOUFOX_INSTALL_DIR)\n'
  + '    : userCacheDir("camoufox");';
// TRAWL's pool keeps proxied traffic fail-closed and SOCKS DNS on the proxy; so do the browsers beside it.
export const PROXY_SAFETY_PREFS = Object.freeze({
  'network.proxy.failover_direct': false,
  'network.proxy.no_proxies_on': '',
  'network.proxy.socks_remote_dns': true,
  'network.proxy.allow_hijacking_localhost': true,
  'media.peerconnection.ice.proxy_only_if_behind_proxy': true,
});

/**
 * Installs camoufox-js 0.13 from its lockfile into `dir` at image build, beside TRAWL's own launcher.
 * camoufox-js gets TRAWL's Playwright, and an install directory holding the build's font configuration
 * and TRAWL's GeoIP database. Its version file keeps a release camoufox-js accepts: from beta.32 the
 * library refuses a build because Camoufox dropped properties it still writes, which the browser ignores.
 */
export function installLegacyCamoufox({ dir = LEGACY_CAMOUFOX_DIR, browserDir = BROWSER_DIR,
  geoip = '/opt/trawl-geoip.mmdb', playwright = '/app/node_modules/playwright-core', run = execFileSync } = {}) {
  run('bun', ['install', '--frozen-lockfile', '--production', '--ignore-scripts'], { cwd: dir, stdio: 'inherit' });
  rmSync(`${dir}/node_modules/playwright-core`, { recursive: true, force: true });
  symlinkSync(playwright, `${dir}/node_modules/playwright-core`);
  const pkgman = `${dir}/node_modules/camoufox-js/dist/pkgman.js`;
  const source = readFileSync(pkgman, 'utf8');
  if (source.split(INSTALL_DIR_SOURCE).length !== 2) throw new Error('camoufox-js changed: review the legacy Camoufox install');
  const install = `${dir}/browser`;
  writeFileSync(pkgman, source.replace(INSTALL_DIR_SOURCE, `export const INSTALL_DIR = ${JSON.stringify(install)};`));
  mkdirSync(install, { recursive: true });
  const { version } = JSON.parse(readFileSync(`${browserDir}/version.json`, 'utf8'));
  writeFileSync(`${install}/version.json`, JSON.stringify({ version, release: 'beta.31' }));
  symlinkSync(`${browserDir}/fontconfig`, `${install}/fontconfig`);
  symlinkSync(geoip, `${install}/GeoLite2-City.mmdb`);
}

/** The options TRAWL 1's pool launched a Linux browser with, on TRAWL's build and its Firefox version. */
export function legacyLaunchOptions({ timeoutMs, browserDir = BROWSER_DIR, geoip = true } = {}) {
  const { version } = JSON.parse(readFileSync(`${browserDir}/version.json`, 'utf8'));
  return {
    os: ['linux'], locale: 'en-US', ff_version: String(version).split('.')[0],
    executable_path: `${browserDir}/camoufox-bin`, exclude_addons: ['UBO'],
    screen: { minWidth: 1920, maxWidth: 2560, minHeight: 1080, maxHeight: 1440 }, window: [1920, 1080],
    geoip, disable_coop: true, block_webrtc: true, main_world_eval: true, i_know_what_im_doing: true,
    config: { forceScopeAccess: true }, firefox_user_prefs: { ...PROXY_SAFETY_PREFS },
    // TRAWL drains on a signal before its browsers close; Playwright closes this one with the process.
    handleSIGTERM: false, handleSIGINT: false, handleSIGHUP: false,
    ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
  };
}

/** Checks at image build that camoufox-js builds its options with the GeoIP database, without a launch. */
export async function checkLegacyCamoufox({ dir = LEGACY_CAMOUFOX_DIR } = {}) {
  const { launchOptions } = await import(`${dir}/${LAUNCHER}`);
  const options = await launchOptions({ ...legacyLaunchOptions({ geoip: '8.8.8.8' }), headless: true });
  const config = Object.entries(options.env).filter(([key]) => key.startsWith('CAMOU_CONFIG_'))
    .sort(([a], [b]) => Number(a.split('_').pop()) - Number(b.split('_').pop())).map(([, value]) => value).join('');
  const parsed = JSON.parse(config);
  if (!parsed.timezone || !String(parsed['navigator.userAgent']).includes('Linux')) {
    throw new Error('camoufox-js built no usable legacy identity');
  }
}

export async function launchLegacyCamoufox({ timeoutMs, dir = LEGACY_CAMOUFOX_DIR } = {}) {
  const [{ NewBrowser }, { firefox }] = await Promise.all([import(`${dir}/${LAUNCHER}`), import('playwright-core')]);
  return NewBrowser(firefox, true, {}, false, false, legacyLaunchOptions({ timeoutMs }));
}

const reportLegacy = fields => console.warn(JSON.stringify({ level: 'warn', event: 'camoufox.legacy', ...fields }));
const message = error => String(error?.message ?? error).slice(0, 200);

/**
 * One browser launched beside the pool with an identity of its own, shared by the helpers that need it: the
 * legacy identity here, a desktop one in desktop-camoufox.mjs. It starts on first
 * use, gives way to a new one after `maxRuns` lookups or when a helper asks for its replacement, and
 * closes after `idleMs` without a lookup. A lookup runs on the pool's handle when this browser cannot
 * start within its time, so it is never worse off than before.
 */
export class LegacyCamoufox {
  #current = null;
  #launching = null;

  constructor({ launch = launchLegacyCamoufox, idleMs = 15 * 60_000, maxRuns = 40, launchMs = 30_000,
    reserveMs = 20_000, report = reportLegacy, now = Date.now } = {}) {
    Object.assign(this, { launch, idleMs, maxRuns, launchMs, reserveMs, report, now });
  }

  /** Runs `steps` with a handle on the legacy browser, or on `handle` when that browser is not ready in time. */
  async run(handle, budget, steps) {
    let entry;
    try { entry = await this.#acquire(budget); }
    catch (error) {
      if (budget.signal?.aborted) throw budget.signal.reason ?? error;
      this.#say({ outcome: 'pool', error: message(error) });
      return steps(handle);
    }
    entry.active++;
    if (++entry.runs >= this.maxRuns) entry.retired = true;
    clearTimeout(entry.idle);
    const legacy = { browser: entry.browser, noteTemporaryContext: () => {},
      requestBrowserReplacement: reason => this.#retire(entry, reason) };
    try { return await steps(legacy); }
    finally { entry.active--; this.#settle(entry); }
  }

  get browser() {
    return this.#current?.browser;
  }

  async #acquire(budget) {
    const current = this.#current;
    if (current && !current.retired && current.browser.isConnected?.() !== false) return current;
    const waitMs = Math.min(this.launchMs, budget.remaining() - this.reserveMs);
    if (waitMs <= 0) throw new Error('no time to launch the browser');
    this.#launching ??= this.#launch().finally(() => { this.#launching = null; });
    let timer, abort;
    try {
      return await Promise.race([this.#launching, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('browser launch is still running')), waitMs);
        if (budget.signal) {
          abort = () => reject(budget.signal.reason ?? new DOMException('Aborted', 'AbortError'));
          budget.signal.addEventListener('abort', abort, { once: true });
          if (budget.signal.aborted) abort();
        }
      })]);
    } finally {
      clearTimeout(timer);
      if (abort) budget.signal.removeEventListener('abort', abort);
    }
  }

  async #launch() {
    const started = this.now();
    let browser;
    try { browser = await this.launch({ timeoutMs: this.launchMs }); }
    catch (error) {
      this.#say({ outcome: 'failed', durationMs: this.now() - started, error: message(error) });
      throw error;
    }
    const entry = { browser, active: 0, runs: 0, retired: false, closing: false, idle: undefined };
    browser.on?.('disconnected', () => {
      entry.retired = true;
      clearTimeout(entry.idle);
      if (this.#current === entry) this.#current = null;
    });
    const previous = this.#current;
    this.#current = entry;
    if (previous) { previous.retired = true; this.#settle(previous); }
    this.#say({ outcome: 'launched', durationMs: this.now() - started });
    this.#settle(entry);
    return entry;
  }

  #retire(entry, reason) {
    if (!entry.retired) this.#say({ outcome: 'replaced', reason: message(reason) });
    entry.retired = true;
    this.#settle(entry);
  }

  #settle(entry) {
    if (entry.active > 0) return;
    clearTimeout(entry.idle);
    if (entry.retired || this.#current !== entry) { this.#close(entry); return; }
    entry.idle = setTimeout(() => { if (entry.active === 0) this.#close(entry); }, this.idleMs);
    entry.idle.unref?.();
  }

  #close(entry) {
    if (entry.closing) return;
    entry.closing = true;
    entry.retired = true;
    if (this.#current === entry) this.#current = null;
    let timer;
    void Promise.race([Promise.resolve().then(() => entry.browser.close()).catch(() => {}),
      new Promise(resolve => { timer = setTimeout(resolve, 5_000); timer.unref?.(); })]).finally(() => clearTimeout(timer));
  }

  #say(fields) {
    try { this.report(fields); } catch { /* Diagnostics never change a lookup. */ }
  }
}

// One per process, however the module is reached: both browser tiers share it.
export const legacyCamoufox = globalThis[Symbol.for('upc.legacyCamoufox')] ??= new LegacyCamoufox();

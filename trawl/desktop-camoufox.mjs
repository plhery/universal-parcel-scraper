// The pool's browsers show Linux, the only system whose fonts this image holds whole. For hours at a time
// Dingxiang (ZTO) refuses every right answer such a browser gives, while it takes the answers of a browser on
// the same server and address that shows Windows or macOS. So ZTO's helper opens its contexts in a browser of
// its own, launched with the pool's options and one of those systems.
import { LegacyCamoufox, PROXY_SAFETY_PREFS } from './legacy-camoufox.mjs';

/** The options TRAWL's pool launches a browser with, showing a desktop system Dingxiang takes. */
export function desktopLaunchOptions({ timeoutMs } = {}) {
  return {
    headless: true, os: ['windows', 'macos'], locale: 'en-US', exclude_addons: ['UBO'],
    screen: { minWidth: 1920, maxWidth: 2560, minHeight: 1080, maxHeight: 1440 }, window: [1920, 1080],
    geoip: true, disable_coop: true, block_webrtc: true, main_world_eval: true, i_know_what_im_doing: true,
    config: { forceScopeAccess: true }, firefox_user_prefs: { ...PROXY_SAFETY_PREFS },
    // TRAWL drains on a signal before its browsers close; Playwright closes this one with the process.
    handleSIGTERM: false, handleSIGINT: false, handleSIGHUP: false,
    ...(timeoutMs === undefined ? {} : { timeout: timeoutMs }),
  };
}

export async function launchDesktopCamoufox({ timeoutMs, load = () => import('camoufox') } = {}) {
  const { Camoufox } = await load();
  return Camoufox(desktopLaunchOptions({ timeoutMs }));
}

const reportDesktop = fields => console.warn(JSON.stringify({ level: 'warn', event: 'camoufox.desktop', ...fields }));

// One per process, however the module is reached: both browser tiers share it. A lookup takes about 25
// seconds, so one that would keep less than 30 after the launch runs in the pool.
export const desktopCamoufox = globalThis[Symbol.for('upc.desktopCamoufox')] ??= new LegacyCamoufox({
  launch: launchDesktopCamoufox, idleMs: 5 * 60_000, maxRuns: 10, reserveMs: 30_000, report: reportDesktop });

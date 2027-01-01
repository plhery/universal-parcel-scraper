import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dhlPolandNativeSources } from '/app/packages/tiers/src/utils/dhl-poland-native.mjs';
import { fastRecaptchaAudio } from '/app/packages/tiers/src/utils/recaptcha-audio.mjs';
import { logTierFailures } from '/app/apps/api/src/tier-failure-log.mjs';
import { leaveChecksAlone } from '/app/packages/tiers/src/utils/checks-left-alone.mjs';
import { trawlLicense } from '/app/packages/tiers/src/utils/license.mjs';
import { routeExits } from '/app/packages/tiers/src/utils/exit-routes.mjs';
import { fedexBrowserPool } from '/app/packages/tiers/src/utils/fedex-session.mjs';
import { checkLegacyCamoufox, installLegacyCamoufox } from '/app/packages/tiers/src/utils/legacy-camoufox.mjs';
import { isolateSiteCookies } from '/app/packages/tiers/src/utils/site-cookies.mjs';
import { forgetUspsOutageSessions, keepUspsSession, listenAfterUspsWarmup, plainUspsBrowsers } from '/app/packages/tiers/src/utils/usps-tracking.mjs';

// Every caller of the reCAPTCHA solver stops once Google blocks or refuses its audio.
const solverPath = '/app/packages/tiers/src/solvers/recaptcha.ts';
const solver = fastRecaptchaAudio(readFileSync(solverPath, 'utf8'));
writeFileSync(solverPath, solver);
const speech = readFileSync('/app/packages/tiers/src/solvers/stt.ts', 'utf8');
// Magyar Posta's helper hands the speech-to-text a page whose request client serves the clip it has read,
// and leaves the clip's language at English.
for (const part of ['export async function transcribeAudio(\n  audioUrl: string,\n  signal: AbortSignal | undefined,\n  page: Page,\n  timeoutMs: number,\n  language = "en",\n)',
  'await page.request.get(audioUrl, { headers, timeout: Math.max(1, timeoutMs) })']) {
  if (speech.split(part).length !== 2) throw new Error('TRAWL speech-to-text changed: review the Magyar Posta transcription');
}
const nativeDir = '/app/packages/tiers/src/utils/dhl-poland-native';
const nativeSources = dhlPolandNativeSources(solver, speech);
mkdirSync(nativeDir, { recursive: true });
writeFileSync(`${nativeDir}/recaptcha.ts`, nativeSources.recaptcha);
writeFileSync(`${nativeDir}/stt.ts`, nativeSources.stt);
// TRAWL drops a result that arrives at its request deadline. Helpers, capture
// waits and CAPTCHA solvers end this long before it, which leaves time to close
// a context and return what was observed.
const reserveMs = 2_500;
// Tier 2 reuses a cached session; tiers 3 and 4 share one fresh-context task.
// Both must use the same capture semantics.
for (const [file, tier, fresh] of [['2.ts', '2', false], ['browser.ts', 'tier', true]]) {
  const path = `/app/packages/tiers/src/tiers/${file}`;
  const source = readFileSync(path, 'utf8');
  const needle = 'const pageCapture = attachPageCapture(page, capture)';
  if (source.split(needle).length !== 2) throw new Error('TRAWL source changed: review the tracking capture integration');
  const solverGuard = 'if (capture.solveEmbeddedCaptchas !== false && budget.remaining() > 5000)';
  if (source.split(solverGuard).length !== 2) throw new Error('TRAWL solver guard changed');
  const beforeSolve = 'const solveRemaining = Math.max(0, budget.remaining() - 2000)';
  if (source.split(beforeSolve).length !== 2) throw new Error('TRAWL solver integration changed');
  // A capture that already holds its final reply can end an embedded widget's solver there.
  const solverSignal = 'solveRemaining,\n        budget.signal,';
  if (source.split(solverSignal).length !== 2) throw new Error('TRAWL solver signal changed');
  const documentCapture = 'captureBrowserDocument(page, capture, pageCapture, budget, screenshot)';
  if (source.split(documentCapture).length !== 2) throw new Error('TRAWL document capture integration changed');
  // The helpers open their own context, so they run before the tier opens one.
  const entry = 'if (!budget) throw new Error("Browser task requires an operation budget")';
  if (source.split(entry).length !== 2) throw new Error('TRAWL tier entry changed');
  // A capture that knows when its page can be used ends the tier's waits for a
  // loaded, quiet page there. A Cloudflare wall keeps them.
  const usable = fresh ? '!cloudflareWall && page' : 'page';
  const quiet = `waitForBrowserLoad(page, capture, budget, ${fresh ? '10_000' : '8000'})`;
  if (source.split(`await ${quiet}`).length !== 2) throw new Error('TRAWL page wait changed');
  const pause = 'sleep(PAGE_SETTLE_MS, budget.signal)';
  if (fresh && source.split(`await ${pause}`).length !== 2) throw new Error('TRAWL page pause changed');
  // A page read through a site's exit takes its static files from memory, above the policy that checks its addresses.
  const policy = 'await installOutboundPolicy(page, validateOutboundUrl)';
  if (source.split(policy).length !== 2) throw new Error('TRAWL page policy changed');
  const carrierRunners = `${entry}
  const carrierRequest = ${fresh ? '!capture.sessionContext && ' : ''}!screenshot && (!method || method === "GET")
    && !body && !Object.keys(extraHeaders ?? {}).length
  // A site's own exit carries every helper, whose context opens there; a request's proxy only the ones that take one.
  const siteExit = siteExits.owned(proxyUrl)
  const carrierPage = (!proxyUrl || siteExit) && carrierRequest
  const carrierRun = { url, handle: throughExit(handle, siteExit), tier: ${tier}, maxTimeout: budget.remaining() - ${reserveMs}, capture,
    installPolicy: async page => {
      await installOutboundPolicy(page, validateOutboundUrl)
      if (siteExit) await siteExits.files.install(page)
    } }
  // The helpers that solve reCAPTCHA's pictures run in the legacy browser, with what remains once it has started.
  const legacyRun = legacy => ({ handle: throughExit(legacy, siteExit), maxTimeout: budget.remaining() - ${reserveMs} })
  if (carrierPage && dhlPolandBrowserNumber(url, capture)) {
    return await legacyCamoufox.run(handle, budget, legacy => runDhlPolandBrowser({ ...carrierRun, ...legacyRun(legacy),
      solveNativeCaptcha: (page, timeout, report) => solveDhlPolandNative(page, timeout, budget.signal, report) }))
  }
  if (carrierPage && asendiaBrowserNumber(url, capture)) return await runAsendiaBrowser(carrierRun)
  if (carrierPage && costaRicaBrowserNumber(url, capture)) return await legacyCamoufox.run(handle, budget, legacy => runCostaRicaBrowser({
    ...carrierRun, ...legacyRun(legacy), signal: budget.signal,
    solveNativeCaptcha: (page, timeout, report) => solveDhlPolandNative(page, timeout, budget.signal, report) }))
  // Through a proxy PasarEX's helper opens its whole context there, for a checkbox the service's own address could not pass.
  if (carrierRequest && pasarexBrowserNumber(url, capture)) return await legacyCamoufox.run(handle, budget, legacy => runPasarexBrowser({
    ...carrierRun, ...legacyRun(legacy), signal: budget.signal,
    solveNativeCaptcha: (page, timeout, report) => solveDhlPolandNative(page, timeout, budget.signal, report), ...(proxyUrl ? {
      openContext: () => newWanbContext(legacy.browser, { proxy: proxyUrl, onCreated: legacy.noteTemporaryContext,
        requestReplacement: legacy.requestBrowserReplacement }) } : {}) }))
  if (carrierPage && freightAeroBrowserNumber(url, capture)) return await legacyCamoufox.run(handle, budget, legacy => runFreightAeroBrowser({
    ...carrierRun, ...legacyRun(legacy), signal: budget.signal,
    solveNativeCaptcha: (page, timeout, report) => solveDhlPolandNative(page, timeout, budget.signal, report) }))
  if (carrierPage && kuwaitPostBrowserNumber(url, capture)) return await legacyCamoufox.run(handle, budget, legacy => runKuwaitPostBrowser({
    ...carrierRun, ...legacyRun(legacy), signal: budget.signal,
    solveNativeCaptcha: (page, timeout, report) => solveDhlPolandNative(page, timeout, budget.signal, report) }))
  if (carrierPage && ghanaPostBrowserNumber(url, capture)) return await legacyCamoufox.run(handle, budget, legacy => runGhanaPostBrowser({
    ...carrierRun, ...legacyRun(legacy), signal: budget.signal,
    solveNativeCaptcha: (page, timeout, report) => solveDhlPolandNative(page, timeout, budget.signal, report) }))
  // Through a proxy Correios' helper opens its whole context there, a second address with a read window of its own.
  if (carrierRequest && correiosBrowserNumber(url, capture)) return await runCorreiosBrowser({ ...carrierRun, ...(proxyUrl ? {
    openContext: () => newWanbContext(handle.browser, { proxy: proxyUrl, onCreated: handle.noteTemporaryContext,
      requestReplacement: handle.requestBrowserReplacement }) } : {}) })
  if (carrierPage && daoBrowserNumber(url, capture)) return await runDaoBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && skypostalBrowserNumber(url, capture)) return await runSkypostalBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && bestMyBrowserNumber(url, capture)) return await runBestMyBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && buffaloBrowserRequest(url, capture)) return await runBuffaloBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && ghnBrowserNumber(url, capture)) return await runGhnBrowser({ ...carrierRun, signal: budget.signal,
    waitCloudflare: waitPaxelCloudflare })
  if (carrierPage && saiaBrowserNumber(url, capture)) return await runSaiaBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && airFranceKlmBrowserNumber(url, capture)) return await runAirFranceKlmBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && etihadBrowserNumber(url, capture)) return await runEtihadBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && inpostUkBrowserNumber(url, capture)) return await runInpostUkBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && peddlerBrowserNumber(url, capture)) return await runPeddlerBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && rohligSuusBrowserNumber(url, capture)) return await runRohligSuusBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && apmLogisticsBrowserNumber(url, capture)) return await runApmLogisticsBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && depoBrowserNumber(url, capture)) return await runDepoBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && onexBrowserNumber(url, capture)) return await runOnexBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && neighbourBrowserNumber(url, capture)) return await runNeighbourBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && magicTransBrowserNumber(url, capture)) return await runMagicTransBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && posIndonesiaBrowserNumber(url, capture)) return await runPosIndonesiaBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && gintracomBrowserNumber(url, capture)) return await runGintracomBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && easyshipBrowserNumber(url, capture)) return await runEasyshipBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && transglobalBrowserNumber(url, capture)) return await runTransglobalBrowser({ ...carrierRun, signal: budget.signal,
    waitCloudflare: waitPaxelCloudflare })
  if (carrierPage && turkonBrowserNumber(url, capture)) return await runTurkonBrowser({ ...carrierRun, signal: budget.signal })
  // Through a proxy Turkish Cargo's helper opens its whole context there, for an address PerimeterX lets through.
  if (carrierRequest && turkishCargoBrowserNumber(url, capture)) return await runTurkishCargoBrowser({ ...carrierRun, signal: budget.signal, ...(proxyUrl ? {
    openContext: () => newWanbContext(handle.browser, { proxy: proxyUrl, onCreated: handle.noteTemporaryContext,
      requestReplacement: handle.requestBrowserReplacement }) } : {}) })
  // Through a proxy Liccardi's helper opens its whole context there, for an address SafeLine lets through.
  if (carrierRequest && liccardiBrowserNumber(url, capture)) return await runLiccardiBrowser({ ...carrierRun, signal: budget.signal, ...(proxyUrl ? {
    openContext: () => newWanbContext(handle.browser, { proxy: proxyUrl, onCreated: handle.noteTemporaryContext,
      requestReplacement: handle.requestBrowserReplacement }) } : {}) })
  if (carrierPage && hapagBrowserNumber(url, capture)) return await runHapagBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && maerskBrowserNumber(url, capture)) return await runMaerskBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && onlogExpressBrowserNumber(url, capture)) return await runOnlogExpressBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && flashCourierRequest(url, capture)) return await runFlashCourierGuest({ ...carrierRun, signal: budget.signal, validateTarget: validateOutboundUrl ? address => budget.run(() => validateOutboundUrl(address)) : undefined })
  if (carrierPage && paxelBrowserNumber(url, capture)) return await runPaxelBrowser({ ...carrierRun, signal: budget.signal,
    createContext: () => newWanbContext(carrierRun.handle.browser, { onCreated: handle.noteTemporaryContext,
      requestReplacement: handle.requestBrowserReplacement, ignoreHttpsErrors: ${fresh ? 'ignoreCertificateErrors' : 'false'} }),
    waitCloudflare: waitPaxelCloudflare })
  if (carrierRequest && viettelPostBrowserNumber(url, capture)) {
    return await runViettelPostBrowser({ ...carrierRun, signal: budget.signal,
      ...(proxyUrl ? { proxy: proxyUrl } : {}),
      audioAllowed: async () => await recaptchaAudioBackoff.remainingMs() <= 0,
      solveCaptcha: (page, timeout, signal) => solveRecaptchaV2(page, timeout, AbortSignal.any([budget.signal, signal])) })
  }
  if (carrierPage && track718JuxiNumber(url, capture)) return await runTrack718Juxi({ ...carrierRun, signal: budget.signal })
  if (carrierPage && ozonBrowserRequest(url, capture)) return await runOzonBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && dhlExpressBrowserNumber(url, capture)) return await runDhlExpressBrowser(carrierRun)
  if (carrierPage && evriUkBrowserNumber(url, capture)) return await runEvriUkBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && interparcelBrowserRequest(url, capture)) return await runInterparcelBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && dpdUkBrowserNumber(url, capture)) return await runDpdUkBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && lbcBrowserNumber(url, capture)) return await runLbcBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && aeropostBrowserNumber(url, capture)) return await runAeropostBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && mailamericasBrowserNumber(url, capture)) return await runMailamericasBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && posteItalianeBrowserNumber(url, capture)) {
    return await legacyCamoufox.run(handle, budget, legacy => runPosteItalianeBrowser({ ...carrierRun, ...legacyRun(legacy), signal: budget.signal,
      solveCaptcha: (page, timeout, signal, report) => solveDhlPolandNative(page, timeout, AbortSignal.any([budget.signal, signal]), report) }))
  }
  if (carrierPage && jAndTBrBrowserNumber(url, capture)) return await runJAndTBrBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && jAndTMyBrowserNumber(url, capture)) return await runJAndTMyBrowser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && ztoBrowserNumber(url, capture)) {
    return await sharedLookup('zto:' + ztoBrowserNumber(url, capture), { host: 'www.zto.com', tier: ${tier},
      maxTimeout: carrierRun.maxTimeout, signal: budget.signal, settles: ztoSettled },
    () => desktopCamoufox.run(handle, budget, desktop => runZtoBrowser({ ...carrierRun, handle: throughExit(desktop, siteExit),
      maxTimeout: budget.remaining() - ${reserveMs}, signal: budget.signal, keepsBrowser: browser => fedexSessions.verifiedOn(browser) })))
  }
  if (carrierPage && chinaPostBrowserNumber(url, capture)) return await runChinaPostBrowser({ ...carrierRun, signal: budget.signal })
  // HuaHan's helper opens no browser: a proxy carries its own requests.
  if (carrierRequest && huahanVerifyNumber(url, capture)) {
    return await runHuahanVerify({ ...carrierRun, signal: budget.signal, ...(proxyUrl ? { proxy: proxyUrl } : {}) })
  }
  if (carrierPage && jdDomesticNumber(url, capture)) return await runJdDomestic({ ...carrierRun, signal: budget.signal })
  if (carrierPage && sfExpressSessionNumber(url, capture)) {
    return await sfExpressSessions.run({ ...carrierRun, signal: budget.signal })
  }
  if (carrierRequest && australiaPostBrowserRequest(url, capture, { proxied: !!proxyUrl })) {
    return await runAustraliaPostBrowser({ ...carrierRun, exit: proxyUrl, ...(proxyUrl ? {
      signal: budget.signal,
      openContext: async () => {
        const proxy = capture.networkProxy ? await budget.run(async () => capture.networkProxy?.(proxyUrl)) : proxyUrl
        if (!proxy) throw new Error("Australia Post proxy routing is unavailable")
        return newWanbContext(handle.browser, { proxy, onCreated: handle.noteTemporaryContext,
          requestReplacement: handle.requestBrowserReplacement, ignoreHttpsErrors: ${fresh ? 'ignoreCertificateErrors' : 'false'} })
      } } : {}) })
  }
  if (carrierPage && track123Number(url, capture)) return await runTrack123Browser({ ...carrierRun, signal: budget.signal })
  if (carrierPage && fedexSessionNumber(url, capture)) return await fedexSessions.run(carrierRun)
  // Through a proxy WanbExpress's helper opens its context there and solves nothing.
  if (carrierRequest && wanbBrowserNumber(url, capture)) {
    return await runWanbBrowser({ ...carrierRun, signal: budget.signal, ...(proxyUrl ? {
      openContext: () => newWanbContext(handle.browser, { proxy: proxyUrl, onCreated: handle.noteTemporaryContext,
        requestReplacement: handle.requestBrowserReplacement }) } : {
      solveCaptcha: (page, timeout) => solveRecaptchaV2(page, timeout, budget.signal) }) })
  }
  if (carrierPage && sicepatAppRequest(url, capture)) return await runSicepatApp({ ...carrierRun, signal: budget.signal })
  // Veho attests the address: a request's proxy carries the helper's whole fresh context.
  if (carrierRequest && vehoBrowserRequest(url, capture)) {
    return await runVehoBrowser({ ...carrierRun, signal: budget.signal, ...(proxyUrl ? {
      openContext: () => newWanbContext(handle.browser, { proxy: proxyUrl, onCreated: handle.noteTemporaryContext,
        requestReplacement: handle.requestBrowserReplacement }) } : {}) })
  }
  if (carrierPage && xpoBrowserNumber(url, capture)) {
    return await runXpoBrowser({ ...carrierRun, solveCaptcha: (page, timeout) => solveRecaptchaV2(page, timeout) })
  }
  if (carrierPage && magyarPostaBrowserNumber(url, capture)) {
    return await runMagyarPostaBrowser({ ...carrierRun,
      solveCaptcha: (page, timeout, signal) => solveRecaptchaV2(page, timeout, AbortSignal.any([budget.signal, signal])) })
  }
  if (carrierPage && magyarPostaAppRequest(url, capture)) {
    return await runMagyarPostaApp({ ...carrierRun, signal: budget.signal,
      transcribe: (address, signal, page, timeout) => transcribeMagyarPostaAudio(address, AbortSignal.any([budget.signal, signal]), page, timeout) })
  }`;
  writeFileSync(path, 'import { attachTrackingCapture, reserveDeadline, untilPageReady } from "../utils/tracking-capture.mjs"\n'
    + 'import { solveRecaptchaV2 } from "../solvers/recaptcha"\n'
    + 'import { wanbBrowserNumber, runWanbBrowser } from "../utils/wanbexpress-browser.mjs"\n'
    + 'import { newFreshContext as newWanbContext } from "@trawl/browser"\n'
    + 'import { sicepatAppRequest, runSicepatApp } from "../utils/sicepat-app.mjs"\n'
    + 'import { vehoBrowserRequest, runVehoBrowser } from "../utils/veho-browser.mjs"\n'
    + 'import { xpoBrowserNumber, runXpoBrowser } from "../utils/xpo-browser.mjs"\n'
    + 'import { magyarPostaBrowserNumber, runMagyarPostaBrowser } from "../utils/magyar-posta-browser.mjs"\n'
    + 'import { magyarPostaAppRequest, runMagyarPostaApp } from "../utils/magyar-posta-app.mjs"\n'
    + 'import { transcribeAudio as transcribeMagyarPostaAudio } from "../solvers/stt"\n'
    + 'import { solveRecaptchaV2 as solveDhlPolandNative } from "../utils/dhl-poland-native/recaptcha"\n'
    + 'import { dhlPolandBrowserNumber, runDhlPolandBrowser } from "../utils/dhl-poland-browser.mjs"\n'
    + 'import { legacyCamoufox } from "../utils/legacy-camoufox.mjs"\n'
    + 'import { desktopCamoufox } from "../utils/desktop-camoufox.mjs"\n'
    + 'import { asendiaBrowserNumber, runAsendiaBrowser } from "../utils/asendia-browser.mjs"\n'
    + 'import { costaRicaBrowserNumber, runCostaRicaBrowser } from "../utils/correos-costa-rica-browser.mjs"\n'
    + 'import { pasarexBrowserNumber, runPasarexBrowser } from "../utils/pasarex-browser.mjs"\n'
    + 'import { freightAeroBrowserNumber, runFreightAeroBrowser } from "../utils/freight-aero-browser.mjs"\n'
    + 'import { kuwaitPostBrowserNumber, runKuwaitPostBrowser } from "../utils/kuwait-post-browser.mjs"\n'
    + 'import { ghanaPostBrowserNumber, runGhanaPostBrowser } from "../utils/ghana-post-browser.mjs"\n'
    + 'import { correiosBrowserNumber, runCorreiosBrowser } from "../utils/correios-browser.mjs"\n'
    + 'import { daoBrowserNumber, runDaoBrowser } from "../utils/dao-browser.mjs"\n'
    + 'import { skypostalBrowserNumber, runSkypostalBrowser } from "../utils/skypostal-browser.mjs"\n'
    + 'import { bestMyBrowserNumber, runBestMyBrowser } from "../utils/best-express-my-browser.mjs"\n'
    + 'import { buffaloBrowserRequest, runBuffaloBrowser } from "../utils/buffalo-ex-browser.mjs"\n'
    + 'import { ghnBrowserNumber, runGhnBrowser } from "../utils/ghn-browser.mjs"\n'
    + 'import { saiaBrowserNumber, runSaiaBrowser } from "../utils/saia-browser.mjs"\n'
    + 'import { airFranceKlmBrowserNumber, runAirFranceKlmBrowser } from "../utils/air-france-klm-cargo-browser.mjs"\n'
    + 'import { etihadBrowserNumber, runEtihadBrowser } from "../utils/etihad-cargo-browser.mjs"\n'
    + 'import { inpostUkBrowserNumber, runInpostUkBrowser } from "../utils/inpost-uk-browser.mjs"\n'
    + 'import { peddlerBrowserNumber, runPeddlerBrowser } from "../utils/peddler-browser.mjs"\n'
    + 'import { rohligSuusBrowserNumber, runRohligSuusBrowser } from "../utils/rohlig-suus-browser.mjs"\n'
    + 'import { apmLogisticsBrowserNumber, runApmLogisticsBrowser } from "../utils/apm-logistics-browser.mjs"\n'
    + 'import { depoBrowserNumber, runDepoBrowser } from "../utils/depo-browser.mjs"\n'
    + 'import { onexBrowserNumber, runOnexBrowser } from "../utils/onex-browser.mjs"\n'
    + 'import { neighbourBrowserNumber, runNeighbourBrowser } from "../utils/neighbour-express-browser.mjs"\n'
    + 'import { magicTransBrowserNumber, runMagicTransBrowser } from "../utils/magic-trans-browser.mjs"\n'
    + 'import { posIndonesiaBrowserNumber, runPosIndonesiaBrowser } from "../utils/pos-indonesia-browser.mjs"\n'
    + 'import { gintracomBrowserNumber, runGintracomBrowser } from "../utils/gintracom-browser.mjs"\n'
    + 'import { easyshipBrowserNumber, runEasyshipBrowser } from "../utils/easyship-browser.mjs"\n'
    + 'import { transglobalBrowserNumber, runTransglobalBrowser } from "../utils/transglobal-express-browser.mjs"\n'
    + 'import { turkonBrowserNumber, runTurkonBrowser } from "../utils/turkon-line-browser.mjs"\n'
    + 'import { turkishCargoBrowserNumber, runTurkishCargoBrowser } from "../utils/turkish-cargo-browser.mjs"\n'
    + 'import { liccardiBrowserNumber, runLiccardiBrowser } from "../utils/liccardi-browser.mjs"\n'
    + 'import { hapagBrowserNumber, runHapagBrowser } from "../utils/hapag-lloyd-browser.mjs"\n'
    + 'import { maerskBrowserNumber, runMaerskBrowser } from "../utils/maersk-browser.mjs"\n'
    + 'import { onlogExpressBrowserNumber, runOnlogExpressBrowser } from "../utils/onlog-express-browser.mjs"\n'
    + 'import { flashCourierRequest, runFlashCourierGuest } from "../utils/flash-courier-guest.mjs"\n'
    + 'import { paxelBrowserNumber, runPaxelBrowser } from "../utils/paxel-browser.mjs"\n'
    + 'import { waitForChallengeResolution as waitPaxelCloudflare } from "../utils/challengeWait"\n'
    + 'import { viettelPostBrowserNumber, runViettelPostBrowser } from "../utils/viettel-post-browser.mjs"\n'
    + 'import { recaptchaAudioBackoff } from "../utils/recaptcha-backoff.mjs"\n'
    + 'import { track718JuxiNumber, runTrack718Juxi } from "../utils/track718-juxi.mjs"\n'
    + 'import { ozonBrowserRequest, runOzonBrowser } from "../utils/ozon-browser.mjs"\n'
    + 'import { dhlExpressBrowserNumber, runDhlExpressBrowser } from "../utils/dhl-express-browser.mjs"\n'
    + 'import { evriUkBrowserNumber, runEvriUkBrowser } from "../utils/evri-uk-browser.mjs"\n'
    + 'import { interparcelBrowserRequest, runInterparcelBrowser } from "../utils/interparcel-browser.mjs"\n'
    + 'import { dpdUkBrowserNumber, runDpdUkBrowser } from "../utils/dpd-uk-browser.mjs"\n'
    + 'import { lbcBrowserNumber, runLbcBrowser } from "../utils/lbc-browser.mjs"\n'
    + 'import { aeropostBrowserNumber, runAeropostBrowser } from "../utils/aeropost-browser.mjs"\n'
    + 'import { mailamericasBrowserNumber, runMailamericasBrowser } from "../utils/mailamericas-browser.mjs"\n'
    + 'import { posteItalianeBrowserNumber, runPosteItalianeBrowser } from "../utils/poste-italiane-browser.mjs"\n'
    + 'import { jAndTBrBrowserNumber, runJAndTBrBrowser } from "../utils/j-and-t-br-browser.mjs"\n'
    + 'import { jAndTMyBrowserNumber, runJAndTMyBrowser } from "../utils/j-and-t-my-browser.mjs"\n'
    + 'import { ztoBrowserNumber, ztoSettled, runZtoBrowser } from "../utils/zto-browser.mjs"\n'
    + 'import { sharedLookup } from "../utils/shared-lookup.mjs"\n'
    + 'import { chinaPostBrowserNumber, runChinaPostBrowser } from "../utils/china-post-browser.mjs"\n'
    + 'import { huahanVerifyNumber, runHuahanVerify } from "../utils/huahan-verify.mjs"\n'
    + 'import { jdDomesticNumber, runJdDomestic } from "../utils/jd-domestic-browser.mjs"\n'
    + 'import { australiaPostBrowserRequest, runAustraliaPostBrowser } from "../utils/australia-post-browser.mjs"\n'
    + 'import { sfExpressSessionNumber, sfExpressSessions } from "../utils/sf-express-session.mjs"\n'
    + 'import { track123Number, runTrack123Browser } from "../utils/track123-browser.mjs"\n'
    + 'import { fedexSessions, fedexSessionNumber } from "../utils/fedex-session.mjs"\n'
    + 'import { siteExits, throughExit } from "../utils/exit-routes.mjs"\n'
    + source.replace(policy, `${policy}\n    if (siteExits.owned(proxyUrl)) await siteExits.files.install(page)`)
      .replace(entry, carrierRunners)
      .replace(`await ${quiet}`, `await untilPageReady(${quiet}, ${usable})`)
      .replace(`await ${pause}`, `await untilPageReady(${pause}, ${usable})`)
      .replace(documentCapture, 'captureBrowserDocument(page, pageCapture.contentOptions?.(capture) ?? capture, pageCapture, budget, screenshot)')
      .replace(needle, 'const pageCapture = reserveDeadline(await attachTrackingCapture(page, url, capture)'
        + ` ?? attachPageCapture(page, capture), ${reserveMs})`)
      .replace(solverGuard, solverGuard.slice(0, -1) + ' && !pageCapture.hasResponse?.() && !pageCapture.hasTrackingRequest?.())')
      .replace(solverSignal, 'solveRemaining,\n        pageCapture.solverSignal?.(budget.signal) ?? budget.signal,')
      // A widget the solver cannot pass must not cost the page behind it.
      .replace(beforeSolve, 'await pageCapture.prepare?.(budget.remaining())\n    '
        + `const solveRemaining = Math.max(0, budget.remaining() - ${reserveMs})`));
}

// The wait for a challenged page's load event ends the same way.
const challengeWaitPath = '/app/packages/tiers/src/utils/challengeWait.ts';
const challengeWait = readFileSync(challengeWaitPath, 'utf8');
const loaded = 'page\n          .waitForLoadState("load", { timeout: Math.max(1, Math.min(5000, deadline - Date.now())) })\n          .catch(() => {})';
if (challengeWait.split(`await ${loaded}`).length !== 2) throw new Error('TRAWL challenge wait changed');
writeFileSync(challengeWaitPath, 'import { untilPageReady } from "./tracking-capture.mjs"\n'
  + challengeWait.replace(`await ${loaded}`, `await untilPageReady(${loaded}, page)`));

// Each call replays its session in its own context and returns only its site's cookies.
const sitePaths = { tier2: '/app/packages/tiers/src/tiers/2.ts', browser: '/app/packages/tiers/src/tiers/browser.ts' };
const siteSources = isolateSiteCookies(Object.fromEntries(Object.entries(sitePaths).map(([file, path]) => [file, readFileSync(path, 'utf8')])));
for (const [file, path] of Object.entries(sitePaths)) writeFileSync(path, siteSources[file]);

// The checks TRAWL 2.1 began to answer stay unanswered, as on the releases before it.
const checkPaths = { ...sitePaths, detect: '/app/packages/tiers/src/utils/detect.ts', solvers: '/app/packages/tiers/src/solvers/index.ts',
  baxia: '/app/packages/tiers/src/solvers/baxiaNc.ts', challengeRouter: '/app/packages/tiers/src/utils/challengeRouter.ts' };
const checkSources = leaveChecksAlone(Object.fromEntries(Object.entries(checkPaths).map(([file, path]) => [file, readFileSync(path, 'utf8')])));
for (const [file, path] of Object.entries(checkPaths)) writeFileSync(path, checkSources[file]);

// The client classifies an HTTP-only failure by the page's own status and
// headers, which TRAWL leaves out of its attempt history.
const orchestratorPath = '/app/packages/tiers/src/orchestrator.ts';
const orchestrator = readFileSync(orchestratorPath, 'utf8');
const attempt = '      ...(r.reason === undefined ? {} : { reason: r.reason }),';
if (orchestrator.split(attempt).length !== 2) throw new Error('TRAWL attempt history changed');
writeFileSync(orchestratorPath, orchestrator.replace(attempt, attempt + '\n      ...(r.status === "success"'
  + ' || r.statusCode === undefined ? {} : { statusCode: r.statusCode, responseHeaders: r.responseHeaders }),'));

// A site's pages leave through the exits configured for it.
writeFileSync(orchestratorPath, routeExits(readFileSync(orchestratorPath, 'utf8')));

// A USPS session sent to the outage page is dropped rather than replayed.
writeFileSync(orchestratorPath, forgetUspsOutageSessions(readFileSync(orchestratorPath, 'utf8')));
// USPS tracking reads go through sessions prepared ahead: USPS refuses each session's first read.
writeFileSync(orchestratorPath, keepUspsSession(readFileSync(orchestratorPath, 'utf8')));
// USPS refuses the pool's browsers, so each USPS session reads through a plain browser of its own.
const browserSessionsPath = '/app/packages/tiers/src/browserSessions.ts';
writeFileSync(browserSessionsPath, plainUspsBrowsers(readFileSync(browserSessionsPath, 'utf8')));
// With USPS_WARMUP_NUMBER set, a new container opens its port once those sessions are ready,
// or at once when no other container under USPS_WARMUP_PEER is serving.
const apiIndexPath = '/app/apps/api/src/index.ts';
writeFileSync(apiIndexPath, listenAfterUspsWarmup(readFileSync(apiIndexPath, 'utf8')));

// The reCAPTCHA helpers' browser launches through camoufox-js 0.13, installed beside TRAWL's launcher.
installLegacyCamoufox();
await checkLegacyCamoufox();

// FedEx's verified session keeps its browser: the pool returns to it and holds it past
// the recycle count. The helper has no dependency on BrowserPool and shares the tier singleton.
const poolPath = '/app/packages/browser/src/pool.ts';
writeFileSync(poolPath, fedexBrowserPool(readFileSync(poolPath, 'utf8')));

// A failed tier says why at the image's warn level, and no line at that level names a page beyond its host.
const tierFailurePaths = { browser: '/app/packages/tiers/src/tiers/browser.ts', tier2: '/app/packages/tiers/src/tiers/2.ts',
  orchestrator: orchestratorPath, requestLogging: '/app/apps/api/src/requestLogging.ts',
  solvers: '/app/packages/tiers/src/solvers/index.ts', crossedLanding: '/app/packages/tiers/src/utils/crossedLanding.ts' };
const tierFailureSources = logTierFailures(Object.fromEntries(Object.entries(tierFailurePaths)
  .map(([file, path]) => [file, readFileSync(path, 'utf8')])));
for (const [file, path] of Object.entries(tierFailurePaths)) writeFileSync(path, tierFailureSources[file]);

// TRAWL's LICENSE, from the AGPL-3.0 text Debian ships.
mkdirSync('/usr/share/licenses/trawl', { recursive: true });
writeFileSync('/usr/share/licenses/trawl/LICENSE', trawlLicense(readFileSync('/usr/share/common-licenses/AGPL-3.0', 'utf8')));

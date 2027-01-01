// TRAWL 2.1 answers checks that earlier releases left alone: CaptchaFox, Tencent's
// captcha and Baxia's picture puzzle are solved, Kasada's page is waited out, and a
// browser submits Anubis's proof itself. This image leaves them alone as before:
// - a page with CaptchaFox, Tencent's captcha or FunCaptcha is read as any other page, over HTTP too;
// - Baxia's picture puzzle stays on the page, which is reported as `baxia-persistent`;
//   its slider is still dragged;
// - Kasada's page is reported as blocked at once, `kasada-captcha-required`;
// - a browser waits for the script of Anubis's own page. TRAWL's HTTP tier keeps its proof.

const off = '  return false\n';
const anubis = '      (await solveAnubis(page, budget.remaining(), budget.signal))\n';
const PATCHES = {
  detect: ['CaptchaFox', 'Tcaptcha', 'FunCaptcha'].map(name => `export function has${name}(html: string): boolean {\n`).map(head => [head, head + off]),
  // A caller can also name the captcha it waits for, without a look at the page.
  solvers: [['CaptchaFox', 'captchafox'], ['Tcaptcha', 'tcaptcha']].flatMap(([name, kind]) => [
    [`    mightHave${name} = awaitTypes.includes("${kind}")\n`, `    mightHave${name} = false\n`],
    [`    mightHave${name} = has${name}Markup(html)\n`, `    mightHave${name} = false\n`],
  ]),
  baxia: [
    ['    if ((await ncSlider(page)) || (await findBaxiaPuzzle(page))) return true\n', '    if (await ncSlider(page)) return true\n'],
    ['      widgetFrame = await findBaxiaPuzzle(page)\n', '      widgetFrame = undefined\n'],
  ],
  challengeRouter: [[
    '  kasada: (page, timeoutMs, originalUrl, signal) => waitForKasadaResolution(page, timeoutMs, originalUrl, 300, signal),\n',
    '  kasada: async () => "captcha-required",\n',
  ]],
  tier2: [[anubis, '      false\n']],
  browser: [[anubis, '      false\n']],
};

/** Patches TRAWL's sources by file key, and stops when the code they change has moved. */
export function leaveChecksAlone(sources) {
  return Object.fromEntries(Object.entries(PATCHES).map(([file, patches]) => [file, patches.reduce((source, [needle, text]) => {
    if (source.split(needle).length !== 2) throw new Error(`TRAWL ${file} changed: review the checks it is to leave alone`);
    return source.replace(needle, () => text);
  }, sources[file])]));
}

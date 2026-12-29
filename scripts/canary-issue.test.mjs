import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { JOBS, PARTS, QUIET, carrierDown, clearedQuarantine, countLine, main, nextState, parseFailures, plan as planRun, readLookAgain, readQuarantine, readState, renderBody, runLine, sections, tally, verdict } from './canary-issue.mjs';

const runUrl = 'https://github.com/example/carriers/actions/runs/100';
const link = check => `UI tracking links (rendered public pages) > ${check} opens a tracking page`;
const changed = 'AssertionError: Expected a rendered tracker on its known route, not a homepage/error/challenge; landed on https://example.com/track with HTTP 200, titled "Track": expected \'broken\' to be \'tracking-page\'';
const timeout = 'TimeoutError: page.goto: Timeout 20000ms exceeded. Call log: - navigating to "https://example.com/track?id=1", waiting until "commit"';
const lines = failures => failures.map(([check, reason]) => `- \`${check}\`: ${reason}`).join('\n');
const needsWith = (jobs = {}) => ({
  gate: { result: 'success' }, probe: { result: 'skipped' }, adapters: { result: 'success' },
  'tracking-links': { result: 'success' }, 'search-pages': { result: 'skipped' }, ...jobs,
});
/** What the two parts of the search pages leave: each its status, and its failures when it had any. */
const searchParts = (...parts) => Object.fromEntries(parts.flatMap(({ status, failures }, index) => [
  ...status ? [[`status_${index + 1}`, status]] : [], ...failures ? [[`failures_${index + 1}`, lines(failures)]] : []]));
const searchPage = carrier => `carrier search pages (rendered at phone size) > ${carrier} shows a field for the number`;
const linksFailing = (...failures) => needsWith({ 'tracking-links': { result: 'failure', outputs: { failures: lines(failures) } } });
const empty = { checks: {}, asked: {} };
const plan = options => planRun(options).actions;
const redChecks = (...args) => verdict(...args).red;
const notRed = ({ red }) => assert.deepEqual(red, []);

test('tells a carrier that does not answer from a check that changed', () => {
  for (const reason of [
    timeout,
    'AssertionError: Expected a rendered tracker on its known route, not a homepage/error/challenge; landed on https://nrg-tk.pro/client/tracking/#1 with HTTP 503, titled "Unavailable": expected \'broken\' to be \'tracking-page\'',
    'Error: page.goto: net::ERR_CERT_DATE_INVALID at https://example.com/tracking/ Call log: - navigating to "https://example.com/tracking/"',
    'Error: page.goto: net::ERR_CONNECTION_REFUSED at https://example.com/',
    'TypeError', 'TimeoutError', 'HTTP 503', 'HTTP 200, an error page: 503 Service Temporarily Unavailable',
    'AssertionError: expected UpstreamNetworkError: Asendia UK tracker … { …(6) } to match object { name: \'NotFoundError\', …(1) }',
    'AssertionError: promise rejected "UpstreamHttpError: Example tracking return… { …(7) }" instead of resolving · caused by UpstreamHttpError: Example tracking returned HTTP 502',
    'TransportError: Example tracker is unavailable · HTTP 502',
    'TrackingError: No enabled source returned tracking history · sources: bmxps transport',
    'TrackingError: No enabled source returned tracking history · sources: bgy budget, Ship24 transport',
  ]) assert.equal(carrierDown(reason), true, reason);
  for (const reason of [
    changed, 'HTTP 404', 'HTTP 200, an error page: 404 – Not Found',
    'AssertionError: Expected a rendered tracker on its known route, not a homepage/error/challenge; landed on https://example.com/x with HTTP 404, titled "Not found": expected \'broken\' to be \'tracking-page\'',
    'AssertionError: promise rejected "UpstreamHttpError: Hermes tracking return… { …(7) }" instead of resolving · caused by UpstreamHttpError: Hermes tracking returned HTTP 400',
    'AssertionError: expected ChallengeError: lbc-express requires a br… { …(5) } to match object { kind: \'indeterminate\' }',
    'TrackingError: No enabled source returned tracking history',
    'TransportError: Example tracker is unavailable · HTTP 404',
    'TrackingError: No enabled source returned tracking history · sources: ecl challenge',
    'TrackingError: No enabled source returned tracking history · sources: bgy transport, Ship24 not_found',
  ]) assert.equal(carrierDown(reason), false, reason);
});

test('reads the failure lines a canary job reports', () => {
  assert.deepEqual(parseFailures('#### Heading\n\n- `A > b`: Error: x: y\nnoise\n- `c (host)`: TypeError'),
    [{ check: 'A > b', reason: 'Error: x: y' }, { check: 'c (host)', reason: 'TypeError' }]);
  assert.deepEqual(parseFailures(undefined), []);
});

test('counts the days a check keeps failing and forgets it once it passes', () => {
  const first = nextState(empty, linksFailing([link('seur'), changed], [link('jcex'), timeout]), '2026-11-04');
  assert.deepEqual(first.checks['tracking-links'][link('seur')], { reason: changed, down: false, since: '2026-11-04', last: '2026-11-04', days: 1 });
  assert.equal(first.checks['tracking-links'][link('jcex')].down, true);
  // A second run on the same day is no second day.
  const rerun = nextState(first, linksFailing([link('seur'), changed]), '2026-11-04');
  assert.equal(rerun.checks['tracking-links'][link('seur')].days, 1);
  assert.equal(rerun.checks['tracking-links'][link('jcex')], undefined);
  const next = nextState(rerun, linksFailing([link('seur'), changed]), '2026-11-05');
  assert.deepEqual(next.checks['tracking-links'][link('seur')], { reason: changed, down: false, since: '2026-11-04', last: '2026-11-05', days: 2 });
  assert.deepEqual(nextState(next, needsWith(), '2026-11-06').checks, {});
});

test('keeps the record of a job that said nothing about its checks', () => {
  const weekly = nextState(empty, needsWith({ probe: { result: 'failure', outputs: { failures: lines([['afghan-post (example.af)', 'TypeError']]) } } }), '2026-11-02');
  // The weekly probe is skipped on other days.
  assert.deepEqual(nextState(weekly, needsWith(), '2026-11-03').checks, weekly.checks);
  const timedOut = nextState(weekly, needsWith({ probe: { result: 'cancelled' } }), '2026-11-09', new Set(['probe']));
  assert.deepEqual(timedOut.checks.probe['afghan-post (example.af)'], weekly.checks.probe['afghan-post (example.af)']);
  assert.match(timedOut.checks.probe['The job'].reason, /Ran out of time/);
  const broken = nextState(timedOut, needsWith({ probe: { result: 'failure' } }), '2026-11-16');
  assert.match(broken.checks.probe['The job'].reason, /Failed before reporting/);
  assert.equal(broken.checks.probe['The job'].days, 2);
  const passed = nextState(broken, needsWith({ probe: { result: 'success' } }), '2026-11-23');
  assert.equal(passed.checks.probe, undefined);
  // The tracking links and search pages keep each of 81 failures, and flood only past 250.
  const flood = Array.from({ length: 251 }, (_, index) => [link(`carrier-${index}`), timeout]);
  assert.equal(Object.keys(nextState(weekly, linksFailing(...flood.slice(0, 81)), '2026-11-04').checks['tracking-links']).length, 81);
  const network = nextState(weekly, linksFailing(...flood), '2026-11-04');
  assert.deepEqual(Object.keys(network.checks['tracking-links']), ['The job']);
  const pages = count => {
    const failures = Array.from({ length: count }, (_, index) => [searchPage(`carrier-${index}`), changed]);
    return needsWith({ 'search-pages': { result: 'success',
      outputs: searchParts({ status: '1', failures: failures.slice(0, 40) }, { status: '1', failures: failures.slice(40) }) } });
  };
  assert.equal(Object.keys(nextState(empty, pages(81), '2026-11-09').checks['search-pages']).length, 81);
  assert.deepEqual(Object.keys(nextState(empty, pages(251), '2026-11-09').checks['search-pages']), ['The job']);
});

test('puts the parts of a split job together, and trusts them only when each one finished', () => {
  const search = (result, ...parts) => needsWith({ 'search-pages': { result, outputs: searchParts(...parts) } });
  const [first, second] = [[searchPage('seur'), changed], [searchPage('jcex'), timeout]];
  const both = nextState(empty, search('success', { status: '1', failures: [first] }, { status: '1', failures: [second] }), '2026-11-02');
  assert.deepEqual(Object.keys(both.checks['search-pages']), [searchPage('seur'), searchPage('jcex')]);
  // A part that passed leaves its status alone, and its check is cleared.
  const cleared = nextState(both, search('success', { status: '0' }, { status: '1', failures: [second] }), '2026-11-09');
  assert.deepEqual(Object.keys(cleared.checks['search-pages']), [searchPage('jcex')]);
  assert.deepEqual(nextState(both, search('success', { status: '0' }, { status: '0' }), '2026-11-09').checks, {});
  // One part ran out of time, broke, or failed without naming a check: the other's list would clear its checks.
  for (const [result, reason, part] of [['cancelled', /Ran out of time/, {}], ['failure', /Failed before reporting/, {}],
    ['success', /Failed before reporting/, {}], ['success', /Failed before reporting/, { status: '1' }]]) {
    const { 'The job': broken, ...kept } = nextState(both, search(result, { status: '1', failures: [first] }, part), '2026-11-09',
      new Set(result === 'cancelled' ? ['search-pages'] : [])).checks['search-pages'];
    assert.match(broken.reason, reason);
    assert.deepEqual(kept, both.checks['search-pages']);
  }
  // The weekly job is skipped on other days.
  assert.deepEqual(nextState(both, needsWith(), '2026-11-03').checks, both.checks);
});

test('counts a carrier down up to its last failure, not over days its job said nothing', () => {
  const down = (last, days) => ({ asked: {}, checks: { 'search-pages': { [searchPage('jcex')]: { reason: timeout, down: true, since: '2026-11-02', last, days } } } });
  assert.deepEqual([down('2026-11-09', 2), down('2026-11-16', 3)].map(state => sections(state, '2026-11-20').longDown.length), [0, 1]);
});

test('leaves quarantined checks out of the count of failures at once', () => {
  const adapter = index => `Carrier adapters > carrier-${index} finds a synthetic number`;
  const failing = count => needsWith({ adapters: { result: 'failure', outputs: { failures: lines(Array.from({ length: count },
    (_, index) => [adapter(index), timeout])) } } });
  const quarantine = { adapters: Object.fromEntries(Array.from({ length: 40 }, (_, index) => [adapter(index), 'Its site refuses the runner.'])) };
  // 40 quarantined and 80 more each keep their own record.
  assert.equal(Object.keys(nextState(empty, failing(120), '2026-11-09', new Set(), quarantine).checks.adapters).length, 120);
  // 81 besides the quarantined ones is the runner's network.
  const network = nextState(empty, failing(121), '2026-11-09', new Set(), quarantine).checks.adapters;
  assert.deepEqual(Object.keys(network), ['The job']);
  assert.match(network['The job'].reason, /^81 checks failed at once, besides the quarantined and region-only ones/);
  // Region-only checks fail every day too.
  assert.equal(Object.keys(nextState(empty, failing(120), '2026-11-09', new Set(), {}, quarantine).checks.adapters).length, 120);
  // Without the quarantine, the same 120 are the runner's network.
  assert.deepEqual(Object.keys(nextState(empty, failing(120), '2026-11-09').checks.adapters), ['The job']);
  // The issue's record and the run's red checks follow the same count.
  const actions = plan({ issue: null, needs: failing(120), today: '2026-11-09', runUrl, timedOut: new Set(), quarantine });
  assert.doesNotMatch(actions[0].body, /checks failed at once/);
});

test('asks for a look at a daily check failing three days running, and at a carrier down for two weeks', () => {
  const state = { asked: {}, checks: { 'tracking-links': {
    [link('seur')]: { reason: changed, down: false, since: '2026-11-02', last: '2026-11-04', days: 3 },
    [link('spx-br')]: { reason: changed, down: false, since: '2026-11-03', last: '2026-11-04', days: 2 },
    [link('jcex')]: { reason: timeout, down: true, since: '2026-10-30', last: '2026-11-04', days: 6 },
    [link('algerie-poste')]: { reason: timeout, down: true, since: '2026-10-21', last: '2026-11-04', days: 15 },
  } } };
  const groups = sections(state, '2026-11-04');
  assert.deepEqual(Object.fromEntries(Object.entries(groups).map(([group, items]) => [group, items.map(item => item.check)])), {
    look: [link('seur')], longDown: [link('algerie-poste')], down: [link('jcex')], recent: [link('spx-br')], region: [], quarantined: [],
  });
  const body = renderBody(state, '2026-11-04', runUrl);
  assert.match(body, /^Open: 4 failing checks, 2 of them to look at\..*\n\n### Needs a look\n/);
  assert.match(body, /### Carrier down for two weeks\n[\s\S]*algerie-poste opens a tracking page`: `TimeoutError[^`\n]*` \(failing since 2026-10-21, on 15 days\)/);
  assert.match(body, /<details><summary>Carrier down \(1\)<\/summary>/);
  assert.match(body, /<details><summary>Failed lately \(1\)<\/summary>[\s\S]*spx-br[^\n]*\(failing since 2026-11-03, on 2 days\)/);
  assert.ok(body.indexOf('#### Rendered UI tracking links') > 0);
});

test('asks about a help page that fails two weekly runs in a row, dead or sent to another site', () => {
  const help = carriers => `carrier help pages (a plain request, then a browser) > ${carriers} links a help page that answers`;
  const moved = 'AssertionError: The help link leads to another site (plain request: HTTP 200 at https://www.example.net/contact; browser: HTTP 200 at https://www.example.net/contact): expected \'moved\' to be \'answers\'';
  const refused = 'AssertionError: No answer from the help page (plain request: TypeError: fetch failed (ECONNREFUSED); browser: Error: page.goto: net::ERR_CONNECTION_REFUSED at https://example.org/help): expected \'down\' to be \'answers\'';
  const helpFailing = (...failures) => needsWith({ 'help-pages': { result: 'failure', outputs: { failures: lines(failures) } } });
  const monday = nextState(empty, helpFailing([help('roadrunner'), moved], [help('anteraja'), refused]), '2026-12-21');
  assert.equal(monday.checks['help-pages'][help('anteraja')].down, true);
  // The job runs on Mondays only: on the other days it says nothing, and the record stays.
  const tuesday = nextState(monday, needsWith({ 'help-pages': { result: 'skipped' } }), '2026-12-22');
  assert.deepEqual(tuesday.checks['help-pages'], monday.checks['help-pages']);
  const waiting = sections(tuesday, '2026-12-22');
  assert.deepEqual([waiting.recent, waiting.down].map(items => items.map(item => item.check)), [[help('roadrunner')], [help('anteraja')]]);
  const { state: next } = planRun({ issue: { state: 'CLOSED', body: renderBody(tuesday, '2026-12-22', runUrl) },
    needs: helpFailing([help('roadrunner'), moved], [help('anteraja'), refused]), today: '2026-12-28', runUrl });
  const groups = sections(next, '2026-12-28');
  assert.deepEqual([groups.look, groups.longDown, groups.down].map(items => items.map(item => item.check)),
    [[help('roadrunner')], [help('anteraja')], []]);
  assert.deepEqual(redChecks(next, '2026-12-28').map(item => item.check), [help('roadrunner'), help('anteraja')]);
  // A tracking link down for a week is still only down.
  const links = { asked: {}, checks: { 'tracking-links': { [link('jcex')]: { reason: timeout, down: true, since: '2026-12-21', last: '2026-12-28', days: 8 } } } };
  assert.deepEqual(sections(links, '2026-12-28').down.map(item => item.check), [link('jcex')]);
  assert.match(renderBody(next, '2026-12-28', runUrl), /#### Carrier help pages\n\n- `carrier help pages[^`]*roadrunner links a help page that answers`/);
});

test('keeps the record in the body, whatever the reasons hold', () => {
  const state = { asked: { 'adapters\nA > b': '2026-11-02' }, checks: { adapters: { 'A > b': { reason: 'expected a --> b <!-- c', down: false, since: '2026-11-01', last: '2026-11-02', days: 2 } } } };
  const body = renderBody(state, '2026-11-02', runUrl);
  // The reason sits in a code span, where a comment cannot open; the record is the only comment.
  assert.match(body, /: `expected a --> b <!-- c` \(/);
  assert.equal(body.replace(/`[^`\n]*`/g, '').match(/<!--/g).length, 1);
  assert.deepEqual(readState(body), state);
  assert.deepEqual(readState('An older body without a record'), empty);
});

test('shows a page title\'s links, mentions and references as text', () => {
  const reason = 'AssertionError: Expected a field; landed on https://carrier.example/track with HTTP 200, titled "[Win](https://evil.example/x) ![p](https://evil.example/p.png) @someone example/repo#12 a \\| b": expected \'broken\' to be \'search-page\'';
  const failures = lines([[link('seur'), reason]]);
  const day1 = nextState(empty, linksFailing([link('seur'), reason]), '2026-11-04');
  const day2 = nextState(day1, linksFailing([link('seur'), reason]), '2026-11-05');
  assert.equal(parseFailures(failures)[0].reason, reason);
  const body = renderBody(day2, '2026-11-05', runUrl);
  const shown = /seur opens a tracking page`: (.*) \(failing since/.exec(body)[1];
  assert.equal(shown, `\`${reason.replace('\\|', '|')}\``);
  // Outside code spans and the hidden record, the body names no one and links nothing.
  assert.doesNotMatch(body.replace(/`[^`\n]*`/g, '').replace(/<!-- canary-state\n[\s\S]*?\n-->/, ''), /@someone|#12|\]\(/);
  assert.deepEqual(readState(body).checks, day2.checks);
});

test('closes the issue when nothing needs a look, keeping the record', () => {
  const issue = { number: '12', state: 'OPEN', body: 'An older body' };
  const actions = plan({ issue, needs: linksFailing([link('spx-br'), changed]), today: '2026-11-05', runUrl });
  assert.deepEqual(actions.map(action => action.type), ['edit', 'close']);
  assert.match(actions[0].body, /^Nothing needs a look\./);
  assert.equal(readState(actions[0].body).checks['tracking-links'][link('spx-br')].days, 1);
});

test('comments when a check starts needing a look, once', () => {
  const run = (day, state, body, ...failing) => plan({ issue: { number: '12', state, body },
    needs: linksFailing(...failing.map(carrier => [link(carrier), changed])), today: `2026-11-0${day}`, runUrl });
  const day1 = run(4, 'CLOSED', '', 'seur', 'spx-br');
  const day2 = run(5, 'CLOSED', day1[0].body, 'seur');
  assert.deepEqual([day1, day2].map(actions => actions.map(action => action.type)), [['edit'], ['edit']]);
  const day3 = run(6, 'CLOSED', day2[0].body, 'seur', 'ocs');
  assert.deepEqual(day3.map(action => action.type), ['edit', 'reopen', 'comment']);
  assert.match(day3[2].body, /^### Needs a look\n[\s\S]*seur opens a tracking page/);
  assert.doesNotMatch(day3[2].body, /spx-br|ocs/);
  assert.ok(day3[2].body.endsWith(`Run: ${runUrl}`));
  const day4 = run(7, 'OPEN', day3[0].body, 'seur', 'ocs');
  assert.deepEqual(day4.map(action => action.type), ['edit']);
  const day5 = run(8, 'OPEN', day4[0].body, 'seur', 'ocs');
  assert.deepEqual(day5.map(action => action.type), ['edit', 'comment']);
  assert.match(day5[1].body, /ocs opens/);
  assert.doesNotMatch(day5[1].body, /seur opens/);
  assert.match(day5[0].body, /seur opens a tracking page`: [^\n]*, on 5 days; asked about 2026-11-06\)/);
});

test('waits two weeks before asking about a carrier that does not answer', () => {
  let body = '';
  const types = [];
  for (let day = 1; day <= 15; day++) {
    const today = `2026-11-${String(day).padStart(2, '0')}`;
    const actions = plan({ issue: { number: '12', state: types.at(-1)?.includes('reopen') ? 'OPEN' : 'CLOSED', body }, needs: linksFailing([link('jcex'), timeout]), today, runUrl });
    body = actions[0].body;
    types.push(actions.map(action => action.type).join(','));
  }
  assert.deepEqual(types.slice(0, 14), Array(14).fill('edit'));
  assert.equal(types[14], 'edit,reopen,comment');
  assert.match(body, /### Carrier down for two weeks/);
});

test('creates the issue to hold the record, closed while nothing needs a look', () => {
  assert.deepEqual(plan({ issue: null, needs: needsWith(), today: '2026-11-04', runUrl }), []);
  assert.deepEqual(plan({ issue: null, needs: linksFailing([link('spx-br'), changed]), today: '2026-11-04', runUrl }).map(action => action.type), ['create', 'close']);
});

function fakeGh({ issues, jobs = '', annotations = '' }) {
  const calls = [];
  const gh = (args, input) => {
    calls.push({ args, input });
    if (args[0] === 'api' && args[1].endsWith('/jobs')) return jobs;
    if (args[0] === 'api' && args[1].includes('/check-runs/')) return annotations;
    if (args[0] === 'api') {
      const page = Number(args.find(arg => arg.startsWith('page='))?.slice(5) ?? 1);
      return JSON.stringify(issues.slice((page - 1) * 100, page * 100));
    }
    if (args[0] === 'issue' && args[1] === 'create') return 'https://github.com/example/carriers/issues/13\n';
    return '';
  };
  return { gh, calls, writes: () => calls.filter(call => call.args[0] === 'issue').map(call => call.args.slice(1, 3)) };
}

const env = needs => ({ GH_REPO: 'example/carriers', RUN_ID: '100', RUN_URL: runUrl, NEEDS: JSON.stringify(needs) });

test('updates the open issue on the second page', () => {
  const closed = { number: 6, title: 'Daily carrier canary failures', state: 'closed', body: '' };
  const issues = [closed, ...Array.from({ length: 99 }, () => ({ title: 'Other issue' })),
    { ...closed, number: 12, state: 'open' }];
  const { gh, writes } = fakeGh({ issues });
  main({ env: env(linksFailing([link('spx-br'), changed])), gh, today: '2026-11-04', quarantine: {}, report: notRed });
  assert.deepEqual(writes(), [['edit', '12'], ['close', '12']]);
});

test('writes to the open issue before a closed one', () => {
  const issues = [
    { number: 14, title: 'Something else', state: 'open', body: '' },
    { number: 12, title: 'Daily carrier canary failures', state: 'open', body: '' },
    { number: 6, title: 'Daily carrier canary failures', state: 'closed', body: '' },
  ];
  const { gh, writes, calls } = fakeGh({ issues });
  main({ env: env(linksFailing([link('spx-br'), changed])), gh, today: '2026-11-04', quarantine: {}, report: notRed });
  assert.deepEqual(writes(), [['edit', '12'], ['close', '12']]);
  assert.match(calls.find(call => call.args[1] === 'edit').input, /spx-br/);
});

test('leaves the issue alone after a superseded run, and reads a job that ran out of time', () => {
  const issues = [{ number: 12, title: 'Daily carrier canary failures', state: 'open', body: '' }];
  const needs = needsWith({ 'search-pages': { result: 'cancelled' } });
  const jobs = '1 success Rendered UI tracking links\n2 success Carrier search pages at phone size (part 1 of 2)\n3 cancelled Carrier search pages at phone size (part 2 of 2)\n';
  const superseded = fakeGh({ issues, jobs, annotations: 'The operation was canceled.' });
  assert.deepEqual(main({ env: env(needs), gh: superseded.gh, today: '2026-11-04', quarantine: {}, report: notRed }), []);
  assert.deepEqual(superseded.writes(), []);
  const late = fakeGh({ issues, jobs, annotations: 'The job running on runner X has exceeded the maximum execution time of 40 minutes.' });
  const red = [];
  main({ env: env(needs), gh: late.gh, today: '2026-11-04', quarantine: {}, report: run => red.push(...run.red) });
  assert.match(late.calls.find(call => call.args[1] === 'edit').input, /Ran out of time/);
  assert.deepEqual(red.map(item => [item.job, item.check]), [['search-pages', 'The job']]);
});

test('creates the first issue and closes it by the number it was given', () => {
  const { gh, writes } = fakeGh({ issues: [] });
  main({ env: env(linksFailing([link('spx-br'), changed])), gh, today: '2026-11-04', quarantine: {}, report: notRed });
  assert.deepEqual(writes(), [['create', '--title'], ['close', '13']]);
});

test('fits a broad outage into an issue while retaining check history', () => {
  const failures = lines(Array.from({ length: 75 }, (_, i) => [link('carrier-' + i), changed.repeat(2)]));
  const jobs = Object.fromEntries(['adapters', 'tracking-links', 'help-pages'].map(job => [job, { result: 'failure', outputs: { failures } }]));
  const state = nextState(empty, jobs, '2026-11-15');
  const body = renderBody(state, '2026-11-15', runUrl);
  assert.ok(body.length <= 65_536);
  assert.deepEqual(readState(body), state);
  const second = plan({ issue: { state: 'CLOSED', body }, needs: jobs, today: '2026-11-16', runUrl });
  const actions = plan({ issue: { state: 'CLOSED', body: second[0].body }, needs: jobs, today: '2026-11-17', runUrl });
  assert.ok(actions.some(action => action.type === 'comment'));
  assert.ok(actions.every(action => !action.body || action.body.length <= 65_536));
});

test('starts an outage streak on the first timeout after a schema failure', () => {
  const schema = nextState(empty, linksFailing(['sample', changed]), '2026-11-01');
  const outage = nextState(schema, linksFailing(['sample', timeout]), '2026-11-15');
  assert.equal(sections(outage, '2026-11-15').longDown.length, 0);
  assert.equal(sections(outage, '2026-11-15').down[0].since, '2026-11-15');
});

test('reads a job whose checks exited with a failure but reported none as broken', () => {
  const crashed = nextState(empty, needsWith({ adapters: { result: 'success', outputs: { status: '1' } } }), '2026-11-04');
  assert.match(crashed.checks.adapters['The job'].reason, /Failed before reporting/);
  const reported = nextState(empty, needsWith({ adapters: { result: 'success', outputs: { status: '1', failures: lines([['A > b', changed]]) } } }), '2026-11-04');
  assert.deepEqual(Object.keys(reported.checks.adapters), ['A > b']);
  assert.deepEqual(nextState(empty, needsWith({ adapters: { result: 'success', outputs: { status: '0' } } }), '2026-11-04').checks, {});
});

test('turns red for a check asked about today or left for a week, and for a broken job, and stays green for the others', () => {
  const page = 'pages > a shows a field for the number';
  const state = {
    asked: { [`tracking-links\n${link('seur')}`]: '2026-11-04', [`tracking-links\n${link('ocs')}`]: '2026-11-01', [`tracking-links\n${link('gls')}`]: '2026-10-28',
      [`tracking-links\n${link('algerie-poste')}`]: '2026-11-04', [`search-pages\n${page}`]: '2026-10-26' },
    checks: {
      'tracking-links': {
        [link('seur')]: { reason: changed, down: false, since: '2026-11-02', last: '2026-11-04', days: 3 },
        [link('ocs')]: { reason: changed, down: false, since: '2026-10-30', last: '2026-11-04', days: 6 },
        [link('gls')]: { reason: changed, down: false, since: '2026-10-26', last: '2026-11-04', days: 10 },
        [link('spx-br')]: { reason: changed, down: false, since: '2026-11-03', last: '2026-11-04', days: 2 },
        [link('jcex')]: { reason: timeout, down: true, since: '2026-10-30', last: '2026-11-04', days: 6 },
        [link('algerie-poste')]: { reason: timeout, down: true, since: '2026-10-21', last: '2026-11-04', days: 15 },
      },
      // Monday's search pages, kept through the week while the weekly job is skipped.
      'search-pages': { [page]: { reason: changed, down: false, since: '2026-10-19', last: '2026-11-02', days: 3 } },
      adapters: { 'The job': { reason: 'Failed before reporting checks; see the run log.', down: false, since: '2026-11-04', last: '2026-11-04', days: 1 } },
    },
  };
  const names = ({ red, waiting }) => [red, waiting].map(items => items.map(item => item.check));
  assert.deepEqual(names(verdict(state, '2026-11-04')), [[link('gls'), link('seur'), link('algerie-poste'), 'The job'], [link('ocs')]]);
  const quarantine = { 'tracking-links': { [link('seur')]: 'The tracker asks for a CAPTCHA.', [link('gls')]: 'Down.', [link('algerie-poste')]: 'Down.' }, adapters: { 'A > gone': 'Down.' } };
  assert.deepEqual(names(verdict(state, '2026-11-04', quarantine)), [['The job'], [link('ocs')]]);
  assert.deepEqual(clearedQuarantine(state, quarantine).map(item => item.check), ['A > gone']);
});

test('is red the day a check starts to need a look, green while it is known, red again after a week or a new failure', () => {
  let body = '';
  const run = (today, failing = true, reason = changed) => {
    const { state, actions } = planRun({ issue: { number: '12', state: 'OPEN', body }, needs: failing ? linksFailing([link('seur'), reason]) : needsWith(), today, runUrl });
    body = actions[0].body;
    const { red, waiting } = verdict(state, today);
    return red.length ? 'red' : waiting.length ? 'waiting' : 'green';
  };
  const days = (from, to) => Array.from({ length: to - from + 1 }, (_, index) => `2026-11-${String(from + index).padStart(2, '0')}`);
  assert.deepEqual(days(1, 11).map(today => run(today)), ['green', 'green', 'red', ...Array(6).fill('waiting'), 'red', 'red']);
  // A second run on the day a check was asked about does not hide it.
  assert.equal(run('2026-11-12', false), 'green');
  assert.deepEqual(days(13, 15).map(today => run(today)), ['green', 'green', 'red']);
  assert.equal(run('2026-11-15'), 'red');
});

test('is red every day a job breaks', () => {
  let body = '';
  for (const today of ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']) {
    const { state, actions } = planRun({ issue: { number: '12', state: 'OPEN', body }, needs: needsWith({ 'tracking-links': { result: 'cancelled' } }), today, runUrl, timedOut: new Set(['tracking-links']) });
    body = actions[0].body;
    assert.deepEqual(verdict(state, today).red.map(item => [item.job, item.check]), [['tracking-links', 'The job']]);
  }
});

test('only lists the failures of a quiet job: no comment, no red run, no issue opened or held open for them', () => {
  const language = 'carrier links in another language > seur in fr';
  const wrong = 'Error: The link opens in another language (HTTP 200 at https://example.com/en/track)';
  const failed = failures => ({ result: 'success', outputs: { status: '1', failures: lines(failures) } });
  let body = '';
  const run = (state, today, needs) => {
    const planned = planRun({ issue: { number: '12', state, body }, needs, today, runUrl });
    body = planned.actions[0].body;
    notRed(verdict(planned.state, today));
    assert.deepEqual(verdict(planned.state, today).waiting, []);
    return planned.actions.map(action => action.type);
  };
  const languages = () => needsWith({ 'page-links': failed([[language, wrong]]) });
  assert.deepEqual(run('CLOSED', '2027-01-04', languages()), ['edit']);
  assert.match(body, /Failed lately/);
  assert.deepEqual(run('CLOSED', '2027-01-11', languages()), ['edit']);
  assert.match(body, /### Needs a look[\s\S]*seur in fr/);
  assert.deepEqual(run('OPEN', '2027-01-18', languages()), ['edit', 'close']);
  // A phone page is opened once a month, by a workflow of its own: one failure asks for a look, and the others' record stays.
  const phone = 'carrier links on a phone > ups';
  assert.deepEqual(run('OPEN', '2027-02-01', { 'phone-links': failed([[phone, wrong]]) }), ['edit', 'close']);
  assert.match(body, /### Needs a look[\s\S]*seur in fr[\s\S]*on a phone > ups/);
  // The day another check asks for a look, the comment names that one alone.
  for (const today of ['2027-02-02', '2027-02-03']) run('OPEN', today, linksFailing([link('seur'), changed]));
  const { state, actions } = planRun({ issue: { number: '12', state: 'OPEN', body }, needs: linksFailing([link('seur'), changed]), today: '2027-02-04', runUrl });
  assert.deepEqual(actions.map(action => action.type), ['edit', 'comment']);
  assert.doesNotMatch(actions[1].body, /carrier links/);
  assert.deepEqual(verdict(state, '2027-02-04').red.map(item => item.job), ['tracking-links']);
});

test('lists a quiet job that broke before it left a status, whatever its result says, without turning the run red', () => {
  for (const job of QUIET) {
    for (const broken of [{ result: 'success' }, { result: 'success', outputs: {} }, { result: 'success', outputs: { status: '' } }, { result: 'failure', outputs: {} }]) {
      const state = nextState(empty, needsWith({ [job]: broken }), '2027-01-04');
      assert.deepEqual(Object.keys(state.checks[job]), ['The job']);
      notRed(verdict(state, '2027-01-04'));
    }
    assert.deepEqual(nextState(empty, needsWith({ [job]: { result: 'success', outputs: { status: '0' } } }), '2027-01-04').checks, {});
    assert.deepEqual(nextState(empty, needsWith({ [job]: { result: 'skipped', outputs: {} } }), '2027-01-04').checks, {});
  }
});

test('names each job as its workflow does, and hands every one of them to the issue', () => {
  const workflow = name => fs.readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8');
  const daily = workflow('carrier-canary');
  const monthly = workflow('carrier-phone-links');
  for (const [job, name] of Object.entries(JOBS)) {
    const file = job === 'phone-links' ? monthly : daily;
    const parts = PARTS[job];
    assert.ok(file.includes(`\n  ${job}:\n    name: ${name}${parts ? ` (part \${{ matrix.part }} of ${parts})` : ''}\n`), job);
    if (parts) {
      const [text] = new RegExp(`\\n {2}${job}:\\n(?: {4}.*\\n)*`).exec(file);
      const numbers = Array.from({ length: parts }, (_, index) => index + 1);
      assert.ok(text.includes(`\n        part: [${numbers.join(', ')}]\n`), job);
      for (const part of numbers) for (const output of [`failures_${part}`, `status_${part}`]) assert.match(text, new RegExp(`\\n {6}${output}: \\$\\{\\{ steps\\.\\w+\\.outputs\\.${output} \\}\\}\\n`));
      assert.ok(text.includes(`\n          CANARY_PART: \${{ matrix.part }}/${parts}\n`), job);
      assert.ok(text.includes('echo "status_${{ matrix.part }}=$status"'), job);
    }
    assert.equal(new RegExp(`\\n {2}${job}:\\n(?: {4}.*\\n)*? {4}continue-on-error: true\\n`).test(file), QUIET.has(job), job);
  }
  assert.deepEqual(/\n {4}needs: \[gate, ([^\]]+)\]/.exec(daily)[1].split(', '), Object.keys(JOBS).filter(job => job !== 'phone-links'));
  assert.match(monthly, /\n {2}report:[\s\S]*\n {4}needs: phone-links\n/);
  assert.doesNotMatch(monthly, /--retry/);
});

test('takes what an older record had asked about as known since its last failure', () => {
  const checks = { 'tracking-links': { [link('seur')]: { reason: changed, down: false, since: '2026-12-21', last: '2026-12-24', days: 4 } } };
  const old = `<!-- canary-state\n${JSON.stringify({ checks, notified: [`tracking-links\n${link('seur')}`] })}\n-->`;
  assert.deepEqual(readState(old), { checks, asked: { [`tracking-links\n${link('seur')}`]: '2026-12-24' } });
  const { state, actions } = planRun({ issue: { number: '12', state: 'OPEN', body: old }, needs: linksFailing([link('seur'), changed]), today: '2026-12-25', runUrl });
  assert.deepEqual(actions.map(action => action.type), ['edit']);
  assert.deepEqual([verdict(state, '2026-12-25').red.length, verdict(state, '2026-12-31').red.length], [0, 0]);
});

test('keeps a quarantined check in the record, out of what needs a look, with its reason', () => {
  const quarantine = { 'tracking-links': { [link('seur')]: 'The tracker asks for a CAPTCHA before each lookup.' }, adapters: { 'A > passes': 'Down.' } };
  const day1 = plan({ issue: { number: '12', state: 'CLOSED', body: '' }, needs: linksFailing([link('seur'), changed]), today: '2026-11-04', runUrl, quarantine });
  const day2 = plan({ issue: { number: '12', state: 'CLOSED', body: day1[0].body }, needs: linksFailing([link('seur'), changed]), today: '2026-11-05', runUrl, quarantine });
  const day3 = plan({ issue: { number: '12', state: 'CLOSED', body: day2[0].body }, needs: linksFailing([link('seur'), changed]), today: '2026-11-06', runUrl, quarantine });
  assert.deepEqual(day3.map(action => action.type), ['edit']);
  const body = day3[0].body;
  assert.match(body, /^Nothing needs a look\./);
  assert.equal(readState(body).checks['tracking-links'][link('seur')].days, 3);
  assert.match(body, /<details><summary>Quarantined \(1\)<\/summary>[\s\S]*seur opens a tracking page`: `[^`]*` \(failing since 2026-11-04, on 3 days; quarantined: The tracker asks for a CAPTCHA before each lookup\.\)/);
  assert.match(body, /<details><summary>Quarantined checks that pass \(1\)<\/summary>[\s\S]*- `A > passes`\n/);
});

test('never counts a region-only check with no answer as a carrier down, and still asks about a changed page', () => {
  const state = { asked: { [`tracking-links\n${link('seur')}`]: '2026-11-04' }, checks: { 'tracking-links': {
    [link('algerie-poste')]: { reason: timeout, down: true, since: '2026-10-21', last: '2026-11-04', days: 15 },
    [link('seur')]: { reason: changed, down: false, since: '2026-11-02', last: '2026-11-04', days: 3 },
  } } };
  const region = { 'tracking-links': { [link('algerie-poste')]: 'Answers from Europe; GitHub\'s US runners get no answer.',
    [link('seur')]: 'Answers from Europe; GitHub\'s US runners get no answer.', [link('jcex')]: 'Answers from Europe; GitHub\'s US runners get no answer.' } };
  const groups = sections(state, '2026-11-04', {}, region);
  assert.deepEqual(groups.region.map(item => item.check), [link('algerie-poste')]);
  assert.deepEqual(groups.longDown, []);
  assert.deepEqual(groups.look.map(item => item.check), [link('seur')]);
  assert.deepEqual(redChecks(state, '2026-11-04', {}, region).map(item => item.check), [link('seur')]);
  assert.deepEqual(clearedQuarantine(state, {}, region).map(item => [item.check, item.regionOnly]), [[link('jcex'), true]]);
  const body = renderBody(state, '2026-11-04', runUrl, {}, region);
  assert.match(body, /<details><summary>No answer from the runner only \(1\)<\/summary>[\s\S]*algerie-poste opens a tracking page`: `TimeoutError[^`\n]*` \(failing since 2026-10-21, on 15 days; region-only: Answers from Europe; GitHub's US runners get no answer\.\)/);
  assert.match(body, /<details><summary>Quarantined checks that pass \(1\)<\/summary>[\s\S]*- `[^`]*jcex opens a tracking page` \(region-only\)\n/);
  assert.doesNotMatch(body, /Carrier down/);
});

test('lists a check as region-only with a reason, and never beside a quarantine', () => {
  const quarantine = readQuarantine();
  for (const [job, checks] of Object.entries(readQuarantine(new URL('./canary-region.json', import.meta.url)))) {
    assert.ok(Object.hasOwn(JOBS, job), job);
    for (const [check, reason] of Object.entries(checks)) {
      assert.match(reason, /^\S.{20,}\.$/s, check);
      assert.equal(quarantine[job]?.[check], undefined, check);
    }
  }
});

test('quarantines only checks with a reason', () => {
  for (const [job, checks] of Object.entries(readQuarantine())) {
    assert.ok(Object.hasOwn(JOBS, job), job);
    for (const [check, reason] of Object.entries(checks)) assert.match(reason, /^\S.{20,}\.$/s, check);
  }
});

test('says in every run how many checks are open and how many the lists set aside', () => {
  const quarantine = { 'tracking-links': { [link('seur')]: 'The tracker asks for a CAPTCHA.' }, adapters: { 'A > passes': 'Down.' } };
  const region = { 'tracking-links': { [link('jcex')]: 'Answers from Europe.' } };
  const needs = linksFailing([link('seur'), changed], [link('jcex'), timeout], [link('ocs'), changed], [link('gls'), timeout]);
  const { state, actions } = planRun({ issue: null, needs, today: '2026-11-04', runUrl, quarantine, region, lookAgain: '2026-12-01' });
  assert.deepEqual(tally(state, '2026-11-04', quarantine, region), { open: 2, look: 0, setAside: 3, failing: 2 });
  const line = 'Open: 2 failing checks, 0 of them to look at. Set aside: 3 known failures, 2 of them failing at their last run, to go through again on 2026-12-01.';
  assert.equal(countLine(tally(state, '2026-11-04', quarantine, region), '2026-12-01'), line);
  assert.ok(actions[0].body.includes(`\n${line}\n`));
  const said = [];
  main({ env: { GH_REPO: 'example/carriers', RUN_ID: '100', RUN_URL: runUrl, NEEDS: JSON.stringify(needs) }, gh: args => args[0] === 'api' ? '[]' : 'https://github.com/example/carriers/issues/12',
    today: '2026-11-04', quarantine, region, lookAgain: '2026-12-01', report: (_verdict, _env, ...text) => said.push(...text) });
  assert.deepEqual(said, [line, runLine(state, '2026-11-04')]);
});

test('ends every run with what failed in it, and names our own tests among the failures', () => {
  const failures = [
    '- `A > reads`: UpstreamNetworkError: A is unreachable',
    '- `B > reads an unknown number as not found`: AssertionError: expected UpstreamNetworkError: B is un… { …(6) } to match object { kind: \'not_found\' }',
    '- `C > reads an unknown number as not found`: AssertionError: expected UpstreamHttpError: C returned HTTP… { …(7) } to match object { kind: \'not_found\' }',
    '- `D > reads`: NotFoundError: D could not locate the shipment',
    '- `E > reads`: AssertionError: expected { status: \'delivered\', …(10) } to not have property "receiver_address"',
  ].join('\n');
  const needs = needsWith({ adapters: { result: 'success', outputs: { status: '1', failures } } });
  const { state } = planRun({ issue: null, needs, today: '2026-11-04', runUrl });
  assert.equal(runLine(state, '2026-11-04'), 'Failed in this run: 5 checks. No answer from the site: 2. Another answer than expected: 2. Our own test refused what our code read: 1 (E > reads).');
  // A job that did not run today keeps its record, and says nothing about today.
  assert.equal(runLine(state, '2026-11-05'), 'Failed in this run: 0 checks. No answer from the site: 0. Another answer than expected: 0. Our own test refused what our code read: 0.');
});

test('asks for the lists to be gone through once their day comes, until the next day is set', () => {
  let issue = { number: '12', state: 'CLOSED', body: '' };
  const run = (today, lookAgain) => {
    const { state, actions } = planRun({ issue, needs: needsWith(), today, runUrl, lookAgain });
    const types = actions.map(action => action.type);
    issue = { ...issue, body: actions[0].body, state: types.includes('reopen') ? 'OPEN' : types.includes('close') ? 'CLOSED' : issue.state };
    const { red, waiting } = verdict(state, today);
    return [types.join(' '), red.length ? 'red' : waiting.length ? 'waiting' : 'green'];
  };
  assert.deepEqual(run('2026-11-30', '2026-12-01'), ['edit', 'green']);
  // The day itself had no run: the next one asks.
  assert.deepEqual(run('2026-12-02', '2026-12-01'), ['edit reopen comment', 'red']);
  assert.match(issue.body, /### Go through the set-aside checks/);
  assert.doesNotMatch(issue.body, /Nothing needs a look/);
  assert.deepEqual(run('2026-12-03', '2026-12-01'), ['edit', 'waiting']);
  assert.deepEqual(run('2026-12-09', '2026-12-01'), ['edit', 'red']);
  assert.deepEqual(run('2026-12-10', '2027-01-04'), ['edit close', 'green']);
});

test('names the day the lists are gone through again', () => {
  assert.match(readLookAgain(), /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(Object.hasOwn(readQuarantine(), 'lookAgain'), false);
});

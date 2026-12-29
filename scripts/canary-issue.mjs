import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';

// The carrier canary's issue and the run's result. Hundreds of live checks
// against carriers' own sites never all pass on the same day, so the issue
// does not track every failure: it keeps a record of each failing check in its
// body, and asks for attention only for a check that keeps failing on a page
// that answers, or for a carrier that has not answered for two weeks. A carrier
// that is down needs no change here until then; a check that failed once is
// listed and left. A check that fails on the carrier's side for a known reason
// is quarantined in canary-quarantine.json: still run and recorded, it asks for
// nothing. A check that gets no answer from GitHub's runners while its page
// answers elsewhere is listed in canary-region.json: its no-answer days are
// shown apart and never count as a carrier down, but a page that answers and
// changed still asks for a look. Both lists are gone through again on the day
// canary-quarantine.json's `lookAgain` names, which asks for a look like a check,
// and every run says how many checks are open and how many the lists set aside.
// The issue is the list of what is left to do;
// the run's colour says whether something calls for someone today: a check that
// started to need a look, one nobody dealt with for a week, or a job that broke.
// With thousands of checks some always wait for a look, and a run that stays red
// for them hid a job that ran out of time twelve days in a row. The quiet jobs
// below are only listed: whoever works through the issue finds them there. Runs
// in the report job with no dependencies installed.

/** Canary jobs, by their key in the workflow, with their names. */
export const JOBS = {
  probe: 'Public carrier reachability',
  adapters: 'Carrier adapters with synthetic numbers',
  'tracking-links': 'Rendered UI tracking links',
  'search-pages': 'Carrier search pages at phone size',
  'help-pages': 'Carrier help pages',
  'page-links': 'Carrier links in the reader\'s language',
  'phone-links': 'Carrier links on a phone',
};
/** Jobs the workflow splits over several runners: part 1 leaves its results as `failures_1` and `status_1`. */
export const PARTS = { 'search-pages': 2 };
/**
 * Jobs whose failures only stand in the issue's body: they send no comment, neither open nor hold open the issue, and never
 * turn a run red. A page in the wrong language or cramped on a phone can wait for the next look at the list.
 */
export const QUIET = new Set(['page-links', 'phone-links']);
export const TITLE = 'Daily carrier canary failures';
/** A carrier down this many days is asked about: keep checking it or not. */
export const LONG_DOWN_DAYS = 14;
/** Days in a row a daily check fails before it needs a look: over half of those that fail two days pass on the third. */
const LOOK_DAYS = { default: 3, probe: 2, 'search-pages': 2, 'help-pages': 2, 'page-links': 2, 'phone-links': 1 };
/** A check that waits this many days for its look turns the run red again. */
export const OVERDUE_DAYS = 7;
// Help pages and languages are checked once a week and phone pages once a month, so two runs in a row without an answer ask too.
const LONG_DOWN = { 'help-pages': 7, 'page-links': 7, 'phone-links': 28 };
// More failures than this in one job is the runner's network, not the carriers.
// Thousands of tracking links, search pages and help pages always count more
// broken pages than the adapters count failing lookups. Quarantined checks fail
// every day, so they do not count.
const MASS_FAILURE = { default: 80, 'tracking-links': 250, 'search-pages': 250, 'help-pages': 250, 'phone-links': 250 };
// GitHub refuses an issue body over 65,536 characters.
const BODY_LIMIT = 65_000;
const STATE = /<!-- canary-state\n([\s\S]*?)\n-->/;
// The carrier's site gave no answer, or a server error: timeouts, refused,
// reset or unresolved connections, certificate failures and 5xx statuses.
const DOWN = [
  /\bTimeoutError\b|\bTimeout \d+ms exceeded\b|\btimed out\b/i,
  /net::ERR_(?:CONNECTION|NAME|ADDRESS|TIMED_OUT|EMPTY_RESPONSE|SSL|CERT|HTTP2|QUIC|NETWORK|SOCKET|TUNNEL)/,
  /\bwith HTTP 5\d\d\b|\breturned HTTP 5\d\d\b|^HTTP 5\d\d$| · HTTP 5\d\d\b/,
  // The probe found a server's own error page behind another status.
  /^HTTP \d{3}, an error page: 5\d\d\b/,
  /\bUpstreamNetworkError\b|\bBudgetExceededError\b/,
  // The reachability probe names only the error of a request that got no answer.
  /^[A-Za-z]*Error$/,
  // A lookup whose every source failed to answer or ran out of time. A refused request is a transport failure
  // too; the carrier's not-found check, which names its error, tells the two apart.
  /^TrackingError: .* · sources: [^ ,]+ (?:transport|budget)(?:, [^ ,]+ (?:transport|budget))*$/,
];

export function carrierDown(reason) {
  return DOWN.some(pattern => pattern.test(reason));
}

/** The `- \`check\`: reason` lines a canary job reports as its `failures` output. */
export function parseFailures(text) {
  const failures = [];
  for (const line of String(text ?? '').split('\n')) {
    const match = /^- `([^`]+)`: (.*)$/.exec(line);
    if (match) failures.push({ check: match[1], reason: match[2] });
  }
  return failures;
}

/** The record in the issue's body: the failing checks, and the day each one that needs a look was asked about. */
export function readState(body) {
  const match = STATE.exec(body ?? '');
  if (!match) return { checks: {}, asked: {} };
  try {
    const state = JSON.parse(match[1].startsWith('z:')
      ? inflateRawSync(Buffer.from(match[1].slice(2), 'base64'), { maxOutputLength: 8 * 1024 * 1024 }).toString() : match[1]);
    const checks = state.checks ?? {};
    // Until 24 December 2026 the record listed what it had asked about without the day.
    const asked = state.asked ?? Object.fromEntries((state.notified ?? []).map(key => {
      const [job, check] = key.split('\n');
      return [key, checks[job]?.[check]?.last];
    }));
    return { checks, asked };
  } catch {
    return { checks: {}, asked: {} };
  }
}

function daysBetween(from, to) {
  return Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
}

function failing(previous, reason, today) {
  const down = carrierDown(reason);
  if (previous?.down !== down) previous = undefined;
  const days = !previous ? 1 : previous.last === today ? previous.days : previous.days + 1;
  return { reason, down, since: previous?.since ?? today, last: today, days };
}

/**
 * What a job reported. The parts of a split job count together, and only when every one of them finished, with its status and
 * the checks behind a failure: a list missing one part's checks would clear them as passed.
 */
function reported(job, { result, outputs } = {}) {
  if (!PARTS[job]) return outputs;
  const parts = Array.from({ length: PARTS[job] }, (_, index) => index + 1);
  const [statuses, failures] = ['status', 'failures'].map(name => parts.map(part => outputs?.[`${name}_${part}`] ?? ''));
  const finished = statuses.every((status, index) => status === '0' || (status && failures[index]));
  if (!finished) return { status: result === 'success' ? 'none' : undefined };
  return { status: statuses.find(status => status !== '0') ?? '0', failures: failures.join('\n') };
}

/**
 * Merges a run into the record. A job that reported replaces its checks: those
 * it no longer lists passed. A job that was skipped, ran out of time or failed
 * before reporting keeps its record, since it says nothing about them; the
 * last two become a failure of the job itself. `timedOut` holds the keys of
 * jobs that ran out of time; `quarantine` is canary-quarantine.json and
 * `region` canary-region.json.
 */
export function nextState(previous, needs, today, timedOut = new Set(), quarantine = {}, region = {}) {
  const checks = {};
  for (const job of Object.keys(JOBS)) {
    const recorded = previous.checks[job] ?? {};
    const { result } = needs[job] ?? {};
    const outputs = reported(job, needs[job]);
    const failures = parseFailures(outputs?.failures);
    const counted = failures.filter(({ check }) => !quarantine[job]?.[check] && !region[job]?.[check]).length;
    // On main a job's checks leave it green, and the exit status of its checks says whether they failed.
    // A quiet job may fail without failing its run, so it counts as done only when it left that status.
    const status = outputs?.status || (QUIET.has(job) && result === 'success' ? 'none' : '0');
    const failed = result === 'failure' || status !== '0';
    let jobFailure;
    if (result === 'cancelled' && timedOut.has(job)) jobFailure = 'Ran out of time before reporting checks; see the run log.';
    else if (failed && !failures.length) jobFailure = 'Failed before reporting checks; see the run log.';
    else if (counted > (MASS_FAILURE[job] ?? MASS_FAILURE.default)) jobFailure = `${counted} checks failed at once, besides the quarantined and region-only ones, which points at the runner's network; see the run log.`;
    if (jobFailure || !['success', 'failure'].includes(result)) {
      checks[job] = { ...recorded };
      delete checks[job]['The job'];
      if (jobFailure) checks[job]['The job'] = failing(recorded['The job'], jobFailure, today);
    } else {
      checks[job] = Object.fromEntries(failures.map(({ check, reason }) => [check, failing(recorded[check], reason, today)]));
    }
    if (!Object.keys(checks[job]).length) delete checks[job];
  }
  return { checks, asked: previous.asked };
}

const QUARANTINE = new URL('./canary-quarantine.json', import.meta.url);
/** Under this in the record's `asked`: the day both lists came due, by their `lookAgain`. */
const LISTS = 'lists';

/**
 * The quarantine: for each job, the checks known to fail on the carrier's side, each with the
 * reason it is left alone. canary-region.json has the same shape.
 */
export function readQuarantine(file = QUARANTINE) {
  const lists = JSON.parse(fs.readFileSync(file, 'utf8'));
  return Object.fromEntries(Object.entries(lists).filter(([job]) => job !== 'lookAgain'));
}

/** The day somebody goes through both lists again, takes off what passes and sets the next day. */
export function readLookAgain(file = QUARANTINE) {
  return JSON.parse(fs.readFileSync(file, 'utf8')).lookAgain;
}

/** How many checks are open, how many of them need a look, and how many the two lists set aside. */
export function tally(state, today, quarantine = {}, region = {}) {
  const groups = sections(state, today, quarantine, region);
  const listed = (list) => Object.values(list).reduce((sum, checks) => sum + Object.keys(checks).length, 0);
  const look = groups.look.length + groups.longDown.length;
  return { open: look + groups.down.length + groups.recent.length, look,
    setAside: listed(quarantine) + listed(region), failing: groups.quarantined.length + groups.region.length };
}

/** `tally` as the sentence every run prints and the issue opens with. */
export function countLine({ open, look, setAside, failing }, lookAgain) {
  return `Open: ${open} failing checks, ${look} of them to look at. Set aside: ${setAside} known failures, ${failing} of them failing at their last run`
    + `${lookAgain ? `, to go through again on ${lookAgain}` : ''}.`;
}

// A lookup came back and our own test did not accept what our code read from it: the first place to look is the test. An
// assertion about an error instead says how the site answered.
const OWN_TEST = /^AssertionError: (?!expected \w*Error\b)/;

/**
 * What failed in this run, set-aside checks included, as the last line it prints: the jobs themselves stay green, so that small
 * sites that don't answer turn nothing red, and without this line a test of ours that is out of date looks like one of them.
 */
export function runLine(state, today) {
  const failed = Object.entries(state.checks).flatMap(([job, checks]) => Object.entries(checks)
    .filter(([check, entry]) => entry.last === today && check !== 'The job').map(([check, entry]) => ({ job, check, ...entry })));
  const down = failed.filter(item => item.down);
  const own = failed.filter(item => !item.down && item.job === 'adapters' && OWN_TEST.test(item.reason));
  return `Failed in this run: ${failed.length} checks. No answer from the site: ${down.length}. Another answer than expected: ${failed.length - down.length - own.length}. `
    + `Our own test refused what our code read: ${own.length}${own.length ? ` (${own.map(item => item.check).join('; ')})` : ''}.`;
}

/** What each recorded failure is, as of today. */
export function sections(state, today, quarantine = {}, region = {}) {
  const groups = { look: [], longDown: [], down: [], recent: [], region: [], quarantined: [] };
  for (const [job, checks] of Object.entries(state.checks)) {
    for (const [check, entry] of Object.entries(checks)) {
      const key = `${job}\n${check}`;
      const item = { key, job, check, ...entry, asked: state.asked[key] };
      const why = quarantine[job]?.[check];
      if (why) groups.quarantined.push({ ...item, quarantine: why });
      else if (entry.down && region[job]?.[check]) groups.region.push({ ...item, regionOnly: region[job][check] });
      // Up to its last failure: a job that did not run, or did not finish, says nothing about the days since.
      else if (entry.down) groups[entry.days >= 2 && daysBetween(entry.since, entry.last) >= (LONG_DOWN[job] ?? LONG_DOWN_DAYS) ? 'longDown' : 'down'].push(item);
      else groups[entry.days >= (LOOK_DAYS[job] ?? LOOK_DAYS.default) ? 'look' : 'recent'].push(item);
    }
  }
  for (const group of Object.values(groups)) group.sort((a, b) => a.since.localeCompare(b.since) || a.key.localeCompare(b.key));
  return groups;
}

const HEADINGS = {
  look: ['Needs a look', 'Failed three days in a row, in two weekly runs in a row or in the monthly one, on a page or service that answers: the carrier changed something, or the code did.'],
  longDown: ['Carrier down for two weeks', `No answer, or server errors, for ${LONG_DOWN_DAYS} days or more, or in two runs in a row for a help page, a language or a phone page: decide whether to keep checking it, or linking it.`],
  down: ['Carrier down', 'No answer, or server errors, for less than two weeks so far.'],
  recent: ['Failed lately', 'Failed on one or two days so far, or in one weekly run: most of these pass again by themselves.'],
  region: ['No answer from the runner only', 'No answer from GitHub\'s runners, while the page answers elsewhere, as scripts/canary-region.json lists: still checked, they need no look.'],
  quarantined: ['Quarantined', 'Known to fail on the carrier\'s side, for the reason given in scripts/canary-quarantine.json: still checked, they need no look.'],
  cleared: ['Quarantined checks that pass', 'Passed in their job\'s last run: take them off scripts/canary-quarantine.json, or scripts/canary-region.json for those marked region-only.'],
};

/**
 * What this run says about its own checks. `red` turns it red: a check asked about today or left
 * for a week, and a job that failed or ran out of time before reporting, or reported a flood.
 * `waiting` leaves it green: a check asked about on an earlier day of the last week.
 */
export function verdict(state, today, quarantine = {}, region = {}) {
  const { look, longDown, down, recent } = sections(state, today, quarantine, region);
  const run = [...look, ...longDown, ...down, ...recent].filter(item => item.last === today && !QUIET.has(item.job));
  const lists = Object.entries(state.asked).filter(([key]) => key.startsWith(`${LISTS}\n`))
    .map(([key, asked]) => ({ key, job: LISTS, check: 'The set-aside checks', asked, last: today }));
  run.push(...lists);
  const isRed = item => item.check === 'The job'
    || (item.asked && (item.asked === today || daysBetween(item.asked, today) >= OVERDUE_DAYS));
  return { red: run.filter(isRed), waiting: run.filter(item => item.asked && !isRed(item)) };
}

/** Quarantined and region-only checks with no failure on record: their job's last run passed them. */
export function clearedQuarantine(state, quarantine = {}, region = {}) {
  const passed = (list, more) => Object.entries(list).flatMap(([job, checks]) => Object.keys(checks)
    .filter(check => !state.checks[job]?.[check])
    .map(check => ({ key: `${job}\n${check}`, job, check, ...more })));
  return [...passed(quarantine, {}), ...passed(region, { regionOnly: true })];
}

/**
 * A reason as a code span. A carrier's page title or an error can hold a link, an image, an
 * @mention, an issue reference or a `<` that opens an HTML comment; inside the span GitHub
 * renders none of them. Its table escape is undone, and a backtick, which would end the span,
 * becomes a quote.
 */
function codeSpan(reason) {
  const text = String(reason).replace(/\\\|/g, '|').replace(/`/g, "'").trim();
  return text ? `\`${text}\`` : '';
}

function list(items, withReasons = true) {
  const lines = [];
  for (const job of Object.keys(JOBS)) {
    const own = items.filter(item => item.job === job);
    if (!own.length) continue;
    lines.push(`#### ${JOBS[job]}`, '');
    for (const item of own) {
      if (!item.last) {
        lines.push(`- \`${item.check}\`${item.regionOnly ? ' (region-only)' : ''}`);
        continue;
      }
      const record = item.days > 1 ? `failing since ${item.since}, on ${item.days} days` : `failed ${item.last}`;
      const asked = item.asked ? `; asked about ${item.asked}` : '';
      const held = item.quarantine ? `; quarantined: ${item.quarantine}` : item.regionOnly ? `; region-only: ${item.regionOnly}` : '';
      lines.push(`- \`${item.check}\`${withReasons ? `: ${codeSpan(item.reason)}` : ''} (${record}${asked}${held})`);
    }
    lines.push('');
  }
  return lines;
}

function section(group, items, { collapsed = false, withReasons = true } = {}) {
  if (!items.length) return [];
  const [heading, meaning] = HEADINGS[group];
  if (!collapsed) return [`### ${heading}`, '', meaning, '', ...list(items, withReasons)];
  return [`<details><summary>${heading} (${items.length})</summary>`, '', meaning, '', ...list(items, withReasons), '</details>', ''];
}

function serialize(state) {
  // Angle brackets are escaped so that no check or reason can end the comment or open another.
  return `<!-- canary-state\n${JSON.stringify(state).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')}\n-->`;
}

/** What the issue asks once both lists are due. */
const listsDue = (lookAgain) => ['### Go through the set-aside checks', '',
  `Due since ${lookAgain}: take off scripts/canary-quarantine.json and scripts/canary-region.json what passes, see whether the other reasons still hold, then set the next \`lookAgain\`.`, ''];

export function renderBody(state, today, runUrl, quarantine = {}, region = {}, lookAgain = undefined) {
  const groups = sections(state, today, quarantine, region);
  const cleared = clearedQuarantine(state, quarantine, region);
  const due = lookAgain && today >= lookAgain;
  const head = [...groups.look.length || groups.longDown.length || due ? [] : ['Nothing needs a look.', ''],
    countLine(tally(state, today, quarantine, region), lookAgain), '', ...due ? listsDue(lookAgain) : []];
  const visible = (withReasons) => [...head,
    ...section('look', groups.look, { withReasons }), ...section('longDown', groups.longDown, { withReasons }),
    ...section('cleared', cleared, { collapsed: true }),
    ...section('down', groups.down, { collapsed: true, withReasons }), ...section('recent', groups.recent, { collapsed: true, withReasons }),
    ...section('region', groups.region, { collapsed: true, withReasons }),
    ...section('quarantined', groups.quarantined, { collapsed: true, withReasons }),
    `Run: ${runUrl}`, ''].join('\n');
  const body = visible(true) + '\n' + serialize(state);
  // A runner-wide bad day can list too much: the record matters more than the reasons.
  if (body.length <= BODY_LIMIT) return body;
  const summary = Object.entries(groups).filter(([, items]) => items.length)
    .map(([group, items]) => `${HEADINGS[group][0]}: ${items.length}`).join('\n');
  const compact = (record) => {
    const json = JSON.stringify(record);
    if (Buffer.byteLength(json) > 8 * 1024 * 1024) return '';
    const encoded = deflateRawSync(json).toString('base64');
    const recordText = `<!-- canary-state\nz:${encoded}\n-->`;
    const listed = visible(false) + '\n' + recordText;
    if (listed.length <= BODY_LIMIT) return listed;
    return `${summary}\nRun: ${runUrl}\n\n${recordText}`;
  };
  const packed = compact(state);
  if (packed && packed.length <= BODY_LIMIT) return packed;
  const checks = Object.fromEntries(Object.entries(state.checks).map(([job, entries]) => [job,
    Object.fromEntries(Object.entries(entries).map(([check, entry]) => [check, { ...entry, reason: '' }]))]));
  const counts = compact({ ...state, checks });
  if (counts && counts.length <= BODY_LIMIT) return counts;
  return `${summary}\nCheck history exceeded the issue limit. See the run log.\n${runUrl}`.slice(0, BODY_LIMIT);
}

/** The issue writes for this run, given the canary issue as it stands, if any, and the record they leave. */
export function plan({ issue, needs, today, runUrl, timedOut, quarantine = {}, region = {}, lookAgain = undefined }) {
  const state = nextState(readState(issue?.body), needs, today, timedOut, quarantine, region);
  const known = state.asked;
  const { look, longDown } = sections(state, today, quarantine, region);
  // A check that passed and fails again is asked about again.
  const lists = lookAgain && today >= lookAgain ? `${LISTS}\n${lookAgain}` : undefined;
  state.asked = Object.fromEntries([...look.map(({ key }) => key), ...longDown.map(({ key }) => key), ...lists ? [lists] : []]
    .map(key => [key, known[key] ?? today]));
  const groups = sections(state, today, quarantine, region);
  const actionable = [...groups.look, ...groups.longDown].filter(item => !QUIET.has(item.job));
  const fresh = actionable.filter(item => !known[item.key]);
  const listsFresh = lists && !known[lists];
  const waits = actionable.length || lists;
  const body = renderBody(state, today, runUrl, quarantine, region, lookAgain);
  const details = [...listsFresh ? listsDue(lookAgain) : [], ...section('look', fresh.filter(item => !item.down)), ...section('longDown', fresh.filter(item => item.down)), `Run: ${runUrl}`].join('\n');
  const notice = details.length <= BODY_LIMIT ? details : `${fresh.length} new failures need attention. See the issue body and run log.\n${runUrl}`.slice(0, BODY_LIMIT);
  const actions = [];
  if (!issue) {
    // The record has to live somewhere, even when nothing needs a look yet.
    if (!Object.keys(state.checks).length) return { state, actions };
    actions.push({ type: 'create', body });
    if (!waits) actions.push({ type: 'close', comment: `Nothing needs a look: ${runUrl}` });
    return { state, actions };
  }
  actions.push({ type: 'edit', body });
  if (issue.state === 'OPEN' && !waits) actions.push({ type: 'close', comment: `Nothing needs a look: ${runUrl}` });
  else if (issue.state !== 'OPEN' && waits) actions.push({ type: 'reopen' }, { type: 'comment', body: notice });
  else if (issue.state === 'OPEN' && (fresh.length || listsFresh)) actions.push({ type: 'comment', body: notice });
  return { state, actions };
}

function defaultGh(args, input) {
  return execFileSync('gh', args, { encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'inherit'] });
}

/** Jobs that ran out of time, or null when a cancelled job was superseded instead. */
function timedOutJobs(gh, repo, runId, needs) {
  const cancelled = Object.keys(JOBS).filter(job => needs[job]?.result === 'cancelled');
  if (!cancelled.length) return new Set();
  const jobs = gh(['api', `repos/${repo}/actions/runs/${runId}/jobs`, '--paginate', '--jq', '.jobs[] | "\\(.id) \\(.conclusion) \\(.name)"'])
    .split('\n').map(line => /^(\d+) (\S+) (.+)$/.exec(line)).filter(Boolean).map(([, id, conclusion, name]) => ({ id, conclusion, name }));
  const timedOut = new Set();
  for (const job of cancelled) {
    // GitHub lists each part of a split job.
    const runs = jobs.filter(item => (PARTS[job] ? item.name.startsWith(`${JOBS[job]} (`) : item.name === JOBS[job]) && item.conclusion === 'cancelled');
    // A job that runs out of time ends cancelled, like the jobs of a
    // superseded run; only its annotation tells them apart.
    const late = runs.some(run => /exceeded the maximum execution time/
      .test(gh(['api', `repos/${repo}/check-runs/${run.id}/annotations`, '--jq', '.[].message'])));
    if (!late) return null;
    timedOut.add(job);
  }
  return timedOut;
}

/** Says in the run itself how many checks are open and set aside, what turned it red, what still waits for a look and what failed today, and fails the step when it is red. */
function reportRun({ red, waiting }, env, line, last) {
  const lines = (items) => items.map(item => `- ${JOBS[item.job] ?? 'Lists of known failures'}: \`${item.check}\`${item.asked ? ` (asked about ${item.asked})` : ''}`);
  console.log(`::notice::${line}`);
  const summary = [line, '', last, '',
    ...red.length ? ['### The canary is red', '', `These checks started to need a look or have waited for ${OVERDUE_DAYS} days or more, or these jobs broke:`, '', ...lines(red), ''] : [],
    ...waiting.length ? ['### Still waiting for a look', '', 'Asked about on an earlier day, in the canary issue:', '', ...lines(waiting), ''] : [],
  ].join('\n');
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  if (waiting.length) console.log(`::warning::${waiting.length} canary checks asked about earlier still need a look; see the canary issue.`);
  if (red.length) {
    console.log(`::error::${red.length} canary checks started to need a look, have waited for ${OVERDUE_DAYS} days or are jobs that broke; see the job summary and the canary issue.`);
    process.exitCode = 1;
  }
  console.log(`::notice::${last}`);
}

export function main({ env = process.env, gh = defaultGh, today = new Date().toISOString().slice(0, 10),
  quarantine = readQuarantine(), region = readQuarantine(new URL('./canary-region.json', import.meta.url)), lookAgain = readLookAgain(), report = reportRun } = {}) {
  const repo = env.GH_REPO;
  const needs = JSON.parse(env.NEEDS);
  const timedOut = timedOutJobs(gh, repo, env.RUN_ID, needs);
  // A superseded run says nothing about carrier health.
  if (!timedOut) return [];
  // The issues this workflow opened, an open one before any closed one. Not a
  // search: the search index once missed the open issue, and a second one was
  // opened beside it. A failed listing ends the step instead of opening another.
  let found;
  for (let page = 1; ; page++) {
    const issues = JSON.parse(gh(['api', '-X', 'GET', `repos/${repo}/issues`, '-f', 'state=all', '-f', 'creator=github-actions[bot]',
      '-F', 'per_page=100', '-F', `page=${page}`]));
    const matches = issues.filter(item => item.title === TITLE && !item.pull_request);
    found = matches.find(item => item.state === 'open') ?? found ?? matches[0];
    if (found?.state === 'open' || issues.length < 100) break;
  }
  const issue = found ? { number: String(found.number), state: found.state.toUpperCase(), body: found.body ?? '' } : null;
  const { state, actions } = plan({ issue, needs, today, runUrl: env.RUN_URL, timedOut, quarantine, region, lookAgain });
  let number = issue?.number;
  for (const action of actions) {
    if (action.type === 'create') number = gh(['issue', 'create', '--title', TITLE, '--body-file', '-'], action.body).trim().split('/').pop();
    else if (action.type === 'edit') gh(['issue', 'edit', number, '--body-file', '-'], action.body);
    else if (action.type === 'comment') gh(['issue', 'comment', number, '--body-file', '-'], action.body);
    else if (action.type === 'close') gh(['issue', 'close', number, '--comment', action.comment]);
    else if (action.type === 'reopen') gh(['issue', 'reopen', number]);
  }
  report(verdict(state, today, quarantine, region), env, countLine(tally(state, today, quarantine, region), lookAgain), runLine(state, today));
  return actions;
}

const executable = process.argv[1] ? pathToFileURL(process.argv[1]).href : '';
if (import.meta.url === executable) main();

import fs from 'node:fs';
import { randomUUID } from 'node:crypto';

// Daily carrier canary reporting for GitHub Actions. Every failed or
// inconclusive live check is listed with its reason in the job summary, and
// failures become the `failures` step output read by the issue job. Outside
// Actions (no GITHUB_STEP_SUMMARY or GITHUB_OUTPUT) nothing is written.

// An address's query or fragment can carry a session or challenge token, and these lines are published.
const ADDRESS_TAIL = /(\b[a-z][a-z\d+.-]*:\/\/[^\s?#]*)[?#][^\s"']*/gi;

function cell(text) {
  return String(text).replace(/\s+/g, ' ').replace(ADDRESS_TAIL, '$1').replace(/\|/g, '\\|').replace(/`/g, "'").trim().slice(0, 240);
}

/**
 * A cell's text as a code span, in which GitHub renders no link, image, mention or issue
 * reference; `cell` leaves it no backtick to end the span early.
 */
function code(text) {
  return text ? `\`${text}\`` : '';
}

/**
 * `CANARY_PART`, "1/2" for the first of two runners sharing a job's checks, names that part's own output,
 * since GitHub keeps one value of an output for the whole matrix.
 * @param {{ title: string, totals: string, rows: { result: 'failed' | 'unverified', check: string, reason: string }[] }} report
 * @param {Record<string, string | undefined>} [env]
 */
export function writeCanaryReport({ title, totals, rows }, env = process.env) {
  if (env.GITHUB_STEP_SUMMARY) {
    let summary = `### ${title}\n\n${totals}\n`;
    if (rows.length) {
      summary += '\n| Result | Check | Reason |\n| --- | --- | --- |\n';
      for (const row of rows) {
        summary += `| ${row.result === 'failed' ? '❌ failed' : '⚠️ unverified'} | ${cell(row.check)} | ${code(cell(row.reason))} |\n`;
      }
    }
    fs.appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  }
  const failures = rows.filter((row) => row.result === 'failed');
  if (env.GITHUB_OUTPUT && failures.length) {
    const delimiter = `EOF_${randomUUID()}`;
    const lines = failures.map((row) => `- \`${cell(row.check)}\`: ${cell(row.reason)}`);
    const part = env.CANARY_PART ? `_${env.CANARY_PART.split('/')[0]}` : '';
    fs.appendFileSync(env.GITHUB_OUTPUT, `failures${part}<<${delimiter}\n${lines.join('\n')}\n${delimiter}\n`);
  }
}

/**
 * Vitest reporter for the live carrier suites. A skip with a note (bot
 * protection, an unsolved challenge) is inconclusive, not a pass, so it is
 * listed; a skip without one is a check gated on private input or a solver.
 */
export default class CanaryReporter {
  /** @param {ReadonlyArray<import('vitest/node').TestModule>} testModules */
  onTestRunEnd(testModules, unhandledErrors) {
    /** @type {{ result: 'failed' | 'unverified', check: string, reason: string }[]} */
    const rows = [];
    let passed = 0;
    let gated = 0;
    // An assertion on a lookup's promise names the lookup's own error only in
    // its cause, past the point where the message shortens it.
    // A lookup that no source answered names how each failed only in its attempts, and an error whose message calls a tracker
    // unavailable keeps the HTTP status beside it.
    const reason = (error) => `${error?.name ?? 'Error'}: ${error?.message ?? 'failed'}`
      + (Number.isInteger(error?.status) && !String(error.message).includes(String(error.status)) ? ` · HTTP ${error.status}` : '')
      + (error?.cause?.name && error.cause.message ? ` · caused by ${error.cause.name}: ${error.cause.message}` : '')
      + (Array.isArray(error?.attempts) && error.attempts.length
        ? ` · sources: ${error.attempts.map((attempt) => `${attempt?.source} ${attempt?.kind}`).join(', ')}` : '');
    for (const testModule of testModules) {
      for (const error of testModule.errors()) {
        rows.push({ result: 'failed', check: testModule.relativeModuleId, reason: reason(error) });
      }
      for (const test of testModule.children.allTests()) {
        const result = test.result();
        // Carriers' files share test names, so a test outside a suite is named with its file.
        const check = test.parent?.type === 'module' ? `${testModule.relativeModuleId} > ${test.name}` : test.fullName;
        if (result.state === 'passed') passed += 1;
        else if (result.state === 'failed') rows.push({ result: 'failed', check, reason: reason(result.errors?.[0]) });
        else if (result.state === 'skipped' && result.note) rows.push({ result: 'unverified', check, reason: result.note });
        else gated += 1;
      }
    }
    for (const error of unhandledErrors) rows.push({ result: 'failed', check: 'Unhandled error', reason: reason(error) });
    const failed = rows.filter((row) => row.result === 'failed').length;
    writeCanaryReport({
      title: process.env.CANARY_SUMMARY_TITLE || 'Live carrier checks',
      totals: `${passed} passed · ${failed} failed · ${rows.length - failed} unverified · ${gated} not run (need private input or a challenge solver)`,
      rows,
    });
  }
}
